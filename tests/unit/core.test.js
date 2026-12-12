const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const http = require('node:http');

const { loadConfig } = require('../../src/config/env');
const { ERROR_TYPES, classifyError } = require('../../src/core/errorClassifier');
const { InvalidRequestTracker, createGatewayMonitor } = require('../../src/core/gatewayMonitor');
const { installGatewayBotRouteGuard, CANONICAL_GATEWAY_URL } = require('../../src/core/gatewayRouteGuard');
const { createDiscordClient } = require('../../src/core/client');
const { GATEWAY_STATES } = require('../../src/config/constants');
const {
  checkCommandAccess,
  hasExcludedRole,
  resolveGuildMember,
  clearMemberRoleCache
} = require('../../src/core/rolePermissions');
const { createInteractionDispatcher } = require('../../src/core/commandHandler');
const { createShutdownManager } = require('../../src/core/shutdownManager');
const { buildHealthReporter } = require('../../src/jobs/healthMonitor');
const { createHealthApp } = require('../../src/web/server');

function makeSilentLogger() {
  return {
    log: () => {},
    warn: () => {},
    error: () => {}
  };
}

function makeFakeClient() {
  const client = new EventEmitter();
  client.rest = new EventEmitter();
  client.ws = { status: 0, ping: 42 };
  client.commands = new Map();
  let ready = false;
  client.isReady = () => ready;
  client.setReady = value => {
    ready = Boolean(value);
  };
  client.loginCalls = 0;
  client.loginBehavior = async () => {};
  client.login = async token => {
    client.loginCalls += 1;
    return client.loginBehavior(token);
  };
  return client;
}

test('loadConfig validates required credentials, bounds, and IANA timezone', () => {
  assert.throws(
    () => loadConfig({}, { requireDiscord: true, requireDb: false }),
    err => err.isFatalConfig === true && /DISCORD_TOKEN/.test(err.message)
  );

  assert.throws(
    () => loadConfig({ DISCORD_TOKEN: 'x' }, { requireDiscord: true, requireDb: true }),
    err => err.isFatalConfig === true && /DATABASE_URL|PGHOST/.test(err.message)
  );

  assert.throws(
    () => loadConfig({ DISCORD_TOKEN: 'x', DATABASE_URL: 'postgres://u:p@h/db', TIMEZONE: 'Mars/Phobos' }),
    err => err.isFatalConfig === true && /TIMEZONE/.test(err.message)
  );

  assert.throws(
    () => loadConfig({ DISCORD_TOKEN: 'x', DATABASE_URL: 'postgres://u:p@h/db', ANNOUNCE_HOUR: '25' }),
    err => err.isFatalConfig === true && /ANNOUNCE_HOUR/.test(err.message)
  );

  const valid = loadConfig({
    DISCORD_TOKEN: 'abc',
    CLIENT_ID: '123',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/cavcatty',
    TIMEZONE: 'Asia/Ho_Chi_Minh'
  });
  assert.equal(valid.ANNOUNCE_HOUR, 23);
  assert.equal(valid.ANNOUNCE_MINUTE, 59);
  assert.equal(valid.CHAT_SPAM_THRESHOLD, 4);
  assert.equal(valid.EXCLUDED_ROLE_IDS.has('1578425612467707956'), true);
  assert.equal(valid.LEADERBOARD_ALLOWED_ROLE_IDS.size, 0);
});

test('classifyError distinguishes 429, 401, 4014 disallowed intents, 403, transient network, and fatal config', () => {
  assert.equal(classifyError({ status: 429, message: 'Rate limited' }).type, ERROR_TYPES.RATE_LIMITED);
  assert.equal(classifyError({ status: 429 }).retryable, true);
  assert.equal(
    classifyError({ status: 429, route: '/gateway/bot', retryAfter: 60_325_150 }).retryable,
    false
  );
  assert.equal(classifyError({ status: 429, route: '/channels/1', retryAfter: 1200 }).retryable, true);
  assert.equal(classifyError({ message: 'Cloudflare error code: 1015' }).type, ERROR_TYPES.RATE_LIMITED);

  const intentErr = classifyError({ code: 4014, message: 'Used disallowed intents' });
  assert.equal(intentErr.type, ERROR_TYPES.INTENT_DISALLOWED);
  assert.equal(intentErr.isFatalAuth, true);
  assert.equal(intentErr.retryable, false);

  const authErr = classifyError({ status: 401, message: 'Invalid token' });
  assert.equal(authErr.type, ERROR_TYPES.AUTH_INVALID);
  assert.equal(authErr.isFatalAuth, true);

  assert.equal(classifyError({ status: 403 }).type, ERROR_TYPES.FORBIDDEN);
  assert.equal(classifyError({ code: 'ECONNRESET' }).type, ERROR_TYPES.TRANSIENT_NETWORK);
  assert.equal(classifyError({ code: 'ETIMEDOUT' }).retryable, true);
  assert.equal(classifyError({ isFatalConfig: true }).type, ERROR_TYPES.FATAL_CONFIG);
});

test('InvalidRequestTracker tracks 10m invalid requests while excluding shared-scope 429 and tracking Retry-After', () => {
  const tracker = new InvalidRequestTracker({ windowMs: 10 * 60 * 1000, warnThreshold: 2 });
  const t0 = 1_000_000;

  // shared 429 does not count toward 10m invalid request threshold
  const r1 = tracker.recordHttpResponse({ status: 429, scope: 'shared', retryAfterSeconds: 5 }, t0);
  assert.equal(r1.invalidCount10m, 0);
  assert.equal(tracker.isRateLimited(t0 + 1000), true);

  const r2 = tracker.recordHttpResponse({ status: 401, scope: 'user' }, t0 + 1000);
  assert.equal(r2.invalidCount10m, 1);
  assert.equal(r2.shouldWarn, false);

  const r3 = tracker.recordHttpResponse({ status: 429, scope: 'user', retryAfterSeconds: 60 }, t0 + 2000);
  assert.equal(r3.invalidCount10m, 2);
  assert.equal(r3.shouldWarn, true);
  assert.equal(tracker.getRetryAfterRemainingSeconds(t0 + 2000), 60);
});

test('gatewayMonitor enforces single-flight login, does not retry gateway/bot 429, stops on 401/4014, and emits READY/Resume hooks', async () => {
  const limitedClient = makeFakeClient();
  const sleeps = [];
  limitedClient.loginBehavior = async () => {
    const err = new Error('HTTP 429');
    err.status = 429;
    err.route = '/gateway/bot';
    err.method = 'GET';
    err.retryAfter = 60_325_150;
    err.scope = 'user';
    err.global = false;
    throw err;
  };
  const limitedMonitor = createGatewayMonitor({
    client: limitedClient,
    getToken: () => 'fake-token',
    logger: makeSilentLogger(),
    maxTransientRetries: 3,
    sleepFn: async ms => { sleeps.push(ms); }
  });
  const limited = await limitedMonitor.loginBot();
  assert.equal(limited.reason, 'rate_limited');
  assert.equal(limitedClient.loginCalls, 1);
  assert.equal(sleeps.length, 0);
  assert.equal(limitedMonitor.getSnapshot().state, GATEWAY_STATES.RATE_LIMITED);

  const client = makeFakeClient();
  let disconnectCalled = 0;
  let resumeCalled = 0;
  client.loginBehavior = async () => {
    client.setReady(true);
    client.emit('clientReady');
  };

  const monitor = createGatewayMonitor({
    client,
    getToken: () => 'fake-token',
    logger: makeSilentLogger(),
    onDisconnect: () => { disconnectCalled += 1; },
    onResume: () => { resumeCalled += 1; },
    loginTimeoutMs: 50,
    maxTransientRetries: 2,
    sleepFn: async () => {}
  });

  const [resA, resB] = await Promise.all([monitor.loginBot(), monitor.loginBot()]);
  assert.equal(resA.started, true);
  assert.equal(resB.reason, 'already_started');
  assert.equal(client.loginCalls, 1);
  assert.equal(monitor.getSnapshot().state, GATEWAY_STATES.GATEWAY_READY);

  client.setReady(false);
  client.emit('shardDisconnect', { code: 1006, reason: 'Drop' }, 0);
  assert.equal(disconnectCalled, 1);
  assert.equal(monitor.getSnapshot().state, GATEWAY_STATES.GATEWAY_DISCONNECTED);

  client.setReady(true);
  client.emit('shardResume', 0, 5);
  assert.equal(resumeCalled, 1);
  assert.equal(monitor.getSnapshot().state, GATEWAY_STATES.GATEWAY_READY);

  client.setReady(false);
  client.emit('invalidated');
  assert.equal(monitor.getSnapshot().state, GATEWAY_STATES.GATEWAY_DISCONNECTED);

  // Separate client: disallowed intents (4014) stops cleanly with zero retries
  const badClient = makeFakeClient();
  badClient.loginBehavior = async () => {
    const err = new Error('Used disallowed intents');
    err.code = 4014;
    throw err;
  };
  const badMonitor = createGatewayMonitor({
    client: badClient,
    getToken: () => 'bad-token',
    logger: makeSilentLogger(),
    maxTransientRetries: 3,
    sleepFn: async () => {}
  });
  await assert.rejects(() => badMonitor.loginBot(), /disallowed intents/);
  assert.equal(badClient.loginCalls, 1);
  assert.equal(badMonitor.getSnapshot().state, GATEWAY_STATES.AUTHENTICATION_FAILED);
  assert.equal(badMonitor.getSnapshot().authFailed, true);

  // Pre-flight rejects placeholder or whitespace tokens with 0 logins (prevents 401 ban)
  const placeholderClient = makeFakeClient();
  const placeholderMonitor = createGatewayMonitor({
    client: placeholderClient,
    getToken: () => 'your_discord_bot_token_here',
    logger: makeSilentLogger()
  });
  const tokenRes = await placeholderMonitor.loginBot();
  assert.equal(tokenRes.reason, 'invalid_token_format');
  assert.equal(placeholderClient.loginCalls, 0);

  // Honors persisted DB 429 Retry-After cooldown BEFORE calling client.login()
  const persistedClient = makeFakeClient();
  persistedClient.loginBehavior = async () => {
    persistedClient.setReady(true);
    persistedClient.emit('clientReady');
  };
  const persistedWaits = [];
  const persistedMonitor = createGatewayMonitor({
    client: persistedClient,
    getToken: () => 'valid-mock-token',
    logger: makeSilentLogger(),
    getPersistedRateLimitMs: async () => 60_325_150,
    sleepFn: async ms => { persistedWaits.push(ms); }
  });
  const pRes = await persistedMonitor.loginBot();
  assert.equal(pRes.started, true);
  assert.deepEqual(persistedWaits, []);
  assert.equal(persistedClient.loginCalls, 1);
  assert.equal(persistedMonitor.getSnapshot().state, GATEWAY_STATES.GATEWAY_READY);
});

test('gateway bot route guard answers GET /gateway/bot locally and still forwards other routes', async () => {
  const calls = [];
  const client = {
    rest: {
      async get(route) {
        calls.push(route);
        return { ok: true, route };
      }
    }
  };

  const stats = installGatewayBotRouteGuard(client, { logger: makeSilentLogger() });
  const gateway = await client.rest.get('/gateway/bot');
  const other = await client.rest.get('/users/@me');

  assert.equal(stats.skippedRequests, 1);
  assert.equal(gateway.url, CANONICAL_GATEWAY_URL);
  assert.equal(gateway.shards, 1);
  assert.equal(gateway.session_start_limit.remaining, 1);
  assert.deepEqual(calls, ['/users/@me']);
  assert.equal(other.route, '/users/@me');

  const realClient = createDiscordClient();
  const guarded = await realClient.rest.get('/gateway/bot');
  assert.equal(guarded.url, CANONICAL_GATEWAY_URL);
  realClient.destroy();
});

test('rolePermissions blocks former role 1252662774174318696 by default and supports optional explicit leaderboard allowlist', async () => {
  clearMemberRoleCache();

  const makeInteraction = (commandName, roleIds, isOwner = false) => ({
    commandName,
    guild: {
      id: 'guild-1',
      ownerId: isOwner ? 'user-1' : 'owner-999',
      members: {
        me: { roles: { highest: { position: 10, name: 'CAV Catty', comparePositionTo: other => 10 - other.position } } }
      }
    },
    user: { id: 'user-1' },
    member: {
      roles: {
        cache: new Map(roleIds.map(id => [id, { id, position: 5 }])),
        highest: { position: 5 }
      }
    }
  });

  const formerRoleText = await checkCommandAccess(makeInteraction('textleaderboard', ['1252662774174318696']));
  assert.equal(formerRoleText.allowed, false);

  const formerRoleVoice = await checkCommandAccess(makeInteraction('voiceleaderboard', ['1252662774174318696']));
  assert.equal(formerRoleVoice.allowed, false);

  const explicitAllow = await checkCommandAccess(
    makeInteraction('textleaderboard', ['999999']),
    { leaderboardRoleIds: new Set(['999999']) }
  );
  assert.equal(explicitAllow.allowed, true);
  assert.equal(explicitAllow.reason, 'leaderboard_role');

  const explicitCheckuser = await checkCommandAccess(
    makeInteraction('checkuser', ['999999']),
    { leaderboardRoleIds: new Set(['999999']) }
  );
  assert.equal(explicitCheckuser.allowed, false);

  const ownerReset = await checkCommandAccess(makeInteraction('resetall', [], true));
  assert.equal(ownerReset.allowed, true);
  assert.equal(ownerReset.reason, 'higher_role');

  assert.equal(hasExcludedRole({ roles: { cache: new Set(['1578425612467707956']) } }), true);
  assert.equal(hasExcludedRole({ roles: { cache: new Set(['1252662774174318696']) } }), false);

  // Coalesces concurrent member fetches into a single REST call
  let restFetchCount = 0;
  const coalescedGuild = {
    id: 'guild-coalesce',
    members: {
      cache: new Map(),
      fetch: async ({ user }) => {
        restFetchCount += 1;
        await new Promise(r => setTimeout(r, 15));
        const m = { id: user, roles: { cache: new Set() } };
        coalescedGuild.members.cache.set(user, m);
        return m;
      }
    }
  };
  const [m1, m2] = await Promise.all([
    resolveGuildMember(coalescedGuild, 'u-99', { force: true }),
    resolveGuildMember(coalescedGuild, 'u-99', { force: true })
  ]);
  assert.equal(restFetchCount, 1);
  assert.equal(m1.id, 'u-99');
  assert.equal(m2.id, 'u-99');
});

test('createInteractionDispatcher handles accessChecker failure inside try/catch, /rules cooldown, and avoids double reply', async () => {
  const replies = [];
  const baseInteraction = (commandName, executeFn = async () => {}) => ({
    isChatInputCommand: () => true,
    commandName,
    user: { id: 'u1' },
    guild: { id: 'g1' },
    replied: false,
    deferred: false,
    client: {
      commands: new Map([
        [commandName, { data: { name: commandName }, execute: executeFn }]
      ])
    },
    async reply(payload) {
      this.replied = true;
      replies.push({ type: 'reply', payload });
    },
    async followUp(payload) {
      replies.push({ type: 'followUp', payload });
    }
  });

  // Case 1: accessChecker throws -> handled cleanly inside try/catch
  const faultyDispatcher = createInteractionDispatcher({
    accessChecker: async () => { throw new Error('Permission API failure'); },
    logger: makeSilentLogger()
  });
  await faultyDispatcher(baseInteraction('textleaderboard'));
  assert.equal(replies.length, 1);
  assert.match(replies[0].payload.content, /lỗi/);

  // Case 2: /rules cooldown allows first non-admin call and blocks second immediate call
  replies.length = 0;
  let rulesExecuted = 0;
  const rulesDispatcher = createInteractionDispatcher({
    accessChecker: async () => ({ allowed: false, reason: 'role_too_low', botRoleName: 'CATTY' }),
    logger: makeSilentLogger()
  });
  await rulesDispatcher(baseInteraction('rules', async i => { rulesExecuted += 1; await i.reply({ content: 'rules' }); }));
  await rulesDispatcher(baseInteraction('rules', async i => { rulesExecuted += 1; await i.reply({ content: 'rules' }); }));
  assert.equal(rulesExecuted, 1);
  assert.equal(replies.length, 2);
  assert.match(replies[1].payload.content, /Vui lòng đợi/);
});

test('createShutdownManager executes hooks once cleanly and respects concurrency', async () => {
  const order = [];
  const manager = createShutdownManager({
    onStopAccepting: () => order.push('stopAccepting'),
    onStopCron: () => order.push('stopCron'),
    onFlushQueue: async () => order.push('flushQueue'),
    onFlushVoice: async () => order.push('flushVoice'),
    onCloseDb: async () => order.push('closeDb'),
    onDestroyClient: async () => order.push('destroyClient'),
    exitFn: code => order.push(`exit:${code}`),
    logger: makeSilentLogger()
  });

  await Promise.all([manager.shutdown('SIGTERM'), manager.shutdown('SIGINT')]);
  assert.deepEqual(order, [
    'stopAccepting',
    'stopCron',
    'flushQueue',
    'flushVoice',
    'destroyClient',
    'closeDb',
    'exit:0'
  ]);
});

test('health server returns 200 on liveness / and accurate 503 vs 200 on /health and /ping without Gateway probes', async () => {
  let ready = false;
  let dbConnected = true;
  const app = createHealthApp({
    getHealthSnapshot: async () => ({
      status: ready && dbConnected ? 'ok' : 'degraded',
      ready: ready && dbConnected,
      process: { status: 'healthy', pid: process.pid, uptimeSeconds: 10 },
      database: { status: dbConnected ? 'connected' : 'disconnected', connected: dbConnected },
      discord: { status: ready ? 'ready' : 'GATEWAY_CONNECTING', ready }
    })
  });

  const server = await new Promise(resolve => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;

  async function requestJson(urlPath) {
    return new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}${urlPath}`, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      }).on('error', reject);
    });
  }

  try {
    const live = await requestJson('/');
    assert.equal(live.status, 200);
    assert.equal(live.body.process, 'healthy');

    const unready = await requestJson('/ping');
    assert.equal(unready.status, 503);
    assert.equal(unready.body.ready, false);

    ready = true;
    const ok = await requestJson('/health');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ready, true);
    assert.equal(ok.body.discord.status, 'ready');
    assert.equal(ok.body.database.status, 'connected');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

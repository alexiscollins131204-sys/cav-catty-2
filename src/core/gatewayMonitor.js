const {
  GATEWAY_STATES,
  DEFAULT_LOGIN_TIMEOUT_MS,
  INVALID_REQUEST_WINDOW_MS,
  INVALID_REQUEST_WARN_THRESHOLD
} = require('../config/constants');
const { ERROR_TYPES, classifyError } = require('./errorClassifier');
const {
  openGatewayIncident,
  resolveGatewayIncident,
  getActiveRateLimitCooldown,
  resolveOpenRateLimitIncidents
} = require('../database/repositories/incidentRepository');

class InvalidRequestTracker {
  constructor({
    windowMs = INVALID_REQUEST_WINDOW_MS,
    warnThreshold = INVALID_REQUEST_WARN_THRESHOLD
  } = {}) {
    this.windowMs = windowMs;
    this.warnThreshold = warnThreshold;
    this.timestamps = [];
    this.rateLimitUntil = 0;
    this.lastDiscordError = null;
    this.warnedThisWindow = false;
  }

  prune(nowMs = Date.now()) {
    const cutoff = nowMs - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift();
    }
    if (this.timestamps.length < this.warnThreshold) {
      this.warnedThisWindow = false;
    }
  }

  recordHttpResponse(
    { status, method = 'GET', path = '', retryAfterSeconds = 0, scope = 'user', cfRay = null },
    nowMs = Date.now()
  ) {
    this.prune(nowMs);

    const countsTowardInvalidLimit =
      status === 401 ||
      status === 403 ||
      (status === 429 && scope !== 'shared');

    if (countsTowardInvalidLimit) {
      this.timestamps.push(nowMs);
    }

    if (status === 429) {
      const safeCooldownSec = retryAfterSeconds > 0 ? retryAfterSeconds : 15;
      this.rateLimitUntil = Math.max(this.rateLimitUntil, nowMs + safeCooldownSec * 1000);
    }

    if (status === 429 || status === 401 || status === 403 || status >= 500) {
      this.lastDiscordError = `REST HTTP ${status} on ${method} ${path}${retryAfterSeconds ? ` (Retry-After: ${retryAfterSeconds}s)` : ''}${cfRay ? ` [cf-ray: ${cfRay}]` : ''}`;
    }

    const shouldWarn =
      countsTowardInvalidLimit &&
      this.timestamps.length >= this.warnThreshold &&
      !this.warnedThisWindow;
    if (shouldWarn) {
      this.warnedThisWindow = true;
    }

    return {
      invalidCount10m: this.timestamps.length,
      shouldWarn
    };
  }

  recordRateLimitEvent(
    { route = '', retryAfterMs = 0, scope = 'user', method = 'GET', global = false },
    nowMs = Date.now()
  ) {
    this.prune(nowMs);
    if (retryAfterMs > 0) {
      this.rateLimitUntil = Math.max(this.rateLimitUntil, nowMs + retryAfterMs);
    }
    this.lastDiscordError = `REST 429 (${method} ${route}, retryAfter=${retryAfterMs}ms, global=${global}, scope=${scope})`;
  }

  getRetryAfterRemainingSeconds(nowMs = Date.now()) {
    if (!this.rateLimitUntil || this.rateLimitUntil <= nowMs) return 0;
    return Math.ceil((this.rateLimitUntil - nowMs) / 1000);
  }

  isRateLimited(nowMs = Date.now()) {
    return this.getRetryAfterRemainingSeconds(nowMs) > 0;
  }

  getSnapshot(nowMs = Date.now()) {
    this.prune(nowMs);
    return {
      invalidRequests10m: this.timestamps.length,
      retryAfterRemainingSeconds: this.getRetryAfterRemainingSeconds(nowMs),
      rateLimited: this.isRateLimited(nowMs),
      lastDiscordError: this.lastDiscordError
    };
  }
}

function computeTransientBackoffMs({ attempt = 0, retryAfterMs = 0, randomFn = Math.random } = {}) {
  const exponential = Math.min(300_000, 5_000 * Math.pow(2, attempt));
  const jitter = Math.floor(randomFn() * 3_000);
  const candidate = exponential + jitter;
  // Never shorten a server-mandated Retry-After
  return Math.max(retryAfterMs, candidate);
}

function isInvalidTokenValue(token) {
  if (typeof token !== 'string') return true;
  const trimmed = token.trim();
  if (!trimmed || trimmed !== token || /\s/.test(token)) return true;
  if (trimmed === 'your_discord_bot_token_here') return true;
  return false;
}

/**
 * Single-flight Discord login & Gateway monitoring state machine.
 * Never spawns parallel login calls, never calls /gateway/bot manually,
 * persists 429 Retry-After across restarts via PostgreSQL, and never calls process.exit(1) on Gateway delay.
 */
function createGatewayMonitor({
  client,
  getToken,
  tracker = new InvalidRequestTracker(),
  logger = console,
  onDisconnect = null,
  onResume = null,
  getLastChatAt = () => null,
  getLastVoiceCheckpointAt = () => null,
  getPersistedRateLimitMs = () => getActiveRateLimitCooldown().catch(() => 0),
  enableVerboseDebug = false,
  loginTimeoutMs = DEFAULT_LOGIN_TIMEOUT_MS,
  sleepFn = ms => new Promise(resolve => setTimeout(resolve, ms)),
  maxTransientRetries = 3
}) {
  let state = GATEWAY_STATES.PROCESS_ALIVE;
  let loginStarted = false;
  let inFlightPromise = null;
  let authFailed = false;
  let watchdogTimer = null;
  let activeIncidentId = null;
  let disconnectCount = 0;
  let resumeCount = 0;
  let lastReadyAt = null;
  let lastDisconnectAt = null;
  let listenersAttached = false;

  function setState(nextState) {
    state = nextState;
  }

  function markDatabaseConnected() {
    if (state === GATEWAY_STATES.PROCESS_ALIVE) {
      state = GATEWAY_STATES.DATABASE_CONNECTED;
    }
  }

  async function openIncidentSafe(incidentType, details, extra = {}) {
    if (activeIncidentId) return;
    try {
      const created = await openGatewayIncident({
        incidentType,
        lastReadyAt,
        lastChatAt: getLastChatAt() || null,
        lastVoiceCheckpointAt: getLastVoiceCheckpointAt() || null,
        rateLimitDetails: extra.rateLimitDetails || null,
        details
      });
      if (created?.id) activeIncidentId = created.id;
    } catch {
      // Never block Gateway recovery on incident logging
    }
  }

  async function resolveIncidentSafe(outcome, reconciliationStatus) {
    if (!activeIncidentId) return;
    const id = activeIncidentId;
    activeIncidentId = null;
    try {
      await resolveGatewayIncident(id, {
        recoveryOutcome: outcome,
        reconciliationStatus
      });
    } catch {
      // Non-fatal
    }
  }

  function attachListeners() {
    if (listenersAttached) return;
    listenersAttached = true;

    client.on('clientReady', () => {
      state = GATEWAY_STATES.GATEWAY_READY;
      lastReadyAt = new Date().toISOString();
      tracker.lastDiscordError = null;
      tracker.rateLimitUntil = 0;
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
      logger.log(`[GATEWAY] READY (${client.user?.tag || 'unknown'})`);
      resolveIncidentSafe('gateway_ready', 'reconciled');
      resolveOpenRateLimitIncidents().catch(() => {});
    });

    client.on('shardReady', shardId => {
      logger.log(`[GATEWAY] SHARD_READY (shard=${shardId})`);
    });

    client.on('error', err => {
      const classification = classifyError(err);
      tracker.lastDiscordError = err.message;
      logger.error(`[GATEWAY] CLIENT_ERROR (${classification.type}):`, err.message);
    });

    client.on('warn', info => {
      logger.warn(`[GATEWAY] WARN: ${info}`);
    });

    client.on('shardError', (error, shardId) => {
      const classification = classifyError(error);
      tracker.lastDiscordError = error.message;
      if (state !== GATEWAY_STATES.AUTHENTICATION_FAILED) {
        state = GATEWAY_STATES.GATEWAY_DEGRADED;
      }
      logger.error(`[GATEWAY] SHARD_ERROR (shard=${shardId}, type=${classification.type}):`, error.message);
    });

    client.on('shardDisconnect', (event, shardId) => {
      const code = event?.code ?? 'unknown';
      disconnectCount += 1;
      lastDisconnectAt = new Date().toISOString();
      tracker.lastDiscordError = `Shard ${shardId} disconnected (code=${code})`;

      const classification = classifyError({ code, message: event?.reason || '' });
      logger.error('[GATEWAY] DISCONNECTED', {
        shardId,
        code,
        reason: event?.reason || '',
        classification: classification.type
      });

      if (classification.isFatalAuth) {
        authFailed = true;
        state = GATEWAY_STATES.AUTHENTICATION_FAILED;
        logger.error(`[GATEWAY] AUTHENTICATION_ERROR (${classification.type}): ${classification.action || tracker.lastDiscordError}`);
        openIncidentSafe(classification.type, tracker.lastDiscordError);
      } else {
        state = GATEWAY_STATES.GATEWAY_DISCONNECTED;
        openIncidentSafe('GATEWAY_DISCONNECT', tracker.lastDiscordError);
      }

      if (typeof onDisconnect === 'function') {
        Promise.resolve(onDisconnect({ shardId, code })).catch(err => {
          logger.error('[GATEWAY] onDisconnect error:', err.message);
        });
      }
    });

    client.on('shardReconnecting', shardId => {
      if (state !== GATEWAY_STATES.AUTHENTICATION_FAILED) {
        state = GATEWAY_STATES.GATEWAY_CONNECTING;
      }
      logger.warn(`[GATEWAY] RECONNECTING (shard=${shardId})`);
    });

    client.on('invalidated', () => {
      state = GATEWAY_STATES.GATEWAY_DISCONNECTED;
      tracker.lastDiscordError = 'Gateway session invalidated by Discord; re-identification required.';
      logger.error('[GATEWAY] SESSION_INVALIDATED: Re-identification required.');
      openIncidentSafe('GATEWAY_SESSION_INVALIDATED', tracker.lastDiscordError);
    });

    client.on('shardResume', (shardId, replayedEvents) => {
      state = GATEWAY_STATES.GATEWAY_READY;
      tracker.lastDiscordError = null;
      resumeCount += 1;
      logger.log(`[GATEWAY] RESUMED (shard=${shardId}, replayedEvents=${replayedEvents})`);
      if (typeof onResume === 'function') {
        Promise.resolve(onResume({ shardId, replayedEvents }))
          .then(() => resolveIncidentSafe('gateway_resumed', 'reconciled'))
          .catch(err => {
            logger.error('[GATEWAY] onResume error:', err.message);
            resolveIncidentSafe('gateway_resumed', 'reconcile_failed');
          });
      } else {
        resolveIncidentSafe('gateway_resumed', 'no_op');
      }
    });

    client.on('debug', info => {
      if (!enableVerboseDebug || /Provided token:/i.test(info)) return;
      logger.log(`[DISCORD DEBUG] ${info}`);
    });

    client.rest.on('rateLimited', info => {
      tracker.recordRateLimitEvent({
        route: info.route,
        method: info.method,
        retryAfterMs: info.retryAfter,
        global: info.global,
        scope: info.scope
      });

      if (state !== GATEWAY_STATES.AUTHENTICATION_FAILED && state !== GATEWAY_STATES.GATEWAY_READY) {
        state = GATEWAY_STATES.GATEWAY_DEGRADED;
      }

      logger.error('[GATEWAY] RATE_LIMITED', {
        route: info.route,
        method: info.method,
        retryAfter: info.retryAfter,
        global: info.global,
        scope: info.scope
      });

      if (info.route?.includes('gateway/bot')) {
        const retryAfterMs = Math.max(15_000, Number(info.retryAfter || 0));
        openIncidentSafe('REST_429_GATEWAY_BOT', tracker.lastDiscordError, {
          rateLimitDetails: {
            route: info.route,
            method: info.method,
            retryAfterMs,
            retryAfterUntil: new Date(Date.now() + retryAfterMs).toISOString(),
            global: info.global,
            scope: info.scope
          }
        });
      }
    });

    client.rest.on('invalidRequestWarning', info => {
      logger.error(
        `[DISCORD INVALID REQUEST WARNING] count=${info?.count ?? 'unknown'}, remainingTimeMs=${info?.remainingTime ?? 'unknown'}`
      );
    });

    client.rest.on('response', (req, res) => {
      if (!res || res.status < 400) return;

      const retryHeader = res.headers?.get?.('retry-after');
      const retryAfterSeconds = retryHeader ? Number(retryHeader) || 0 : 0;
      const scope = res.headers?.get?.('x-ratelimit-scope') || 'user';
      const isGlobal = res.headers?.get?.('x-ratelimit-global') === 'true';
      const bucket = res.headers?.get?.('x-ratelimit-bucket') || null;
      const cfRay = res.headers?.get?.('cf-ray') || null;

      const recorded = tracker.recordHttpResponse({
        status: res.status,
        method: req.method,
        path: req.path,
        retryAfterSeconds,
        scope,
        cfRay
      });

      if (res.status === 401) {
        authFailed = true;
        state = GATEWAY_STATES.AUTHENTICATION_FAILED;
        logger.error('[GATEWAY] AUTHENTICATION_ERROR: REST 401 Unauthorized');
        openIncidentSafe('REST_401', tracker.lastDiscordError, {
          rateLimitDetails: { method: req.method, path: req.path, cfRay }
        });
      } else if (res.status === 403) {
        logger.error(`[GATEWAY] FORBIDDEN (403) on ${req.method} ${req.path}`);
        openIncidentSafe('REST_403', tracker.lastDiscordError, {
          rateLimitDetails: { method: req.method, path: req.path, cfRay }
        });
      } else if (res.status === 429) {
        if (state !== GATEWAY_STATES.GATEWAY_READY && state !== GATEWAY_STATES.AUTHENTICATION_FAILED) {
          state = GATEWAY_STATES.GATEWAY_DEGRADED;
        }
        const effectiveSeconds = retryAfterSeconds > 0 ? retryAfterSeconds : 15;
        openIncidentSafe('REST_429', tracker.lastDiscordError, {
          rateLimitDetails: {
            method: req.method,
            path: req.path,
            retryAfterSeconds: effectiveSeconds,
            retryAfterUntil: new Date(Date.now() + effectiveSeconds * 1000).toISOString(),
            scope,
            global: isGlobal,
            bucket,
            cfRay
          }
        });
      }

      if (res.status === 429 || res.status === 401 || res.status === 403 || res.status >= 500) {
        logger.warn(`[DISCORD REST] ${tracker.lastDiscordError}`);
      }

      if (recorded.shouldWarn) {
        logger.error(
          `[INVALID REQUEST GUARD] Recorded ${recorded.invalidCount10m} invalid responses (401/403/429) in 10m window.`
        );
      }
    });

    client.rest.on('restDebug', info => {
      if (/429|rate.?limit|retry|timeout|error|waiting/i.test(info) && !/token/i.test(info)) {
        logger.warn(`[DISCORD REST DEBUG] ${info}`);
      }
    });
  }

  function startWatchdog() {
    if (watchdogTimer) clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(() => {
      if (!client.isReady() && state !== GATEWAY_STATES.AUTHENTICATION_FAILED) {
        state = GATEWAY_STATES.GATEWAY_DEGRADED;
        logger.warn(`[GATEWAY WATCHDOG] Over ${loginTimeoutMs / 1000}s without READY. Process kept alive safely.`, getSnapshot());
      }
    }, loginTimeoutMs);
    if (typeof watchdogTimer.unref === 'function') {
      watchdogTimer.unref();
    }
  }

  /**
   * Single-flight initial login.
   * Only retries transient network errors outside discord.js's own WS reconnect loop;
   * never shortens Retry-After and immediately halts on fatal auth/intent errors.
   */
  async function loginBot() {
    if (authFailed) {
      logger.error('[GATEWAY] AUTHENTICATION_ERROR: Fatal auth state set; login skipped.');
      return { started: false, reason: 'auth_failed' };
    }

    if (loginStarted || inFlightPromise) {
      logger.warn('[LOGIN] Login already initialized; duplicate call ignored.');
      return { started: false, reason: 'already_started' };
    }

    const token = getToken();
    if (isInvalidTokenValue(token)) {
      authFailed = true;
      state = GATEWAY_STATES.AUTHENTICATION_FAILED;
      tracker.lastDiscordError = 'Malformed, empty, whitespace-padded, or placeholder DISCORD_TOKEN rejected pre-flight.';
      logger.error(`[GATEWAY] AUTHENTICATION_ERROR (FATAL_CONFIG): ${tracker.lastDiscordError}`);
      return { started: false, reason: 'invalid_token_format' };
    }

    loginStarted = true;
    attachListeners();
    startWatchdog();

    inFlightPromise = (async () => {
      const persistedWaitMs = Number(await getPersistedRateLimitMs().catch(() => 0)) || 0;
      const inMemWaitMs = tracker.getRetryAfterRemainingSeconds() * 1000;
      const initialCooldownMs = Math.max(persistedWaitMs, inMemWaitMs);

      if (initialCooldownMs > 0) {
        tracker.rateLimitUntil = Math.max(tracker.rateLimitUntil, Date.now() + initialCooldownMs);
        logger.warn(
          `[GATEWAY] Discord still reports a GET /gateway/bot cooldown (${Math.ceil(initialCooldownMs / 1000)}s). This process will not call that route and will not sleep for the cooldown.`
        );
      }

      logger.log('[GATEWAY] Opening one WebSocket session without GET /gateway/bot.');
      // #region agent log
      fetch('http://127.0.0.1:7718/ingest/e31f5e72-fa47-472f-b343-630f1fe8eaec',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'855533'},body:JSON.stringify({sessionId:'855533',runId:'pre-fix',hypothesisId:'E',location:'gatewayMonitor.js:loginBot',message:'login starting without cooldown sleep',data:{initialCooldownMs,guardInstalled:Boolean(client.rest?.__gatewayBotGuardInstalled)},timestamp:Date.now()})}).catch(()=>{});
      // #endregion

      for (let attempt = 0; attempt <= maxTransientRetries; attempt++) {
        state = GATEWAY_STATES.GATEWAY_CONNECTING;
        logger.log(`[GATEWAY] CONNECTING (attempt=${attempt + 1})`);

        try {
          await client.login(token);
          return { started: true };
        } catch (error) {
          const classification = classifyError(error);
          tracker.lastDiscordError = error.message;

          if (classification.isFatalAuth) {
            authFailed = true;
            state = GATEWAY_STATES.AUTHENTICATION_FAILED;
            logger.error(`[GATEWAY] AUTHENTICATION_ERROR (${classification.type}): ${classification.action || error.message}`);
            throw error;
          }

          if (classification.type === ERROR_TYPES.RATE_LIMITED) {
            const retryAfterMs = Number(error.retryAfter || tracker.getRetryAfterRemainingSeconds() * 1000 || 0);
            if (retryAfterMs > 0) {
              tracker.recordRateLimitEvent({
                route: error.route || '/gateway/bot',
                method: error.method || 'GET',
                retryAfterMs,
                global: Boolean(error.global),
                scope: error.scope || 'user'
              });
            }
            if (!classification.retryable) {
              state = GATEWAY_STATES.RATE_LIMITED;
              const until = new Date(Date.now() + Math.max(retryAfterMs, 0)).toISOString();
              logger.error(
                `[GATEWAY] RATE_LIMITED (${error.route || 'login'}). Stopped. No further login attempts this process. Earliest REST retry after ${until}.`
              );
              await openIncidentSafe('REST_429_GATEWAY_BOT', tracker.lastDiscordError, {
                rateLimitDetails: {
                  route: error.route || '/gateway/bot',
                  method: error.method || 'GET',
                  retryAfterMs,
                  retryAfterUntil: until,
                  global: Boolean(error.global),
                  scope: error.scope || 'user'
                }
              });
              // #region agent log
              fetch('http://127.0.0.1:7718/ingest/e31f5e72-fa47-472f-b343-630f1fe8eaec',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'855533'},body:JSON.stringify({sessionId:'855533',runId:'pre-fix',hypothesisId:'E',location:'gatewayMonitor.js:rateLimited',message:'stopped login after gateway 429',data:{route:error.route||'',retryAfterMs,retryable:classification.retryable},timestamp:Date.now()})}).catch(()=>{});
              // #endregion
              return { started: false, reason: 'rate_limited' };
            }
          }

          if (!classification.retryable || attempt >= maxTransientRetries) {
            state = GATEWAY_STATES.GATEWAY_DEGRADED;
            logger.error(`[GATEWAY] LOGIN_FAILED (${classification.type}):`, error.message);
            throw error;
          }

          const remainingServerWaitMs = tracker.getRetryAfterRemainingSeconds() * 1000;
          const waitMs = computeTransientBackoffMs({
            attempt,
            retryAfterMs: remainingServerWaitMs
          });
          state = GATEWAY_STATES.GATEWAY_DEGRADED;
          logger.warn(`[GATEWAY] Transient login failure (${classification.type}); retrying cleanly in ${Math.ceil(waitMs / 1000)}s...`);
          await sleepFn(waitMs);
        }
      }
    })();

    try {
      return await inFlightPromise;
    } finally {
      inFlightPromise = null;
    }
  }

  function getSnapshot() {
    return {
      state,
      loginStarted,
      authFailed,
      ready: Boolean(client.isReady && client.isReady()),
      wsStatus: client.ws?.status ?? null,
      wsPingMs: Number.isFinite(client.ws?.ping) ? client.ws.ping : null,
      disconnectCount,
      resumeCount,
      lastReadyAt,
      lastDisconnectAt,
      ...tracker.getSnapshot()
    };
  }

  return {
    attachListeners,
    markDatabaseConnected,
    loginBot,
    getSnapshot,
    isRateLimited: () => tracker.isRateLimited()
  };
}

module.exports = {
  InvalidRequestTracker,
  computeTransientBackoffMs,
  createGatewayMonitor
};

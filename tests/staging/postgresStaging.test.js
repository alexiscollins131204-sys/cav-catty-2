const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');

const { resetConfigCache } = require('../../src/config/env');
const { connectDB, query, closeDB, hasTable } = require('../../src/database/pool');
const { runMigrations } = require('../../src/database/migrationRunner');
const {
  resetCapabilitiesCache,
  incrementChatMessage,
  incrementVoiceBatch,
  getCompetitionStatsByCycle,
  getDailyUserAggregate
} = require('../../src/database/repositories/statsRepository');
const {
  upsertActiveVoiceSession,
  listActiveVoiceSessions,
  recordRecoveryException
} = require('../../src/database/repositories/voiceSessionRepository');
const {
  getOrInitGuildState,
  refreshGuildStateCache,
  clearGuildStateCache
} = require('../../src/competition/guildStateService');
const { resetSettlementCapabilitiesCache } = require('../../src/database/repositories/settlementRepository');
const {
  openGatewayIncident,
  getActiveRateLimitCooldown,
  resolveOpenRateLimitIncidents
} = require('../../src/database/repositories/incidentRepository');
const { acquireGatewayLeaderLock } = require('../../src/database/leaderLock');
const { finalizeAndResetMonth } = require('../../src/competition/monthlySettlement');

function resolveStagingDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const localEnvPath = path.resolve(__dirname, '..', '..', '.env');
  if (fs.existsSync(localEnvPath)) {
    const parsed = dotenv.parse(fs.readFileSync(localEnvPath, 'utf8'));
    if (parsed.DATABASE_URL) return parsed.DATABASE_URL;
  }
  return null;
}

const STAGING_SCHEMA = 'cav_catty_staging';

test('PostgreSQL Staging Rehearsal (isolated cav_catty_staging schema; public untouched)', async t => {
  const dbUrl = resolveStagingDatabaseUrl();
  if (!dbUrl) {
    t.skip('No DATABASE_URL available for live PostgreSQL staging verification');
    return;
  }

  process.env.DATABASE_URL = dbUrl;
  process.env.PG_SCHEMA = STAGING_SCHEMA;
  resetConfigCache();
  resetCapabilitiesCache();
  resetSettlementCapabilitiesCache();
  clearGuildStateCache();

  await connectDB({ ensureSchema: false, exitOnFailure: false });

  // Capture read-only production public counts before staging test
  const beforePublicDaily = await query(
    `SELECT COUNT(*)::int AS rows, COALESCE(SUM(message_count), 0)::bigint AS msgs, COALESCE(SUM(voice_duration), 0)::bigint AS voice FROM public.daily_stats`
  );
  const beforePublicComp = await query(
    `SELECT COUNT(*)::int AS rows, COALESCE(SUM(message_count), 0)::bigint AS msgs, COALESCE(SUM(voice_duration), 0)::bigint AS voice FROM public.competition_stats`
  );

  try {
    // Recreate isolated staging schema cleanly without ever modifying public
    await query(`DROP SCHEMA IF EXISTS "${STAGING_SCHEMA}" CASCADE`);
    await query(`CREATE SCHEMA "${STAGING_SCHEMA}"`);
    await query(`SET search_path TO "${STAGING_SCHEMA}"`);

    const { ensureBaselineSchema } = require('../../src/database/pool');
    await ensureBaselineSchema();

    const firstMigration = await runMigrations();
    assert.deepEqual(firstMigration.applied, ['001_ha_persistence.sql']);
    const secondMigration = await runMigrations();
    assert.deepEqual(secondMigration.applied, []);

    assert.equal(await hasTable('processed_chat_events'), true);
    assert.equal(await hasTable('active_voice_sessions'), true);
    assert.equal(await hasTable('settlement_jobs'), true);

    // Distributed Gateway leader lock blocks 2nd overlapping worker and hands off on release()
    const lock1 = await acquireGatewayLeaderLock({
      schema: STAGING_SCHEMA,
      retryIntervalMs: 50,
      maxWaitMs: 200
    });
    assert.equal(lock1.acquired, true);

    const lock2 = await acquireGatewayLeaderLock({
      schema: STAGING_SCHEMA,
      retryIntervalMs: 50,
      maxWaitMs: 120
    });
    assert.equal(lock2.acquired, false);
    await lock1.release();

    const lock2After = await acquireGatewayLeaderLock({
      schema: STAGING_SCHEMA,
      retryIntervalMs: 50,
      maxWaitMs: 200
    });
    assert.equal(lock2After.acquired, true);
    await lock2After.release();

    // Interaction-only non-global 429 must NOT block Gateway login cooldown
    await openGatewayIncident({
      incidentType: 'REST_429',
      rateLimitDetails: {
        path: '/interactions/123/abc/callback',
        global: false,
        retryAfterUntil: new Date(Date.now() + 120_000).toISOString()
      },
      details: 'Interaction route 429 test'
    });
    assert.equal(await getActiveRateLimitCooldown(), 0);

    // Gateway /gateway/bot 429 DOES persist cooldown across restarts via gateway_incidents
    await openGatewayIncident({
      incidentType: 'REST_429_GATEWAY_BOT',
      rateLimitDetails: {
        path: '/gateway/bot',
        retryAfterUntil: new Date(Date.now() + 60_000).toISOString()
      },
      details: 'Staging persisted 429 test'
    });
    const cooldownMs = await getActiveRateLimitCooldown();
    assert.ok(cooldownMs > 30_000);
    await resolveOpenRateLimitIncidents();
    assert.equal(await getActiveRateLimitCooldown(), 0);

    const guildId = '1252662244144058450';
    const state = await getOrInitGuildState(guildId);
    assert.ok(state.activeCycleId);

    // Transactional chat + DB duplicate protection
    const c1 = await incrementChatMessage({
      guildId,
      userId: 'staging-u1',
      username: 'StagingUser',
      dateStr: '2026-12-11',
      cycleId: state.activeCycleId,
      messageId: 'staging-msg-001'
    });
    assert.equal(c1.duplicate, false);

    const c2 = await incrementChatMessage({
      guildId,
      userId: 'staging-u1',
      username: 'StagingUser',
      dateStr: '2026-12-11',
      cycleId: state.activeCycleId,
      messageId: 'staging-msg-001'
    });
    assert.equal(c2.duplicate, true);

    // Transactional voice batch stays synchronized across daily_stats & competition_stats
    await incrementVoiceBatch(
      [{ guildId, cycleId: state.activeCycleId, userId: 'staging-u1', username: 'StagingUser', voiceSeconds: 180, camSeconds: 60 }],
      '2026-12-11'
    );

    const dailyAgg = await getDailyUserAggregate(guildId, 'staging-u1', 'all');
    const compStats = await getCompetitionStatsByCycle(guildId, state.activeCycleId);
    const stagingUser = compStats.find(u => u.userId === 'staging-u1');
    assert.equal(dailyAgg.totalMessages, 1);
    assert.equal(stagingUser.messageCount, 1);
    assert.equal(dailyAgg.totalVoice, 180);
    assert.equal(stagingUser.voiceDuration, 180);
    assert.equal(dailyAgg.totalCam, 60);
    assert.equal(stagingUser.voiceCamDuration, 60);

    // Active voice checkpoint & exception table
    await upsertActiveVoiceSession({
      guildId,
      userId: 'staging-u1',
      cycleId: state.activeCycleId,
      channelId: 'vc-1',
      username: 'StagingUser',
      isEligible: true,
      hasCam: true,
      status: 'active',
      addVoiceSeconds: 30,
      addCamSeconds: 30
    });
    const sessions = await listActiveVoiceSessions(guildId);
    assert.equal(sessions.length, 1);
    await recordRecoveryException({
      guildId,
      userId: 'staging-u1',
      username: 'StagingUser',
      channelId: 'vc-1',
      gapStartAt: new Date(Date.now() - 10_000),
      gapEndAt: new Date(),
      gapSeconds: 10,
      reason: 'staging_rehearsal'
    });

    // End-of-month settlement in isolated staging schema
    let sentAnnouncement = 0;
    const fakeChannel = { id: 'ch-announce', isTextBased: () => true, send: async () => { sentAnnouncement += 1; } };
    const fakeMember = { user: { id: 'staging-u1', username: 'StagingUser' }, roles: { cache: new Set() }, displayAvatarURL: () => null };
    const fakeClient = {
      guilds: {
        cache: new Map([[guildId, {
          id: guildId,
          channels: { cache: new Map([['ch-announce', fakeChannel]]) },
          members: { cache: new Map([['staging-u1', fakeMember]]), fetch: async () => fakeMember }
        }]])
      }
    };

    const settle = await finalizeAndResetMonth(fakeClient, guildId, { channelId: 'ch-announce', rollToNextMonth: true });
    assert.equal(settle.ok, true);
    assert.equal(sentAnnouncement, 1);
    const reloaded = await refreshGuildStateCache(guildId);
    assert.notEqual(reloaded.activeCycleId, state.activeCycleId);

    // Verify logical backup & restore rehearsal strictly on staging schema
    const backupFile = path.resolve(__dirname, '..', '..', 'backups', 'staging_rehearsal.json');
    const rootDir = path.resolve(__dirname, '..', '..');
    const childEnv = { ...process.env, DATABASE_URL: dbUrl, PG_SCHEMA: STAGING_SCHEMA };

    execFileSync(process.execPath, ['scripts/backupDb.js', `--schema=${STAGING_SCHEMA}`, `--out=${backupFile}`], {
      cwd: rootDir,
      env: childEnv
    });
    assert.equal(fs.existsSync(backupFile), true);

    await query(`DELETE FROM "${STAGING_SCHEMA}".competition_stats`);
    execFileSync(process.execPath, ['scripts/restoreDb.js', `--file=${backupFile}`, `--schema=${STAGING_SCHEMA}`], {
      cwd: rootDir,
      env: childEnv
    });
    const restoredComp = await query(`SELECT COUNT(*)::int AS total FROM "${STAGING_SCHEMA}".competition_stats`);
    assert.equal(restoredComp.rows[0].total, 1);

    fs.unlinkSync(backupFile);

    // Verify production public schema remained 100% untouched
    const afterPublicDaily = await query(
      `SELECT COUNT(*)::int AS rows, COALESCE(SUM(message_count), 0)::bigint AS msgs, COALESCE(SUM(voice_duration), 0)::bigint AS voice FROM public.daily_stats`
    );
    const afterPublicComp = await query(
      `SELECT COUNT(*)::int AS rows, COALESCE(SUM(message_count), 0)::bigint AS msgs, COALESCE(SUM(voice_duration), 0)::bigint AS voice FROM public.competition_stats`
    );

    assert.deepEqual(afterPublicDaily.rows[0], beforePublicDaily.rows[0]);
    assert.deepEqual(afterPublicComp.rows[0], beforePublicComp.rows[0]);
  } finally {
    await query(`DROP SCHEMA IF EXISTS "${STAGING_SCHEMA}" CASCADE`).catch(() => {});
    delete process.env.PG_SCHEMA;
    resetConfigCache();
    await closeDB();
  }
});

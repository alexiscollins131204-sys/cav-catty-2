const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const statsRepo = require('../../src/database/repositories/statsRepository');
const voiceSessionRepo = require('../../src/database/repositories/voiceSessionRepository');
const guildStateRepo = require('../../src/database/repositories/guildStateRepository');
const settlementRepo = require('../../src/database/repositories/settlementRepository');
const transactionMod = require('../../src/database/transaction');

function clearRequireCache(targets) {
  for (const mod of targets) {
    delete require.cache[require.resolve(mod)];
  }
}

test('Fault Recovery Integration Suite: disconnects, restarts, DB outage, settlement crash recovery, duplicates, and concurrency', async () => {
  // In-memory stateful stores backing mocked repositories cleanly
  const stateStore = new Map([
    ['g1', { guildId: 'g1', activeMonth: '2026-12', activeCycleId: '2026-12', lastAnnouncedMonth: null, announceChannelId: 'ch1' }]
  ]);
  const chatIds = new Set();
  const dailyRows = new Map();
  const compRows = new Map();
  const activeVoiceRows = new Map();
  const recoveryExceptions = [];
  const monthlyResults = new Map();
  const settlementJobs = new Map();
  let simulateDbDown = false;

  // Stub repository methods safely & restore after test
  const originals = {
    findGuildState: guildStateRepo.findGuildState,
    createGuildStateIfMissing: guildStateRepo.createGuildStateIfMissing,
    upsertGuildState: guildStateRepo.upsertGuildState,
    incrementChatMessage: statsRepo.incrementChatMessage,
    incrementVoiceBatch: statsRepo.incrementVoiceBatch,
    getCompetitionStatsByCycle: statsRepo.getCompetitionStatsByCycle,
    countCompetitionStatsForCycle: statsRepo.countCompetitionStatsForCycle,
    backfillDailyMonthToCycle: statsRepo.backfillDailyMonthToCycle,
    upsertActiveVoiceSession: voiceSessionRepo.upsertActiveVoiceSession,
    listActiveVoiceSessions: voiceSessionRepo.listActiveVoiceSessions,
    removeActiveVoiceSession: voiceSessionRepo.removeActiveVoiceSession,
    recordRecoveryException: voiceSessionRepo.recordRecoveryException,
    saveMonthlyResult: settlementRepo.saveMonthlyResult,
    findMonthlyResult: settlementRepo.findMonthlyResult,
    getOrCreateSettlementJob: settlementRepo.getOrCreateSettlementJob,
    updateSettlementJob: settlementRepo.updateSettlementJob,
    withTransaction: transactionMod.withTransaction
  };

  try {
    transactionMod.withTransaction = async fn => fn({});

    guildStateRepo.findGuildState = async guildId => stateStore.get(guildId) || null;
    guildStateRepo.createGuildStateIfMissing = async ({ guildId, activeMonth, activeCycleId, announceChannelId }) => {
      if (stateStore.has(guildId)) {
        return { state: stateStore.get(guildId), created: false };
      }
      const created = { guildId, activeMonth, activeCycleId, lastAnnouncedMonth: null, announceChannelId };
      stateStore.set(guildId, created);
      return { state: created, created: true };
    };
    guildStateRepo.upsertGuildState = async (guildId, fields) => {
      const existing = stateStore.get(guildId) || { guildId, activeMonth: '2026-12', activeCycleId: '2026-12', lastAnnouncedMonth: null, announceChannelId: 'ch1' };
      const updated = { ...existing, ...fields };
      stateStore.set(guildId, updated);
      return updated;
    };
    statsRepo.countCompetitionStatsForCycle = async () => 1;
    statsRepo.backfillDailyMonthToCycle = async () => 0;

    statsRepo.incrementChatMessage = async ({ guildId, userId, username, dateStr, cycleId, messageId }) => {
      if (simulateDbDown) throw new Error('ECONNREFUSED database unavailable');
      if (messageId) {
        if (chatIds.has(messageId)) return { duplicate: true };
        chatIds.add(messageId);
      }
      const dKey = `${guildId}:${userId}:${dateStr}`;
      const d = dailyRows.get(dKey) || { userId, username, messageCount: 0, voiceDuration: 0, voiceCamDuration: 0 };
      d.messageCount += 1;
      dailyRows.set(dKey, d);

      const cKey = `${guildId}:${userId}:${cycleId}`;
      const c = compRows.get(cKey) || { userId, username, messageCount: 0, voiceDuration: 0, voiceCamDuration: 0 };
      c.messageCount += 1;
      compRows.set(cKey, c);
      return { duplicate: false };
    };

    statsRepo.incrementVoiceBatch = async (entries, dateStr) => {
      if (simulateDbDown) throw new Error('DB outage');
      for (const e of entries) {
        const state = stateStore.get(e.guildId);
        const dKey = `${e.guildId}:${e.userId}:${dateStr}`;
        const d = dailyRows.get(dKey) || { userId: e.userId, username: e.username, messageCount: 0, voiceDuration: 0, voiceCamDuration: 0 };
        d.voiceDuration += e.voiceSeconds;
        d.voiceCamDuration += e.camSeconds;
        dailyRows.set(dKey, d);

        const cKey = `${e.guildId}:${e.userId}:${state.activeCycleId}`;
        const c = compRows.get(cKey) || { userId: e.userId, username: e.username, messageCount: 0, voiceDuration: 0, voiceCamDuration: 0 };
        c.voiceDuration += e.voiceSeconds;
        c.voiceCamDuration += e.camSeconds;
        compRows.set(cKey, c);
      }
    };

    statsRepo.getCompetitionStatsByCycle = async (guildId, cycleId) => {
      const list = [];
      for (const [key, val] of compRows.entries()) {
        if (key.startsWith(`${guildId}:`) && key.endsWith(`:${cycleId}`)) {
          list.push(val);
        }
      }
      return list;
    };

    voiceSessionRepo.upsertActiveVoiceSession = async payload => {
      activeVoiceRows.set(`${payload.guildId}:${payload.userId}`, {
        ...payload,
        lastCheckpointAt: new Date(Date.now() - 10_000)
      });
    };
    voiceSessionRepo.listActiveVoiceSessions = async () => Array.from(activeVoiceRows.values());
    voiceSessionRepo.removeActiveVoiceSession = async (guildId, userId) => {
      activeVoiceRows.delete(`${guildId}:${userId}`);
    };
    voiceSessionRepo.recordRecoveryException = async payload => {
      recoveryExceptions.push(payload);
      return true;
    };

    settlementRepo.saveMonthlyResult = async payload => {
      monthlyResults.set(`${payload.guildId}:${payload.cycleId}`, payload);
    };
    settlementRepo.findMonthlyResult = async (guildId, cycleId) => monthlyResults.get(`${guildId}:${cycleId}`) || null;
    settlementRepo.getOrCreateSettlementJob = async ({ guildId, cycleId, monthKey, announceChannelId }) => {
      const k = `${guildId}:${cycleId}`;
      if (!settlementJobs.has(k)) {
        settlementJobs.set(k, { guild_id: guildId, cycle_id: cycleId, month_key: monthKey, announce_channel_id: announceChannelId, status: 'pending', announcement_sent: false });
      }
      return settlementJobs.get(k);
    };
    settlementRepo.updateSettlementJob = async (guildId, cycleId, patch) => {
      const k = `${guildId}:${cycleId}`;
      const cur = settlementJobs.get(k) || {};
      if (patch.status) cur.status = patch.status;
      if (typeof patch.announcementSent === 'boolean') cur.announcement_sent = patch.announcementSent;
      settlementJobs.set(k, cur);
    };

    // Reload dependent modules cleanly after patching repo exports
    clearRequireCache([
      '../../src/competition/guildStateService',
      '../../src/competition/leaderboard',
      '../../src/competition/monthlySettlement',
      '../../src/trackers/chatTracker',
      '../../src/trackers/voiceTracker',
      '../../src/trackers/sessionRecovery'
    ]);

    const { processChatMessage } = require('../../src/trackers/chatTracker');
    const voiceTracker = require('../../src/trackers/voiceTracker');
    const { reconcileVoiceSessions } = require('../../src/trackers/sessionRecovery');
    const { finalizeAndResetMonth } = require('../../src/competition/monthlySettlement');
    const { createGatewayMonitor } = require('../../src/core/gatewayMonitor');

    // Scenario 1 + 2: Gateway disconnect pauses voice timer cleanly without billing offline gap, resume reconciles exception
    const member = { user: { id: 'u1', username: 'Alice', bot: false }, roles: { cache: new Set() } };
    const voiceState = {
      guild: { id: 'g1', afkChannelId: 'afk', members: { cache: new Map([['u1', member]]) }, voiceStates: { cache: new Map([['u1', null]]) } },
      id: 'u1',
      channelId: 'vc1',
      selfMute: false,
      serverMute: false,
      selfDeaf: false,
      serverDeaf: false,
      selfVideo: false,
      member
    };
    voiceState.guild.voiceStates.cache.set('u1', voiceState);

    await voiceTracker.handleVoiceTransition(voiceState);
    assert.equal(voiceTracker.voiceSessions.size, 1);

    const fakeClient = new EventEmitter();
    fakeClient.rest = new EventEmitter();
    fakeClient.ws = { status: 0, ping: 20 };
    fakeClient.isReady = () => true;
    fakeClient.login = async () => {};
    fakeClient.guilds = { cache: new Map([['g1', voiceState.guild]]) };

    createGatewayMonitor({
      client: fakeClient,
      getToken: () => 'tok',
      logger: { log: () => {}, warn: () => {}, error: () => {} },
      onDisconnect: () => voiceTracker.pauseVoiceSessionsOnDisconnect(),
      onResume: () => reconcileVoiceSessions(fakeClient, { reason: 'resume', logger: { log: () => {}, warn: () => {}, error: () => {} } })
    });

    await voiceTracker.pauseVoiceSessionsOnDisconnect();
    assert.equal(voiceTracker.getVoiceTrackerStatus().pausedByDisconnect, true);

    await reconcileVoiceSessions(fakeClient, { reason: 'resume', logger: { log: () => {}, warn: () => {}, error: () => {} } });
    assert.equal(voiceTracker.getVoiceTrackerStatus().pausedByDisconnect, false);
    assert.ok(recoveryExceptions.length >= 1, 'Expected uncertain offline gap >= 5s to be logged in voice_recovery_exceptions');

    // Scenario 3: Simulate restart where persisted row exists in DB for absent user -> closes cleanly & records exception
    voiceSessionRepo.upsertActiveVoiceSession({ guildId: 'g1', userId: 'u_offline', cycleId: '2026-12', channelId: 'vc1', username: 'Ghost', isEligible: true, hasCam: false, status: 'active' });
    await reconcileVoiceSessions(fakeClient, { reason: 'ready', logger: { log: () => {}, warn: () => {}, error: () => {} } });
    assert.equal(activeVoiceRows.has('g1:u_offline'), false);
    assert.ok(recoveryExceptions.some(ex => ex.userId === 'u_offline'));

    // Scenario 4 & 7: DB temporary outage & duplicate chat message prevention
    const makeMessage = id => ({
      id,
      guild: { id: 'g1', members: { cache: new Map([['u1', member]]) } },
      channelId: 'general-1',
      channel: { parentId: null },
      author: { id: 'u1', username: 'Alice', bot: false },
      member
    });

    simulateDbDown = true;
    const failedChat = await processChatMessage(makeMessage('msg-1'), { logger: { error: () => {} } });
    assert.equal(failedChat.counted, false);
    assert.equal(failedChat.reason, 'db_error');

    simulateDbDown = false;
    const okChat = await processChatMessage(makeMessage('msg-2'), { logger: { error: () => {} } });
    assert.equal(okChat.counted, true);

    // Duplicate delivery of msg-2 (RAM queue dedup + DB idempotency) -> counted once
    const dupChat = await processChatMessage(makeMessage('msg-2'), { logger: { error: () => {} } });
    assert.equal(dupChat.skipped, true);
    assert.equal(dupChat.reason, 'duplicate');
    const dbDup = await statsRepo.incrementChatMessage({
      guildId: 'g1',
      userId: 'u1',
      username: 'Alice',
      dateStr: '2026-12-11',
      cycleId: '2026-12',
      messageId: 'msg-2'
    });
    assert.equal(dbDup.duplicate, true);
    assert.equal(compRows.get('g1:u1:2026-12').messageCount, 1);

    // Scenario 6 & 9: Interrupted settlement recovery (already announced -> no duplicate send!) + concurrency guard
    let channelSends = 0;
    const channelObj = {
      id: 'ch1',
      isTextBased: () => true,
      send: async () => { channelSends += 1; }
    };
    const settleGuild = {
      id: 'g1',
      channels: { cache: new Map([['ch1', channelObj]]) },
      members: { cache: new Map([['u1', member]]), fetch: async () => member }
    };
    const settleClient = { guilds: { cache: new Map([['g1', settleGuild]]) } };

    // Simulate pre-existing partial settlement where announcement was already sent before crash
    settlementJobs.set('g1:2026-12', {
      guild_id: 'g1',
      cycle_id: '2026-12',
      month_key: '2026-12',
      announce_channel_id: 'ch1',
      status: 'announcement_sent',
      announcement_sent: true
    });

    const [res1, res2] = await Promise.all([
      finalizeAndResetMonth(settleClient, 'g1', { rollToNextMonth: true }),
      finalizeAndResetMonth(settleClient, 'g1', { rollToNextMonth: true })
    ]);

    assert.equal(channelSends, 0, 'Already-sent settlement must NOT re-send Discord announcement');
    assert.equal(res1.ok, true);
    assert.equal(res2.reason, 'already_finalizing');
    assert.equal(stateStore.get('g1').activeMonth, '2027-01');
  } finally {
    Object.assign(guildStateRepo, {
      findGuildState: originals.findGuildState,
      createGuildStateIfMissing: originals.createGuildStateIfMissing,
      upsertGuildState: originals.upsertGuildState
    });
    Object.assign(statsRepo, {
      incrementChatMessage: originals.incrementChatMessage,
      incrementVoiceBatch: originals.incrementVoiceBatch,
      getCompetitionStatsByCycle: originals.getCompetitionStatsByCycle,
      countCompetitionStatsForCycle: originals.countCompetitionStatsForCycle,
      backfillDailyMonthToCycle: originals.backfillDailyMonthToCycle
    });
    Object.assign(voiceSessionRepo, {
      upsertActiveVoiceSession: originals.upsertActiveVoiceSession,
      listActiveVoiceSessions: originals.listActiveVoiceSessions,
      removeActiveVoiceSession: originals.removeActiveVoiceSession,
      recordRecoveryException: originals.recordRecoveryException
    });
    Object.assign(settlementRepo, {
      saveMonthlyResult: originals.saveMonthlyResult,
      findMonthlyResult: originals.findMonthlyResult,
      getOrCreateSettlementJob: originals.getOrCreateSettlementJob,
      updateSettlementJob: originals.updateSettlementJob
    });
    transactionMod.withTransaction = originals.withTransaction;
  }
});

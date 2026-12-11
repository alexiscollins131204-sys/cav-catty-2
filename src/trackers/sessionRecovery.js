const {
  listActiveVoiceSessions,
  upsertActiveVoiceSession,
  removeActiveVoiceSession,
  recordRecoveryException
} = require('../database/repositories/voiceSessionRepository');
const { getOrInitGuildState } = require('../competition/guildStateService');
const {
  voiceSessions,
  getSessionKey,
  isVoiceStateEligible,
  isVoiceCamBonusEligible,
  setTrackedClient,
  setGatewayPaused
} = require('./voiceTracker');

const UNCERTAIN_GAP_THRESHOLD_MS = 5000;

/**
 * Reconcile persisted PostgreSQL active_voice_sessions against live Discord Guild Voice States.
 * Never invents missing offline durations: logs any uncertain offline period >= 5s into
 * voice_recovery_exceptions and resumes active tracking strictly from `now`.
 */
async function reconcileVoiceSessions(client, { reason = 'ready', logger = console } = {}) {
  setTrackedClient(client);
  setGatewayPaused(false);

  const now = Date.now();
  const nowDate = new Date(now);
  const liveStatesByKey = new Map();

  if (client?.guilds?.cache) {
    client.guilds.cache.forEach(guild => {
      guild.voiceStates?.cache?.forEach(voiceState => {
        if (voiceState.channelId && !voiceState.member?.user?.bot) {
          liveStatesByKey.set(getSessionKey(guild.id, voiceState.id), voiceState);
        }
      });
    });
  }

  let persistedRows = [];
  try {
    persistedRows = await listActiveVoiceSessions();
  } catch {
    persistedRows = [];
  }

  const persistedByKey = new Map();
  for (const row of persistedRows) {
    persistedByKey.set(getSessionKey(row.guildId, row.userId), row);
  }

  let resumedCount = 0;
  let startedCount = 0;
  let closedStaleCount = 0;
  let exceptionsRecorded = 0;

  // 1. Reconcile persisted rows against live Discord states
  for (const [key, persisted] of persistedByKey.entries()) {
    const live = liveStatesByKey.get(key);
    const lastCkptMs = persisted.lastCheckpointAt ? new Date(persisted.lastCheckpointAt).getTime() : now;
    const gapMs = Math.max(0, now - lastCkptMs);

    if (!live) {
      closedStaleCount += 1;
      if (gapMs >= UNCERTAIN_GAP_THRESHOLD_MS) {
        const recorded = await recordRecoveryException({
          guildId: persisted.guildId,
          userId: persisted.userId,
          username: persisted.username,
          channelId: persisted.channelId,
          gapStartAt: new Date(lastCkptMs),
          gapEndAt: nowDate,
          gapSeconds: Math.floor(gapMs / 1000),
          reason: `${reason}:member_absent_after_offline`
        }).catch(() => false);
        if (recorded) exceptionsRecorded += 1;
      }
      await removeActiveVoiceSession(persisted.guildId, persisted.userId).catch(() => {});
      voiceSessions.delete(key);
    } else if (gapMs >= UNCERTAIN_GAP_THRESHOLD_MS) {
      const recorded = await recordRecoveryException({
        guildId: persisted.guildId,
        userId: persisted.userId,
        username: persisted.username,
        channelId: live.channelId,
        gapStartAt: new Date(lastCkptMs),
        gapEndAt: nowDate,
        gapSeconds: Math.floor(gapMs / 1000),
        reason: `${reason}:unverified_offline_duration`
      }).catch(() => false);
      if (recorded) exceptionsRecorded += 1;
    }
  }

  // 2. Activate / resume all live eligible/paused sessions cleanly from `now`
  for (const [key, live] of liveStatesByKey.entries()) {
    const eligible = isVoiceStateEligible(live);
    const hasCam = isVoiceCamBonusEligible(live);
    const session = {
      guildId: live.guild.id,
      userId: live.id,
      username: live.member?.user?.username || 'Unknown',
      channelId: live.channelId,
      isEligible: eligible,
      hasCam,
      lastTick: now,
      lastRoleCheckAt: now
    };
    voiceSessions.set(key, session);

    if (persistedByKey.has(key)) {
      resumedCount += 1;
    } else {
      startedCount += 1;
    }

    try {
      const state = await getOrInitGuildState(session.guildId);
      await upsertActiveVoiceSession({
        guildId: session.guildId,
        userId: session.userId,
        cycleId: state.activeCycleId,
        channelId: session.channelId,
        username: session.username,
        isEligible: eligible,
        hasCam,
        status: eligible ? 'active' : 'paused',
        recoveryNote: persistedByKey.has(key) ? `reconciled_${reason}` : ''
      });
    } catch {
      // Non-fatal pre-migration
    }
  }

  // 3. Prune any stale in-memory session absent from Discord live state
  for (const key of voiceSessions.keys()) {
    if (!liveStatesByKey.has(key)) {
      voiceSessions.delete(key);
    }
  }

  const report = {
    reason,
    liveCount: liveStatesByKey.size,
    resumedCount,
    startedCount,
    closedStaleCount,
    exceptionsRecorded
  };
  logger.log('🎙️ [Voice Reconcile]', report);
  return report;
}

module.exports = {
  reconcileVoiceSessions
};

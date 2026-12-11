const { getConfig } = require('../config/env');
const { recordVoiceBatch, getOrInitGuildState } = require('../competition/guildStateService');
const { hasExcludedRole, resolveGuildMember } = require('../core/rolePermissions');
const {
  upsertActiveVoiceSession,
  removeActiveVoiceSession
} = require('../database/repositories/voiceSessionRepository');

function getIgnoredVoiceChannels() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).IGNORED_VOICE_CHANNEL_IDS;
  } catch {
    return new Set();
  }
}

function getVoiceSyncIntervalMs() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).VOICE_SYNC_INTERVAL_MS;
  } catch {
    return 30_000;
  }
}

const voiceSessions = new Map();
const VOICE_ROLE_REFRESH_MS = 180 * 1000;

let syncTimer = null;
let trackedClient = null;
let gatewayPaused = false;
let acceptingEvents = true;
let lastSyncAt = null;
let restRefreshGuard = () => false;

function setRestRefreshGuard(fn) {
  restRefreshGuard = typeof fn === 'function' ? fn : () => false;
}

function stopAcceptingVoiceEvents() {
  acceptingEvents = false;
}

function resumeAcceptingVoiceEvents() {
  acceptingEvents = true;
}

function getSessionKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

/**
 * Voice eligibility:
 * - In voice channel (not AFK, not ignored), human, without No Racing role
 * - Speaker ON (!deaf)
 * - Either mic ON (!mute) OR cam ON with mic muted (selfVideo && mute)
 */
function isVoiceStateEligible(voiceState) {
  if (!voiceState || !voiceState.channelId) return false;
  if (voiceState.member?.user?.bot) return false;
  if (hasExcludedRole(voiceState.member)) return false;
  if (voiceState.guild?.afkChannelId && voiceState.channelId === voiceState.guild.afkChannelId) {
    return false;
  }
  if (getIgnoredVoiceChannels().has(voiceState.channelId)) return false;
  const isDeaf = Boolean(voiceState.deaf ?? (voiceState.selfDeaf || voiceState.serverDeaf));
  const isMute = Boolean(voiceState.mute ?? (voiceState.selfMute || voiceState.serverMute));
  if (isDeaf) return false;
  if (isMute && !voiceState.selfVideo) return false;
  return true;
}

/**
 * x2 cam bonus requires camera ON + mic ON + speaker ON.
 */
function isVoiceCamBonusEligible(voiceState) {
  if (!isVoiceStateEligible(voiceState)) return false;
  const isDeaf = Boolean(voiceState.deaf ?? (voiceState.selfDeaf || voiceState.serverDeaf));
  const isMute = Boolean(voiceState.mute ?? (voiceState.selfMute || voiceState.serverMute));
  return Boolean(voiceState.selfVideo) && !isMute && !isDeaf;
}

function consumeSessionElapsed(session, now = Date.now()) {
  if (!session) return { voiceSeconds: 0, camSeconds: 0 };

  if (!session.isEligible) {
    session.lastTick = now;
    return { voiceSeconds: 0, camSeconds: 0 };
  }

  const elapsedSeconds = Math.floor((now - session.lastTick) / 1000);
  if (elapsedSeconds <= 0) {
    return { voiceSeconds: 0, camSeconds: 0 };
  }

  session.lastTick += elapsedSeconds * 1000;

  return {
    voiceSeconds: elapsedSeconds,
    camSeconds: session.hasCam ? elapsedSeconds : 0
  };
}

async function persistCheckpointSafe(session, delta = { voiceSeconds: 0, camSeconds: 0 }, status = 'active') {
  try {
    const state = await getOrInitGuildState(session.guildId);
    await upsertActiveVoiceSession({
      guildId: session.guildId,
      userId: session.userId,
      cycleId: state.activeCycleId,
      channelId: session.channelId,
      username: session.username,
      isEligible: session.isEligible,
      hasCam: session.hasCam,
      status,
      addVoiceSeconds: delta.voiceSeconds,
      addCamSeconds: delta.camSeconds
    });
  } catch {
    // Non-fatal if active_voice_sessions table is not yet migrated or DB temporarily degraded
  }
}

async function removeCheckpointSafe(guildId, userId) {
  try {
    await removeActiveVoiceSession(guildId, userId);
  } catch {
    // Non-fatal
  }
}

async function handleVoiceTransition(newState) {
  if (!acceptingEvents) return;
  if (!newState || newState.member?.user?.bot) return;

  const guildId = newState.guild.id;
  const userId = newState.id;
  const username = newState.member?.user?.username || 'Unknown';
  const key = getSessionKey(guildId, userId);
  const now = Date.now();

  const existing = voiceSessions.get(key);
  let delta = { voiceSeconds: 0, camSeconds: 0 };

  if (existing) {
    delta = consumeSessionElapsed(existing, now);
  }

  // Left voice channel completely
  if (!newState.channelId) {
    voiceSessions.delete(key);
    if (delta.voiceSeconds > 0 || delta.camSeconds > 0) {
      try {
        await recordVoiceBatch([{
          guildId,
          userId,
          username,
          voiceSeconds: delta.voiceSeconds,
          camSeconds: delta.camSeconds
        }]);
      } catch (err) {
        console.error('[VOICE] Error flushing exit delta:', err.message);
      }
    }
    await removeCheckpointSafe(guildId, userId);
    return;
  }

  const eligible = isVoiceStateEligible(newState);
  const hasCam = isVoiceCamBonusEligible(newState);

  if (delta.voiceSeconds > 0 || delta.camSeconds > 0) {
    try {
      await recordVoiceBatch([{
        guildId,
        userId,
        username,
        voiceSeconds: delta.voiceSeconds,
        camSeconds: delta.camSeconds
      }]);
    } catch (err) {
      console.error('[VOICE] Error flushing transition delta:', err.message);
    }
  }

  const nextSession = {
    guildId,
    userId,
    username,
    channelId: newState.channelId,
    isEligible: eligible,
    hasCam,
    lastTick: now,
    lastRoleCheckAt: now
  };
  voiceSessions.set(key, nextSession);
  await persistCheckpointSafe(nextSession, delta, eligible ? 'active' : 'paused');
}

async function flushActiveVoiceSessions(targetGuildId = null) {
  if (voiceSessions.size === 0) return;

  const now = Date.now();
  const batch = [];
  const checkpointUpdates = [];

  for (const session of voiceSessions.values()) {
    if (targetGuildId && session.guildId !== targetGuildId) continue;

    if (trackedClient) {
      const guild = trackedClient.guilds?.cache?.get(session.guildId);
      if (guild) {
        const shouldRefreshFromRest =
          !restRefreshGuard() &&
          (!session.lastRoleCheckAt || (now - session.lastRoleCheckAt >= VOICE_ROLE_REFRESH_MS));
        const member = shouldRefreshFromRest
          ? await resolveGuildMember(guild, session.userId, { force: true })
          : (guild.members?.cache?.get(session.userId) || guild.voiceStates?.cache?.get(session.userId)?.member || null);
        if (shouldRefreshFromRest) {
          session.lastRoleCheckAt = now;
        }

        const excludedNow = hasExcludedRole(member);
        if (excludedNow && session.isEligible) {
          session.isEligible = false;
          session.lastTick = now;
          checkpointUpdates.push({ session, delta: { voiceSeconds: 0, camSeconds: 0 }, status: 'paused' });
          continue;
        }
        if (!excludedNow && !session.isEligible) {
          const liveVoiceState = guild.voiceStates?.cache?.get(session.userId);
          if (liveVoiceState) {
            const refreshedState = { ...liveVoiceState, member: member || liveVoiceState.member };
            if (isVoiceStateEligible(refreshedState)) {
              session.isEligible = true;
              session.hasCam = isVoiceCamBonusEligible(refreshedState);
              session.lastTick = now;
              checkpointUpdates.push({ session, delta: { voiceSeconds: 0, camSeconds: 0 }, status: 'active' });
              continue;
            }
          }
        }
      }
    }

    const delta = consumeSessionElapsed(session, now);
    if (delta.voiceSeconds > 0 || delta.camSeconds > 0) {
      batch.push({
        guildId: session.guildId,
        userId: session.userId,
        username: session.username,
        voiceSeconds: delta.voiceSeconds,
        camSeconds: delta.camSeconds
      });
      checkpointUpdates.push({ session, delta, status: session.isEligible ? 'active' : 'paused' });
    }
  }

  if (batch.length > 0) {
    try {
      await recordVoiceBatch(batch);
      lastSyncAt = new Date().toISOString();
      await Promise.allSettled(
        checkpointUpdates.map(u => persistCheckpointSafe(u.session, u.delta, u.status))
      );
    } catch (err) {
      console.error('[VOICE] Periodic flush error:', err.message);
    }
  }
}

async function pauseVoiceSessionsOnDisconnect() {
  gatewayPaused = true;
  await flushActiveVoiceSessions();
  const now = Date.now();
  for (const session of voiceSessions.values()) {
    session.isEligible = false;
    session.lastTick = now;
    await persistCheckpointSafe(session, { voiceSeconds: 0, camSeconds: 0 }, 'disconnected_paused');
  }
}

function resetActiveVoiceTimers(targetGuildId) {
  const now = Date.now();
  for (const session of voiceSessions.values()) {
    if (!targetGuildId || session.guildId === targetGuildId) {
      session.lastTick = now;
    }
  }
}

function getLiveUnsavedVoiceMap(guildId) {
  const now = Date.now();
  const result = new Map();

  for (const session of voiceSessions.values()) {
    if (session.guildId !== guildId || !session.isEligible) continue;
    const elapsedSeconds = Math.floor((now - session.lastTick) / 1000);
    if (elapsedSeconds <= 0) continue;
    result.set(session.userId, {
      username: session.username,
      voiceSeconds: elapsedSeconds,
      camSeconds: session.hasCam ? elapsedSeconds : 0
    });
  }

  return result;
}

function startVoiceSyncLoop() {
  if (syncTimer) clearInterval(syncTimer);
  const intervalMs = getVoiceSyncIntervalMs();
  syncTimer = setInterval(() => {
    if (gatewayPaused || !acceptingEvents) return;
    flushActiveVoiceSessions().catch(err => {
      console.error('[VOICE SYNC LOOP]:', err.message);
    });
  }, intervalMs);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();
  console.log(`🔄 [Voice] Đã bật đồng bộ Real-time mỗi ${intervalMs / 1000}s.`);
}

function stopVoiceSyncLoop() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

function setTrackedClient(client) {
  trackedClient = client;
}

function setGatewayPaused(paused) {
  gatewayPaused = Boolean(paused);
}

function getVoiceTrackerStatus() {
  return {
    activeSessions: voiceSessions.size,
    pausedByDisconnect: gatewayPaused,
    acceptingEvents,
    lastSyncAt
  };
}

module.exports = {
  voiceSessions,
  getSessionKey,
  isVoiceStateEligible,
  isVoiceCamBonusEligible,
  consumeSessionElapsed,
  handleVoiceTransition,
  flushActiveVoiceSessions,
  pauseVoiceSessionsOnDisconnect,
  resetActiveVoiceTimers,
  getLiveUnsavedVoiceMap,
  startVoiceSyncLoop,
  stopVoiceSyncLoop,
  setRestRefreshGuard,
  stopAcceptingVoiceEvents,
  resumeAcceptingVoiceEvents,
  setTrackedClient,
  setGatewayPaused,
  getVoiceTrackerStatus
};

const {
  findGuildState,
  createGuildStateIfMissing,
  upsertGuildState
} = require('../database/repositories/guildStateRepository');
const {
  countCompetitionStatsForCycle,
  backfillDailyMonthToCycle,
  incrementChatMessage,
  incrementVoiceBatch
} = require('../database/repositories/statsRepository');
const { getCurrentMonthKeyVN, getTodayVN } = require('./dateHelper');
const { getConfig } = require('../config/env');

const guildStateCache = new Map();

function getDefaultAnnounceChannelId() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).ANNOUNCE_CHANNEL_ID || '';
  } catch {
    return process.env.ANNOUNCE_CHANNEL_ID || '';
  }
}

async function getOrInitGuildState(guildId) {
  if (guildStateCache.has(guildId)) {
    return guildStateCache.get(guildId);
  }

  let state = await findGuildState(guildId);
  if (!state) {
    const monthKey = getCurrentMonthKeyVN();
    const res = await createGuildStateIfMissing({
      guildId,
      activeMonth: monthKey,
      activeCycleId: monthKey,
      announceChannelId: getDefaultAnnounceChannelId()
    });
    state = res.state;

    if (res.created) {
      const existingCount = await countCompetitionStatsForCycle(guildId, state.activeCycleId);
      if (existingCount === 0) {
        const imported = await backfillDailyMonthToCycle(guildId, monthKey, state.activeCycleId);
        if (imported > 0) {
          console.log(`📦 [Migration] Synced ${imported} users from daily_stats month ${monthKey} for guild ${guildId}.`);
        }
      }
    }
  }

  guildStateCache.set(guildId, state);
  return state;
}

async function refreshGuildStateCache(guildId) {
  guildStateCache.delete(guildId);
  return getOrInitGuildState(guildId);
}

async function recordValidChatMessage({ guildId, userId, username, messageId = null }) {
  const today = getTodayVN();
  const state = await getOrInitGuildState(guildId);

  return incrementChatMessage({
    guildId,
    userId,
    username,
    dateStr: today,
    cycleId: state.activeCycleId,
    messageId
  });
}

async function recordVoiceBatch(entries) {
  if (!entries || entries.length === 0) return;

  const today = getTodayVN();
  const enriched = [];

  for (const item of entries) {
    if (item.voiceSeconds <= 0 && item.camSeconds <= 0) continue;
    const state = await getOrInitGuildState(item.guildId);
    enriched.push({
      ...item,
      cycleId: state.activeCycleId
    });
  }

  if (enriched.length > 0) {
    await incrementVoiceBatch(enriched, today);
  }
}

async function updateGuildState(guildId, updateFields, clientOverride = null) {
  await getOrInitGuildState(guildId);
  const updated = await upsertGuildState(guildId, updateFields, clientOverride);
  guildStateCache.set(guildId, updated);
  return updated;
}

function clearGuildStateCache() {
  guildStateCache.clear();
}

module.exports = {
  getOrInitGuildState,
  refreshGuildStateCache,
  recordValidChatMessage,
  recordVoiceBatch,
  updateGuildState,
  clearGuildStateCache
};

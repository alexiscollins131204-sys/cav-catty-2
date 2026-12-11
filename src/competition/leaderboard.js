const { FINAL_RACE_POINTS } = require('../config/constants');
const { getCompetitionStatsByCycle } = require('../database/repositories/statsRepository');
const { getOrInitGuildState } = require('./guildStateService');
const { calculateCompetitionStandings } = require('./scoring');
const { filterExcludedRoleEntries, takeTopNonExcluded } = require('../core/rolePermissions');
const { getLiveUnsavedVoiceMap } = require('../trackers/voiceTracker');

async function loadMergedCycleEntries(guildId, includeLiveVoice = true) {
  const state = await getOrInitGuildState(guildId);
  const rows = await getCompetitionStatsByCycle(guildId, state.activeCycleId);

  const mergedMap = new Map();
  for (const row of rows) {
    mergedMap.set(row.userId, { ...row });
  }

  if (includeLiveVoice) {
    const liveMap = getLiveUnsavedVoiceMap(guildId);
    for (const [userId, live] of liveMap.entries()) {
      const existing = mergedMap.get(userId);
      if (existing) {
        existing.voiceDuration += live.voiceSeconds;
        existing.voiceCamDuration += live.camSeconds;
      } else {
        mergedMap.set(userId, {
          userId,
          username: live.username,
          messageCount: 0,
          voiceDuration: live.voiceSeconds,
          voiceCamDuration: live.camSeconds
        });
      }
    }
  }

  return { state, rawEntries: Array.from(mergedMap.values()) };
}

async function getTopLeaderboardEntries(
  guildId,
  boardType,
  { limit = 10, includeLiveVoice = true, client = null, forceRoleRefresh = true } = {}
) {
  const { state, rawEntries } = await loadMergedCycleEntries(guildId, includeLiveVoice);
  const rawStandings = calculateCompetitionStandings(rawEntries);
  const sorted = boardType === 'voice' ? rawStandings.voiceBoard : rawStandings.chatBoard;
  const guild = client?.guilds?.cache?.get(guildId) || null;
  const entries = guild
    ? await takeTopNonExcluded(guild, sorted, limit, { forceRefresh: forceRoleRefresh })
    : sorted.slice(0, limit);

  return { state, entries };
}

async function getFinalCompetitionStandings(
  guildId,
  { includeLiveVoice = true, client = null, forceRoleRefresh = true } = {}
) {
  const { state, rawEntries } = await loadMergedCycleEntries(guildId, includeLiveVoice);
  const rawStandings = calculateCompetitionStandings(rawEntries);
  const guild = client?.guilds?.cache?.get(guildId) || null;

  if (!guild) {
    return { state, standings: rawStandings };
  }

  const slots = FINAL_RACE_POINTS.length;
  const [eligibleChat, eligibleVoice] = await Promise.all([
    takeTopNonExcluded(guild, rawStandings.chatBoard, slots, { forceRefresh: forceRoleRefresh }),
    takeTopNonExcluded(guild, rawStandings.voiceBoard, slots, { forceRefresh: forceRoleRefresh })
  ]);

  const finalistMap = new Map();
  for (const entry of eligibleChat) finalistMap.set(entry.userId, entry);
  for (const entry of eligibleVoice) finalistMap.set(entry.userId, entry);

  const standings = calculateCompetitionStandings(Array.from(finalistMap.values()));
  return { state, standings };
}

async function getCompetitionStandings(
  guildId,
  { includeLiveVoice = true, client = null, forceRoleRefresh = false } = {}
) {
  const { state, rawEntries } = await loadMergedCycleEntries(guildId, includeLiveVoice);

  let entries = rawEntries;
  const guild = client?.guilds?.cache?.get(guildId) || null;
  if (guild) {
    entries = await filterExcludedRoleEntries(guild, entries, {
      forceRefresh: forceRoleRefresh
    });
  }

  const standings = calculateCompetitionStandings(entries);
  return { state, standings };
}

module.exports = {
  loadMergedCycleEntries,
  getTopLeaderboardEntries,
  getFinalCompetitionStandings,
  getCompetitionStandings
};

const { AttachmentBuilder } = require('discord.js');
const { getConfig } = require('../config/env');
const { withTransaction } = require('../database/transaction');
const {
  saveMonthlyResult,
  findMonthlyResult,
  getOrCreateSettlementJob,
  updateSettlementJob
} = require('../database/repositories/settlementRepository');
const { upsertGuildState } = require('../database/repositories/guildStateRepository');
const {
  getNowParts,
  getCurrentMonthKeyVN,
  getNextMonthKey,
  getNextMonthNumber,
  getMonthNumberFromKey
} = require('./dateHelper');
const { getFinalCompetitionStandings } = require('./leaderboard');
const { buildMonthlyAnnouncement } = require('./prizeManager');
const { getOrInitGuildState, refreshGuildStateCache } = require('./guildStateService');
const { renderCompetitionFinalCard } = require('../rendering/competitionCard');
const {
  flushActiveVoiceSessions,
  resetActiveVoiceTimers
} = require('../trackers/voiceTracker');

const finalizingGuilds = new Set();

function getDefaultScheduleSettings() {
  try {
    const cfg = getConfig({ requireDiscord: false, requireDb: false });
    return {
      announceChannelId: cfg.ANNOUNCE_CHANNEL_ID,
      announceHour: cfg.ANNOUNCE_HOUR,
      announceMinute: cfg.ANNOUNCE_MINUTE
    };
  } catch {
    return {
      announceChannelId: process.env.ANNOUNCE_CHANNEL_ID || '',
      announceHour: 23,
      announceMinute: 59
    };
  }
}

async function buildPreviewAnnouncement(guildId, client = null) {
  const { state, standings } = await getFinalCompetitionStandings(guildId, {
    includeLiveVoice: true,
    client,
    forceRoleRefresh: true
  });
  const monthNumber = getMonthNumberFromKey(state.activeMonth);
  const nextMonthNumber = getNextMonthNumber(monthNumber);

  const announcementText = buildMonthlyAnnouncement({
    monthNumber,
    nextMonthNumber,
    topFinal: standings.topFinal
  });

  return { state, standings, announcementText };
}

async function resolveAnnouncementChannel(client, guildId, overrideChannelId = null) {
  const state = await getOrInitGuildState(guildId);
  const targetChannelId = overrideChannelId || state.announceChannelId || getDefaultScheduleSettings().announceChannelId;
  if (!targetChannelId) return null;

  const guild = client.guilds?.cache?.get(guildId);
  if (!guild) return null;

  let channel = guild.channels?.cache?.get(targetChannelId);
  if (!channel && typeof guild.channels?.fetch === 'function') {
    try {
      channel = await guild.channels.fetch(targetChannelId);
    } catch {
      return null;
    }
  }

  if (!channel || !channel.isTextBased?.()) return null;
  return channel;
}

/**
 * Idempotent & transactional monthly settlement:
 * - Single-flight per guild (`finalizingGuilds`)
 * - Checks `lastAnnouncedMonth`, `monthly_results`, and `settlement_jobs` so prizes/announcements
 *   are NEVER sent twice even if a previous settlement crashed midway after Discord send.
 * - Wraps DB result archival + guild_state cycle rollover + settlement job completion inside a DB transaction.
 */
async function finalizeAndResetMonth(client, guildId, options = {}) {
  const { channelId = null, rollToNextMonth = true } = options;

  if (finalizingGuilds.has(guildId)) {
    return { ok: false, reason: 'already_finalizing' };
  }

  finalizingGuilds.add(guildId);
  try {
    await flushActiveVoiceSessions(guildId);

    const state = await getOrInitGuildState(guildId);
    if (rollToNextMonth && state.lastAnnouncedMonth === state.activeMonth) {
      return { ok: false, reason: 'already_announced' };
    }

    const existingResult = await findMonthlyResult(guildId, state.activeCycleId).catch(() => null);
    const job = await getOrCreateSettlementJob({
      guildId,
      cycleId: state.activeCycleId,
      monthKey: state.activeMonth,
      announceChannelId: channelId || state.announceChannelId || ''
    }).catch(() => null);

    if (job?.status === 'completed') {
      return { ok: false, reason: 'already_announced' };
    }

    const channel = await resolveAnnouncementChannel(client, guildId, channelId);
    if (!channel) {
      return { ok: false, reason: 'missing_channel' };
    }

    const { standings } = await getFinalCompetitionStandings(guildId, {
      includeLiveVoice: false,
      client,
      forceRoleRefresh: true
    });
    const monthNumber = getMonthNumberFromKey(state.activeMonth);
    const nextMonthNumber = getNextMonthNumber(monthNumber);

    const announcementText = buildMonthlyAnnouncement({
      monthNumber,
      nextMonthNumber,
      topFinal: standings.topFinal
    });

    const alreadySent = Boolean(job?.announcement_sent || existingResult);
    if (!alreadySent) {
      const files = [];
      if (standings.topFinal.length > 0) {
        try {
          const finalCardBuffer = await renderCompetitionFinalCard({
            monthNumber,
            topFinal: standings.topFinal
          });
          files.push(new AttachmentBuilder(finalCardBuffer, { name: `ket-qua-thang-${monthNumber}.png` }));
        } catch (renderErr) {
          console.warn('[SETTLEMENT] Non-fatal card render failure (continuing text announcement):', renderErr.message);
        }
      }

      const payload = {
        content: announcementText,
        allowedMentions: { parse: ['everyone', 'users'] }
      };
      if (files.length > 0) {
        payload.files = files;
      }

      await channel.send(payload);
      await updateSettlementJob(guildId, state.activeCycleId, {
        status: 'announcement_sent',
        announcementSent: true,
        announceChannelId: channel.id
      }).catch(() => {});
    }

    const currentCalendarMonth = getCurrentMonthKeyVN();
    let nextActiveMonth = state.activeMonth;
    let nextCycleId = state.activeCycleId;

    if (rollToNextMonth) {
      const rolledMonth = getNextMonthKey(state.activeMonth);
      nextActiveMonth = rolledMonth < currentCalendarMonth ? currentCalendarMonth : rolledMonth;
      nextCycleId = nextActiveMonth;
    } else {
      nextActiveMonth = currentCalendarMonth;
      nextCycleId = `${currentCalendarMonth}#${Date.now()}`;
    }

    // Atomically archive result + advance active cycle + mark settlement completed
    await withTransaction(async txClient => {
      await saveMonthlyResult({
        guildId,
        cycleId: state.activeCycleId,
        monthKey: state.activeMonth,
        topVoice: standings.topVoice,
        topChat: standings.topChat,
        topFinal: standings.topFinal,
        announcementText
      }, txClient);

      await upsertGuildState(
        guildId,
        {
          activeMonth: nextActiveMonth,
          activeCycleId: nextCycleId,
          lastAnnouncedMonth: rollToNextMonth ? state.activeMonth : state.lastAnnouncedMonth
        },
        txClient
      );

      await updateSettlementJob(
        guildId,
        state.activeCycleId,
        {
          status: 'completed',
          announcementSent: true,
          resultArchived: true,
          stateAdvanced: true,
          completed: true,
          errorMessage: null
        },
        txClient
      ).catch(() => {});
    });

    const refreshed = await refreshGuildStateCache(guildId);
    resetActiveVoiceTimers(guildId);

    console.log(
      `🎉 [SETTLEMENT] Finalized month ${monthNumber} for guild ${guildId}; rolled to cycle ${refreshed.activeCycleId}.`
    );

    return {
      ok: true,
      monthNumber,
      nextMonthNumber,
      channelId: channel.id,
      topFinal: standings.topFinal,
      newCycleId: refreshed.activeCycleId
    };
  } finally {
    finalizingGuilds.delete(guildId);
  }
}

async function resetCompetitionCycle(client, guildId, options = {}) {
  const { rollToNextMonth = false } = options;

  if (finalizingGuilds.has(guildId)) {
    return { ok: false, reason: 'already_finalizing' };
  }

  finalizingGuilds.add(guildId);
  try {
    await flushActiveVoiceSessions(guildId);

    const state = await getOrInitGuildState(guildId);
    const currentCalendarMonth = getCurrentMonthKeyVN();
    const nextActiveMonth = rollToNextMonth
      ? (getNextMonthKey(state.activeMonth) < currentCalendarMonth ? currentCalendarMonth : getNextMonthKey(state.activeMonth))
      : currentCalendarMonth;
    const nextCycleId = `${nextActiveMonth}#${Date.now()}`;

    await withTransaction(async txClient => {
      await upsertGuildState(
        guildId,
        {
          activeMonth: nextActiveMonth,
          activeCycleId: nextCycleId
        },
        txClient
      );
    });

    const updatedState = await refreshGuildStateCache(guildId);
    resetActiveVoiceTimers(guildId);

    console.log(`🔄 [SETTLEMENT] Manual cycle reset guild ${guildId} -> ${updatedState.activeCycleId}.`);

    return {
      ok: true,
      previousCycleId: state.activeCycleId,
      newCycleId: updatedState.activeCycleId,
      activeMonth: updatedState.activeMonth,
      monthNumber: getMonthNumberFromKey(updatedState.activeMonth)
    };
  } finally {
    finalizingGuilds.delete(guildId);
  }
}

function shouldTriggerMonthlyFinalize(
  state,
  nowParts,
  announceHour = getDefaultScheduleSettings().announceHour,
  announceMinute = getDefaultScheduleSettings().announceMinute
) {
  if (!state || !state.activeMonth) return false;
  if (state.lastAnnouncedMonth === state.activeMonth) return false;

  if (nowParts.monthKey > state.activeMonth) {
    return true;
  }

  if (
    nowParts.monthKey === state.activeMonth &&
    nowParts.day === nowParts.lastDayOfMonth &&
    (nowParts.hour > announceHour || (nowParts.hour === announceHour && nowParts.minute >= announceMinute))
  ) {
    return true;
  }

  return false;
}

async function checkAndFinalizeAllGuilds(client) {
  const nowParts = getNowParts();

  for (const guild of client.guilds.cache.values()) {
    try {
      const state = await getOrInitGuildState(guild.id);
      if (shouldTriggerMonthlyFinalize(state, nowParts)) {
        const res = await finalizeAndResetMonth(client, guild.id, { rollToNextMonth: true });
        if (!res.ok && res.reason === 'missing_channel') {
          console.warn(
            `⚠️ [SETTLEMENT] Month ${state.activeMonth} ended in "${guild.name}" (${guild.id}) without ANNOUNCE_CHANNEL_ID.`
          );
        }
      }
    } catch (err) {
      console.error(`[SETTLEMENT CHECK ERROR] Guild ${guild.id}:`, err);
    }
  }
}

module.exports = {
  buildPreviewAnnouncement,
  resolveAnnouncementChannel,
  finalizeAndResetMonth,
  resetCompetitionCycle,
  shouldTriggerMonthlyFinalize,
  checkAndFinalizeAllGuilds
};

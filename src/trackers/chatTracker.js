const { getConfig } = require('../config/env');
const { getTodayVN } = require('../competition/dateHelper');
const { getOrInitGuildState } = require('../competition/guildStateService');
const { incrementChatMessage } = require('../database/repositories/statsRepository');
const { hasExcludedRole, resolveGuildMember } = require('../core/rolePermissions');
const { defaultChatAntiSpam } = require('./antiSpam');
const { defaultEventQueue } = require('./eventQueue');

function getIgnoredChannels() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).IGNORED_TEXT_CHANNEL_IDS;
  } catch {
    return new Set(['1307136276658520114', '1307136198929809509']);
  }
}

let lastChatProcessedAt = null;
let lastChatError = null;
let totalMessagesScored = 0;

function isMessageChannelIgnored(message, ignoredIds = getIgnoredChannels()) {
  if (!message) return true;
  if (ignoredIds.has(message.channelId)) return true;
  if (message.channel?.parentId && ignoredIds.has(message.channel.parentId)) return true;
  return false;
}

async function processChatMessage(message, {
  antiSpam = defaultChatAntiSpam,
  eventQueue = defaultEventQueue,
  ignoredChannelIds = getIgnoredChannels(),
  logger = console
} = {}) {
  if (!message || !message.guild) return { counted: false, reason: 'no_guild' };
  if (message.author?.bot || message.webhookId || message.system) {
    return { counted: false, reason: 'non_human' };
  }
  if (isMessageChannelIgnored(message, ignoredChannelIds)) {
    return { counted: false, reason: 'ignored_channel' };
  }

  const laneKey = `${message.guild.id}:${message.author.id}`;
  const dedupeKey = message.id ? `msg:${message.id}` : null;

  return eventQueue.enqueue(
    laneKey,
    async () => {
      const member = message.member || await resolveGuildMember(message.guild, message.author.id);
      if (hasExcludedRole(member)) {
        return { counted: false, reason: 'excluded_role' };
      }

      const check = antiSpam.checkAndRecord(message.guild.id, message.author.id);
      if (!check.allowed) {
        return { counted: false, reason: 'rate_limit' };
      }

      try {
        const state = await getOrInitGuildState(message.guild.id);
        const res = await incrementChatMessage({
          guildId: message.guild.id,
          userId: message.author.id,
          username: message.author.username,
          dateStr: getTodayVN(),
          cycleId: state.activeCycleId,
          messageId: message.id || null
        });

        if (res?.duplicate) {
          return { counted: false, reason: 'db_duplicate' };
        }

        totalMessagesScored += 1;
        lastChatProcessedAt = new Date().toISOString();
        lastChatError = null;
        return { counted: true };
      } catch (err) {
        lastChatError = err.message;
        logger.error(`[CHAT TRACKER] DB error (guild=${message.guild.id}, user=${message.author.id}):`, err.message);
        return { counted: false, reason: 'db_error', error: err.message };
      }
    },
    { dedupeKey }
  );
}

function getChatTrackerStatus() {
  return {
    active: true,
    totalMessagesScored,
    lastChatProcessedAt,
    lastChatError
  };
}

module.exports = {
  isMessageChannelIgnored,
  processChatMessage,
  getChatTrackerStatus
};

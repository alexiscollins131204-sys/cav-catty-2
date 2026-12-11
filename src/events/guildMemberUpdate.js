const { Events } = require('discord.js');
const { invalidateMemberCache } = require('../core/rolePermissions');
const { defaultEventQueue } = require('../trackers/eventQueue');
const { handleVoiceTransition } = require('../trackers/voiceTracker');

module.exports = {
  name: Events.GuildMemberUpdate,
  once: false,
  async execute(oldMember, newMember, client, context = {}) {
    const logger = context.logger || console;
    const guildId = newMember?.guild?.id || oldMember?.guild?.id;
    const userId = newMember?.id || oldMember?.id;
    if (!guildId || !userId) return;

    invalidateMemberCache(guildId, userId);

    const liveVoiceState = newMember?.voice?.channelId ? newMember.voice : null;
    if (liveVoiceState) {
      const laneKey = `voice:${guildId}:${userId}`;
      await defaultEventQueue.enqueue(
        laneKey,
        async () => handleVoiceTransition(liveVoiceState),
        {}
      ).catch(err => {
        logger.error('[MEMBER UPDATE] Voice role sync error:', err.message);
      });
    }
  }
};

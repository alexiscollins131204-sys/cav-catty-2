const { Events } = require('discord.js');
const { defaultEventQueue } = require('../trackers/eventQueue');
const { handleVoiceTransition } = require('../trackers/voiceTracker');

module.exports = {
  name: Events.VoiceStateUpdate,
  once: false,
  async execute(oldState, newState, client, context = {}) {
    const logger = context.logger || console;
    const state = newState || oldState;
    if (!state?.guild?.id || !state?.id) return;
    if (state.member?.user?.bot) return;

    const laneKey = `voice:${state.guild.id}:${state.id}`;
    await defaultEventQueue.enqueue(
      laneKey,
      async () => handleVoiceTransition(newState),
      {}
    ).catch(err => {
      logger.error('[VOICE EVENT] Transition handling error:', err.message);
    });
  }
};

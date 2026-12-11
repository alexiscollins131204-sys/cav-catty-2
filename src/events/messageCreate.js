const { Events } = require('discord.js');
const { processChatMessage } = require('../trackers/chatTracker');

module.exports = {
  name: Events.MessageCreate,
  once: false,
  async execute(message, client, context = {}) {
    const logger = context.logger || console;
    await processChatMessage(message, { logger });
  }
};

const { Events } = require('discord.js');
const { createInteractionDispatcher } = require('../core/commandHandler');

const defaultDispatcher = createInteractionDispatcher();

module.exports = {
  name: Events.InteractionCreate,
  once: false,
  async execute(interaction, client, context = {}) {
    const dispatcher = context.interactionDispatcher || defaultDispatcher;
    await dispatcher(interaction);
  }
};

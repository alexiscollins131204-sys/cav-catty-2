const { Client, GatewayIntentBits, Collection } = require('discord.js');

/**
 * Create the single discord.js Client configured with the required intents.
 */
function createDiscordClient() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.MessageContent
    ]
  });

  client.commands = new Collection();
  return client;
}

module.exports = {
  createDiscordClient
};

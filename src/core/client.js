const { Client, GatewayIntentBits, Collection } = require('discord.js');

/**
 * Create the single discord.js Client configured with the required intents
 * and conservative REST safety margins to prevent burst rate limits / IP invalid-request thresholds.
 */
function createDiscordClient() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.MessageContent
    ],
    rest: {
      offset: 150,
      globalRequestsPerSecond: 40,
      invalidRequestWarningInterval: 50,
      retries: 2,
      rejectOnRateLimit: data =>
        Boolean(data?.route?.startsWith('/interactions/')) &&
        Number(data.retryAfter || data.timeToReset || 0) > 3000
    }
  });

  client.commands = new Collection();
  return client;
}

module.exports = {
  createDiscordClient
};

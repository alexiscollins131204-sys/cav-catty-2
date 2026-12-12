const { Client, GatewayIntentBits, Collection } = require('discord.js');
const { installGatewayBotRouteGuard } = require('./gatewayRouteGuard');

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
      // Throw immediately on these routes. Otherwise @discordjs/rest sleeps for
      // the full Retry-After (hours on /gateway/bot) and then requests again
      // with no retry cap, which keeps the 429 alive across deploys.
      rejectOnRateLimit: data => {
        const route = String(data?.route || '');
        if (route.includes('gateway/bot')) return true;
        return (
          route.startsWith('/interactions/') &&
          Number(data?.retryAfter || data?.timeToReset || 0) > 3000
        );
      }
    }
  });

  client.commands = new Collection();
  installGatewayBotRouteGuard(client);
  return client;
}

module.exports = {
  createDiscordClient
};

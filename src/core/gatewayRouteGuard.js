const CANONICAL_GATEWAY_URL = 'wss://gateway.discord.gg';

/**
 * Payload shape discord.js expects from GET /gateway/bot.
 * A one-guild bot only needs the documented canonical gateway URL and one shard.
 * session_start_limit.remaining is 1 so the library opens a single shard and stops
 * if Discord has no identify sessions left.
 */
function buildSingleShardGatewayPayload() {
  return {
    url: CANONICAL_GATEWAY_URL,
    shards: 1,
    session_start_limit: {
      total: 1000,
      remaining: 1,
      reset_after: 86_400_000,
      max_concurrency: 1
    }
  };
}

function isGatewayBotRoute(fullRoute) {
  const route = typeof fullRoute === 'string' ? fullRoute : '';
  return route === '/gateway/bot' || route.endsWith('/gateway/bot');
}

/**
 * discord.js calls GET /gateway/bot before every login. That route is currently
 * returning a multi-hour HTTP 429, and @discordjs/rest then sleeps for the full
 * Retry-After and requests it again with no retry cap. Serving the canonical
 * gateway URL avoids that request entirely. WebSocket identify is a different path.
 */
function installGatewayBotRouteGuard(client, { logger = console } = {}) {
  if (!client?.rest || typeof client.rest.get !== 'function') {
    return { skippedRequests: 0 };
  }
  if (client.rest.__gatewayBotGuardInstalled) {
    return client.rest.__gatewayBotGuardStats;
  }

  const originalGet = client.rest.get.bind(client.rest);
  const stats = { skippedRequests: 0 };
  let logged = false;

  client.rest.get = async (fullRoute, options) => {
    if (isGatewayBotRoute(fullRoute)) {
      stats.skippedRequests += 1;
      if (!logged) {
        logged = true;
        logger.warn(
          '[GATEWAY] Skipping GET /gateway/bot. Connecting through wss://gateway.discord.gg so a long Retry-After cannot block or retry this route.'
        );
      }
      // #region agent log
      fetch('http://127.0.0.1:7718/ingest/e31f5e72-fa47-472f-b343-630f1fe8eaec',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'855533'},body:JSON.stringify({sessionId:'855533',runId:'pre-fix',hypothesisId:'B',location:'gatewayRouteGuard.js:get',message:'skipped gateway bot route',data:{route:String(fullRoute),skippedRequests:stats.skippedRequests},timestamp:Date.now()})}).catch(()=>{});
      // #endregion
      return buildSingleShardGatewayPayload();
    }
    // #region agent log
    fetch('http://127.0.0.1:7718/ingest/e31f5e72-fa47-472f-b343-630f1fe8eaec',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'855533'},body:JSON.stringify({sessionId:'855533',runId:'pre-fix',hypothesisId:'B',location:'gatewayRouteGuard.js:passthrough',message:'rest.get forwarded to network client',data:{route:String(fullRoute)},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    return originalGet(fullRoute, options);
  };

  client.rest.__gatewayBotGuardInstalled = true;
  client.rest.__gatewayBotGuardStats = stats;
  return stats;
}

module.exports = {
  CANONICAL_GATEWAY_URL,
  buildSingleShardGatewayPayload,
  isGatewayBotRoute,
  installGatewayBotRouteGuard
};

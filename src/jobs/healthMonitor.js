const { checkDbHealth, getDbHealth } = require('../database/pool');
const { getChatTrackerStatus } = require('../trackers/chatTracker');
const { getVoiceTrackerStatus } = require('../trackers/voiceTracker');
const { defaultEventQueue } = require('../trackers/eventQueue');

function buildHealthReporter({ gatewayMonitor, client } = {}) {
  return async function getHealthSnapshot({ refreshDb = false } = {}) {
    let latencyMs = null;
    if (refreshDb) {
      const started = Date.now();
      await checkDbHealth().catch(() => {});
      latencyMs = Date.now() - started;
    }

    const db = getDbHealth();
    const gw = gatewayMonitor
      ? gatewayMonitor.getSnapshot()
      : {
          state: client?.isReady?.() ? 'GATEWAY_READY' : 'INITIALIZING',
          loginStarted: Boolean(client?.isReady?.()),
          authFailed: false,
          ready: Boolean(client?.isReady?.()),
          wsStatus: client?.ws?.status ?? null,
          wsPingMs: Number.isFinite(client?.ws?.ping) ? client.ws.ping : null,
          disconnectCount: 0,
          resumeCount: 0,
          invalidRequests10m: 0,
          retryAfterRemainingSeconds: 0,
          rateLimited: false,
          lastReadyAt: null,
          lastDisconnectAt: null,
          lastDiscordError: null
        };

    const chat = getChatTrackerStatus();
    const voice = getVoiceTrackerStatus();
    const queue = defaultEventQueue.getStats();

    const ready = Boolean(gw.ready && db.connected);
    const status = ready ? 'ok' : (db.connected || gw.loginStarted ? 'degraded' : 'unhealthy');

    return {
      status,
      ready,
      timestamp: new Date().toISOString(),
      process: {
        status: 'healthy',
        pid: process.pid,
        uptimeSeconds: Math.floor(process.uptime()),
        memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024))
      },
      database: {
        status: db.connected ? 'connected' : 'disconnected',
        connected: Boolean(db.connected),
        latencyMs,
        schema: db.schema,
        lastCheckedAt: db.lastOkAt || null,
        lastError: db.lastDbError || null
      },
      discord: {
        status: gw.ready ? 'ready' : gw.state,
        ready: Boolean(gw.ready),
        state: gw.state,
        loginStarted: Boolean(gw.loginStarted),
        authFailed: Boolean(gw.authFailed),
        wsStatus: gw.wsStatus,
        wsPingMs: gw.wsPingMs,
        rateLimited: Boolean(gw.rateLimited),
        retryAfterRemainingSeconds: gw.retryAfterRemainingSeconds,
        invalidRequests10m: gw.invalidRequests10m,
        disconnectCount: gw.disconnectCount,
        resumeCount: gw.resumeCount,
        lastReadyAt: gw.lastReadyAt,
        lastDisconnectAt: gw.lastDisconnectAt,
        lastDiscordError: gw.lastDiscordError
      },
      chat_tracking: {
        status: chat.lastChatError ? 'degraded' : (gw.ready && db.connected ? 'active' : 'standby'),
        ...chat
      },
      voice_tracking: {
        status: voice.pausedByDisconnect
          ? 'paused'
          : (gw.ready && db.connected && voice.acceptingEvents ? 'active' : 'standby'),
        ...voice
      },
      event_queue: queue
    };
  };
}

module.exports = {
  buildHealthReporter
};

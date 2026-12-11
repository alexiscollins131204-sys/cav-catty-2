require('dotenv').config();

const path = require('path');
const { getConfig } = require('./config/env');
const { connectDB, closeDB } = require('./database/pool');
const { acquireGatewayLeaderLock } = require('./database/leaderLock');
const { createDiscordClient } = require('./core/client');
const { createGatewayMonitor } = require('./core/gatewayMonitor');
const { setMemberRestPauseGuard } = require('./core/rolePermissions');
const { loadCommands, createInteractionDispatcher } = require('./core/commandHandler');
const { registerEvents } = require('./core/eventHandler');
const { createShutdownManager } = require('./core/shutdownManager');
const { defaultEventQueue } = require('./trackers/eventQueue');
const { getChatTrackerStatus } = require('./trackers/chatTracker');
const {
  flushActiveVoiceSessions,
  pauseVoiceSessionsOnDisconnect,
  stopVoiceSyncLoop,
  setRestRefreshGuard,
  stopAcceptingVoiceEvents,
  getVoiceTrackerStatus
} = require('./trackers/voiceTracker');
const { reconcileVoiceSessions } = require('./trackers/sessionRecovery');
const { createCronManager } = require('./jobs/cronManager');
const { buildHealthReporter } = require('./jobs/healthMonitor');
const { startWebServer } = require('./web/server');

async function bootstrap() {
  const config = getConfig({ requireDiscord: true, requireDb: true });

  const client = createDiscordClient();
  const gatewayMonitor = createGatewayMonitor({
    client,
    getToken: () => config.DISCORD_TOKEN,
    onDisconnect: () => pauseVoiceSessionsOnDisconnect(),
    onResume: () => reconcileVoiceSessions(client, { reason: 'resume' }),
    getLastChatAt: () => getChatTrackerStatus().lastChatProcessedAt,
    getLastVoiceCheckpointAt: () => getVoiceTrackerStatus().lastSyncAt,
    enableVerboseDebug: config.DISCORD_VERBOSE_DEBUG,
    loginTimeoutMs: config.LOGIN_TIMEOUT_MS
  });

  setRestRefreshGuard(() => gatewayMonitor.isRateLimited());
  setMemberRestPauseGuard(() => gatewayMonitor.isRateLimited());

  const loadedCommandCount = loadCommands(client, path.join(__dirname, 'commands'));
  console.log(`🔧 Đã nạp ${loadedCommandCount} slash command(s).`);

  const cronManager = createCronManager({ client });
  const interactionDispatcher = createInteractionDispatcher();
  const loadedEventCount = registerEvents(client, path.join(__dirname, 'events'), {
    cronManager,
    interactionDispatcher
  });
  console.log(`📡 Đã đăng ký ${loadedEventCount} Discord event handler(s).`);

  const getHealthSnapshot = buildHealthReporter({ gatewayMonitor, client });
  const webServer = startWebServer({ getHealthSnapshot, port: config.PORT });

  let leaderLock = null;
  const shutdownManager = createShutdownManager({
    onStopAccepting: () => {
      defaultEventQueue.stopAccepting();
      stopAcceptingVoiceEvents();
    },
    onStopCron: () => cronManager.stop(),
    onFlushQueue: () => defaultEventQueue.drain(5000),
    onFlushVoice: async () => {
      stopVoiceSyncLoop();
      await flushActiveVoiceSessions();
    },
    onCloseDb: async () => {
      if (leaderLock) {
        await leaderLock.release().catch(() => {});
      }
      await closeDB();
    },
    onDestroyClient: async () => {
      if (webServer?.server && typeof webServer.server.close === 'function') {
        await new Promise(resolve => webServer.server.close(() => resolve()));
      }
      if (typeof client.destroy === 'function') {
        client.destroy();
      }
    }
  });

  process.once('SIGINT', () => shutdownManager.shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdownManager.shutdown('SIGTERM'));

  await connectDB({ ensureSchema: true, exitOnFailure: false });
  gatewayMonitor.markDatabaseConnected();

  leaderLock = await acquireGatewayLeaderLock({
    schema: config.PG_SCHEMA,
    shouldAbort: () => shutdownManager.isShuttingDown()
  });

  if (!leaderLock.acquired || shutdownManager.isShuttingDown()) {
    console.warn('🛑 [BOOTSTRAP] Shutting down before acquiring Gateway leadership lock.');
    return;
  }

  await gatewayMonitor.loginBot();
}

bootstrap().catch(err => {
  console.error('❌ [BOOTSTRAP FATAL]:', err?.message || err);
  process.exitCode = 1;
});

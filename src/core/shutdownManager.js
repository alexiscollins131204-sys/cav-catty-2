/**
 * Idempotent graceful shutdown coordinator with bounded deadline.
 */
function createShutdownManager({
  onStopAccepting = () => {},
  onStopCron = () => {},
  onFlushQueue = async () => {},
  onFlushVoice = async () => {},
  onCloseDb = async () => {},
  onDestroyClient = async () => {},
  deadlineMs = 12_000,
  logger = console,
  exitFn = code => process.exit(code)
} = {}) {
  let shuttingDown = false;

  async function shutdown(signal = 'SIGTERM') {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.log(`🛑 [SHUTDOWN] Received ${signal}, flushing tracking state...`);

    const forceTimer = setTimeout(() => {
      logger.error(`⏱️ [SHUTDOWN] Deadline ${deadlineMs}ms exceeded, forcing exit.`);
      exitFn(1);
    }, deadlineMs);
    if (typeof forceTimer.unref === 'function') {
      forceTimer.unref();
    }

    try {
      onStopAccepting();
      onStopCron();
      await onFlushQueue();
      await onFlushVoice();
      await onDestroyClient();
      await onCloseDb();
      clearTimeout(forceTimer);
      logger.log('✅ [SHUTDOWN] Clean shutdown completed.');
      exitFn(0);
    } catch (err) {
      clearTimeout(forceTimer);
      logger.error('❌ [SHUTDOWN ERROR]:', err);
      exitFn(1);
    }
  }

  return {
    shutdown,
    isShuttingDown: () => shuttingDown
  };
}

module.exports = {
  createShutdownManager
};

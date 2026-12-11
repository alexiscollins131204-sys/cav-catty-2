const cron = require('node-cron');
const { getConfig } = require('../config/env');
const { checkAndFinalizeAllGuilds } = require('../competition/monthlySettlement');
const { pruneOldProcessedChatEvents } = require('../database/repositories/statsRepository');

function createCronManager({ client, logger = console } = {}) {
  let task = null;
  let started = false;
  let running = false;
  let lastPruneDate = '';

  function resolveTimezone() {
    try {
      return getConfig({ requireDiscord: false, requireDb: false }).TIMEZONE;
    } catch {
      return process.env.TIMEZONE || 'Asia/Ho_Chi_Minh';
    }
  }

  async function runTick(source = 'cron') {
    if (running) {
      logger.warn(`[CRON] Previous tick still running; skipping (${source}).`);
      return { skipped: true };
    }

    running = true;
    try {
      await checkAndFinalizeAllGuilds(client);

      const todayKey = new Date().toISOString().slice(0, 10);
      if (lastPruneDate !== todayKey) {
        const deleted = await pruneOldProcessedChatEvents(14).catch(() => 0);
        lastPruneDate = todayKey;
        if (deleted > 0) {
          logger.log(`[CRON] Pruned ${deleted} expired processed_chat_events rows.`);
        }
      }
      return { skipped: false };
    } catch (err) {
      logger.error(`[CRON] Error during ${source} tick:`, err.message);
      return { skipped: false, error: err.message };
    } finally {
      running = false;
    }
  }

  async function start() {
    if (started) {
      return { started: false, reason: 'already_started' };
    }
    started = true;

    const timezone = resolveTimezone();
    await runTick('startup_catchup');

    task = cron.schedule(
      '* * * * *',
      () => {
        runTick('scheduled').catch(err => {
          logger.error('[CRON] Unhandled scheduled tick error:', err.message);
        });
      },
      { timezone }
    );

    logger.log(`⏰ [CRON] Đã bật bộ kiểm tra tự động kết tháng theo phút (timezone: ${timezone}).`);
    return { started: true, timezone };
  }

  function stop() {
    if (task) {
      task.stop();
      if (typeof task.destroy === 'function') {
        task.destroy();
      }
      task = null;
    }
    started = false;
  }

  return {
    start,
    stop,
    runTick,
    isStarted: () => started,
    isRunning: () => running
  };
}

module.exports = {
  createCronManager
};

const { Events, ActivityType } = require('discord.js');
const { reconcileVoiceSessions } = require('../trackers/sessionRecovery');
const { startVoiceSyncLoop, resumeAcceptingVoiceEvents } = require('../trackers/voiceTracker');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(readyClient, client, context = {}) {
    const logger = context.logger || console;
    logger.log(`✅ CAV Catty (${readyClient.user.tag}) đã đăng nhập và sẵn sàng!`);

    try {
      readyClient.user.setPresence({
        activities: [{
          name: 'Đua Top CAV 🏆 | /rules',
          type: ActivityType.Watching
        }],
        status: 'online'
      });
    } catch (err) {
      logger.warn('[READY] Failed to set presence:', err.message);
    }

    resumeAcceptingVoiceEvents();
    try {
      await reconcileVoiceSessions(readyClient, { reason: 'ready', logger });
    } catch (err) {
      logger.error('[READY] Voice reconciliation error:', err.message);
    }

    startVoiceSyncLoop();

    if (context.cronManager && typeof context.cronManager.start === 'function') {
      await context.cronManager.start();
    }
  }
};

const { getConfig } = require('../config/env');

function getDefaultSpamSettings() {
  try {
    const cfg = getConfig({ requireDiscord: false, requireDb: false });
    return {
      threshold: cfg.CHAT_SPAM_THRESHOLD,
      windowMs: cfg.CHAT_SPAM_WINDOW_MS
    };
  } catch {
    return { threshold: 4, windowMs: 10_000 };
  }
}

class ChatAntiSpam {
  constructor(options = {}) {
    const defaults = getDefaultSpamSettings();
    this.threshold = options.threshold ?? defaults.threshold;
    this.windowMs = options.windowMs ?? defaults.windowMs;
    this.users = new Map();
    this.checkCount = 0;
  }

  checkAndRecord(guildId, userId, nowMs = Date.now()) {
    const key = `${guildId}:${userId}`;
    let entry = this.users.get(key);
    if (!entry) {
      entry = { timestamps: [], lastSeen: nowMs };
      this.users.set(key, entry);
    }

    entry.lastSeen = nowMs;

    const cutoff = nowMs - this.windowMs;
    entry.timestamps = entry.timestamps.filter(ts => ts > cutoff);

    if (entry.timestamps.length >= this.threshold) {
      const oldest = entry.timestamps[0];
      return {
        allowed: false,
        reason: 'rate_limit',
        remainingCooldownMs: Math.max(0, oldest + this.windowMs - nowMs)
      };
    }

    entry.timestamps.push(nowMs);

    this.checkCount += 1;
    if (this.checkCount % 500 === 0) {
      this.prune(nowMs);
    }

    return { allowed: true };
  }

  prune(nowMs = Date.now()) {
    const staleAfter = this.windowMs * 6;
    for (const [key, entry] of this.users.entries()) {
      if (nowMs - entry.lastSeen > staleAfter) {
        this.users.delete(key);
      }
    }
  }

  reset() {
    this.users.clear();
    this.checkCount = 0;
  }
}

const defaultChatAntiSpam = new ChatAntiSpam();

module.exports = {
  ChatAntiSpam,
  defaultChatAntiSpam
};

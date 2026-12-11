const DEFAULT_DEDUPE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_DEDUPE_ENTRIES = 10_000;

class EventDeduplicator {
  constructor({
    ttlMs = DEFAULT_DEDUPE_TTL_MS,
    maxEntries = DEFAULT_MAX_DEDUPE_ENTRIES
  } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.seen = new Map();
  }

  prune(nowMs = Date.now()) {
    const cutoff = nowMs - this.ttlMs;
    for (const [key, ts] of this.seen.entries()) {
      if (ts <= cutoff) {
        this.seen.delete(key);
      } else {
        break;
      }
    }

    while (this.seen.size > this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
  }

  has(key, nowMs = Date.now()) {
    if (!key) return false;
    this.prune(nowMs);
    const ts = this.seen.get(key);
    return ts !== undefined && nowMs - ts < this.ttlMs;
  }

  mark(key, nowMs = Date.now()) {
    if (!key) return;
    if (this.seen.has(key)) this.seen.delete(key);
    this.seen.set(key, nowMs);
    this.prune(nowMs);
  }

  /**
   * Atomically test-and-set in memory. Returns true if newly claimed, false if duplicate.
   */
  claim(key, nowMs = Date.now()) {
    if (!key) return true;
    if (this.has(key, nowMs)) return false;
    this.mark(key, nowMs);
    return true;
  }

  clear() {
    this.seen.clear();
  }
}

module.exports = {
  EventDeduplicator
};

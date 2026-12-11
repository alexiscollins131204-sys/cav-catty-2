const { EventDeduplicator } = require('./eventDeduplication');

class EventProcessingQueue {
  constructor({ dedupeTtlMs = 10 * 60 * 1000, maxDedupeEntries = 10_000 } = {}) {
    this.deduplicator = new EventDeduplicator({ ttlMs: dedupeTtlMs, maxEntries: maxDedupeEntries });
    this.lanes = new Map();
    this.accepting = true;
    this.pending = 0;
    this.processed = 0;
    this.deduplicated = 0;
    this.errors = 0;
    this.droppedAfterStop = 0;
    this.lastProcessedAt = null;
    this.lastError = null;
  }

  stopAccepting() {
    this.accepting = false;
  }

  resumeAccepting() {
    this.accepting = true;
  }

  enqueue(laneKey, taskFn, { dedupeKey = null } = {}) {
    if (!this.accepting) {
      this.droppedAfterStop += 1;
      return Promise.resolve({ skipped: true, reason: 'shutting_down' });
    }

    if (dedupeKey && !this.deduplicator.claim(dedupeKey)) {
      this.deduplicated += 1;
      return Promise.resolve({ skipped: true, reason: 'duplicate' });
    }

    const key = String(laneKey || 'global');
    const prev = this.lanes.get(key) || Promise.resolve();
    this.pending += 1;

    const current = prev
      .catch(() => {})
      .then(async () => {
        try {
          const result = await taskFn();
          this.processed += 1;
          this.lastProcessedAt = new Date().toISOString();
          return result;
        } catch (err) {
          this.errors += 1;
          this.lastError = err?.message || String(err);
          throw err;
        } finally {
          this.pending = Math.max(0, this.pending - 1);
          if (this.lanes.get(key) === current) {
            this.lanes.delete(key);
          }
        }
      });

    this.lanes.set(key, current);
    return current;
  }

  async drain() {
    const active = Array.from(this.lanes.values());
    if (active.length === 0) return;
    await Promise.allSettled(active);
  }

  getStats() {
    return {
      accepting: this.accepting,
      pending: this.pending,
      activeLanes: this.lanes.size,
      processed: this.processed,
      deduplicated: this.deduplicated,
      errors: this.errors,
      droppedAfterStop: this.droppedAfterStop,
      lastProcessedAt: this.lastProcessedAt,
      lastError: this.lastError
    };
  }

  reset() {
    this.lanes.clear();
    this.deduplicator.clear();
    this.accepting = true;
    this.pending = 0;
    this.processed = 0;
    this.deduplicated = 0;
    this.errors = 0;
    this.droppedAfterStop = 0;
    this.lastProcessedAt = null;
    this.lastError = null;
  }
}

const defaultEventQueue = new EventProcessingQueue();

module.exports = {
  EventProcessingQueue,
  defaultEventQueue
};

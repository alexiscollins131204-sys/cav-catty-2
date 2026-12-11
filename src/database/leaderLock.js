const { getPool } = require('./pool');

/**
 * Compute a deterministic signed 32-bit lock key per PostgreSQL schema so separate
 * staging schemas do not collide with the production leader lock.
 */
function hashLockKey(name) {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash | 0;
}

/**
 * Distributed single-writer / single-Gateway-login PostgreSQL Advisory Lock.
 * Prevents two containers (e.g., Render overlapping rolling deploy or duplicate services)
 * from ever calling GET /gateway/bot or tracking competition points concurrently.
 */
async function acquireGatewayLeaderLock({
  schema = process.env.PG_SCHEMA || 'public',
  retryIntervalMs = 5000,
  maxWaitMs = 0,
  shouldAbort = () => false,
  logger = console,
  poolOverride = null
} = {}) {
  const pool = poolOverride || getPool();
  const lockId = hashLockKey(`cav_catty_gateway_leader:${schema}`);
  const startedAt = Date.now();
  let lockClient = null;
  let released = false;

  async function release() {
    if (released) return;
    released = true;
    const clientToRelease = lockClient;
    lockClient = null;
    if (!clientToRelease) return;
    try {
      await clientToRelease.query('SELECT pg_advisory_unlock($1)', [lockId]);
    } catch {
      // Closing client also releases session advisory locks cleanly
    } finally {
      try {
        clientToRelease.release();
      } catch {
        // Already released
      }
    }
  }

  let loggedWait = false;
  while (!shouldAbort()) {
    if (!lockClient) {
      lockClient = await pool.connect();
      lockClient.on('error', err => {
        logger.warn('[LEADER LOCK] PostgreSQL lock connection warning:', err.message);
      });
    }

    const res = await lockClient.query('SELECT pg_try_advisory_lock($1) AS acquired', [lockId]);
    if (res.rows[0]?.acquired) {
      if (loggedWait) {
        logger.log(`🔐 [LEADER LOCK] Acquired single-instance Gateway leadership lock (schema=${schema}).`);
      }
      return { acquired: true, lockId, release };
    }

    if (!loggedWait) {
      loggedWait = true;
      logger.warn(
        `⏳ [LEADER LOCK] Another instance holds Gateway lock (schema=${schema}). Waiting before touching Discord API...`
      );
    }

    if (maxWaitMs > 0 && Date.now() - startedAt >= maxWaitMs) {
      await release();
      return { acquired: false, lockId, release };
    }

    await new Promise(resolve => setTimeout(resolve, retryIntervalMs));
  }

  await release();
  return { acquired: false, lockId, release };
}

module.exports = {
  hashLockKey,
  acquireGatewayLeaderLock
};

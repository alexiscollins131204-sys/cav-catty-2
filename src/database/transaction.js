const { getPool } = require('./pool');

const TRANSIENT_PG_CODES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08000',
  '08003',
  '08006'
]);

function isTransientDbError(err) {
  if (!err) return false;
  if (TRANSIENT_PG_CODES.has(err.code)) return true;
  return /ECONNRESET|ETIMEDOUT|EPIPE|Connection terminated unexpectedly/i.test(err.message || '');
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Execute `work(client)` inside a PostgreSQL BEGIN/COMMIT/ROLLBACK transaction.
 * Retries transient connection/deadlock failures only when `retryTransient=true` (safe for idempotent ops).
 */
async function withTransaction(work, { retryTransient = false, maxRetries = 2, poolOverride = null } = {}) {
  const pool = poolOverride || getPool();
  const attempts = retryTransient ? maxRetries + 1 : 1;

  for (let attempt = 0; attempt < attempts; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (attempt < attempts - 1 && isTransientDbError(err)) {
        await sleep(75 * Math.pow(2, attempt));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}

module.exports = {
  isTransientDbError,
  withTransaction
};

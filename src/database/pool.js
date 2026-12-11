const { Pool } = require('pg');
const { getConfig } = require('../config/env');

let pool = null;
let connected = false;
let activeSchema = 'public';

const dbHealth = {
  connected: false,
  lastOkAt: null,
  lastDbError: null
};

function shouldUseSSL(connectionString, explicitFlag = process.env.PG_SSL) {
  const flag = String(explicitFlag || '').toLowerCase();
  if (flag === 'true' || flag === '1') return true;
  if (flag === 'false' || flag === '0') return false;
  if (!connectionString) return false;

  return (
    connectionString.includes('sslmode=require') ||
    connectionString.includes('neon.tech') ||
    connectionString.includes('supabase.co') ||
    connectionString.includes('supabase.com') ||
    connectionString.includes('render.com') ||
    connectionString.includes('rlwy.net')
  );
}

function getPool(overrideConfig = null) {
  if (pool) return pool;

  const cfg = overrideConfig || getConfig({ requireDiscord: false, requireDb: true });
  activeSchema = cfg.PG_SCHEMA || 'public';

  const poolConfig = cfg.DATABASE_URL
    ? { connectionString: cfg.DATABASE_URL }
    : {
        host: cfg.PGHOST,
        port: cfg.PGPORT,
        database: cfg.PGDATABASE,
        user: cfg.PGUSER,
        password: cfg.PGPASSWORD
      };

  poolConfig.max = Number.parseInt(process.env.PG_POOL_MAX || '10', 10);
  poolConfig.connectionTimeoutMillis = 10_000;
  poolConfig.idleTimeoutMillis = 30_000;
  poolConfig.statement_timeout = 15_000;
  poolConfig.query_timeout = 15_000;

  if (shouldUseSSL(cfg.DATABASE_URL || cfg.PGHOST, cfg.PG_SSL)) {
    poolConfig.ssl = { rejectUnauthorized: false };
  }

  if (activeSchema && activeSchema !== 'public') {
    // Strictly isolate non-public schema via startup search_path without fallback to public
    poolConfig.options = `-c search_path="${activeSchema}"`;
  }

  pool = new Pool(poolConfig);

  pool.on('error', err => {
    dbHealth.lastDbError = err.message;
    dbHealth.connected = false;
    console.error('[PostgreSQL Pool Error]:', err.message);
  });

  return pool;
}

async function query(text, params = [], clientOverride = null) {
  const target = clientOverride || getPool();
  try {
    const res = await target.query(text, params);
    dbHealth.connected = true;
    dbHealth.lastOkAt = new Date().toISOString();
    dbHealth.lastDbError = null;
    return res;
  } catch (err) {
    dbHealth.lastDbError = err.message;
    throw err;
  }
}

/**
 * Ensures the 4 baseline tables exist when booting an empty staging/local database.
 * Completely non-destructive (`CREATE TABLE IF NOT EXISTS` only).
 */
async function ensureBaselineSchema() {
  const sql = `
    CREATE TABLE IF NOT EXISTS daily_stats (
      user_id TEXT NOT NULL,
      guild_id TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT 'Unknown',
      stat_date TEXT NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0,
      voice_duration INTEGER NOT NULL DEFAULT 0,
      voice_cam_duration INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, guild_id, stat_date)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_stats_guild_date
      ON daily_stats (guild_id, stat_date);

    CREATE TABLE IF NOT EXISTS competition_stats (
      user_id TEXT NOT NULL,
      guild_id TEXT NOT NULL,
      cycle_id TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT 'Unknown',
      message_count INTEGER NOT NULL DEFAULT 0,
      voice_duration INTEGER NOT NULL DEFAULT 0,
      voice_cam_duration INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, guild_id, cycle_id)
    );
    CREATE INDEX IF NOT EXISTS idx_comp_stats_guild_cycle
      ON competition_stats (guild_id, cycle_id);

    CREATE TABLE IF NOT EXISTS guild_state (
      guild_id TEXT PRIMARY KEY,
      active_month TEXT NOT NULL,
      active_cycle_id TEXT NOT NULL,
      last_announced_month TEXT,
      announce_channel_id TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS monthly_results (
      guild_id TEXT NOT NULL,
      cycle_id TEXT NOT NULL,
      month_key TEXT NOT NULL,
      announced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      top_voice JSONB NOT NULL DEFAULT '[]'::jsonb,
      top_chat JSONB NOT NULL DEFAULT '[]'::jsonb,
      top_final JSONB NOT NULL DEFAULT '[]'::jsonb,
      announcement_text TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (guild_id, cycle_id)
    );
    CREATE INDEX IF NOT EXISTS idx_monthly_results_guild_announced
      ON monthly_results (guild_id, announced_at DESC);
  `;
  await query(sql);
}

/**
 * Detect whether additive HA tables from migration 001 are available in the active schema.
 */
async function hasTable(tableName) {
  const res = await query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = $1 AND table_name = $2
     LIMIT 1`,
    [activeSchema, tableName]
  );
  return res.rowCount > 0;
}

async function connectDB({ ensureSchema = true, exitOnFailure = true } = {}) {
  if (connected) return;
  try {
    await query('SELECT 1');
    if (ensureSchema) {
      await ensureBaselineSchema();
    }
    connected = true;
    dbHealth.connected = true;
    dbHealth.lastOkAt = new Date().toISOString();
    dbHealth.lastDbError = null;
    console.log(`✅ [Database] Đã kết nối PostgreSQL thành công (schema: ${activeSchema}).`);
  } catch (err) {
    connected = false;
    dbHealth.connected = false;
    dbHealth.lastDbError = err.message;
    console.error('❌ [Database] Lỗi kết nối PostgreSQL:', err.message);
    if (exitOnFailure) {
      process.exit(1);
    }
    throw err;
  }
}

async function checkDbHealth() {
  try {
    await query('SELECT 1');
    return { ...dbHealth, schema: activeSchema };
  } catch (err) {
    dbHealth.connected = false;
    dbHealth.lastDbError = err.message;
    return { ...dbHealth, schema: activeSchema };
  }
}

function getDbHealth() {
  return { ...dbHealth, schema: activeSchema };
}

async function closeDB() {
  if (pool) {
    await pool.end();
    pool = null;
    connected = false;
    dbHealth.connected = false;
  }
}

module.exports = {
  shouldUseSSL,
  getPool,
  query,
  ensureBaselineSchema,
  hasTable,
  connectDB,
  checkDbHealth,
  getDbHealth,
  closeDB
};

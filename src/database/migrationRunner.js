const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getPool, query } = require('./pool');
const { withTransaction } = require('./transaction');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function listMigrationFiles(dir = MIGRATIONS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(name => /^\d+_.*\.sql$/i.test(name))
    .sort()
    .map(name => {
      const version = name.split('_')[0];
      const fullPath = path.join(dir, name);
      const sql = fs.readFileSync(fullPath, 'utf8');
      return {
        version,
        name,
        fullPath,
        sql,
        checksum: sha256(sql)
      };
    });
}

async function ensureMigrationsTable(clientOverride = null) {
  await query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       checksum TEXT NOT NULL,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
    [],
    clientOverride
  );
}

async function getAppliedMigrations() {
  await ensureMigrationsTable();
  const res = await query('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version');
  return res.rows;
}

/**
 * Apply pending SQL migrations inside individual transactions.
 * Idempotent: skips already-applied versions and throws if a checksum changed after apply.
 */
async function runMigrations({ dir = MIGRATIONS_DIR, poolOverride = null } = {}) {
  const files = listMigrationFiles(dir);
  const pool = poolOverride || getPool();
  const applied = [];
  const skipped = [];

  await ensureMigrationsTable();

  for (const file of files) {
    const existingRes = await pool.query(
      'SELECT version, name, checksum FROM schema_migrations WHERE version = $1',
      [file.version]
    );

    if (existingRes.rowCount > 0) {
      const existing = existingRes.rows[0];
      if (existing.checksum !== file.checksum) {
        throw new Error(
          `Migration checksum mismatch for version ${file.version} (${file.name}). Never edit an already-applied migration.`
        );
      }
      skipped.push(file.name);
      continue;
    }

    await withTransaction(
      async client => {
        await client.query(file.sql);
        await client.query(
          `INSERT INTO schema_migrations (version, name, checksum)
           VALUES ($1, $2, $3)
           ON CONFLICT (version) DO NOTHING`,
          [file.version, file.name, file.checksum]
        );
      },
      { poolOverride: pool }
    );

    applied.push(file.name);
  }

  return { applied, skipped };
}

module.exports = {
  listMigrationFiles,
  getAppliedMigrations,
  runMigrations
};

require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getConfig } = require('../src/config/env');
const { connectDB, query, closeDB } = require('../src/database/pool');

const BACKUP_TABLES = [
  'daily_stats',
  'competition_stats',
  'guild_state',
  'monthly_results',
  'schema_migrations',
  'processed_chat_events',
  'active_voice_sessions',
  'voice_recovery_exceptions',
  'settlement_jobs',
  'gateway_incidents'
];

function getArgValue(prefix) {
  const arg = process.argv.find(item => item.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}

async function main() {
  const schemaArg = getArgValue('--schema=');
  if (schemaArg) {
    process.env.PG_SCHEMA = schemaArg;
  }

  const cfg = getConfig({ requireDiscord: false, requireDb: true });
  const schema = cfg.PG_SCHEMA || 'public';
  const outArg = getArgValue('--out=');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.resolve(
    outArg || path.join(__dirname, '..', 'backups', `cav_catty_${schema}_${stamp}.json`)
  );

  await connectDB({ ensureSchema: false, exitOnFailure: false });

  const existingTablesRes = await query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = $1`,
    [schema]
  );
  const existingSet = new Set(existingTablesRes.rows.map(r => r.table_name));

  const tables = {};
  const counts = {};

  for (const table of BACKUP_TABLES) {
    if (!existingSet.has(table)) continue;
    const rowsRes = await query(`SELECT * FROM "${schema}"."${table}"`);
    tables[table] = rowsRes.rows;
    counts[table] = rowsRes.rowCount;
  }

  const payload = {
    version: 1,
    createdAt: new Date().toISOString(),
    sourceSchema: schema,
    counts,
    tables
  };
  const digest = crypto.createHash('sha256').update(JSON.stringify(tables)).digest('hex');
  payload.sha256 = digest;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');

  console.log(`✅ Logical PostgreSQL backup written: ${outPath}`);
  console.log('📊 Row counts:', counts);
  console.log('🔐 SHA-256:', digest);

  await closeDB();
}

main().catch(async err => {
  console.error('❌ Backup failed:', err.message);
  await closeDB().catch(() => {});
  process.exitCode = 1;
});

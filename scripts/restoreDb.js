require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getConfig } = require('../src/config/env');
const { connectDB, query, closeDB } = require('../src/database/pool');

const JSONB_COLUMNS = new Set(['top_voice', 'top_chat', 'top_final', 'details']);

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function getArgValue(prefix) {
  const arg = process.argv.find(item => item.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}

async function main() {
  const fileArg = getArgValue('--file=');
  if (!fileArg) {
    console.error('Usage: node scripts/restoreDb.js --file=<backup.json> --schema=<target_schema>');
    process.exitCode = 2;
    return;
  }

  const schemaArg = getArgValue('--schema=');
  if (schemaArg) {
    process.env.PG_SCHEMA = schemaArg;
  }

  const cfg = getConfig({ requireDiscord: false, requireDb: true });
  const targetSchema = cfg.PG_SCHEMA || 'public';

  if (targetSchema === 'public' && !hasFlag('--confirm-production-restore')) {
    console.error(
      '🛑 Safety guard: Refusing to restore into production "public" schema without explicit --confirm-production-restore.'
    );
    process.exitCode = 2;
    return;
  }

  const raw = fs.readFileSync(path.resolve(fileArg), 'utf8');
  const backup = JSON.parse(raw);

  const computedHash = crypto.createHash('sha256').update(JSON.stringify(backup.tables)).digest('hex');
  if (backup.sha256 && computedHash !== backup.sha256) {
    throw new Error(`Backup checksum mismatch: expected ${backup.sha256}, got ${computedHash}`);
  }

  await connectDB({ ensureSchema: targetSchema !== 'public', exitOnFailure: false });
  const existingRes = await query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = $1`,
    [targetSchema]
  );
  const existingSet = new Set(existingRes.rows.map(r => r.table_name));

  const restoredCounts = {};
  for (const [table, rows] of Object.entries(backup.tables || {})) {
    if (!existingSet.has(table)) {
      console.warn(`⚠️ Skipping "${table}" (not present in schema "${targetSchema}").`);
      continue;
    }

    await query(`DELETE FROM "${targetSchema}"."${table}"`);

    let inserted = 0;
    for (const row of rows) {
      const cols = Object.keys(row).filter(c => c !== 'id');
      if (cols.length === 0) continue;

      const placeholders = cols.map((c, idx) =>
        JSONB_COLUMNS.has(c) ? `$${idx + 1}::jsonb` : `$${idx + 1}`
      );
      const values = cols.map(c =>
        JSONB_COLUMNS.has(c) ? JSON.stringify(row[c] ?? null) : row[c]
      );

      await query(
        `INSERT INTO "${targetSchema}"."${table}" (${cols.map(c => `"${c}"`).join(', ')})
         VALUES (${placeholders.join(', ')})`,
        values
      );
      inserted += 1;
    }
    restoredCounts[table] = inserted;
  }

  console.log(`✅ Restored logical backup into schema "${targetSchema}":`, restoredCounts);
  await closeDB();
}

main().catch(async err => {
  console.error('❌ Restore failed:', err.message);
  await closeDB().catch(() => {});
  process.exitCode = 1;
});

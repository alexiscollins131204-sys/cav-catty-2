require('dotenv').config();
const { getConfig } = require('../src/config/env');
const { connectDB, closeDB } = require('../src/database/pool');
const { runMigrations } = require('../src/database/migrationRunner');

function hasFlag(flag) {
  return process.argv.includes(flag);
}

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
  const targetSchema = cfg.PG_SCHEMA || 'public';

  if (targetSchema === 'public' && !hasFlag('--confirm-production')) {
    console.error(
      '🛑 Safety guard: Refusing to migrate production "public" schema without explicit --confirm-production flag.'
    );
    process.exitCode = 2;
    return;
  }

  await connectDB({ ensureSchema: targetSchema !== 'public', exitOnFailure: false });
  const result = await runMigrations();
  console.log(`✅ Migrations complete (schema=${targetSchema}):`, result);
  await closeDB();
}

main().catch(async err => {
  console.error('❌ Migration failed:', err.message);
  await closeDB().catch(() => {});
  process.exitCode = 1;
});

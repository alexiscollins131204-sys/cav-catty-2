require('dotenv').config();
const { getConfig } = require('../src/config/env');
const { connectDB, query, closeDB } = require('../src/database/pool');

async function main() {
  const cfg = getConfig({ requireDiscord: false, requireDb: true });
  await connectDB({ ensureSchema: false, exitOnFailure: false });
  const nowRes = await query('SELECT NOW() AS server_time, current_schema() AS schema_name');
  console.log('✅ PostgreSQL Connection OK:', {
    schema: nowRes.rows[0]?.schema_name,
    configuredSchema: cfg.PG_SCHEMA,
    serverTime: nowRes.rows[0]?.server_time
  });
  await closeDB();
}

main().catch(async err => {
  console.error('❌ Database check failed:', err.message);
  await closeDB().catch(() => {});
  process.exitCode = 1;
});

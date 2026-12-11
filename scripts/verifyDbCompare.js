require('dotenv').config();
const { getConfig } = require('../src/config/env');
const { connectDB, query, closeDB } = require('../src/database/pool');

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
  await connectDB({ ensureSchema: false, exitOnFailure: false });

  const daily = await query(`
    SELECT
      COUNT(*)::int AS rows,
      COUNT(DISTINCT user_id)::int AS distinct_users,
      COALESCE(SUM(message_count), 0)::bigint AS total_messages,
      COALESCE(SUM(voice_duration), 0)::bigint AS total_voice,
      COALESCE(SUM(voice_cam_duration), 0)::bigint AS total_cam
    FROM "${schema}".daily_stats
  `);

  const comp = await query(`
    SELECT
      COUNT(*)::int AS rows,
      COUNT(DISTINCT user_id)::int AS distinct_users,
      COALESCE(SUM(message_count), 0)::bigint AS total_messages,
      COALESCE(SUM(voice_duration), 0)::bigint AS total_voice,
      COALESCE(SUM(voice_cam_duration), 0)::bigint AS total_cam
    FROM "${schema}".competition_stats
  `);

  const gs = await query(`SELECT guild_id, active_month, active_cycle_id, last_announced_month, announce_channel_id FROM "${schema}".guild_state`);
  const mr = await query(`SELECT COUNT(*)::int AS rows FROM "${schema}".monthly_results`);

  console.log(`📊 PostgreSQL Verification Summary (schema=${schema}):`);
  console.log('daily_stats:', daily.rows[0]);
  console.log('competition_stats:', comp.rows[0]);
  console.log('guild_state:', gs.rows);
  console.log('monthly_results:', mr.rows[0]);

  await closeDB();
}

main().catch(async err => {
  console.error('❌ Verification failed:', err.message);
  await closeDB().catch(() => {});
  process.exitCode = 1;
});

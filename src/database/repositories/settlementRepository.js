const { query, hasTable } = require('../pool');

let hasSettlementJobsTableCache = null;

async function supportsSettlementJobsTable() {
  if (hasSettlementJobsTableCache === true) return true;
  const exists = await hasTable('settlement_jobs').catch(() => false);
  if (exists) hasSettlementJobsTableCache = true;
  return exists;
}

function resetSettlementCapabilitiesCache() {
  hasSettlementJobsTableCache = null;
}

async function saveMonthlyResult({
  guildId,
  cycleId,
  monthKey,
  topVoice,
  topChat,
  topFinal,
  announcementText
}, clientOverride = null) {
  await query(
    `INSERT INTO monthly_results (
       guild_id, cycle_id, month_key, announced_at, top_voice, top_chat, top_final, announcement_text
     )
     VALUES ($1, $2, $3, NOW(), $4::jsonb, $5::jsonb, $6::jsonb, $7)
     ON CONFLICT (guild_id, cycle_id)
     DO UPDATE SET
       month_key = EXCLUDED.month_key,
       announced_at = NOW(),
       top_voice = EXCLUDED.top_voice,
       top_chat = EXCLUDED.top_chat,
       top_final = EXCLUDED.top_final,
       announcement_text = EXCLUDED.announcement_text`,
    [
      guildId,
      cycleId,
      monthKey,
      JSON.stringify(topVoice || []),
      JSON.stringify(topChat || []),
      JSON.stringify(topFinal || []),
      announcementText || ''
    ],
    clientOverride
  );
}

async function findMonthlyResult(guildId, cycleId) {
  const res = await query(
    `SELECT guild_id, cycle_id, month_key, announced_at, top_voice, top_chat, top_final, announcement_text
     FROM monthly_results
     WHERE guild_id = $1 AND cycle_id = $2`,
    [guildId, cycleId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    guildId: row.guild_id,
    cycleId: row.cycle_id,
    monthKey: row.month_key,
    announcedAt: row.announced_at,
    topVoice: row.top_voice || [],
    topChat: row.top_chat || [],
    topFinal: row.top_final || [],
    announcementText: row.announcement_text || ''
  };
}

async function getRecentMonthlyResults(guildId, limit = 5) {
  const res = await query(
    `SELECT guild_id, cycle_id, month_key, announced_at, top_voice, top_chat, top_final, announcement_text
     FROM monthly_results
     WHERE guild_id = $1
     ORDER BY announced_at DESC
     LIMIT $2`,
    [guildId, limit]
  );

  return res.rows.map(row => ({
    guildId: row.guild_id,
    cycleId: row.cycle_id,
    monthKey: row.month_key,
    announcedAt: row.announced_at,
    topVoice: row.top_voice || [],
    topChat: row.top_chat || [],
    topFinal: row.top_final || [],
    announcementText: row.announcement_text || ''
  }));
}

async function getOrCreateSettlementJob({ guildId, cycleId, monthKey, announceChannelId }) {
  if (!(await supportsSettlementJobsTable())) return null;

  await query(
    `INSERT INTO settlement_jobs (guild_id, cycle_id, month_key, announce_channel_id, status)
     VALUES ($1, $2, $3, $4, 'pending')
     ON CONFLICT (guild_id, cycle_id) DO NOTHING`,
    [guildId, cycleId, monthKey, announceChannelId || '']
  );

  const res = await query(
    `SELECT * FROM settlement_jobs WHERE guild_id = $1 AND cycle_id = $2`,
    [guildId, cycleId]
  );
  return res.rows[0] || null;
}

async function updateSettlementJob(guildId, cycleId, fields, clientOverride = null) {
  if (!(await supportsSettlementJobsTable())) return null;

  const res = await query(
    `UPDATE settlement_jobs
     SET status = COALESCE($3, status),
         announcement_sent = COALESCE($4, announcement_sent),
         result_archived = COALESCE($5, result_archived),
         state_advanced = COALESCE($6, state_advanced),
         announce_channel_id = COALESCE($7, announce_channel_id),
         error_message = CASE WHEN $8::boolean THEN $9 ELSE error_message END,
         completed_at = CASE WHEN $10::boolean THEN NOW() ELSE completed_at END,
         updated_at = NOW()
     WHERE guild_id = $1 AND cycle_id = $2
     RETURNING *`,
    [
      guildId,
      cycleId,
      fields.status ?? null,
      fields.announcementSent ?? null,
      fields.resultArchived ?? null,
      fields.stateAdvanced ?? null,
      fields.announceChannelId ?? null,
      Object.prototype.hasOwnProperty.call(fields, 'errorMessage'),
      fields.errorMessage ?? null,
      Boolean(fields.completed)
    ],
    clientOverride
  );
  return res.rows[0] || null;
}

module.exports = {
  resetSettlementCapabilitiesCache,
  supportsSettlementJobsTable,
  saveMonthlyResult,
  findMonthlyResult,
  getRecentMonthlyResults,
  getOrCreateSettlementJob,
  updateSettlementJob
};

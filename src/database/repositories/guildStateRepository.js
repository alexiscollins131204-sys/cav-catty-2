const { query } = require('../pool');

function mapGuildState(row) {
  if (!row) return null;
  return {
    guildId: row.guild_id,
    activeMonth: row.active_month,
    activeCycleId: row.active_cycle_id,
    lastAnnouncedMonth: row.last_announced_month,
    announceChannelId: row.announce_channel_id || ''
  };
}

async function findGuildState(guildId, clientOverride = null) {
  const res = await query(
    `SELECT guild_id, active_month, active_cycle_id, last_announced_month, announce_channel_id
     FROM guild_state
     WHERE guild_id = $1`,
    [guildId],
    clientOverride
  );
  return mapGuildState(res.rows[0]);
}

async function createGuildStateIfMissing({ guildId, activeMonth, activeCycleId, announceChannelId }) {
  const inserted = await query(
    `INSERT INTO guild_state (guild_id, active_month, active_cycle_id, announce_channel_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (guild_id) DO NOTHING
     RETURNING guild_id, active_month, active_cycle_id, last_announced_month, announce_channel_id`,
    [guildId, activeMonth, activeCycleId, announceChannelId || '']
  );
  if (inserted.rows[0]) {
    return { created: true, state: mapGuildState(inserted.rows[0]) };
  }
  const existing = await findGuildState(guildId);
  return { created: false, state: existing };
}

async function upsertGuildState(guildId, fields, clientOverride = null) {
  const res = await query(
    `UPDATE guild_state
     SET active_month = COALESCE($2, active_month),
         active_cycle_id = COALESCE($3, active_cycle_id),
         last_announced_month = CASE WHEN $4::boolean THEN $5 ELSE last_announced_month END,
         announce_channel_id = COALESCE($6, announce_channel_id),
         updated_at = NOW()
     WHERE guild_id = $1
     RETURNING guild_id, active_month, active_cycle_id, last_announced_month, announce_channel_id`,
    [
      guildId,
      fields.activeMonth ?? null,
      fields.activeCycleId ?? null,
      Object.prototype.hasOwnProperty.call(fields, 'lastAnnouncedMonth'),
      fields.lastAnnouncedMonth ?? null,
      fields.announceChannelId ?? null
    ],
    clientOverride
  );
  return mapGuildState(res.rows[0]);
}

module.exports = {
  mapGuildState,
  findGuildState,
  createGuildStateIfMissing,
  upsertGuildState
};

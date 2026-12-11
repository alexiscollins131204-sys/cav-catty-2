const { query, hasTable } = require('../pool');

let hasIncidentsTableCache = null;

async function supportsIncidentsTable() {
  if (hasIncidentsTableCache === true) return true;
  const exists = await hasTable('gateway_incidents').catch(() => false);
  if (exists) hasIncidentsTableCache = true;
  return exists;
}

async function openGatewayIncident({
  guildId = null,
  incidentType,
  lastReadyAt = null,
  lastChatAt = null,
  lastVoiceCheckpointAt = null,
  rateLimitDetails = null,
  details = ''
}) {
  if (!(await supportsIncidentsTable())) return null;

  const res = await query(
    `INSERT INTO gateway_incidents (
       guild_id, incident_type, status, started_at, last_ready_at, last_chat_at,
       last_voice_checkpoint_at, rate_limit_details, details
     )
     VALUES ($1, $2, 'open', NOW(), $3, $4, $5, $6::jsonb, $7)
     RETURNING id, started_at`,
    [
      guildId,
      incidentType,
      lastReadyAt,
      lastChatAt,
      lastVoiceCheckpointAt,
      rateLimitDetails ? JSON.stringify(rateLimitDetails) : null,
      details || ''
    ]
  );
  return res.rows[0] || null;
}

async function resolveGatewayIncident(incidentId, { recoveryOutcome, reconciliationStatus, details = null }) {
  if (!incidentId || !(await supportsIncidentsTable())) return null;

  const res = await query(
    `UPDATE gateway_incidents
     SET status = 'resolved',
         ended_at = NOW(),
         recovery_outcome = $2,
         reconciliation_status = $3,
         details = COALESCE($4, details)
     WHERE id = $1
     RETURNING *`,
    [incidentId, recoveryOutcome || 'recovered', reconciliationStatus || 'reconciled', details]
  );
  return res.rows[0] || null;
}

module.exports = {
  openGatewayIncident,
  resolveGatewayIncident
};

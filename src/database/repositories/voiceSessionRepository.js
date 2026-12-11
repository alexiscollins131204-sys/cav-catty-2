const { query, hasTable } = require('../pool');

let hasActiveVoiceTableCache = null;
let hasRecoveryExceptionsTableCache = null;

async function supportsVoiceTables() {
  if (hasActiveVoiceTableCache === null) {
    hasActiveVoiceTableCache = await hasTable('active_voice_sessions').catch(() => false);
  }
  if (hasRecoveryExceptionsTableCache === null) {
    hasRecoveryExceptionsTableCache = await hasTable('voice_recovery_exceptions').catch(() => false);
  }
  return {
    activeSessions: hasActiveVoiceTableCache,
    recoveryExceptions: hasRecoveryExceptionsTableCache
  };
}

function resetVoiceTableCapabilities() {
  hasActiveVoiceTableCache = null;
  hasRecoveryExceptionsTableCache = null;
}

async function upsertActiveVoiceSession({
  guildId,
  userId,
  cycleId,
  channelId,
  username,
  isEligible,
  hasCam,
  status = 'active',
  addVoiceSeconds = 0,
  addCamSeconds = 0,
  recoveryNote = ''
}, clientOverride = null) {
  const { activeSessions } = await supportsVoiceTables();
  if (!activeSessions) return false;

  await query(
    `INSERT INTO active_voice_sessions (
       guild_id, user_id, cycle_id, channel_id, username,
       session_start_at, last_checkpoint_at,
       accumulated_voice_seconds, accumulated_cam_seconds,
       is_eligible, has_cam, status, recovery_note, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), $6, $7, $8, $9, $10, $11, NOW())
     ON CONFLICT (guild_id, user_id)
     DO UPDATE SET
       cycle_id = EXCLUDED.cycle_id,
       channel_id = EXCLUDED.channel_id,
       username = EXCLUDED.username,
       last_checkpoint_at = NOW(),
       accumulated_voice_seconds = active_voice_sessions.accumulated_voice_seconds + EXCLUDED.accumulated_voice_seconds,
       accumulated_cam_seconds = active_voice_sessions.accumulated_cam_seconds + EXCLUDED.accumulated_cam_seconds,
       is_eligible = EXCLUDED.is_eligible,
       has_cam = EXCLUDED.has_cam,
       status = EXCLUDED.status,
       recovery_note = CASE WHEN EXCLUDED.recovery_note <> '' THEN EXCLUDED.recovery_note ELSE active_voice_sessions.recovery_note END,
       updated_at = NOW()`,
    [
      guildId,
      userId,
      cycleId,
      channelId,
      username || 'Unknown',
      addVoiceSeconds,
      addCamSeconds,
      Boolean(isEligible),
      Boolean(hasCam),
      status,
      recoveryNote || ''
    ],
    clientOverride
  );
  return true;
}

async function removeActiveVoiceSession(guildId, userId, clientOverride = null) {
  const { activeSessions } = await supportsVoiceTables();
  if (!activeSessions) return false;

  await query(
    `DELETE FROM active_voice_sessions
     WHERE guild_id = $1 AND user_id = $2`,
    [guildId, userId],
    clientOverride
  );
  return true;
}

async function listActiveVoiceSessions(guildId = null) {
  const { activeSessions } = await supportsVoiceTables();
  if (!activeSessions) return [];

  const sql = guildId
    ? `SELECT * FROM active_voice_sessions WHERE guild_id = $1 ORDER BY updated_at ASC`
    : `SELECT * FROM active_voice_sessions ORDER BY updated_at ASC`;
  const res = await query(sql, guildId ? [guildId] : []);
  return res.rows.map(row => ({
    guildId: row.guild_id,
    userId: row.user_id,
    cycleId: row.cycle_id,
    channelId: row.channel_id,
    username: row.username || 'Unknown',
    sessionStartAt: row.session_start_at,
    lastCheckpointAt: row.last_checkpoint_at,
    accumulatedVoiceSeconds: Number(row.accumulated_voice_seconds || 0),
    accumulatedCamSeconds: Number(row.accumulated_cam_seconds || 0),
    isEligible: Boolean(row.is_eligible),
    hasCam: Boolean(row.has_cam),
    status: row.status,
    recoveryNote: row.recovery_note || ''
  }));
}

async function recordRecoveryException({
  guildId,
  userId,
  username,
  channelId = null,
  gapStartAt,
  gapEndAt,
  gapSeconds,
  reason
}) {
  const { recoveryExceptions } = await supportsVoiceTables();
  if (!recoveryExceptions) return false;

  await query(
    `INSERT INTO voice_recovery_exceptions (
       guild_id, user_id, username, channel_id, gap_start_at, gap_end_at, gap_seconds, reason
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      guildId,
      userId,
      username || 'Unknown',
      channelId,
      gapStartAt,
      gapEndAt,
      Math.max(0, Math.floor(gapSeconds || 0)),
      reason
    ]
  );
  return true;
}

module.exports = {
  resetVoiceTableCapabilities,
  supportsVoiceTables,
  upsertActiveVoiceSession,
  removeActiveVoiceSession,
  listActiveVoiceSessions,
  recordRecoveryException
};

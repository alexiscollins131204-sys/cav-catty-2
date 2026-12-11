const { query, hasTable } = require('../pool');
const { withTransaction } = require('../transaction');
const { getTimeframeFilter } = require('../../competition/dateHelper');

let hasProcessedChatTableCache = null;

async function supportsChatIdempotencyTable() {
  if (hasProcessedChatTableCache === true) return true;
  const exists = await hasTable('processed_chat_events').catch(() => false);
  if (exists) hasProcessedChatTableCache = true;
  return exists;
}

function resetCapabilitiesCache() {
  hasProcessedChatTableCache = null;
}

async function countCompetitionStatsForCycle(guildId, cycleId) {
  const res = await query(
    `SELECT COUNT(*)::int AS total
     FROM competition_stats
     WHERE guild_id = $1 AND cycle_id = $2`,
    [guildId, cycleId]
  );
  return res.rows[0]?.total || 0;
}

async function backfillDailyMonthToCycle(guildId, monthKey, cycleId) {
  const res = await query(
    `INSERT INTO competition_stats (user_id, guild_id, cycle_id, username, message_count, voice_duration, voice_cam_duration)
     SELECT
       user_id,
       guild_id,
       $3 AS cycle_id,
       MAX(username) AS username,
       SUM(message_count)::int AS message_count,
       SUM(voice_duration)::int AS voice_duration,
       SUM(voice_cam_duration)::int AS voice_cam_duration
     FROM daily_stats
     WHERE guild_id = $1 AND stat_date LIKE $2
     GROUP BY user_id, guild_id
     ON CONFLICT (user_id, guild_id, cycle_id) DO NOTHING`,
    [guildId, `${monthKey}%`, cycleId]
  );
  return res.rowCount || 0;
}

/**
 * Atomically record 1 valid chat message inside a PostgreSQL transaction.
 * When `messageId` is provided and `processed_chat_events` exists, enforces strict DB-level idempotency
 * so duplicated deliveries across restarts/replays never double count.
 */
async function incrementChatMessage({ guildId, userId, username, dateStr, cycleId, messageId = null }) {
  const useIdempotency = Boolean(messageId) && await supportsChatIdempotencyTable();

  return withTransaction(async client => {
    if (useIdempotency) {
      const claim = await client.query(
        `INSERT INTO processed_chat_events (message_id, guild_id, user_id, stat_date, cycle_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (message_id) DO NOTHING
         RETURNING message_id`,
        [messageId, guildId, userId, dateStr, cycleId]
      );
      if (claim.rowCount === 0) {
        return { duplicate: true };
      }
    }

    await client.query(
      `INSERT INTO daily_stats (user_id, guild_id, username, stat_date, message_count)
       VALUES ($1, $2, $3, $4, 1)
       ON CONFLICT (user_id, guild_id, stat_date)
       DO UPDATE SET
         message_count = daily_stats.message_count + 1,
         username = EXCLUDED.username`,
      [userId, guildId, username, dateStr]
    );

    await client.query(
      `INSERT INTO competition_stats (user_id, guild_id, cycle_id, username, message_count)
       VALUES ($1, $2, $3, $4, 1)
       ON CONFLICT (user_id, guild_id, cycle_id)
       DO UPDATE SET
         message_count = competition_stats.message_count + 1,
         username = EXCLUDED.username`,
      [userId, guildId, cycleId, username]
    );

    return { duplicate: false };
  }, { retryTransient: useIdempotency });
}

/**
 * Atomically persist a batch of voice & cam seconds to BOTH daily_stats and competition_stats
 * inside one PostgreSQL transaction so they can never drift out of sync.
 */
async function incrementVoiceBatch(entries, dateStr, clientOverride = null) {
  if (!entries || entries.length === 0) return;

  const userIds = [];
  const guildIds = [];
  const cycleIds = [];
  const usernames = [];
  const voiceSecs = [];
  const camSecs = [];

  for (const item of entries) {
    if ((item.voiceSeconds || 0) <= 0 && (item.camSeconds || 0) <= 0) continue;
    if (!item.cycleId) {
      throw new Error('cycleId is required for incrementVoiceBatch entry');
    }
    userIds.push(item.userId);
    guildIds.push(item.guildId);
    cycleIds.push(item.cycleId);
    usernames.push(item.username || 'Unknown');
    voiceSecs.push(item.voiceSeconds);
    camSecs.push(item.camSeconds);
  }

  if (userIds.length === 0) return;

  const execInTx = async client => {
    await client.query(
      `INSERT INTO daily_stats (user_id, guild_id, username, stat_date, voice_duration, voice_cam_duration)
       SELECT u, g, MAX(n), $4, SUM(v)::int, SUM(c)::int
       FROM UNNEST($1::text[], $2::text[], $3::text[], $5::int[], $6::int[]) AS t(u, g, n, v, c)
       GROUP BY u, g
       ON CONFLICT (user_id, guild_id, stat_date)
       DO UPDATE SET
         voice_duration = daily_stats.voice_duration + EXCLUDED.voice_duration,
         voice_cam_duration = daily_stats.voice_cam_duration + EXCLUDED.voice_cam_duration,
         username = EXCLUDED.username`,
      [userIds, guildIds, usernames, dateStr, voiceSecs, camSecs]
    );

    await client.query(
      `INSERT INTO competition_stats (user_id, guild_id, cycle_id, username, voice_duration, voice_cam_duration)
       SELECT u, g, cy, MAX(n), SUM(v)::int, SUM(c)::int
       FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::int[]) AS t(u, g, cy, n, v, c)
       GROUP BY u, g, cy
       ON CONFLICT (user_id, guild_id, cycle_id)
       DO UPDATE SET
         voice_duration = competition_stats.voice_duration + EXCLUDED.voice_duration,
         voice_cam_duration = competition_stats.voice_cam_duration + EXCLUDED.voice_cam_duration,
         username = EXCLUDED.username`,
      [userIds, guildIds, cycleIds, usernames, voiceSecs, camSecs]
    );
  };

  if (clientOverride) {
    await execInTx(clientOverride);
    return;
  }

  await withTransaction(execInTx, { retryTransient: false });
}

async function getCompetitionStatsByCycle(guildId, cycleId) {
  const res = await query(
    `SELECT user_id, username, message_count, voice_duration, voice_cam_duration
     FROM competition_stats
     WHERE guild_id = $1 AND cycle_id = $2`,
    [guildId, cycleId]
  );

  return res.rows.map(row => ({
    userId: row.user_id,
    username: row.username || 'Unknown',
    messageCount: Number(row.message_count || 0),
    voiceDuration: Number(row.voice_duration || 0),
    voiceCamDuration: Number(row.voice_cam_duration || 0)
  }));
}

function buildDailyTimeframeWhere(timeframe, startParamIndex) {
  const filter = getTimeframeFilter(timeframe);
  if (filter.type === 'exact') {
    return { clause: `stat_date = $${startParamIndex}`, params: [filter.value] };
  }
  if (filter.type === 'in') {
    return { clause: `stat_date = ANY($${startParamIndex}::text[])`, params: [filter.values] };
  }
  if (filter.type === 'prefix') {
    return { clause: `stat_date LIKE $${startParamIndex}`, params: [`${filter.prefix}%`] };
  }
  return { clause: 'TRUE', params: [] };
}

async function getDailyUserAggregate(guildId, userId, timeframe) {
  const tf = buildDailyTimeframeWhere(timeframe, 3);
  const res = await query(
    `SELECT
       COALESCE(SUM(message_count), 0)::int AS total_messages,
       COALESCE(SUM(voice_duration), 0)::int AS total_voice,
       COALESCE(SUM(voice_cam_duration), 0)::int AS total_cam
     FROM daily_stats
     WHERE guild_id = $1 AND user_id = $2 AND ${tf.clause}`,
    [guildId, userId, ...tf.params]
  );
  const row = res.rows[0];
  return {
    totalMessages: Number(row?.total_messages || 0),
    totalVoice: Number(row?.total_voice || 0),
    totalCam: Number(row?.total_cam || 0)
  };
}

async function getDailyGuildAggregates(guildId, timeframe) {
  const tf = buildDailyTimeframeWhere(timeframe, 2);
  const res = await query(
    `SELECT
       user_id,
       COALESCE(SUM(message_count), 0)::int AS total_messages,
       COALESCE(SUM(voice_duration), 0)::int AS total_voice,
       COALESCE(SUM(voice_cam_duration), 0)::int AS total_cam
     FROM daily_stats
     WHERE guild_id = $1 AND ${tf.clause}
     GROUP BY user_id`,
    [guildId, ...tf.params]
  );

  return res.rows.map(row => ({
    userId: row.user_id,
    totalMessages: Number(row.total_messages || 0),
    totalVoice: Number(row.total_voice || 0),
    totalCam: Number(row.total_cam || 0)
  }));
}

async function pruneOldProcessedChatEvents(daysToKeep = 14) {
  if (!(await supportsChatIdempotencyTable())) return 0;
  const res = await query(
    `DELETE FROM processed_chat_events
     WHERE processed_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [daysToKeep]
  );
  return res.rowCount || 0;
}

module.exports = {
  resetCapabilitiesCache,
  supportsChatIdempotencyTable,
  countCompetitionStatsForCycle,
  backfillDailyMonthToCycle,
  incrementChatMessage,
  incrementVoiceBatch,
  getCompetitionStatsByCycle,
  buildDailyTimeframeWhere,
  getDailyUserAggregate,
  getDailyGuildAggregates,
  pruneOldProcessedChatEvents
};

const constants = require('./constants');

function parseIdList(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
}

function parseIntBounded(raw, fallback, { name, min = 0, max = Number.MAX_SAFE_INTEGER, errors }) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (Number.isNaN(parsed) || parsed < min || parsed > max) {
    errors.push(`${name} must be an integer between ${min} and ${max} (received "${raw}").`);
    return fallback;
  }
  return parsed;
}

function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate and build typed application configuration from environment variables.
 * Never logs secrets. Throws a readable diagnostic error on invalid required fields when strict=true.
 */
function loadConfig(env = process.env, { requireDiscord = true, requireDb = true } = {}) {
  const errors = [];

  const discordToken = (env.DISCORD_TOKEN || '').trim();
  const clientId = (env.CLIENT_ID || '').trim();
  const guildId = (env.GUILD_ID || '').trim();
  const databaseUrl = (env.DATABASE_URL || '').trim();
  const pgHost = (env.PGHOST || '').trim();
  const pgDatabase = (env.PGDATABASE || '').trim();
  const pgUser = (env.PGUSER || '').trim();
  const pgSchema = (env.PG_SCHEMA || 'public').trim();

  if (requireDiscord) {
    if (!discordToken) errors.push('DISCORD_TOKEN is required.');
    if (!clientId) errors.push('CLIENT_ID is required.');
  }

  if (requireDb && !databaseUrl && (!pgHost || !pgDatabase || !pgUser)) {
    errors.push('DATABASE_URL (or PGHOST + PGDATABASE + PGUSER) is required.');
  }

  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pgSchema)) {
    errors.push(`PG_SCHEMA must be a valid PostgreSQL identifier (received "${pgSchema}").`);
  }

  const timeZone = (env.TIMEZONE || 'Asia/Ho_Chi_Minh').trim();
  if (!isValidTimeZone(timeZone)) {
    errors.push(`TIMEZONE "${timeZone}" is not a valid IANA timezone.`);
  }

  const port = parseIntBounded(env.PORT, 3000, { name: 'PORT', min: 1, max: 65535, errors });
  const announceHour = parseIntBounded(env.ANNOUNCE_HOUR, 23, { name: 'ANNOUNCE_HOUR', min: 0, max: 23, errors });
  const announceMinute = parseIntBounded(env.ANNOUNCE_MINUTE, 59, { name: 'ANNOUNCE_MINUTE', min: 0, max: 59, errors });
  const chatSpamThreshold = parseIntBounded(env.CHAT_SPAM_THRESHOLD, 4, { name: 'CHAT_SPAM_THRESHOLD', min: 1, max: 100, errors });
  const chatSpamWindowSec = parseIntBounded(env.CHAT_SPAM_WINDOW_SECONDS, 10, { name: 'CHAT_SPAM_WINDOW_SECONDS', min: 1, max: 3600, errors });
  const chatSpamCooldownSec = parseIntBounded(env.CHAT_SPAM_COOLDOWN_SECONDS, 10, { name: 'CHAT_SPAM_COOLDOWN_SECONDS', min: 1, max: 3600, errors });
  const voiceSyncIntervalSec = parseIntBounded(env.VOICE_SYNC_INTERVAL_SECONDS, 30, { name: 'VOICE_SYNC_INTERVAL_SECONDS', min: 5, max: 600, errors });

  if (errors.length > 0) {
    const err = new Error(`Invalid environment configuration:\n- ${errors.join('\n- ')}`);
    err.isFatalConfig = true;
    err.validationErrors = errors;
    throw err;
  }

  const rawExcludedRoles = (env.EXCLUDED_ROLE_IDS || '').trim() || constants.DEFAULT_EXCLUDED_ROLE_IDS;
  const rawLeaderboardRoles = (env.LEADERBOARD_ALLOWED_ROLE_IDS || '').trim() || constants.DEFAULT_LEADERBOARD_ALLOWED_ROLE_IDS;
  const rawIgnoredTextChannels = (env.IGNORED_TEXT_CHANNEL_IDS || '').trim() || constants.DEFAULT_IGNORED_TEXT_CHANNEL_IDS;

  return {
    DISCORD_TOKEN: discordToken,
    CLIENT_ID: clientId,
    GUILD_ID: guildId,
    DATABASE_URL: databaseUrl,
    PG_SSL: env.PG_SSL,
    PG_SCHEMA: pgSchema,
    PGHOST: pgHost || 'localhost',
    PGPORT: Number.parseInt(env.PGPORT || '5432', 10),
    PGDATABASE: pgDatabase || 'cav_catty',
    PGUSER: pgUser || 'postgres',
    PGPASSWORD: env.PGPASSWORD || '',
    PORT: port,

    BOT_NAME: constants.BOT_NAME,
    TIMEZONE: timeZone,
    ANNOUNCE_CHANNEL_ID: (env.ANNOUNCE_CHANNEL_ID || '').trim(),
    ANNOUNCE_HOUR: announceHour,
    ANNOUNCE_MINUTE: announceMinute,

    CHAT_SPAM_THRESHOLD: chatSpamThreshold,
    CHAT_SPAM_WINDOW_MS: chatSpamWindowSec * 1000,
    CHAT_SPAM_COOLDOWN_MS: chatSpamCooldownSec * 1000,

    VOICE_POINTS_PER_MINUTE: constants.VOICE_POINTS_PER_MINUTE,
    VOICE_CAM_MULTIPLIER: constants.VOICE_CAM_MULTIPLIER,
    VOICE_SYNC_INTERVAL_MS: voiceSyncIntervalSec * 1000,

    FINAL_RACE_POINTS: constants.FINAL_RACE_POINTS,
    PRIZES: [
      (env.PRIZE_TOP1 || '200.000').trim(),
      (env.PRIZE_TOP2 || '90.000').trim(),
      (env.PRIZE_TOP3 || '40.000').trim()
    ],

    IGNORED_TEXT_CHANNEL_IDS: new Set(parseIdList(rawIgnoredTextChannels)),
    IGNORED_VOICE_CHANNEL_IDS: new Set(parseIdList(env.IGNORED_VOICE_CHANNEL_IDS)),
    EXCLUDED_ROLE_IDS: new Set(parseIdList(rawExcludedRoles)),
    LEADERBOARD_ALLOWED_ROLE_IDS: new Set(parseIdList(rawLeaderboardRoles)),
    DISCORD_DEBUG: (env.DISCORD_DEBUG || 'false').toLowerCase() === 'true'
  };
}

let cachedConfig = null;

function getConfig(options = {}) {
  if (!cachedConfig) {
    cachedConfig = loadConfig(process.env, options);
  }
  return cachedConfig;
}

function resetConfigCache() {
  cachedConfig = null;
}

module.exports = {
  parseIdList,
  isValidTimeZone,
  loadConfig,
  getConfig,
  resetConfigCache
};

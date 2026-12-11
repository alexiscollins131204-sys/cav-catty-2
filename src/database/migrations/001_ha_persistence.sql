-- 001_ha_persistence.sql
-- Additive-only migration for CAV Catty 2.0 High-Availability persistence,
-- idempotent chat tracking, persistent voice sessions, settlement auditability, and incident logs.
-- Zero modifications or drops on existing tables (daily_stats, competition_stats, guild_state, monthly_results).

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- DB-backed Chat idempotency table (prevents double counting across restarts & Gateway replays)
CREATE TABLE IF NOT EXISTS processed_chat_events (
  message_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  cycle_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_processed_chat_events_processed_at
  ON processed_chat_events (processed_at);

-- Persistent active Voice session checkpoints (allows recovery & gap reconciliation on restart)
CREATE TABLE IF NOT EXISTS active_voice_sessions (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cycle_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT 'Unknown',
  session_start_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_checkpoint_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accumulated_voice_seconds INTEGER NOT NULL DEFAULT 0,
  accumulated_cam_seconds INTEGER NOT NULL DEFAULT 0,
  is_eligible BOOLEAN NOT NULL DEFAULT TRUE,
  has_cam BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active',
  recovery_note TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_active_voice_sessions_status
  ON active_voice_sessions (guild_id, status);

-- Explicit exception log for uncertain offline voice intervals (never fabricates offline time)
CREATE TABLE IF NOT EXISTS voice_recovery_exceptions (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT 'Unknown',
  channel_id TEXT,
  gap_start_at TIMESTAMPTZ NOT NULL,
  gap_end_at TIMESTAMPTZ NOT NULL,
  gap_seconds INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_voice_recovery_exceptions_guild
  ON voice_recovery_exceptions (guild_id, created_at DESC);

-- Idempotent settlement workflow ledger (prevents duplicate announcements/prizes on partial failure)
CREATE TABLE IF NOT EXISTS settlement_jobs (
  guild_id TEXT NOT NULL,
  cycle_id TEXT NOT NULL,
  month_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  announcement_sent BOOLEAN NOT NULL DEFAULT FALSE,
  result_archived BOOLEAN NOT NULL DEFAULT FALSE,
  state_advanced BOOLEAN NOT NULL DEFAULT FALSE,
  announce_channel_id TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, cycle_id)
);

-- Gateway & outage incident history
CREATE TABLE IF NOT EXISTS gateway_incidents (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT,
  incident_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  last_ready_at TIMESTAMPTZ,
  last_chat_at TIMESTAMPTZ,
  last_voice_checkpoint_at TIMESTAMPTZ,
  rate_limit_details JSONB,
  recovery_outcome TEXT,
  reconciliation_status TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS idx_gateway_incidents_started
  ON gateway_incidents (started_at DESC);

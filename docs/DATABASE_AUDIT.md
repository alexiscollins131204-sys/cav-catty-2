# CAV Catty – Read-Only PostgreSQL Database Audit (Phase A)

> Audit performed strictly read-only (`SELECT` only) against production Supabase PostgreSQL (`PostgreSQL 17.12 on aarch64-unknown-linux-gnu`). Zero schema or data modifications were executed.

## 1. Existing Production Schema (`public`)

### Table 1: `daily_stats`
Tracks per-day Chat & Voice interaction totals per user per guild. Supports `/textleaderboard` & `/voiceleaderboard` timeframe filters (`today`, `week`, `year`, `all`) and `/checkuser` non-month ranges.

| Column | Type | Nullable | Default | Notes |
| --- | --- | --- | --- | --- |
| `user_id` | `text` | NO | — | Discord User Snowflake |
| `guild_id` | `text` | NO | — | Discord Guild Snowflake |
| `username` | `text` | NO | `'Unknown'::text` | Cached Discord username |
| `stat_date` | `text` | NO | — | `YYYY-MM-DD` (`Asia/Ho_Chi_Minh`) |
| `message_count` | `integer` | NO | `0` | Valid chat points on `stat_date` |
| `voice_duration` | `integer` | NO | `0` | Total eligible voice seconds on `stat_date` |
| `voice_cam_duration` | `integer` | NO | `0` | Eligible full-cam (x2) bonus seconds (subset of `voice_duration`) |

- **Primary Key:** `daily_stats_pkey (user_id, guild_id, stat_date)`
- **Index:** `idx_daily_stats_guild_date (guild_id, stat_date)`

### Table 2: `competition_stats`
Tracks active & historical monthly race totals keyed by `cycle_id`. Supports `month` standings, `/checkuser`, and monthly settlement.

| Column | Type | Nullable | Default | Notes |
| --- | --- | --- | --- | --- |
| `user_id` | `text` | NO | — | Discord User Snowflake |
| `guild_id` | `text` | NO | — | Discord Guild Snowflake |
| `cycle_id` | `text` | NO | — | Competition cycle (e.g. `2026-12` or `2026-12#<ts>`) |
| `username` | `text` | NO | `'Unknown'::text` | Cached Discord username |
| `message_count` | `integer` | NO | `0` | Total valid chat messages in cycle |
| `voice_duration` | `integer` | NO | `0` | Total eligible voice seconds in cycle |
| `voice_cam_duration` | `integer` | NO | `0` | Total full-cam (x2) bonus seconds in cycle |

- **Primary Key:** `competition_stats_pkey (user_id, guild_id, cycle_id)`
- **Index:** `idx_comp_stats_guild_cycle (guild_id, cycle_id)`

### Table 3: `guild_state`
Stores the active competition cycle and announcement channel configuration per guild.

| Column | Type | Nullable | Default | Notes |
| --- | --- | --- | --- | --- |
| `guild_id` | `text` | NO | — | **Primary Key** |
| `active_month` | `text` | NO | — | `YYYY-MM` |
| `active_cycle_id` | `text` | NO | — | Active `cycle_id` in `competition_stats` |
| `last_announced_month` | `text` | YES | `null` | Month key last finalized (`YYYY-MM`) |
| `announce_channel_id` | `text` | NO | `''::text` | Target channel for monthly settlement post |
| `updated_at` | `timestamptz` | NO | `now()` | Last update timestamp |

### Table 4: `monthly_results`
Stores archived monthly standings, Final winners, and exact sent announcement text.

| Column | Type | Nullable | Default | Notes |
| --- | --- | --- | --- | --- |
| `guild_id` | `text` | NO | — | Composite PK part 1 |
| `cycle_id` | `text` | NO | — | Composite PK part 2 |
| `month_key` | `text` | NO | — | `YYYY-MM` |
| `announced_at` | `timestamptz` | NO | `now()` | Settlement timestamp |
| `top_voice` | `jsonb` | NO | `'[]'::jsonb` | Top 3 Voice Finalists |
| `top_chat` | `jsonb` | NO | `'[]'::jsonb` | Top 3 Chat Finalists |
| `top_final` | `jsonb` | NO | `'[]'::jsonb` | Top 3 Overall Final Winners |
| `announcement_text` | `text` | NO | `''::text` | Rendered Vietnamese announcement |

- **Primary Key:** `monthly_results_pkey (guild_id, cycle_id)`
- **Index:** `idx_monthly_results_guild_announced (guild_id, announced_at DESC)`

## 2. Production Baseline Snapshot (Collected Read-Only)

| Metric | Production Baseline Value |
| --- | --- |
| Active guild (`guild_state`) | `1` row (`guild_id = 1252662244144058450`, `active_month = 2026-12`, `active_cycle_id = 2026-12`, `last_announced_month = null`, `announce_channel_id = 1306953476558815302`) |
| `competition_stats` rows | `66` rows (`66` distinct members) |
| `daily_stats` rows | `169` rows (`66` distinct members across `2026-12-01`, `2026-12-04`..`2026-12-08`) |
| `monthly_results` rows | `0` rows |
| `competition_stats` Chat total | `3,805` messages |
| `competition_stats` Voice total | `3,213,173` seconds |
| `competition_stats` Cam total | `876,920` seconds |
| `daily_stats` Chat total | `3,805` messages |
| `daily_stats` Voice total | `3,212,923` seconds |
| `daily_stats` Cam total | `876,870` seconds |

### Discovered Data-Integrity Discrepancy (Non-blocking, Historic)
10 members show a fixed `+25s` voice difference (and 2 of them `+25s` cam) between `competition_stats` and `daily_stats` (total `250s` voice / `50s` cam). Root cause: `statsRepo.js` issued `daily_stats` and `competition_stats` writes via `Promise.all` without a PostgreSQL transaction, causing one partial batch failure/shutdown interruption. Wrap all dual-table increments in transactions going forward without modifying historical `public` totals.

## 3. Compatibility & Additive Migration Strategy

All 4 `public` tables remain untouched in name and column definitions. New persistence capabilities (`schema_migrations`, `processed_chat_events`, `active_voice_sessions`, `voice_recovery_exceptions`, `settlement_jobs`, `gateway_incidents`) will be introduced strictly via **additive** tables in versioned SQL migrations (`src/database/migrations/001_ha_persistence.sql`), applied only after staging verification and explicit production approval.

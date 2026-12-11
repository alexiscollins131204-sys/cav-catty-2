# CAV Catty 2.0 — Test & Verification Report

Generated: 2026-12-11 (UTC+7)

## 1. Automated Verification Summary

| Suite | Command | Result | Passed | Failed | Skipped | Duration |
|---|---|---|---|---|---|---|
| JS Syntax Check (`src/**`, `scripts/**`) | `node --check` | PASS | All files | 0 | 0 | < 2s |
| Unit & Fault-Recovery Integration | `npm test` | PASS | 18 | 0 | 0 | 1,823.30ms |
| PostgreSQL Staging Rehearsal (`cav_catty_staging`) | `npm run test:staging` | PASS | 1 | 0 | 0 | 16,441.21ms |
| Read-Only Production Baseline Check (`public`) | `npm run verify:db` | PASS | Identical baseline | 0 | 0 | < 2s |

## 2. Observed Unit & Fault Recovery Cases (`npm test`)

1. `loadConfig validates required credentials, bounds, and IANA timezone` — PASS
2. `classifyError distinguishes 429, 401, 4014 disallowed intents, 403, transient network, and fatal config` — PASS
3. `InvalidRequestTracker tracks 10m invalid requests while excluding shared-scope 429 and tracking Retry-After` — PASS
4. `gatewayMonitor enforces single-flight login, respects 429 Retry-After, stops on 401/4014, and emits READY/Resume hooks` — PASS
5. `rolePermissions allows Moderator role only on /textleaderboard & /voiceleaderboard and flags No Racing` — PASS
6. `createInteractionDispatcher handles accessChecker failure inside try/catch, /rules cooldown, and avoids double reply` — PASS
7. `createShutdownManager executes hooks once cleanly and respects concurrency` — PASS
8. `health server returns 200 on liveness / and accurate 503 vs 200 on /health and /ping without Gateway probes` — PASS
9. `calculateCompetitionStandings applies chat 1pt, voice 1pt/min + cam x2, and 5/3/1 Final scoring` — PASS
10. `voice eligibility and cam bonus match all 4 Discord audio/video rules + No Racing + AFK` — PASS
11. `isMessageChannelIgnored excludes #bot-owo, #spam-bot, and threads inside them` — PASS
12. `ChatAntiSpam enforces 4 messages per 10s sliding window` — PASS
13. `EventDeduplicator and EventProcessingQueue serialize per-lane tasks and drop duplicates` — PASS
14. `getNowParts resolves Asia/Ho_Chi_Minh date, monthKey, and leap-year lastDayOfMonth accurately` — PASS
15. `PNG renderers produce valid PNG buffers and preserve Total / No-cam / On-cam format` — PASS
16. `computeCheckUserStats reflects accurate chatFinalPoints/voiceFinalPoints and pauses No Racing` — PASS
17. `shouldTriggerMonthlyFinalize fires only at >= 23:59 on last day or after missed month rollover` — PASS
18. `Fault Recovery Integration Suite: disconnects, restarts, DB outage, settlement crash recovery, duplicates, and concurrency` — PASS

## 3. PostgreSQL Staging Rehearsal (`npm run test:staging`)

Executed against live PostgreSQL instance inside strictly isolated schema `cav_catty_staging` (no fallback to `public`):
- Baseline schema creation (`daily_stats`, `competition_stats`, `guild_state`, `monthly_results`).
- HA migration `001_ha_persistence.sql` executed twice -> first pass applied `001_ha_persistence.sql`, second pass skipped idempotently (`applied: []`).
- Distributed PostgreSQL Advisory Leader Lock (`acquireGatewayLeaderLock`) blocked a second overlapping worker and cleanly transferred leadership on `release()`.
- Persisted `429 Retry-After` cooldown (`gateway_incidents.rate_limit_details.retryAfterUntil`) survived simulated restarts via `getActiveRateLimitCooldown()` and resolved via `resolveOpenRateLimitIncidents()`.
- Transactional chat write (`incrementChatMessage`) + duplicate `message_id` blocked via `processed_chat_events`.
- Transactional batch voice write (`incrementVoiceBatch`) kept `daily_stats` and `competition_stats` strictly equal (`180s` voice, `60s` cam).
- Active voice checkpoint (`active_voice_sessions`) & recovery exception audit (`voice_recovery_exceptions`) verified.
- End-of-month settlement (`finalizeAndResetMonth`) rendered the monthly final PNG card cleanly, archived `monthly_results`, rolled `guild_state.active_cycle_id` cleanly, and completed `settlement_jobs`.
- Logical backup (`scripts/backupDb.js`) and restore (`scripts/restoreDb.js`) verified against `cav_catty_staging`, followed by clean schema teardown (`DROP SCHEMA IF EXISTS "cav_catty_staging" CASCADE`).

## 4. Production Read-Only Integrity Check (`schema = public`)

Observed via `scripts/verifyDbCompare.js` against `public`:
- `daily_stats`: 169 rows, 66 distinct users, 3,805 messages, 3,212,923s voice, 876,870s cam
- `competition_stats`: 66 rows, 66 distinct users, 3,805 messages, 3,213,173s voice, 876,920s cam
- `guild_state`: `guild_id = 1252662244144058450`, `active_month = 2026-12`, `active_cycle_id = 2026-12`, `last_announced_month = null`, `announce_channel_id = 1306953476558815302`
- `monthly_results`: 0 rows

Production `public` schema remained 100% untouched.

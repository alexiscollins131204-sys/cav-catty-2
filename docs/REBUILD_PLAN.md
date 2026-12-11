# CAV Catty 2.0 – Rebuild Plan

## Phase A – Read-Only Audit (Completed)
- Audited `grindguard/` codebase, `package-lock.json`, `.env` keys (no secrets exposed), git history (`d73063b`..`d53d185`), and live PostgreSQL `public` schema + baseline counts.
- Produced `docs/CURRENT_SYSTEM_AUDIT.md`, `docs/DATABASE_AUDIT.md`, `docs/GATEWAY_INCIDENT_ANALYSIS.md`, and `docs/REBUILD_PLAN.md`.

## Phase B – Isolated Modular Rebuild (`cav-catty-2/`)
Build the full modular architecture in `cav-catty-2/` while keeping `grindguard/` untouched as rollback reference:
1. **`src/config/`** (`env.js`, `constants.js`): Strict startup validation for tokens, guild/channel/role IDs, timezone (`Intl.DateTimeFormat`), numeric limits, and prizes.
2. **`src/database/`** (`pool.js`, `transaction.js`, `migrationRunner.js`, `migrations/001_ha_persistence.sql`, `repositories/`):
   - Support isolated staging testing via `PG_SCHEMA` (without touching `public`).
   - Transactional chat & voice increments, DB-level `processed_chat_events` idempotency, persistent `active_voice_sessions`, `voice_recovery_exceptions`, atomic `settlement_jobs` + `monthly_results`, and `gateway_incidents` persistence.
3. **`src/core/`** (`errorClassifier.js`, `gatewayMonitor.js`, `client.js`, `eventHandler.js`, `commandHandler.js`, `shutdownManager.js`):
   - Single-flight login controller, strict `429` `Retry-After` backoff (plus jitter only on transient network failures without `Retry-After`), `401`/`4004`/`4014` fatal halt, state machine (`PROCESS_ALIVE` .. `AUTHENTICATION_FAILED`), bounded graceful shutdown (`SIGTERM`/`SIGINT`), and unified command interaction `try/catch` boundary.
4. **`src/trackers/`** (`eventDeduplication.js`, `eventQueue.js`, `antiSpam.js`, `chatTracker.js`, `voiceTracker.js`, `sessionRecovery.js`):
   - Per-user sequential queue, RAM + PostgreSQL deduplication by `message.id`, persistent active voice checkpoints, startup & `shardResume` reconciliation recording uncertain offline gaps into `voice_recovery_exceptions` instead of inventing points.
5. **`src/competition/` & `src/rendering/` & `src/commands/` & `src/events/`:**
   - Preserve exact Chat/Voice/Cam/No-Racing/Final scoring rules, idempotent monthly settlement (`pending` -> `announced` -> `completed`), and `@napi-rs/canvas` Vietnamese dark PNG cards (`/textleaderboard`, `/voiceleaderboard`, `/checkuser`, `/rules`, `/competition`, `/resetall`).
6. **`src/jobs/` & `src/web/`:**
   - Single-registration `cronManager.js` (overlapping lock + DB idempotency), `healthMonitor.js`, and Express `/ping` reporting liveness, readiness, and independent tracking health without calling `/gateway/bot`.

## Phase C – Automated & Staging Testing
- Write unit, Gateway simulation (`429`, `401`, `403`, `4014`, `ECONNRESET`, `ETIMEDOUT`, disconnect/resume), fault-recovery, and PostgreSQL staging schema tests (without altering `public`).
- Run backup/restore rehearsal and record results in `docs/TEST_REPORT.md`.

## Phase D – Migration Preparation & Documentation
- Prepare `scripts/backupDb.js`, `scripts/restoreDb.js`, `scripts/runMigrations.js`, `scripts/verifyDbCompare.js`, `docs/DATABASE_BACKUP_RESTORE.md`, `docs/PRODUCTION_MIGRATION.md`, `docs/ROLLBACK_PLAN.md`, and `docs/OPERATIONS_RUNBOOK.md`.
- Stop before executing any production migration (`001_ha_persistence.sql` on `public`) and request explicit approval per policy.

# CAV Catty 2.0

Fault-tolerant Discord Monthly Interaction Competition Bot (Chat & Voice Leaderboard with PostgreSQL persistence).

## Architecture Overview

- **Single Login & Gateway Lifecycle (`src/core/gatewayMonitor.js`)**:
  - Single-flight `loginBot()` lock — zero custom `GET /gateway/bot` probes or restart loops.
  - Non-fatal startup watchdog (no `process.exit(1)` thrashing when Gateway is `Retry-After` limited).
  - Centralized HTTP `429` / `401` / `403` / `4004` / `4014` classification (`src/core/errorClassifier.js`).
  - Automatic Gateway `shardDisconnect` -> pause active voice timers & checkpoint to PostgreSQL -> `shardResume` -> `reconcileVoiceSessions`.
- **PostgreSQL Transactional Integrity (`src/database/`)**:
  - Atomic single-transaction writes across `daily_stats` + `competition_stats`.
  - Additive HA migration (`src/database/migrations/001_ha_persistence.sql`): `processed_chat_events`, `active_voice_sessions`, `voice_recovery_exceptions`, `settlement_jobs`, `gateway_incidents`.
  - Isolated `PG_SCHEMA` support so staging runs never touch production `public`.
- **Health & Operations (`src/jobs/healthMonitor.js`, `src/web/server.js`)**:
  - `GET /` & `GET /live`: HTTP `200` liveness check.
  - `GET /health` & `GET /ping`: HTTP `200` only when both Discord Gateway is `READY` and PostgreSQL is connected (`503` otherwise), without probing `/gateway/bot`.

## Commands

| Command | Access | Purpose |
|---|---|---|
| `/textleaderboard` | Above bot role, Guild Owner, or Moderator role | Top 10 Chat Leaderboard (PNG Card) |
| `/voiceleaderboard` | Above bot role, Guild Owner, or Moderator role | Top 10 Voice Leaderboard (PNG Card) |
| `/checkuser` | Above bot role or Guild Owner | Personal Chat & Voice stats + `No Racing` pause status |
| `/rules` | Everyone (15s cooldown for non-admins) | Monthly rules, Top 1/2/3 Final Prizes |
| `/competition` | Above bot role or Guild Owner | Monthly Admin Panel (`info`, `preview`, `setchannel`, `finalize`) |
| `/resetall` | Above bot role or Guild Owner | Force end-of-month settlement & cycle rollover |

## Scripts

```bash
npm start            # Run production bot
npm run deploy       # Register slash commands via CLIENT_ID (+ optional GUILD_ID)
npm test             # Run unit & fault-recovery integration tests
npm run test:staging # Run PostgreSQL staging schema & backup/restore tests
npm run test:db      # Verify PostgreSQL connectivity
npm run verify:db    # Print non-sensitive schema row counts and aggregates
```

For full documentation, see `docs/PRODUCTION_MIGRATION.md`, `docs/OPERATIONS_RUNBOOK.md`, and `docs/ROLLBACK_PLAN.md`.

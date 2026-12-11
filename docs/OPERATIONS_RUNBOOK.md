# Operations Runbook — CAV Catty 2.0

## 1. Health Endpoints (`src/web/server.js` & `src/jobs/healthMonitor.js`)

| Endpoint | Purpose | Success Status | Degraded / Unready Status |
|---|---|---|---|
| `GET /` or `GET /live` | Render / UptimeRobot HTTP Liveness | `200 OK` | `200 OK` while Node process is running |
| `GET /health` or `GET /ping` | True Service Readiness & Tracking State | `200 OK` (`discord.ready && database.connected`) | `503 Service Unavailable` |

> **Important:** Neither `/health` nor `/ping` ever calls Discord `GET /gateway/bot` or triggers `client.login()`. UptimeRobot pinging `/` keeps the Render container awake cleanly without proving Gateway status.

## 2. Incident Response Playbook

### A. HTTP 429 on `GET /gateway/bot` (`rateLimited: true`)
- Check `/health` -> `discord.retryAfterRemainingSeconds` and `discord.invalidRequests10m`.
- Query PostgreSQL `gateway_incidents` table for incident details (`cf-ray`, `scope`, `retryAfter`).
- **Do NOT restart the Render service manually** during active `Retry-After`; restarting triggers an extra `/gateway/bot` request on startup and prolongs Cloudflare/Discord rate limits.
- Wait until `Retry-After` expires, or confirm no duplicate service/local instance shares `DISCORD_TOKEN`.

### B. `4014 Disallowed Intents` / `401 Unauthorized` / `4004 Authentication Failed`
- `/health` reports `discord.state = "AUTHENTICATION_FAILED"` and `discord.authFailed = true`.
- Bot intentionally halts login retries so Discord does not ban the hosting IP for invalid requests (`10,000 / 10 min`).
- Fix:
  - For `4014`: enable **Message Content Intent** in Discord Developer Portal -> Bot -> Privileged Gateway Intents, then restart Render service cleanly once.
  - For `401` / `4004`: verify `DISCORD_TOKEN` and `CLIENT_ID` match the intended Bot Application in Render Environment, save changes to trigger one clean deploy.

### C. Gateway Disconnect (`shardDisconnect` -> `shardResume`)
- On disconnect, `pauseVoiceSessionsOnDisconnect()` flushes active elapsed seconds and freezes voice timers so offline time is never billed.
- On `shardResume` or cold restart `clientReady`, `reconcileVoiceSessions()` compares PostgreSQL `active_voice_sessions` with live `guild.voiceStates.cache` and records any uncertain offline gap >= 5s into `voice_recovery_exceptions` for transparent operator audit.

### D. End-of-Month Settlement & Manual Recovery
- Automatic settlement runs every minute via `node-cron` in `TIMEZONE` (`Asia/Ho_Chi_Minh`), triggering at `23:59` on the exact last calendar day of the month (plus startup catch-up if missed).
- If an administrator needs manual inspection or forced rollover:
  - `/competition action:preview` (dry-run announcement & winners)
  - `/competition action:info` (active cycle status & saved winners)
  - `/resetall` (force manual settlement or cycle reset)
- `settlement_jobs` guarantees Discord `@everyone` announcements are never sent twice for the same cycle even if a crash happened mid-settlement.

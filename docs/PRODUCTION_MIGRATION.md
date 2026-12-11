# Production Migration Plan — CAV Catty 2.0

> [!CAUTION]
> **Approval Gate:** Do NOT run database migrations against production `public`, switch Render repositories, or start the new runtime concurrently with an older active bot instance until the operator explicitly approves this plan and completes Steps 1–3 below.

## Pre-Flight Checklist

1. **Discord Developer Portal (`CLIENT_ID = 1579876632494346382` / `CATTY#4575`)**
   - Open Discord Developer Portal -> Application -> **Bot** -> **Privileged Gateway Intents**.
   - Toggle ON **Message Content Intent** (required; missing this causes Gateway Close `4014` `"Used disallowed intents"`).
   - Toggle ON **Server Members Intent** (recommended for reliable guild member & role resolution for `No Racing` / `Moderator`).
   - Confirm `DISCORD_TOKEN` in Render matches this exact Application, with no leading/trailing spaces.

2. **Single Instance Verification (Eliminates Gateway HTTP 429 & Split-Brain Tracking)**
   - Confirm any old `grindguard` / `cav-catty` background service or local process using the same Bot Token is **Suspended / Stopped**.
   - Ensure the Render Web Service runs **1 instance only** (never auto-scale >1 instance).

3. **Backup Existing Production PostgreSQL (`public`)**
   ```bash
   node scripts/verifyDbCompare.js --schema=public
   node scripts/backupDb.js --schema=public --out=backups/pre_migration_public.json
   ```

## Production Migration Steps (Requires Explicit Approval)

4. **Apply Strictly Additive HA Migration `001_ha_persistence.sql` on `public`**
   ```bash
   node scripts/runMigrations.js --schema=public --confirm-production
   ```
   This adds **only new tables** (`schema_migrations`, `processed_chat_events`, `active_voice_sessions`, `voice_recovery_exceptions`, `settlement_jobs`, `gateway_incidents`). Existing rows in `daily_stats`, `competition_stats`, `guild_state`, and `monthly_results` are NOT altered or deleted.

5. **Verify Production Counts Post-Migration**
   ```bash
   node scripts/verifyDbCompare.js --schema=public
   ```
   Confirm `daily_stats`, `competition_stats`, `guild_state`, and `monthly_results` counts remain identical to pre-migration counts.

6. **Register Slash Commands for New Application**
   ```bash
   npm run deploy
   ```
   Registers the 6 commands (`/textleaderboard`, `/voiceleaderboard`, `/checkuser`, `/rules`, `/competition`, `/resetall`) using `CLIENT_ID` and `GUILD_ID`.

7. **Configure Render Deployment to `cav-catty-2`**
   - Update Render service repository URL to `https://github.com/alexiscollins131204-sys/cav-catty-2` (`main` branch).
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/` (or `/live` for process liveness; monitor `/health` / `/ping` externally for Gateway readiness).
   - Verify required Environment Variables (`DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`, `DATABASE_URL`, `ANNOUNCE_CHANNEL_ID`, `TIMEZONE=Asia/Ho_Chi_Minh`).

8. **Go-Live Smoke Check**
   - Watch Render Logs for:
     - `✅ [Database] Đã kết nối PostgreSQL thành công (schema: public).`
     - `[GATEWAY] CONNECTING (attempt=1)`
     - `✅ CAV Catty (<tag>) đã đăng nhập và sẵn sàng!`
   - Query `/health` -> expect HTTP `200`, `discord.ready: true`, `database.connected: true`, `chat_tracking.status: "active"`, `voice_tracking.status: "active"`.
   - Test `/checkuser`, `/rules`, `/textleaderboard`, `/voiceleaderboard` in Discord.

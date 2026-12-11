# CAV Catty – Current System Audit (Phase A)

## 1. Repository & Runtime Verification

- **Audited Source Directory:** `grindguard/` (preserved intact as rollback reference)
- **Target Rebuild Directory:** `cav-catty-2/` (`https://github.com/alexiscollins131204-sys/cav-catty-2`)
- **Entry Point Verified:** `package.json` executes `"start": "node src/index.js"`. There is **no** `src/utils/index.js` in the repository; the application entrypoint is `src/index.js`.
- **Node.js Runtime Tested:** `v24.18.0` (Docker uses `FROM node:20-alpine` with `fontconfig` and `ttf-dejavu` for `@napi-rs/canvas` Vietnamese font rendering).

### Installed Dependencies (`package-lock.json`)

| Package | Version | Purpose |
| --- | --- | --- |
| `discord.js` | `14.26.3` | Discord Gateway & REST client (`@discordjs/rest` `2.6.1`, `@discordjs/ws` `1.2.3`) |
| `pg` | `8.23.1` | PostgreSQL pool & SQL client |
| `@napi-rs/canvas` | `1.2.1` | Server-side PNG leaderboard card renderer |
| `express` | `4.22.1` | Web server for `/` and `/ping` health endpoints |
| `node-cron` | `3.0.3` | Monthly settlement scheduler (`* * * * *`, `Asia/Ho_Chi_Minh`) |
| `dotenv` | `16.6.1` | Environment variable loading |

## 2. Existing Business Rules & Feature Inventory

All existing business behavior must be preserved identically in CAV Catty 2.0:

1. **Slash Commands (6 total):**
   - `/textleaderboard [time]` — PNG Top 10 Chat card (`month` default, `today`, `week`, `year`, `all`). Allowed for roles higher than bot + `LEADERBOARD_ALLOWED_ROLE_IDS` (`1252662774174318696`).
   - `/voiceleaderboard [time]` — PNG Top 10 Voice card showing Total, Non-Cam, and On-Cam durations. Same permission policy.
   - `/checkuser [user] [time]` — Personal Chat & Voice breakdown + ranks + provisional Final points. Requires role strictly higher than bot (or guild owner).
   - `/rules` — Competition rules embed. Open to all guild members with a 15s cooldown for lower roles.
   - `/competition <set-channel|preview|finalize|status|history>` — Admin management (`ManageGuild` + role strictly higher than bot).
   - `/resetall [send_announcement] [roll_next_month] [channel]` — Admin manual settlement or cycle reset (`ManageGuild` + role strictly higher than bot).
2. **Scoring Formulas:**
   - **Chat:** `1 valid message = 1 chat point`; sliding-window anti-spam max `4` messages per `10s`; ignores bots, webhooks, system messages, and channels `1307136276658520114` (`#┃bot-owo`), `1307136198929809509` (`#┃spam-bot`) plus threads inside them.
   - **Voice:**
     - Mic ON + Speaker ON (no cam): **x1** (`1 pt/min`).
     - Cam ON + Mic OFF + Speaker ON: **x1** (`1 pt/min`).
     - Cam ON + Mic ON + Speaker ON: **x2** (`2 pts/min`, `effectiveSeconds = voice_duration + voice_cam_duration`).
     - Speaker OFF (`deaf`) or Mic OFF without Cam, AFK channel, bots: **0** (not counted).
   - **No Racing Role (`1578425612467707956`):** Freezes point accrual and hides Chat/Voice points as `0` across leaderboards, `/checkuser`, and announcements without deleting stored DB history (restores immediately when role is removed).
   - **Monthly Final:** Top 1/2/3 in Chat and Voice each receive `5 / 3 / 1` Final points; summed for Top 3 Final winners (`200.000`, `90.000`, `40.000` VNĐ); runs automatically at `23:59` on the exact last day of the month (`Asia/Ho_Chi_Minh`) with startup catch-up.

## 3. Architectural & Reliability Gaps Found in Baseline

1. **Non-atomic dual writes in `statsRepo.js`:** `incrementChatMessage` and `incrementVoiceBatch` used `Promise.all([...])` outside a PostgreSQL transaction, directly causing a verified `250s` voice / `50s` cam drift between `competition_stats` and `daily_stats` across 10 users.
2. **No DB-level Chat idempotency:** Message deduplication only existed in RAM (`eventQueue` `seen` map), so a process restart or Gateway replay after restart could re-count a message.
3. **Ephemeral Voice session state until `d53d185`:** Active voice sessions are not persisted in PostgreSQL (`active_voice_sessions` does not exist yet), preventing restart-safe startup reconciliation (`§7.1`, `§7.4`).
4. **Non-atomic monthly settlement:** `finalizeAndResetMonth` posted to Discord before archiving `monthly_results` and rolling `active_cycle_id`, risking duplicate announcements/prizes on DB failure after `channel.send()`.
5. **Lack of startup config validation:** Missing/malformed `.env` values were not validated before boot (`§14`).
6. **Cron overlap / missing settlement state:** `cronJobs.js` checked `activeMonth` vs `lastAnnouncedMonth`, but had no persisted `settlement_jobs` / lease table to audit execution attempts or partial settlement recovery.
7. **Historical Gateway instability:** Earlier commits (`d73063b`, `eea7dff`, `6fab762`) introduced a duplicate `/gateway/bot` HTTP probe and `process.exit(1)` restart loops, and the new bot application (`1579876632494346382`) failed WebSocket Identify with `Used disallowed intents` (`4014`).

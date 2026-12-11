# CAV Catty – Discord Gateway & HTTP 429 Incident Analysis (Phase A)

## 1. Timeline & Observed Evidence

1. **Dec 4–7, 2026:** Original bot (`CAV Catty#4159`) operated cleanly on PostgreSQL, recording 3,805 messages and ~3.2M voice seconds.
2. **Dec 8, 2026 (21:00–21:35 VN):**
   - `21:14` Render logs showed `loginWatchdog` restarting the instance every `45s` (`eea7dff`), causing `502`/`503` loops.
   - `21:35` With `client.rest.on('response')` diagnostics enabled (`d73063b`), Render logs & `/ping` captured the exact error:
     `REST HTTP 429 on GET /gateway/bot (Retry-After: 2148s) [cf-ray: a66c7e286bea9c5c-SIN]`, `Global: false`, `Scope: user`.
   - `22:11:54` After letting `[hcda5]` stay alive without restarts, `Retry-After` cleared and the bot logged in (`200 OK`, `CAV Catty#4159`, `wsPingMs: 261`).
   - `22:21–22:41` A second Render service (`cav-catty-1`) and new Bot Token (`CATTY#4575`, `1579876632494346382`) also received `HTTP 429` (`Retry-After: 3018s` -> `1855s`) because repeated deploys/restarts and shared Render Singapore NAT egress triggered Cloudflare/Discord route sublimits.
3. **Dec 8–9, 2026 (23:47 UTC / Dec 9 21:00 VN):**
   - Once `Retry-After` reached `0` (`retryAfterRemainingSeconds: 0`), `GET /gateway/bot` succeeded and opened the WebSocket.
   - Discord immediately closed the connection with **`Used disallowed intents`** (close code `4014`) because `MESSAGE CONTENT INTENT` was not enabled on the newly created Discord Application (`1579876632494346382`).

## 2. Actual Sources of `GET /gateway/bot` Requests & REST Pressure

Code and git history inspection identified **4 concrete application-level contributors** (in addition to Render shared egress IPs):

1. **Duplicate Startup Probe (`d73063b` -> `e86718b`, removed in `fe62a35`):**
   - `probeDiscordGatewayHttp()` manually called `fetch('https://discord.com/api/v10/gateway/bot')` directly before `client.login()`, doubling `/gateway/bot` hits on every boot.
2. **Unsafe `process.exit(1)` Watchdog (`eea7dff` -> `d73063b`, removed in `e86718b`):**
   - Calling `process.exit(1)` after 45s / 180s forced Render to reboot the container while Discord was enforcing a 30–50 minute `Retry-After`, creating a fresh `GET /gateway/bot` request loop.
3. **Manual & Overlapping Deploys / Two Services:**
   - Multiple manual deploys and running `cav-catty` + `cav-catty-1` close in time produced additional `/gateway/bot` requests.
4. **Heavy Member Fetch Polling (pre-`fe62a35`):**
   - `voiceTracker.js` forced `guild.members.fetch({ force: true })` every 30s per active voice user, and `textleaderboard`/`voiceleaderboard` fetched all 65+ ranked members synchronously (`44,026ms` measured on live test).

## 3. Why UptimeRobot Was Not the Cause & Why `/ping` Masked Outages

- **UptimeRobot (UK region)** only sends HTTP `GET` requests to Render (`*.onrender.com/ping`). It never contacts Discord.
- Previously, `webServer.js` returned HTTP `200` unconditionally before Discord logged in, masking `429` and `4014` failures as "Up".

## 4. Required Remediation Architecture

1. **Zero custom `/gateway/bot` polling or duplicate `login()` calls:** Use a single `discord.js` `Client` instance with a single-flight login manager.
2. **Respect Discord `Retry-After` & `Scope` headers:** Never restart or re-call `login()` before `Retry-After` expires; distinguish `429` (`scope: user` vs `shared`), `401`/`4004` (fatal token), `4014` (fatal missing intent), and transient network errors (`ECONNRESET`/`ETIMEDOUT`).
3. **Non-destructive Health Watchdog:** Report states (`PROCESS_ALIVE`, `DATABASE_CONNECTED`, `GATEWAY_CONNECTING`, `GATEWAY_READY`, `GATEWAY_DEGRADED`, `GATEWAY_DISCONNECTED`, `AUTHENTICATION_FAILED`) without calling `process.exit(1)` on Gateway delay.
4. **Incident Recording & Intent Verification:** Persist prolonged Gateway incidents (`gateway_incidents`) and surface exact actionable diagnostics (`Used disallowed intents` -> enable Message Content Intent in Developer Portal) on `/ping` and logs.

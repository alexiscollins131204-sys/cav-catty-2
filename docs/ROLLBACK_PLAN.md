# Rollback Plan — CAV Catty 2.0

## Preserved Rollback Reference
The legacy codebase remains intact in the sibling folder `grindguard/` (git commit `d53d185` on `cav-catty` remote). Zero destructive schema changes are performed on existing PostgreSQL baseline tables (`daily_stats`, `competition_stats`, `guild_state`, `monthly_results`), so rollback does not require dropping user statistics.

## Option A — Application-Only Rollback (Fastest, < 2 minutes)
Use this if `cav-catty-2` encounters runtime issues while PostgreSQL baseline tables remain healthy:
1. Suspend or stop the `cav-catty-2` Render Web Service (wait until logs show shutdown completed or service offline).
2. Point the Render service back to the previous repository (`cav-catty`) or re-deploy `d53d185`.
3. Never start both `cav-catty` and `cav-catty-2` simultaneously.
4. Keep existing environment variables intact; confirm slash commands exist via `node src/deploy-commands.js` if `CLIENT_ID` changed.

## Option B — Full Database & Application Rollback (If Pre-Migration Snapshot Restore Is Needed)
1. Stop the Render Web Service so no active voice or chat writes occur.
2. Restore the pre-migration snapshot created before Step 4:
   - Using logical backup:
     ```bash
     node scripts/restoreDb.js --file=backups/pre_migration_public.json --schema=public --confirm-production-restore
     ```
   - Or using `pg_restore` from `cav_catty_public.dump`.
3. Optionally drop additive HA tables if reverting permanently (`schema_migrations`, `processed_chat_events`, `active_voice_sessions`, `voice_recovery_exceptions`, `settlement_jobs`, `gateway_incidents`). Note: leaving empty/additive tables in place is also safe for the old codebase because it does not reference them.
4. Verify baseline integrity via `npm run verify:db`.
5. Redeploy the previous service version (`1` instance only).

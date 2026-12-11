# Rollback Plan — CAV Catty 2.0

## Rollback Principles
Zero destructive schema changes are performed on existing PostgreSQL baseline tables (`daily_stats`, `competition_stats`, `guild_state`, `monthly_results`), so rollback does not require dropping user statistics. Local legacy folders (`grindguard/`) have been removed per workspace cleanup.

## Option A — Application Rollback via Git Commit (Fastest, < 2 minutes)
Use this if a new `cav-catty-2` commit introduces a regression while PostgreSQL baseline tables remain healthy:
1. Suspend or stop the `cav-catty-2` Render Web Service until logs show shutdown completed or service offline.
2. In Render, trigger **Manual Deploy** of the previous verified commit on `https://github.com/alexiscollins131204-sys/cav-catty-2`.
3. Never start two services/instances simultaneously against the same Discord token.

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

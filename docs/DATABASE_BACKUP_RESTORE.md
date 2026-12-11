# PostgreSQL Backup & Restore Procedures

## 1. Built-in Node Logical Backup / Restore (Tested Cross-Platform)

Useful in Windows or Render environments where native PostgreSQL CLI binaries (`pg_dump`/`pg_restore`) are not installed.
Both scripts compute and verify a SHA-256 checksum across table payloads.

### Create a Pre-Migration Backup of Production `public`
```bash
node scripts/backupDb.js --schema=public --out=backups/pre_migration_public.json
```
- Never commit `backups/*.json` or `.env` into git (already ignored in `.gitignore`).
- Confirm the script prints row counts matching `npm run verify:db` and a `SHA-256` hash.

### Rehearse Restore on Isolated Staging Schema (`cav_catty_staging`)
```bash
node scripts/restoreDb.js --file=backups/pre_migration_public.json --schema=cav_catty_staging
```
> **Safety guard:** `scripts/restoreDb.js` explicitly refuses restoring into `public` unless passed `--confirm-production-restore`.

## 2. Native `pg_dump` / `pg_restore` (Linux / Docker / PostgreSQL CLI Hosts)

### Custom-Format Full Dump
```bash
pg_dump --format=custom --no-owner --no-acl --schema=public --dbname="$DATABASE_URL" --file=cav_catty_public.dump
```

### Restore to Staging Schema / Database
```bash
pg_restore --clean --if-exists --no-owner --no-acl --dbname="$STAGING_DATABASE_URL" cav_catty_public.dump
```

### Emergency Production Restore (`public`)
```bash
# Stop the bot service first so no writes occur during restore
pg_restore --clean --if-exists --no-owner --no-acl --schema=public --dbname="$DATABASE_URL" cav_catty_public.dump
```

## 3. Post-Restore Verification
```bash
npm run verify:db
```
Verify row counts and aggregates in `daily_stats`, `competition_stats`, `guild_state`, and `monthly_results` match expected values before re-starting the bot.

# Database migrations

Assessly migrations are explicit operator actions. The backend does not apply them at startup.

## Review and apply

1. Take a verified MySQL backup and confirm the restore procedure before changing a production database.
2. Configure the backend database environment variables in the deployment environment. Never put service credentials in frontend variables.
3. Inspect migration state without changing schema or data:

   ```powershell
   npm run db:migrations --workspace backend -- status
   ```

4. Review the SQL file and the reported schema state. Apply only one named migration at a time:

   ```powershell
   npm run db:migrations --workspace backend -- apply 2026_11_05_disable_monetization.sql
   ```

5. Run `status` again and compare the outcome with the deployment checklist.

The runner creates `schema_migrations` only when an explicit `apply` command is used. It stores each file's SHA-256 checksum and refuses to continue if a previously recorded file has changed. Before applying an unrecorded migration, it inspects known schema effects; if the complete effect is already present, it records the migration as adopted without replaying its SQL. Partial effects stop for manual review. Migration SQL may contain DDL, which MySQL can implicitly commit, so a backup remains necessary even when a file contains transaction statements.

The `2026_11_05_disable_monetization.sql` migration deactivates old plans and cancels active/trial subscriptions while retaining payment, plan, subscription and AI usage history. Later migrations add AI source-history retention, PDF lifecycle state, generation-job fencing, normalize legacy class statuses, and add the `cancelled` AI generation-job state. `2026_11_10_remove_class_archive_functionality.sql` only updates rows with the legacy `archived` status to `active`; it does not alter class relationships or audit logs. Do not drop historical tables or run this tool automatically during deployment.

To enable teacher cancellation of queued or processing AI jobs, review and explicitly apply:

```powershell
npm run db:migrations --workspace backend -- apply 2026_11_11_ai_generation_cancellation.sql
```

The migration only extends the `ai_generation_jobs.status` enum and preserves every row. The runner verifies the enum before recording the migration. For rollback, stop accepting cancellation requests and deploy compatible application code while keeping the enum extension. Do not downgrade the enum while any job has `status='cancelled'`; retaining this harmless extra enum value avoids changing job history.

The checked-in `database/assessly.sql` dump already includes some later schema effects. The runner inspects the live schema and adopts those effects when all required columns, indexes and foreign-key rules are present. It does not use the dump's generation date as proof of the live database state.

## Current verification limits

The configured `assessly` database was inspected read-only using the migration status runner and `npm run db:inspect-class-status-migration --workspace backend`. The migration history table is absent; earlier data-retention and AI file-state migrations report partial. The database currently contains one active class, no archived classes, and two prior class archive/restore audit rows. No migration was applied. Resolve/reconcile the earlier partial migrations before applying later migrations, and test the status/adoption/apply path against a disposable database cloned from production before any production change.

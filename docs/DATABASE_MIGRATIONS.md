# Database Migrations

This guide explains how to inspect and apply the versioned SQL migrations included with Assessly.

**Important:** Migration commands can change database structure or data. Do not run them against a production database until you have reviewed the SQL, taken a verified backup, and tested the procedure on a disposable copy.

## How migrations work

- Migration files are stored in `database/migrations/` and are applied in filename order.
- The backend does **not** automatically apply production migrations at startup.
- The migration runner checks the live schema for known effects and records applied file checksums in `schema_migrations`.
- If an earlier migration is pending or partially applied, the runner stops rather than silently skipping it.
- MySQL DDL can implicitly commit. A SQL transaction in a migration file is not a replacement for a tested backup and restore plan.

## Current migration sequence

Review each SQL file before applying it.

| Migration | Main purpose |
|---|---|
| `2026_11_05_disable_monetization.sql` | Deactivates existing platform plans and changes active/trial subscriptions to cancelled. Payment, subscription, plan, and AI-usage history is retained. |
| `2026_11_06_data_integrity_retention.sql` | Preserves the source PDF name in AI generation history, allows source-file references to be cleared safely, and adds a safe nullable attachment reference for student answers. |
| `2026_11_07_ai_studio_file_state.sql` | Adds file status tracking and an owner/status/type lookup index. |
| `2026_11_08_gemini_job_fencing.sql` | Adds a claim token used to fence AI generation jobs. |
| `2026_11_09_temporary_teacher_pdf_lifecycle.sql` | Adds teacher PDF lifecycle states, a cleanup deadline, and an index for due cleanup. |
| `2026_11_10_remove_class_archive_functionality.sql` | Converts legacy class rows marked `archived` to `active`; it does not delete class history. |
| `2026_11_11_ai_generation_cancellation.sql` | Adds the `cancelled` state to AI generation jobs. |
| `2026_11_12_teacher_controlled_retakes.sql` | Adds retake-result policy, submission deadline fields, and the assessment retake-grant table. |

A checked-in database dump may already contain some migration effects. Do not use the dump's filename or creation date as proof of the schema on a target server. Use the status command against the database you intend to change.

## Inspect migration state

Run from the repository root with the backend environment configured:

```powershell
npm run db:migrations --workspace backend -- status
```

The `status` command is intended to inspect the database without applying migration SQL. It reports whether the migration history table is present and shows each migration as recorded, applied, pending, partial, or unknown based on the checks implemented by the runner.

Review the output carefully. A partially applied or unknown migration requires manual schema investigation. Do not attempt to resolve it by editing historical SQL files.

## Apply one named migration

1. Use a disposable database cloned from the target environment.
2. Verify that the backup can be restored.
3. Review the migration SQL and the corresponding schema checks in `backend/scripts/migrations.js`.
4. Apply only the specific migration you intend to run:

   ```powershell
   npm run db:migrations --workspace backend -- apply 2026_11_05_disable_monetization.sql
   ```

5. Run the status command again and verify the result.
6. Repeat for later migrations only after all earlier migrations are recorded or their complete schema effects are verified.

The example above is illustrative; replace the filename with the reviewed migration you intend to apply. The runner does not apply every migration automatically.

## What the runner protects

The runner:

- Checks migration filenames against the files in `database/migrations/`.
- Calculates a SHA-256 checksum and stops if an already-recorded migration file has changed.
- Checks known schema effects before applying a migration.
- Stops when the requested migration is partially applied or its state is unknown.
- Records a migration as adopted when its full expected effect is already present.
- Creates `schema_migrations` only during an explicit apply operation.

These checks reduce accidental reapplication, but they do not replace an operator's review of SQL, data impact, backups, or restore readiness.

## Recovery and operating rules

- Never delete or rewrite a migration that has already been applied in a shared environment.
- Do not manually edit historical migration records to silence a checksum or schema error.
- If the runner reports a partial or unknown state, stop and compare the live schema with the migration and its expected effects.
- Do not downgrade enum values or remove columns while application data may still depend on them.
- Keep a record of the target database, backup identifier, migration filename, command output, and verification result.

For the broader release process, see [Testing and Release Checklist](TESTING_AND_RELEASE_CHECKLIST.md) and [Release Readiness Review](RELEASE_READINESS_PHASE5.md).

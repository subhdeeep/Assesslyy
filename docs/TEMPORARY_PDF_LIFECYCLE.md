# Temporary teacher PDF lifecycle

Teacher source PDFs are private Supabase objects used for AI generation. The application has no lifetime teacher file-count cap. An upload operation accepts one PDF up to 15 MB, validates its declared type and PDF signature, and permits one pending upload per teacher at a time. Repeated sequential uploads remain available. Student answer attachments use their existing separate lifecycle.

After a verified upload, the source is ready for selection. An AI job moves it to processing. Once the completed job and generated question JSON are committed, the file moves to generated and is scheduled for cleanup after seven days. When all generated questions are saved to the Question Bank, the file is marked saved and retains the same cleanup window. Failed jobs return the PDF to ready with no cleanup deadline so the teacher can retry. A queued or processing job protects its source. Completed AI history retains its source filename and result JSON if the PDF is later removed.

The selected-source × clears selection only. While a transfer is active, × aborts the browser upload and cancels its pending intent. Cleanup is a separate delayed lifecycle. Cleanup verifies ownership, job references and student attachment references, downloads a rollback copy before cloud deletion, then tombstones the MySQL row. Legacy local paths are preserved for the separate local-storage migration workflow.

## Schema migration

Review `database/migrations/2026_11_09_temporary_teacher_pdf_lifecycle.sql` against the target schema first. It expands `files.status`, adds `files.cleanup_after`, and adds the cleanup index. It does not remove records or contact Supabase. Do not run it against production without a backup and an approved maintenance window.

For a configured development database, inspect migration state with `npm run db:migrations --workspace backend -- status`, then apply the single reviewed migration with `npm run db:migrations --workspace backend -- apply 2026_11_09_temporary_teacher_pdf_lifecycle.sql`. Confirm the resulting schema using `npm run db:verify-teacher-pdf-lifecycle --workspace backend`. The verification script is read-only. Do not skip or blindly replay earlier migrations.

## Cleanup operations

The existing scheduled worker runs delayed cleanup under the shared scheduler lock and can resume after restart. Cleanup is idempotent. A dry-run reconciliation remains available through the existing storage reconciliation command; it does not purge uncertain objects. No migration or cleanup was automatically run as part of this code change.

Automated tests mock MySQL and Supabase. They verify lifecycle state transitions and protection rules but do not prove connectivity, bucket policies, object visibility or Gemini processing in a live environment.

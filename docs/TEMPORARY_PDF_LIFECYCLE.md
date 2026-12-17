# Temporary Teacher PDF Lifecycle

Assessly stores teacher source PDFs in a private Supabase Storage bucket for use by AI Studio. These PDFs are temporary source material; the generated question history and saved question-bank records are retained separately.

## Upload rules

- One PDF is accepted per upload operation.
- The maximum teacher PDF size is 15 MB.
- The declared MIME type and PDF file signature are validated.
- A teacher can upload multiple PDFs sequentially; there is no lifetime file-count cap.
- Only one pending upload is allowed per teacher at a time.
- Student answer attachments use a separate lifecycle.

## Lifecycle overview

| State or event | Meaning |
|---|---|
| `pending` | An upload has been initiated but is not yet ready for use. |
| `ready` | The verified source PDF is available for selection in AI Studio. |
| `processing` | A generation job is using the source; cleanup must not remove it. |
| `generated` | Generation completed and its question data has been committed. A delayed cleanup is scheduled. |
| `saved` | The generated questions have been saved to the Question Bank. The same cleanup window applies. |
| `cleanup_pending` | The source is due for cleanup and is awaiting safe removal. |
| `deleted` | The source-file record has been tombstoned after cleanup. |
| `failed` | A file operation failed; consult the application state and logs before retrying. |

After a completed generation, the source is scheduled for cleanup after seven days. If a generation job fails, the PDF returns to `ready` without a cleanup deadline so the teacher can retry. Queued and processing jobs protect their source from cleanup.

Completed AI history retains the source filename and generated result JSON even after the original PDF has been removed.

## Selection and upload cancellation

Clearing a selected source in the interface only clears the selection; it does not delete the stored PDF.

If an upload is still transferring, cancelling it aborts the browser upload and cancels its pending upload intent. This is separate from the delayed cleanup process for completed source PDFs.

## Safe cleanup

The scheduled cleanup worker uses a shared scheduler lock and can resume after a server restart. Before removing an object, cleanup verifies ownership and references, downloads a rollback copy, removes the cloud object, and then tombstones the MySQL file record.

The process is designed to be idempotent. Storage reconciliation is available for investigation and is report-only for uncertain objects; it does not automatically purge them.

## Schema changes

The lifecycle schema change is defined in:

`database/migrations/2026_11_09_temporary_teacher_pdf_lifecycle.sql`

It expands `files.status`, adds `files.cleanup_after`, and adds an index for due cleanup. Review the migration and the target database state before applying it. Follow [Database Migrations](DATABASE_MIGRATIONS.md); do not skip earlier migrations or apply changes to production without a verified backup.

## Verification limits

Automated tests mock MySQL and Supabase. They cover lifecycle transitions and protection rules, but do not prove live bucket policies, object visibility, provider connectivity, or real Gemini processing. Use an isolated integration environment for those checks.

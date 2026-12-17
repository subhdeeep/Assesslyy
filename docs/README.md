# Assessly Documentation

This folder contains the technical documentation for developers, project maintainers, and reviewers who want to understand how Assessly is built and verified.

For a product overview and installation instructions, start with the [main README](../README.md).

## Documentation guide

| Document | What it covers | Best for |
|---|---|---|
| [API Reference](API.md) | API route groups, access levels, and core workflows | Frontend and backend developers |
| [Database Migrations](DATABASE_MIGRATIONS.md) | Reviewing migration state, backups, applying migrations, and recovery precautions | Developers and database operators |
| [Temporary Teacher PDF Lifecycle](TEMPORARY_PDF_LIFECYCLE.md) | Upload, processing, retention, and cleanup of teacher source PDFs | Developers working on AI Studio and storage |
| [Testing and Release Checklist](TESTING_AND_RELEASE_CHECKLIST.md) | Automated checks and required integration scenarios | Testers and release reviewers |
| [Release Readiness Review](RELEASE_READINESS_PHASE5.md) | Technical audit findings, architecture notes, and deployment considerations | Project reviewers and maintainers |
| [Project Completion Tracker](FINAL_COMPLETION_TRACKER.md) | Implementation status and outstanding verification work | Project team and supervisor |

## Suggested reading order

**First-time reviewers:** Main README → API Reference → Release Readiness Review.

**Developers setting up the project:** Main README → [Backend Guide](../backend/README.md) → Database Migrations.

**Testing and release:** Testing and Release Checklist → Release Readiness Review.

## Important note about verification

Test results and release-status notes are snapshots from the checks recorded in those documents. They are not live monitoring data. Re-run the relevant tests and integration checks before relying on them for a new release or deployment decision.

Do not put real passwords, API keys, database credentials, student records, or private uploaded files in documentation.

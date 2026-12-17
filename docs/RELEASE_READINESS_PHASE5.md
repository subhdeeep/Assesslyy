# Assessly Technical Audit and Release Readiness

This document records technical review notes for the Assessly project. It is a review snapshot, not a live status dashboard or a production approval.

## Release position

The recorded local checks include backend automated tests and a frontend production build. Real MySQL, Supabase Storage, Gemini, SMTP, complete browser journeys, deployment networking, and backup restoration require separate verification.

**Do not describe Assessly as production-ready until the required integration and recovery checks have passed in the intended deployment environment.**

## Database schema review

The supplied `database/assessly.sql` dump contains **35 InnoDB tables and 48 foreign-key constraints**. It includes primary keys, unique constraints for account email and important assessment/submission relationships, and lookup indexes for schedules, class membership, file ownership, and generation-job polling.

The tables reviewed in the supplied dump are:

`ai_generation_jobs`, `ai_usage`, `assessments`, `assessment_classes`, `assessment_questions`, `assessment_question_options`, `assessment_templates`, `assessment_types`, `audit_logs`, `classes`, `class_members`, `evaluations`, `files`, `institutions`, `institution_members`, `notifications`, `notification_preferences`, `otp_verifications`, `payments`, `platform_features`, `platform_plans`, `platform_settings`, `platform_workflows`, `questions`, `question_bank`, `question_options`, `results`, `social_links`, `student_answers`, `student_profiles`, `subjects`, `submissions`, `subscriptions`, `teacher_profiles`, and `users`.

### Important relationship behavior

- Class availability no longer uses an archive workflow. The versioned migration normalizes legacy archived class rows to active without changing their IDs, memberships, assessments, submissions, marks, results, or audit logs.
- Permanent class deletion cascades class memberships and assessment assignments. The assessment's class reference is set to `NULL`; application-level safeguards block deletion when assessment, submission, or result history is attached.
- Assessment deletion cascades its questions and submissions, with dependent answer, evaluation, and result rows following their configured foreign-key behavior.
- Question deletion can affect assessment snapshots, student answers, and evaluations at the database level. The Question Bank API blocks deletion of questions used by an assessment; do not bypass that rule with direct SQL.
- File deletion sets student answer attachment references to `NULL`; application routes coordinate storage changes and attempt recovery when database deletion fails.
- Pending-account cleanup excludes accounts with historical payment, subscription, or AI-usage rows.
- Payment-to-subscription deletion uses `ON DELETE SET NULL`; the payment row remains.

These points describe the supplied schema and application behavior. They do not establish the state of a separate live database.

## Versioned SQL migrations

The repository contains the following ordered migration files:

1. `2026_11_05_disable_monetization.sql`
2. `2026_11_06_data_integrity_retention.sql`
3. `2026_11_07_ai_studio_file_state.sql`
4. `2026_11_08_gemini_job_fencing.sql`
5. `2026_11_09_temporary_teacher_pdf_lifecycle.sql`
6. `2026_11_10_remove_class_archive_functionality.sql`
7. `2026_11_11_ai_generation_cancellation.sql`
8. `2026_11_12_teacher_controlled_retakes.sql`

The first migration changes plan/subscription statuses while retaining historical records. Later migrations add data-retention relationships, file lifecycle state, AI job fencing and cancellation, class-status normalization, and teacher-controlled retake fields/grants.

The database dump may already contain some of these schema effects. The migration runner checks the target database instead of relying on the dump's generation date. It stores checksums in `schema_migrations` and is not a substitute for reviewing the target schema.

**No migration should be applied solely because it appears in this list.** Follow [Database Migrations](DATABASE_MIGRATIONS.md), verify the intended database, take a restorable backup, and rehearse the operation on a disposable copy first.

## Backend integration checklist

Perform these checks against an isolated test database and a private Supabase test bucket. Use disposable accounts and test-only files.

### Accounts and authentication

- [ ] Teacher signup creates a pending, unverified account; OTP delivery, verification, and sign-in succeed.
- [ ] Student signup follows the same verification and sign-in flow.
- [ ] Invalid/expired OTPs, wrong passwords, inactive accounts, and stale session versions are rejected.
- [ ] A temporary MySQL outage during an authenticated request returns an availability error; invalid/expired JWTs remain unauthorized.
- [ ] Registration, verification resend, forgot-password, and reset-password rate limits behave as configured.
- [ ] Forgot-password responses do not reveal whether an email address is registered.

### Classes and access control

- [ ] A teacher creates, edits, and views the history of a class.
- [ ] A teacher manages the class roster and shares an invitation link.
- [ ] A student joins through a valid private invitation and views assigned work.
- [ ] Student accounts cannot access teacher-only editing, deletion-impact, or roster operations.
- [ ] Class deletion safeguards preserve academic history and block unsafe deletion.

### Storage and AI

- [ ] A teacher uploads one valid PDF directly to the private Supabase bucket using a signed upload URL.
- [ ] Invalid file types/sizes and multiple files in one operation are rejected.
- [ ] Pending upload cancellation and one-pending-upload concurrency protection work.
- [ ] An existing PDF can be selected for generation without another upload.
- [ ] A real Gemini generation completes and temporary local/Gemini resources are cleaned up.
- [ ] Completed AI history and generated question data remain available after source-PDF cleanup.
- [ ] Gemini permission, missing-model, quota, rate-limit, and temporary-availability failures are handled safely.

### Questions, assessments, and results

- [ ] A teacher reviews/edits questions, adds them to the Question Bank, creates an assessment, assigns a class, and publishes it.
- [ ] Student APIs and UI do not expose protected objective answer keys before the authorized release stage.
- [ ] A student starts, autosaves, resumes, and submits an assessment.
- [ ] Duration, deadline, retake, one-attempt, and duplicate-submission rules behave as configured.
- [ ] Objective question types are graded correctly, including multiple-select and fill-in-the-blank alternatives.
- [ ] Subjective answers enter the teacher evaluation queue.
- [ ] Teachers can award/edit marks, provide feedback, and publish results.
- [ ] Students see results only when the assessment's release workflow permits it.

### Deletion and recovery

- [ ] Authorized and unauthorized file downloads behave correctly.
- [ ] Student attachments can be added, replaced, and removed while a submission is editable.
- [ ] Cloud-storage and database failures do not leave incorrect attachment references.
- [ ] Teacher PDF cleanup protects active generation jobs and retains completed AI history.
- [ ] Class deletion is tested with disposable data and respects the history guard.
- [ ] Database and storage backup restoration is rehearsed.

## Previously recorded local verification

The project notes record the following results from a local audit:

- Backend automated tests: **94 passed, 0 failed** (mocked/unit coverage).
- Frontend production build: passed.
- ESLint: passed.
- Dependency audit: zero known vulnerabilities at the time of the audit.
- Migration runner syntax check: passed.

These are historical local checks. Re-run them before reporting current results. Mocked tests do not prove live-provider connectivity or full browser-to-database behavior.

## Production architecture and security considerations

- **CORS:** Production requires an explicit HTTPS `FRONTEND_URL`; configure only the exact frontend origin.
- **Sessions:** Authentication uses bearer JWTs stored by the frontend in `sessionStorage`. The frontend applies a 15-minute idle timeout; JWT expiry defaults to seven days. This has an XSS exposure trade-off and should be considered in the deployment threat model.
- **Logging:** Production logs use sanitized error codes/context. Configure a protected log collector, retention, alerting, and access controls.
- **Health checks:** `/api/health` checks MySQL and probes the configured Supabase bucket. It reports Gemini configuration and email transport status; it does not prove a successful generation or delivered email.
- **Database TLS:** Production requires `DB_SSL=true` and certificate verification.
- **Backups:** The repository does not configure a backup schedule or restore automation. Set up encrypted MySQL backups/PITR, retention, RPO/RTO, and a tested restore process. Plan separately for Supabase Storage objects.
- **Rate limits:** The current rate-limit store is in-memory and process-local. Multi-instance deployments need a shared store or gateway-level limits.
- **HTTPS and reverse proxy:** Production enforces HTTPS. Configure `TRUST_PROXY_HOPS` to match the verified proxy topology and prevent untrusted direct access to the Node service when proxy headers are trusted.

## External services to verify

- MySQL/InnoDB with the intended schema and reviewed migrations.
- A private Supabase Storage bucket (default name: `assessly-files`) and backend-only service-role key.
- Gemini API access, model availability, quota, and Files API behavior.
- SMTP delivery for verification and password-reset messages.
- Production frontend/API origins, TLS, reverse proxy, centralized logging, and backup/restore operations.

Use the [Testing and Release Checklist](TESTING_AND_RELEASE_CHECKLIST.md) to record evidence. The project should be called production-ready only after those checks pass in the actual deployment environment.

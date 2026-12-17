# Assessly V20 — Phase 5 Release Readiness

## Release status

**Not production-ready yet.** The backend test suite and frontend build are locally verifiable. Live MySQL, Supabase Storage, Gemini, and SMTP workflows were not exercised in this workspace. Do not treat mocked/unit test success as end-to-end release verification.

## Schema and relationship review

The supplied `database/assessly.sql` contains **35 InnoDB tables and 48 foreign-key constraints**. The schema uses primary keys throughout, unique keys for account email, class invitation tokens, assessment/class assignments, assessment/question snapshots, attempts, answers, and results, plus lookup indexes for schedules, class membership, file ownership, and generation-job polling.

The reviewed tables are: `ai_generation_jobs`, `ai_usage`, `assessments`, `assessment_classes`, `assessment_questions`, `assessment_question_options`, `assessment_templates`, `assessment_types`, `audit_logs`, `classes`, `class_members`, `evaluations`, `files`, `institutions`, `institution_members`, `notifications`, `notification_preferences`, `otp_verifications`, `payments`, `platform_features`, `platform_plans`, `platform_settings`, `platform_workflows`, `questions`, `question_bank`, `question_options`, `results`, `social_links`, `student_answers`, `student_profiles`, `subjects`, `submissions`, `subscriptions`, `teacher_profiles`, and `users`.

Important relationship behavior:

- Class availability no longer has an archive workflow. A versioned migration normalizes legacy archived class rows to active without changing their IDs, memberships, assessments, submissions, marks, results, or audit logs.
- Permanent class deletion cascades `class_members` and `assessment_classes`; `assessments.class_id` is set to `NULL`. Deletion is blocked whenever assessment, submission, or result history is attached.
- Assessment deletion cascades assessment questions and submissions, with downstream answer/evaluation/result rows also cascading. No live data was inspected or changed.
- Question deletion cascades assessment snapshots, student answers, and evaluations at the database level. The Question Bank API blocks deletion of questions used by an assessment; avoid direct SQL deletion of used questions.
- File deletion sets student answer attachment references to `NULL`; application routes verify storage changes and attempt recovery when database deletion fails.
- User deletion cascades subscriptions, payments, AI usage, and notifications. The stale pending-account cleanup now excludes accounts with these historical rows so they cannot be removed indirectly.
- Payment-to-subscription deletion uses `ON DELETE SET NULL`; the payment row itself remains.

The base dump already includes the Phase 1–3 columns (`source_file_name`, nullable `source_file_id`, file `status`, and job `claim_token`). Existing deployment state cannot be inferred from that dump. An explicit migration status/apply runner now verifies schema effects and stores file checksums in `schema_migrations`; it is not invoked automatically by the server. A read-only live status check was attempted but could not connect, so the deployment schema remains unverified.

## Versioned SQL migrations

No migration was executed here. Take a verified database backup before applying any migration. If the target database does not already contain these changes, apply the versioned files in this order:

1. `database/migrations/2026_11_05_disable_monetization.sql`
2. `database/migrations/2026_11_06_data_integrity_retention.sql`
3. `database/migrations/2026_11_07_ai_studio_file_state.sql`
4. `database/migrations/2026_11_08_gemini_job_fencing.sql`

The free-platform migration deactivates all old platform plans and changes active/trialing subscriptions to cancelled. It does not delete payment, subscription, plan, or AI usage rows. Verify before/after row counts and statuses after applying it. The Phase 1 migration includes an attachment-reference preflight query; stop and investigate if it returns rows. The later schema migrations are one-time `ALTER TABLE` operations and should only be applied if their columns/indexes are absent.

The server does not run production migrations automatically. `ensureTestSchema()` can perform narrow schema repair only when `ASSESSLY_TEST_MODE=true` outside production; keep it false in deployments. Use [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md) for backup, status, adoption, apply, and recovery instructions.

## Backend integration test checklist

Run each item against an isolated release-test database and the configured private Supabase bucket. Capture request IDs, database row counts, expected status codes, and evidence in the release record. Use disposable teacher/student accounts and test-only files.

### Accounts and authentication

- [ ] Teacher signup creates a pending, unverified account; OTP delivery is confirmed; the OTP activates the account; login returns a usable session.
- [ ] Student signup follows the same pending/OTP/active flow and can log in after verification.
- [ ] Invalid/expired OTPs, wrong passwords, inactive accounts, and stale session versions are rejected without issuing a JWT.
- [ ] Simulate a temporary MySQL outage on an authenticated request: it returns 503 and the frontend retains the token. Invalid/expired JWTs still return 401 and clear the invalid token.
- [ ] Confirm registration, verification resend, forgot-password, and reset-password limits return 429 with retry information where configured.
- [ ] Forgot-password response body/status is identical for an unknown email, a known email, a cooldown, and a mail delivery failure.

### Classes and access control

- [ ] Teacher creates an institution-independent class with class name/subject and optional section/year.
- [ ] Teacher creates, edits, views history, manages students, and copies a class invite link.
- [ ] A student joins a class through a private invite link and views assigned work.
- [ ] Students cannot call teacher-only class edit, deletion-impact, or student-management endpoints.
- [ ] Legacy class statuses have been normalized to active after applying the reviewed migration; assessment attempts and results remain accessible.

### Storage and AI

- [ ] Teacher uploads exactly one valid PDF directly to the private Supabase bucket using a signed upload URL; verify the object and MySQL row before use.
- [ ] Reject invalid file types/sizes and multiple files; verify cancellation and one-pending-upload concurrency protection.
- [ ] Select an already uploaded PDF in AI Studio and generate without re-uploading it.
- [ ] Confirm a generation request passes the correct file ID, downloads using the correct Supabase key, cleans its temporary file, and removes the temporary Gemini Files API resource.
- [ ] Run a real Gemini generation for each objective and subjective rule, including Mixed; review/edit answers before Question Bank insertion.
- [ ] Confirm completed AI history and generated JSON remain available after deleting the source PDF; explicitly deleting a history entry affects only that teacher's entry.
- [ ] Simulate Gemini invalid request, permission, missing model, quota exhaustion, rate limit, and temporary unavailability; verify bounded retries/fallback and sanitized persisted errors.

### Questions, assessment, and results

- [ ] Teacher reviews AI questions in the Question Bank, edits objective answer keys, creates a question paper, assigns an active class, and publishes it.
- [ ] Before result release, student APIs/UI do not expose objective answer keys, explanations, or correct options.
- [ ] Student starts an assessment, autosaves answers, adds/removes an attachment, submits, and can recover from a failed replacement without losing the prior attachment reference.
- [ ] Objective answers are auto-graded against saved answer keys; test correct, incorrect, multiple-select, and fill-blank alternatives.
- [ ] Subjective answers enter manual evaluation; teacher awards/edits/saves marks and feedback.
- [ ] Teacher publishes results; student can view published marks/feedback while protected answer keys remain hidden before release.
- [ ] Assessment history, submissions, answers, marks, results, and AI history remain intact through class operations and source-file removal.

### Deletion and recovery

- [ ] Delete a teacher PDF; verify Supabase object and MySQL row outcome, and confirm related completed AI history is retained.
- [ ] Delete or replace a student attachment; test cloud deletion failure, MySQL failure, and object restoration/recovery behavior.
- [ ] Confirm failed cloud uploads leave no live MySQL reference and temporary processing files are cleaned.
- [ ] Exercise permanent class deletion only with disposable records and verify the history guard and documented membership cascade behavior.

## Local verification completed

- [x] Backend tests: `npm test` passed locally (**94/94** in this audit pass; mocked/unit coverage).
- [x] ESLint check: `npm run lint` passed.
- [x] Live npm audit: zero known vulnerabilities at audit time.
- [x] Frontend production bundle: `npm run build` passed locally.
- [x] Environment examples contain placeholders only; startup rejects placeholder settings in production. Replace them before deployment.

## Production operations and security checks

- **CORS:** production now requires one explicit HTTPS `FRONTEND_URL`; the CORS policy allows that exact origin with credentials enabled. If the frontend uses a different origin, set the exact origin without a path. Do not use `*` with credentials.
- **Session:** authentication uses a bearer JWT in `sessionStorage`, not an HttpOnly cookie. JWTs default to seven days while the frontend applies a 15-minute idle timeout. This has an XSS exposure tradeoff; deploy a restrictive CSP, keep dependencies patched, and consider HttpOnly/Secure/SameSite cookies as a separately tested session migration.
- **Logging:** production HTTP, SMTP, startup, and scheduler errors now emit sanitized codes/context rather than raw exception messages. Logs still go to process stderr/stdout; configure a protected production collector, retention, alerting, and access control. Development logs remain verbose.
- **Health:** `/api/health` checks MySQL with `SELECT 1`, probes the configured Supabase bucket and reports whether it is private, reports whether Gemini is configured, and reports SMTP configured/verified state. It does not test a Gemini generation call or SMTP delivery; verify those through the integration checklist.
- **Database TLS:** production startup requires `DB_SSL=true`; the MySQL pool validates the server certificate. Confirm the target provider's CA chain is trusted by the deployment runtime.
- **Backups:** no backup schedule or restore automation is configured in this repository. Before release, enable encrypted automated MySQL backups/PITR, define retention and RPO/RTO, back up migration/version records, and perform a restore drill. Supabase Storage objects need their own retention/backup or replication policy.
- **Rate limits:** current limits use an in-memory store. They are process-local and reset on restart; multi-instance deployments need a shared store or gateway-level limits.
- **HTTPS and reverse proxy:** production rejects requests that Express does not consider secure. Configure direct TLS or set `TRUST_PROXY_HOPS` to the exact number of trusted proxy hops, and block direct public access to Node when relying on forwarded protocol headers. Do not set a broad trust-all value. The in-memory rate limiter uses `req.ip`; the proxy topology must be verified.

## External dependencies and unverified integrations

- MySQL/InnoDB, with the reviewed schema and migrations applied to the release database.
- Supabase Storage private bucket (`assessly-files` by default) and backend-only service-role key.
- Gemini API access, configured model availability, quota, and Gemini Files API behavior.
- SMTP relay for verification and password-reset messages.
- Production frontend/API domains, TLS/reverse proxy, centralized logs, and backup/restore operations.

The local test suite uses mocks for service boundaries; it cannot verify credentials, network permissions, real quota, remote object lifecycle, email delivery, or the complete browser-to-database workflows. Record successful end-to-end evidence before declaring the testing release ready.

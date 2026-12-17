# Testing and Release Checklist

Use this checklist to verify Assessly before demonstrating a complete workflow or preparing a deployment.

## 1. Automated local checks

Run these commands from the repository root:

```powershell
npm test
npm run build
npm run lint
```

The backend test suite uses mocked database, storage, email, and Gemini boundaries. It covers registration and OTP flows, sessions, password reset, role and class rules, class history, PDF upload state and lifecycle, student attachment consistency, AI validation and retries, generation-job fencing, AI history, result metrics, rate limiting, migration safeguards, autosave drafts, and session cleanup.

These tests verify application logic around mocked service boundaries. They do **not** prove that real MySQL, Supabase, Gemini, or SMTP credentials work, or that a complete browser-to-database journey succeeds.

The frontend production build checks module compilation and bundling. A dedicated React component/browser end-to-end test runner is not configured in the current frontend workspace. Frontend state helpers have Node tests; full route and UI behavior must be checked through the integration run below.

## 2. Prepare an isolated integration environment

Use:

- A disposable MySQL database.
- Test-only teacher and student accounts.
- A private Supabase test bucket.
- A Gemini test project and model with sufficient quota.
- A test SMTP sender and recipient.

Do not use production academic records, live student submissions, or production storage objects for these tests.

## 3. Accounts and authentication

- [ ] Teacher registration creates a pending, unverified account.
- [ ] Teacher OTP is delivered, verified, and followed by a successful sign-in.
- [ ] Student registration, OTP verification, and sign-in work.
- [ ] Invalid or expired OTPs, incorrect passwords, inactive accounts, and stale session versions are rejected.
- [ ] A temporary MySQL outage during an authenticated request returns an availability error; it is not treated as an invalid session.
- [ ] Registration, resend-verification, forgot-password, and reset-password limits behave as configured.
- [ ] Forgot-password responses do not reveal whether an email address is registered.

## 4. Classes and access control

- [ ] A teacher creates a class with the expected name, subject, and optional section/year.
- [ ] The teacher can edit the class, view its history, manage students, and copy an invitation link.
- [ ] A student joins using a valid invitation and can view assigned work.
- [ ] Student accounts cannot call teacher-only class editing, deletion-impact, or student-management operations.
- [ ] Class deletion safeguards preserve academic history and block deletion when protected assessment, submission, or result history exists.

## 5. Storage and AI Studio

- [ ] A teacher uploads one valid PDF to the private Supabase bucket using a signed upload URL.
- [ ] Invalid file types, oversized files, multiple files in one operation, and concurrent pending uploads are handled correctly.
- [ ] A pending upload can be cancelled; a ready source cannot be removed through pending-upload cancellation.
- [ ] A previously uploaded PDF can be selected for generation without uploading it again.
- [ ] Gemini generation uses the intended source file and cleans up temporary processing resources.
- [ ] Generated question history remains available after source-PDF cleanup.
- [ ] Real Gemini generation works for the question types used by the project.
- [ ] Provider errors, permission failures, missing models, quota exhaustion, rate limits, and temporary outages produce controlled and understandable errors.

## 6. Assessments, submissions, and results

- [ ] A teacher reviews or edits questions, creates a paper, assigns it to an active class, and publishes it.
- [ ] Students cannot access protected objective answer keys before the authorized release stage.
- [ ] A student can start an assessment, save answers, refresh/resume, and submit.
- [ ] Deadlines, duration limits, one-attempt rules, retakes, and duplicate submissions behave as configured.
- [ ] Objective questions are graded correctly, including multiple-select and fill-in-the-blank alternatives.
- [ ] Subjective answers appear in the teacher evaluation queue.
- [ ] Teachers can award or edit marks, add feedback, and publish results.
- [ ] Students can view results only when the release workflow permits it.

## 7. Attachments, deletion, and recovery

- [ ] Authorized users can download only files they are permitted to access.
- [ ] Student attachments can be added, replaced, and removed while the submission is editable.
- [ ] Storage failures and database failures do not leave incorrect attachment references.
- [ ] Teacher PDF cleanup preserves queued/processing sources and completed AI history.
- [ ] Class deletion is tested only with disposable records and respects the academic-history guard.
- [ ] Backup restoration is rehearsed before any production migration or release.

## 8. Record the results

For each integration run, record:

- Test date and environment.
- Application commit or version.
- Database migration status.
- Which scenarios passed or failed.
- Sanitized error details and evidence.
- Any follow-up issue and its owner.

Do not include credentials, OTP values, student personal data, or private uploaded files in the test report.

## Previously recorded local verification

The project audit notes record a local run with **94 backend tests passing**, along with a successful frontend build and ESLint check. Those results are historical snapshots from that audit, not live status indicators. Re-run the commands above before reporting current results.

A successful local test run is not the same as production approval. Live provider integrations, browser workflows, deployment configuration, and backup restoration must be verified separately.

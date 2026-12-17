# Assessly V20 test and release checklist

## Automated local checks

Run from the repository root:

```powershell
npm test
npm run build
npm run lint
```

The backend suite uses mocked database, storage, email and Gemini boundaries. It covers registration/OTP, session checks, password reset, role/class rules, class history, PDF upload state and lifecycle, student attachment consistency, AI validation/retries/job fencing/history, result metrics, rate limiting, migration safeguards, autosave draft handling and Assessly session cleanup. It does not prove a real provider connection or browser-to-database end-to-end behavior.

Frontend production build checks JSX/module compilation and bundling. A dedicated React component/E2E test runner is not configured in the current frontend workspace. Frontend state helpers have Node tests; route/UI behavior remains an integration test item.

## Required isolated-environment integration run

Use a disposable MySQL database, test-only accounts, a private Supabase test bucket, a Gemini test project/model, and a test SMTP sender. Never use production academic records or storage objects for this run.

- [ ] Teacher registration → OTP delivery → verification → sign-in → `/auth/me` verification state.
- [ ] Student registration → OTP delivery → verification → sign-in.
- [ ] Teacher creates a class; student joins by invite; role boundaries reject unauthorized operations.
- [ ] Teacher class creation/edit/history/student management and invite links; verify all existing memberships, assessments, submissions, marks, results, and class audit rows remain accessible.
- [ ] Verify the class deletion impact confirmation and that classes with assessment, submission, or result history cannot be deleted.
- [ ] Upload a single PDF directly to Supabase; verify signed-upload ownership, object and MySQL lifecycle state. Confirm sequential uploads work and only one pending upload is allowed at a time.
- [ ] Cancel a pending upload, test an ambiguous completion response, and confirm ready files cannot be removed through pending cancellation.
- [ ] Reuse an existing PDF; run Gemini generation; check temporary local/Gemini files are cleaned and completed history persists after source PDF deletion.
- [ ] Review/edit AI questions and answers; add to Question Bank; publish a paper assigned to an active class.
- [ ] Student starts, refreshes, autosaves, resumes, and submits an assessment; test multiple tabs, deadline, one-attempt and duplicate submission behavior.
- [ ] Test automatic MCQ, multiple-select, true/false and fill-blank grading, including negative marking and alternatives.
- [ ] Test teacher manual short/long/coding grading, mark edits, feedback and result publication.
- [ ] Verify student APIs and UI conceal answer keys before the authorized release state and show only published results.
- [ ] Exercise authorized and unauthorized downloads, attachment replacement/deletion, storage failure and database rollback/recovery paths.
- [ ] Test SMTP/Gemini/Supabase failure modes and sanitized user-facing errors using provider test accounts.
- [ ] Run migration `status` against a disposable clone; verify adoption/partial-state handling, backup restoration, and apply behavior there before production scheduling.

## Current audit evidence

- Backend automated suite: **94 passed, 0 failed** (mocks/unit tests).
- Frontend production build: **passed**.
- ESLint: **passed**.
- Live npm audit: **zero known vulnerabilities at audit time**.
- Migration runner syntax check: **passed**.
- Live MySQL, SMTP, Gemini, Supabase Storage, browser UI/E2E and backup restore: **not performed**.

Assessly is not declared production-ready until every required isolated integration item has evidence and deployment backups, TLS, logging, monitoring and migration state are verified.

# Assessly API route catalog

API base path is `/api`. JSON errors use `{ "message": "..." }`; rate-limit errors may include `retryAfterSeconds`. Authenticated routes require `Authorization: Bearer <JWT>`. Teacher/student ownership and role checks are enforced server-side. This catalog summarizes route groups; request and response shapes should also be checked in their route implementation before integrating a new client.

## Public and account routes

| Routes                                                      | Access               | Purpose                                                                |
| ----------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------- |
| `GET /health`, `GET /time`                                  | Public               | API/database health and server time.                                   |
| `GET /public/content`                                       | Public               | Public landing page content.                                           |
| `GET /auth/captcha`                                         | Public               | Signup/sign-in challenge.                                              |
| `POST /auth/signup`                                         | Public, rate limited | Create pending unverified account and send or identify OTP delivery.   |
| `POST /auth/verify-email`, `POST /auth/resend-verification` | Public, rate limited | Verify/resend email OTP. Verification is required before JWT issuance. |
| `POST /auth/signin`                                         | Public, rate limited | Authenticate an active verified account.                               |
| `POST /auth/forgot-password`, `POST /auth/reset-password`   | Public, rate limited | Privacy-preserving password reset request and OTP reset.               |
| `GET /auth/me`                                              | Authenticated        | Current database-backed user/profile state.                            |

## Profile, settings, dashboard and notifications

- `GET/PUT /profile` — current user's profile; password changes invalidate existing sessions.
- `GET/PUT /settings/notifications` — current user's notification preferences.
- `GET /dashboard` — role-scoped dashboard summary.
- `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/read-all` — current user's notifications.

## Classes

- `GET/POST /classes` — list or create classes (teacher creates; class name/subject are primary).
- `GET /classes/search` — teacher class lookup.
- `PUT /classes/:id` — edit an owned class.
- `GET /classes/:id/history` — class history for its teacher.
- `GET /classes/:id/members`, `GET /classes/:id/students/search` — teacher student management/search.
- `POST /classes/:id/members`, `DELETE /classes/:id/members/:studentId` — teacher roster operations.
- `GET /classes/:id/deletion-impact` — inspect memberships and academic history before showing the delete confirmation.
- `DELETE /classes/:id` — permanent deletion is blocked when assessments, submissions, or results are attached. Memberships are removed only after confirmation; student accounts remain.
- `POST /classes/join` — student joins with a valid invitation.

## Assessments and submissions

- `GET/POST /assessments`, `GET/PATCH /assessments/:id` — list/create/read/update assessments.
- `POST /assessments/from-question-bank` — build from reviewed bank questions.
- `PUT /assessments/:id/classes` — assign owned active classes.
- `POST /assessments/:id/questions`, `PATCH/DELETE /assessments/:id/questions/:questionId`, `POST /assessments/:id/questions/reorder` — teacher paper editing.
- `POST /assessments/:id/publish` — publish an owned assessment.
- `POST /assessments/:id/start` — student starts an eligible assessment.
- `POST /submissions/:id/answers` — save editable answers and attachment references.
- `POST /submissions/:id/submit` — finalize a student attempt; duplicate/finalized writes are rejected.
- `GET /submissions/history`, `GET /submissions/:id` — role-scoped submission/history views.

## AI Studio and Question Bank

- `GET /ai/health`, `POST /ai/test-connection` — teacher/provider status checks.
- `GET/DELETE /ai/history`, `POST /ai/generate-questions`, `GET /ai/generate-questions/:jobId` — teacher PDF generation, polling, and history. Requests use one ready teacher PDF and idempotency keys; completed history is independent of source PDF deletion.
- `POST /ai/save-to-bank`, `POST /ai/create-assessment` — teacher-reviewed question set workflows.
- `GET/POST /question-bank`, `PUT/DELETE /question-bank/:id`, `POST /question-bank/bulk-delete` — teacher-owned bank questions.

Objective answer keys are teacher-only until the authorized result-release stage. Student assessment payloads use saved snapshots without exposing protected correct answers early.

## Files and storage

- `GET /files` — teacher's ready PDF list.
- `POST /files/upload-intents`, `POST /files/:id/complete`, `POST /files/:id/cancel` — signed one-PDF upload lifecycle and pending-only cancellation.
- `POST /files` — compatibility teacher upload endpoint.
- `POST /files/student-answer/:submissionId/:questionId` — student attachment upload while submission is editable.
- `GET /files/:id/download`, `DELETE /files/:id` — authorized short-lived download and safe deletion. Teacher ownership, student answer ownership, submission editability, and attachment references are checked.

Teacher PDFs are private temporary sources: one PDF per operation, at most 15 MB, with signature and MIME validation. Teachers may upload sequentially without an application file-count cap; only one pending upload per teacher is allowed at a time. Completed sources are scheduled for safe delayed cleanup while AI history and saved question records remain durable. Student answer attachment rules remain separate.

## Evaluation and results

- `GET /evaluations/assessment/:assessmentId/submissions`, `GET /evaluations/pending` — teacher evaluation queue.
- `POST /evaluations/submissions/:submissionId/questions/:questionId/suggest` — optional provisional writing suggestion.
- `PUT /evaluations/submissions/:submissionId/questions/:questionId` — teacher marks/feedback for subjective answers.
- `POST /evaluations/submissions/:submissionId/publish-result` — teacher result publication after grading.
- `POST /evaluations/assessment/:assessmentId/reminders` — teacher email reminders.
- `GET /results`, `GET /results/teacher-summary`, `GET /results/:id/print-data`, `GET /results/:id/csv` — scoped result views/exports.

Students see results only when the assessment's release workflow permits it.

## Security notes

- Never put Supabase service-role, Gemini, SMTP or JWT secrets in browser configuration.
- Never treat a client-supplied ID as proof of ownership; API routes verify the authenticated owner/role.
- Database errors remain server errors (503 where auth lookup is temporarily unavailable), not invalid-session responses.
- Keep CORS to the exact frontend origin and use HTTPS in production.

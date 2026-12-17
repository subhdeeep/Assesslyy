# Assessly API Reference

This document is a route catalogue for developers integrating with or maintaining the Assessly frontend and backend. It groups the API endpoints by feature and summarizes their access requirements.

It is not a generated OpenAPI specification. For exact request fields, response payloads, and validation rules, use the corresponding route implementation as the source of truth.

## API conventions

- **Base path:** `/api`
- **Response format:** JSON.
- **Error format:** `{ "message": "..." }`; rate-limit responses may also include `retryAfterSeconds`.
- **Authentication:** unless a route is marked public, send `Authorization: Bearer <JWT>`.
- **Authorization:** the backend checks account role and resource ownership. A client-supplied ID is never proof of ownership.

## Public and account routes

| Routes | Access | Purpose |
|---|---|---|
| `GET /health`, `GET /time` | Public | API/database health and server time. |
| `GET /public/content` | Public | Public landing-page content. |
| `GET /auth/captcha` | Public | Sign-up/sign-in challenge. |
| `POST /auth/signup` | Public, rate limited | Create a pending account and initiate OTP delivery. |
| `POST /auth/verify-email`, `POST /auth/resend-verification` | Public, rate limited | Verify or resend email OTP. Verification is required before a session is issued. |
| `POST /auth/signin` | Public, rate limited | Authenticate an active, verified account. |
| `POST /auth/forgot-password`, `POST /auth/reset-password` | Public, rate limited | Request and complete password reset. |
| `GET /auth/me` | Authenticated | Return the current database-backed user/profile state. |

## Profile, settings, dashboard, and notifications

- `GET/PUT /profile` — view or update the current user's profile. Password changes invalidate existing sessions.
- `GET/PUT /settings/notifications` — read or update the current user's notification preferences.
- `GET /dashboard` — return a role-scoped dashboard summary.
- `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/read-all` — manage the current user's notifications.

## Classes and student membership

- `GET/POST /classes` — list or create classes. Teachers create classes.
- `GET /classes/search` — search a teacher's classes.
- `PUT /classes/:id` — edit a class owned by the current teacher.
- `GET /classes/:id/history` — view class history.
- `GET /classes/:id/members`, `GET /classes/:id/students/search` — view and search class members.
- `POST /classes/:id/members`, `DELETE /classes/:id/members/:studentId` — add or remove a student from a class.
- `GET /classes/:id/deletion-impact` — inspect memberships and academic history before presenting a deletion confirmation.
- `DELETE /classes/:id` — permanently delete a class only when the history guard allows it. Student accounts are not deleted.
- `POST /classes/join` — allow a student to join with a valid invitation.

## Assessments and submissions

- `GET/POST /assessments`, `GET/PATCH /assessments/:id` — list, create, read, or update assessments.
- `POST /assessments/from-question-bank` — create an assessment from reviewed question-bank entries.
- `PUT /assessments/:id/classes` — assign an assessment to owned, active classes.
- `POST /assessments/:id/questions`, `PATCH/DELETE /assessments/:id/questions/:questionId`, `POST /assessments/:id/questions/reorder` — manage assessment questions.
- `POST /assessments/:id/publish` — publish an owned assessment.
- `POST /assessments/:id/start` — start an eligible student attempt.
- `POST /submissions/:id/answers` — save editable answers and attachment references.
- `POST /submissions/:id/submit` — finalize an attempt. Duplicate or finalized writes are rejected.
- `GET /submissions/history`, `GET /submissions/:id` — return role-scoped submission history and details.

## AI Studio and Question Bank

- `GET /ai/health`, `POST /ai/test-connection` — inspect AI provider configuration/connectivity.
- `GET/DELETE /ai/history`, `POST /ai/generate-questions`, `GET /ai/generate-questions/:jobId` — generate questions from a teacher PDF, poll a generation job, and manage generation history.
- `POST /ai/save-to-bank`, `POST /ai/create-assessment` — save teacher-reviewed questions or use them to create an assessment.
- `GET/POST /question-bank`, `PUT/DELETE /question-bank/:id`, `POST /question-bank/bulk-delete` — manage teacher-owned question-bank entries.

Generation requests use a ready teacher PDF and an idempotency key. Completed AI history is retained independently of source-PDF cleanup. Objective answer keys remain protected from students until the applicable result-release stage.

## Files and storage

- `GET /files` — list the teacher's ready PDF sources.
- `POST /files/upload-intents`, `POST /files/:id/complete`, `POST /files/:id/cancel` — manage the signed one-PDF upload lifecycle and pending-upload cancellation.
- `POST /files` — compatibility teacher-upload endpoint.
- `POST /files/student-answer/:submissionId/:questionId` — upload a student answer attachment while the submission is editable.
- `GET /files/:id/download`, `DELETE /files/:id` — download or delete an authorized file.

Teacher PDF uploads are private temporary sources. Each operation accepts one PDF up to 15 MB, with MIME and file-signature validation. Teachers can upload sequentially; only one pending upload per teacher is allowed at a time. Completed sources are scheduled for delayed cleanup, while generated question data and completed AI history remain available. Student answer attachments follow a separate lifecycle.

See [Temporary Teacher PDF Lifecycle](TEMPORARY_PDF_LIFECYCLE.md) for the detailed file-state and cleanup behavior.

## Evaluation and results

- `GET /evaluations/assessment/:assessmentId/submissions`, `GET /evaluations/pending` — view the teacher's evaluation queue.
- `POST /evaluations/submissions/:submissionId/questions/:questionId/suggest` — request an optional provisional writing suggestion.
- `PUT /evaluations/submissions/:submissionId/questions/:questionId` — save teacher-awarded marks and feedback for subjective answers.
- `POST /evaluations/submissions/:submissionId/publish-result` — publish a graded result.
- `POST /evaluations/assessment/:assessmentId/reminders` — send assessment reminder emails.
- `GET /results`, `GET /results/teacher-summary`, `GET /results/:id/print-data`, `GET /results/:id/csv` — view or export role-scoped results.

Students see results only when the assessment's release workflow allows them.

## Security and integration notes

- Keep Supabase service-role, Gemini, SMTP, and JWT secrets in the backend environment only.
- Do not treat an ID supplied by a browser as authorization. The API verifies the authenticated user, role, and resource ownership.
- A temporary database failure during an authenticated lookup is reported as a server-side availability error, not as an invalid-session response.
- In production, use HTTPS and configure CORS for the exact frontend origin.

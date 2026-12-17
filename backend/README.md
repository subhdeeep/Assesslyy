# Assessly Backend

The Assessly backend is the API and application-services layer for the assessment platform. It is built with **Node.js**, **Express**, and **MySQL**. It also connects to private Supabase Storage, Google Gemini, and SMTP email services.

The frontend communicates with the backend through the `/api` routes. Teacher and student permissions are checked by the backend; a client-side role check is not treated as proof of access.

## What the backend does

- Handles registration, email OTP verification, sign-in, password reset, and session validation.
- Manages teacher classes, student membership, assessments, question banks, submissions, grading, and results.
- Coordinates AI-assisted question generation through Gemini.
- Manages private teacher PDF sources and student answer attachments.
- Sends verification, password-reset, reminder, and notification emails.
- Runs scheduled assessment and file-cleanup tasks.

## Request and code structure

```text
backend/
├── scripts/        # Database, storage, email, and AI utility commands
├── src/
│   ├── config/     # Database connection and shared configuration
│   ├── middleware/ # Authentication and request middleware
│   ├── routes/     # Express API route modules
│   ├── services/   # Business logic and external-service integrations
│   ├── utils/      # Shared security, date, rate-limit, and config helpers
│   └── server.js   # Express application and startup
└── tests/          # Backend automated tests
```

### Main route groups

| Route module | Responsibility |
|---|---|
| `auth.routes.js` | Registration, verification, sign-in, and password reset |
| `classes.routes.js` | Classes, invitations, and student membership |
| `assessments.routes.js` | Assessment creation, editing, and publication |
| `ai.routes.js` | AI Studio and question-generation workflows |
| `question-bank.routes.js` | Teacher question-bank operations |
| `files.routes.js` | Teacher PDF and student attachment operations |
| `submissions.routes.js` | Student answers and submission lifecycle |
| `evaluations.routes.js` | Teacher grading and feedback |
| `results.routes.js` | Published results and exports |
| `dashboard.routes.js`, `profile.routes.js`, `settings.routes.js`, `notifications.routes.js`, `public.routes.js` | Supporting application features |

For the route catalogue, access rules, and endpoint groups, see [API Reference](../docs/API.md).

## Authentication and access control

Authenticated requests use a bearer token:

```http
Authorization: Bearer <JWT>
```

The authentication middleware validates the token and checks the current user record, account status, email-verification state, and session version. Role middleware restricts teacher-only and student-only operations. Routes and services must also verify ownership of the requested resource where applicable.

Never rely only on a frontend check to protect an API operation.

## Environment configuration

Create a local backend environment file from the example:

```powershell
Copy-Item backend/.env.example backend/.env
```

Configure the values required by your local setup, including:

- MySQL connection settings and database name.
- A strong JWT secret.
- Supabase project URL, private bucket name, and backend service-role key.
- Gemini API key for AI question generation.
- SMTP settings for email delivery.
- Frontend origin and trusted proxy settings when required by the environment.

Keep `backend/.env` private. Do not commit it, expose backend secrets through `VITE_*` variables, or paste credentials into issues or documentation. The example file should contain placeholders only.

## Run the backend

Run these commands from the repository root.

Start the backend in development mode:

```bash
npm run dev --workspace backend
```

Start the frontend and backend together:

```bash
npm run dev
```

Start the backend without the development watcher:

```bash
npm run start --workspace backend
```

The API uses port `5000` by default. Its health endpoint is:

```text
http://localhost:5000/api/health
```

The health endpoint checks database and storage availability and reports whether Gemini and email services are configured. A healthy response does not prove that a real Gemini generation or email delivery has succeeded; those workflows require separate integration checks.

## Useful project commands

Run from the repository root unless noted otherwise.

| Command | Purpose |
|---|---|
| `npm test` | Run backend automated tests |
| `npm run lint` | Run ESLint checks |
| `npm run build` | Build the frontend |
| `npm run db:migrations --workspace backend -- status` | Inspect migration state without applying migrations |
| `npm run db:migrations --workspace backend -- apply <filename>` | Apply or record one explicitly named migration |
| `npm run gemini:check --workspace backend` | Check configured Gemini connectivity |
| `npm run smtp:check --workspace backend` | Check configured SMTP transport |

Database migrations are not automatically applied by the server. Read [Database Migrations](../docs/DATABASE_MIGRATIONS.md) and verify a backup before applying one. Storage migration and reconciliation scripts can affect real files; review their instructions and target environment before running them.

## Related documentation

- [API Reference](../docs/API.md)
- [Database Migrations](../docs/DATABASE_MIGRATIONS.md)
- [Temporary Teacher PDF Lifecycle](../docs/TEMPORARY_PDF_LIFECYCLE.md)
- [Testing and Release Checklist](../docs/TESTING_AND_RELEASE_CHECKLIST.md)
- [Release Readiness Review](../docs/RELEASE_READINESS_PHASE5.md)

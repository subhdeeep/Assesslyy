# Assessly V20

Assessly is a free role-based assessment platform for teachers and students. It uses React/Vite, Express, MySQL, private Supabase Storage, Gemini, and SMTP email. The application remains a monolith; teacher and student authorization is enforced by the API.

## Requirements

- Node.js 20 or newer and npm.
- MySQL 8 or compatible MariaDB with InnoDB.
- A private Supabase Storage bucket for uploaded PDFs and answer attachments.
- Gemini API access for AI question generation (optional for non-AI workflows).
- SMTP credentials for email OTP delivery (development can use console OTP output).

## Install and run locally

From the repository root:

```powershell
npm install
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
```

Edit `backend/.env` locally with MySQL, JWT, Supabase, Gemini and SMTP values. Keep backend secrets on the server; never add secrets to `VITE_*` variables or commit `.env` files. For local frontend/API use, `frontend/.env` can set `VITE_API_URL=http://localhost:5000/api`; Vite proxies `/api` to the backend by default when it is unset.

Create an empty development database and import the checked-in schema using your normal MySQL client. Then inspect migration state:

```powershell
npm run db:migrations --workspace backend -- status
```

The migration command connects using the backend environment. Read [Database migrations](docs/DATABASE_MIGRATIONS.md), take and verify a backup, and apply migrations only with an explicit named command. The server does not apply SQL migrations at startup. Do not run migrations against production until the disposable-database rehearsal and restore test pass.

Start both services from the repository root:

```powershell
npm run dev
```

Frontend: `http://localhost:5173`  
Backend health: `http://localhost:5000/api/health`

## Service setup

### MySQL

Use InnoDB and the schema at `database/assessly.sql`. Production requires `DB_SSL=true` with certificate verification. Apply subsequent versioned SQL files through the migration instructions; do not manually edit historical records to silence schema errors.

### Supabase Storage

Create a private bucket (default name `assessly-files`). Configure `SUPABASE_URL`, `SUPABASE_STORAGE_BUCKET`, and the service-role key in backend environment only. The server creates short-lived signed upload/download URLs and checks ownership before issuing them. Never expose a service-role key in frontend code or a `VITE_*` variable.

### Gemini

Set `GEMINI_API_KEY` on the backend. Optional model configuration can be supplied through `GEMINI_MODEL` and `GEMINI_FALLBACK_MODELS`; use model identifiers verified for the project and account. Generation is subject to provider quota and availability.

### SMTP

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`. In development without SMTP, OTPs are delivered to the backend console and are explicitly identified as console delivery. Production startup requires SMTP configuration.

## Environment examples

- Backend: [backend/.env.example](backend/.env.example)
- Frontend: [frontend/.env.example](frontend/.env.example)

Both files contain placeholders only. Treat any populated local `.env` as private, rotate credentials if accidentally exposed, and keep it out of archives and source control.

## Tests and build

```powershell
npm test
npm run build
```

Automated backend tests use mocks for MySQL, Supabase, Gemini, and SMTP service boundaries. They do not prove those external accounts are reachable. The frontend has a production bundle check and Node tests for state utilities; a React component/browser E2E runner is not configured yet. Use [Testing and release checklist](docs/TESTING_AND_RELEASE_CHECKLIST.md) for the required isolated integration run.

## API reference

See [API route catalog](docs/API.md) for endpoint groups, role requirements, and protected file/answer-key behavior. Unless marked public, endpoints require `Authorization: Bearer <JWT>`. Teacher and student endpoints also check role and resource ownership.

## Deployment

Build the frontend with `npm run build`; serve `frontend/dist` through HTTPS and route `/api` to the Express service. Set exact `FRONTEND_URL`, `TRUST_PROXY_HOPS` for the verified proxy topology, and `DB_SSL=true`. Restrict direct network access to Node when trusting proxy headers. Use centralized access-controlled logs and monitoring, shared rate-limit storage when running multiple API instances, and private secret management.

Before release, verify encrypted MySQL backups and a restore drill, Supabase object recovery/retention, migration state, SMTP, Gemini quota, health checks, and the end-to-end workflows in the release checklist. See [Phase 5 release audit](docs/RELEASE_READINESS_PHASE5.md). The application must not be called production-ready until the live integrations and restore workflow have passed.

## Backup and recovery

Back up MySQL with a provider-supported consistent snapshot/PITR strategy, including the `schema_migrations` table. Keep a tested restore process and defined retention/RPO/RTO. Supabase Storage needs its own backup/replication or retention plan. The storage migration script is resumable and intentionally keeps local rollback files; storage reconciliation is report-only and does not delete objects.

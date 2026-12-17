# Assessly

### Smarter Assessments. Simpler Learning.
<<<<<<< HEAD

**Assessly** is an AI-powered assessment management platform designed to make the assessment process easier for teachers and students.

It provides a centralized environment where teachers can prepare questions, create assessments and manage student evaluations, while students can access and complete their assigned assessments.

By combining AI-assisted question generation with a role-based assessment system, Assessly aims to reduce manual work and make academic assessment more organised and efficient.

---

## What makes Assessly different?

- **AI-Powered Question Generation:** Generate assessment questions using Google's Gemini AI.
- **Centralized Question Bank:** Organise and manage questions for future assessments.
- **Assessment Management:** Create assessment papers and distribute them to students.
- **Separate User Experiences:** Dedicated teacher and student workflows with role-based access control.
- **Automated Evaluation:** Support automatic evaluation of objective questions.
- **Teacher-Assisted Evaluation:** Allow teachers to review and evaluate descriptive answers.
- **Secure File Management:** Store uploaded PDFs and answer attachments using private Supabase Storage.
- **Email OTP Authentication:** Support email-based OTP verification.

## How does it work?

### For Teachers

Teachers can use Assessly to manage the assessment creation and evaluation process.

- Generate questions with AI assistance.
- Organise questions in a question bank.
- Create and configure assessment papers.
- Assign assessments to students.
- Review and evaluate descriptive responses.

### For Students

Students get a dedicated portal for their academic assessments.

- Access assigned assessments.
- Attempt available questions.
- Submit assessment responses.
- Participate in the assessment process through their student account.

---

## Technology Stack

Assessly is developed using a modern full-stack JavaScript architecture.

| Layer | Technologies |
|---|---|
| Frontend | React.js, Vite |
| Backend | Node.js, Express.js |
| Database | MySQL |
| File Storage | Supabase Storage |
| AI Integration | Google Gemini |
| Authentication | JWT, Email OTP |
| Email Service | SMTP |

The application follows a monolithic architecture, with teacher and student permissions enforced by the backend API.

---

## Project Structure

```text
Assessly/
├── backend/       # Express server and API
├── frontend/      # React application
├── database/      # MySQL schema and migrations
├── docs/          # Technical documentation
├── package.json
└── README.md
```

---

# Getting Started

Want to explore or run Assessly locally? Follow the instructions below.
=======
>>>>>>> 1b69453 (Improve backend and project documentation)

**Assessly** is an AI-powered assessment management platform designed to make the assessment process easier for teachers and students.

<<<<<<< HEAD
- Node.js 20 or newer
- npm
- MySQL 8 or compatible MariaDB
- Supabase account and private Storage bucket
- Gemini API key (optional for non-AI workflows)
- SMTP credentials for email OTP delivery

## Installation

=======
It provides a centralized environment where teachers can prepare questions, create assessments and manage student evaluations, while students can access and complete their assigned assessments.

By combining AI-assisted question generation with a role-based assessment system, Assessly aims to reduce manual work and make academic assessment more organised and efficient.

---

## What makes Assessly different?

- **AI-Powered Question Generation:** Generate assessment questions using Google's Gemini AI.
- **Centralized Question Bank:** Organise and manage questions for future assessments.
- **Assessment Management:** Create assessment papers and distribute them to students.
- **Separate User Experiences:** Dedicated teacher and student workflows with role-based access control.
- **Automated Evaluation:** Support automatic evaluation of objective questions.
- **Teacher-Assisted Evaluation:** Allow teachers to review and evaluate descriptive answers.
- **Secure File Management:** Store uploaded PDFs and answer attachments using private Supabase Storage.
- **Email OTP Authentication:** Support email-based OTP verification.

## How does it work?

### For Teachers

Teachers can use Assessly to manage the assessment creation and evaluation process.

- Generate questions with AI assistance.
- Organise questions in a question bank.
- Create and configure assessment papers.
- Assign assessments to students.
- Review and evaluate descriptive responses.

### For Students

Students get a dedicated portal for their academic assessments.

- Access assigned assessments.
- Attempt available assessments.
- Submit assessment responses.
- Participate in the assessment process through their student account.

---

## Technology Stack

Assessly is developed using a modern full-stack JavaScript architecture.

| Layer | Technologies |
|---|---|
| Frontend | React.js, Vite |
| Backend | Node.js, Express.js |
| Database | MySQL |
| File Storage | Supabase Storage |
| AI Integration | Google Gemini |
| Authentication | JWT, Email OTP |
| Email Service | SMTP |

The application follows a monolithic architecture, with teacher and student permissions enforced by the backend API.

---

## Project Structure

```text
Assessly/
├── backend/       # Express server, API routes, and services
│   └── README.md  # Backend architecture and developer guide
├── frontend/      # React application
├── database/      # MySQL schema and migrations
├── docs/          # Technical documentation
│   └── README.md  # Documentation index
├── package.json
└── README.md
```

---

## Getting Started

Want to explore or run Assessly locally? Follow the instructions below.

### Requirements

- Node.js 20 or newer
- npm
- MySQL 8 or compatible MariaDB
- Supabase account and private Storage bucket
- Gemini API key (optional for non-AI workflows)
- SMTP credentials for email OTP delivery

### Installation

>>>>>>> 1b69453 (Improve backend and project documentation)
Clone the repository:

```bash
git clone https://github.com/subhdeeep/Assesslyy.git
cd Assesslyy
```

Install dependencies and create local environment files:

```powershell
npm install
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
```

Configure the environment variables in the respective files.

Set up your MySQL database using:

```text
database/assessly.sql
```

Check database migration status:

```bash
npm run db:migrations --workspace backend -- status
```

<<<<<<< HEAD
Read the database migration guide before applying any migrations:

[Database Migration Guide](docs/DATABASE_MIGRATIONS.md)

## Run the Application

=======
Read the [Database Migration Guide](docs/DATABASE_MIGRATIONS.md) before applying any migrations.

### Run the Application

>>>>>>> 1b69453 (Improve backend and project documentation)
Start the frontend and backend together:

```bash
npm run dev
```

**Local Development URLs**

- Frontend: http://localhost:5173
- Backend Health Check: http://localhost:5000/api/health

---

## Testing and Build

Run the automated tests:

```bash
npm test
```

Build the frontend:

```bash
npm run build
```

For complete testing instructions, see the [Testing and Release Checklist](docs/TESTING_AND_RELEASE_CHECKLIST.md).

---

<<<<<<< HEAD
## Documentation

For additional technical information:

- [API Documentation](docs/API.md)
- [Database Migration Guide](docs/DATABASE_MIGRATIONS.md)
- [Testing and Release Checklist](docs/TESTING_AND_RELEASE_CHECKLIST.md)
- [Release Readiness Report](docs/RELEASE_READINESS_PHASE5.md)

---

## Security

Security is an important part of Assessly's architecture.

=======
## Developer Documentation

- [Backend Architecture and Guide](backend/README.md)
- [Documentation Index](docs/README.md)
- [API Reference](docs/API.md)
- [Database Migrations](docs/DATABASE_MIGRATIONS.md)
- [Temporary Teacher PDF Lifecycle](docs/TEMPORARY_PDF_LIFECYCLE.md)
- [Testing and Release Checklist](docs/TESTING_AND_RELEASE_CHECKLIST.md)
- [Release Readiness Review](docs/RELEASE_READINESS_PHASE5.md)

---

## Security

Security is an important part of Assessly's architecture.

>>>>>>> 1b69453 (Improve backend and project documentation)
- Teacher and student authorization is enforced by the backend.
- Uploaded files are managed through private Supabase Storage.
- Sensitive environment variables remain on the backend.
- JWT-based authentication protects restricted API endpoints.
- File access is subject to ownership checks.

**Never commit `.env` files, API keys, database credentials or other sensitive information to the repository.**

---

## Project Information

**Project:** Assessly V20  
**Category:** AI-Powered Assessment Management System  
**Architecture:** Full-Stack Monolithic Application  
**Repository:** [GitHub – Assessly](https://github.com/subhdeeep/Assesslyy)

---

*Assessly — Making academic assessment more organised, accessible and efficient.*

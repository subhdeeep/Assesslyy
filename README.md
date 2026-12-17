# Assessly

### Smarter Assessments. Simpler Learning.

**Assessly** is an AI-powered assessment management platform designed to simplify academic assessment for teachers and students.

It provides a centralized environment where teachers can generate questions, manage question banks, create assessments, assign them to students, and evaluate submissions. Students get a dedicated portal to access assessments, submit answers, and track their academic progress.

By combining AI-assisted question generation with structured assessment management, Assessly aims to make academic workflows more efficient, organised, and accessible.

---

## Key Features

- **AI-Powered Question Generation** — Generate questions from uploaded PDF materials using Google Gemini.
- **Question Bank Management** — Create, organise, edit, and manage reusable questions.
- **Assessment Creation** — Build structured assessment papers using selected questions.
- **Class Management** — Create classes, manage student membership, and distribute assessments.
- **Student Assessment Portal** — Access assigned assessments and submit responses.
- **Automated Evaluation** — Automatically evaluate supported objective question types.
- **Manual Evaluation** — Allow teachers to review descriptive answers and award marks.
- **Results and Performance** — Manage assessment results, feedback, and student performance records.
- **Secure File Management** — Handle PDF resources and answer attachments through private Supabase Storage.
- **Email OTP Authentication** — Support account verification through email-based OTP authentication.

---

## Platform Overview

### Teacher Portal

A dedicated workspace for managing academic assessment activities.

- AI-assisted question generation.
- Question bank organisation.
- Assessment paper creation and configuration.
- Class and student management.
- Assessment assignment and publication.
- Submission review and manual grading.
- Result publication and evaluation management.

### Student Portal

A dedicated environment for students to participate in assessments.

- View assigned assessments.
- Access assessment instructions and questions.
- Submit answers and supporting attachments.
- Track submissions and available results.
- View published marks and teacher feedback.

---

## Technology Stack

Assessly is built using a full-stack JavaScript architecture with integrated AI and cloud services.

| Layer          | Technologies        |
| -------------- | ------------------- |
| Frontend       | React.js, Vite      |
| Backend        | Node.js, Express.js |
| Database       | MySQL               |
| File Storage   | Supabase Storage    |
| AI Integration | Google Gemini       |
| Authentication | JWT, Email OTP      |
| Email Service  | SMTP                |

**Architecture:** Monolithic application with centralized API-based authentication, authorization, and resource ownership validation.

---

## Project Architecture

```text
Assessly/
│
├── backend/          # Server, APIs and business logic
├── frontend/         # React-based user interface
├── database/         # Database schema and migrations
├── docs/             # Technical documentation
│
├── package.json
├── package-lock.json
└── README.md
```

---

## Getting Started

Assessly can be set up locally for development and testing.

### Prerequisites

- Node.js 20 or newer
- npm
- MySQL 8 or compatible MariaDB
- Supabase account with a private Storage bucket
- Google Gemini API key for AI features
- SMTP credentials for email delivery

### Installation

Clone the repository:

```bash
git clone https://github.com/subhdeeep/Assesslyy.git
cd Assesslyy
```

Install project dependencies:

```bash
npm install
```

Create local environment files:

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
```

Configure the required environment variables and database connection.

Import the database schema from:

```text
database/assessly.sql
```

Review the database migration instructions before applying any migrations.

### Run the Application

Start the application services using:

```bash
npm run dev
```

For backend configuration, database setup, and additional development instructions, refer to the dedicated developer documentation.

---

## Testing and Build

Run automated tests:

```bash
npm test
```

Build the frontend:

```bash
npm run build
```

Run code-quality checks:

```bash
npm run lint
```

Refer to the [Testing and Release Checklist](docs/TESTING_AND_RELEASE_CHECKLIST.md) for detailed verification procedures.

---

## Documentation

Explore the technical documentation:

| Document                                                   | Description                                    |
| ---------------------------------------------------------- | ---------------------------------------------- |
| [Backend Guide](backend/README.md)                         | Backend architecture and configuration         |
| [Documentation Index](docs/README.md)                      | Complete documentation overview                |
| [API Reference](docs/API.md)                               | API routes and access control                  |
| [Database Migrations](docs/DATABASE_MIGRATIONS.md)         | Database schema updates                        |
| [PDF Lifecycle](docs/TEMPORARY_PDF_LIFECYCLE.md)           | Teacher PDF storage and cleanup                |
| [Testing Checklist](docs/TESTING_AND_RELEASE_CHECKLIST.md) | Testing and release verification               |
| [Release Readiness](docs/RELEASE_READINESS_PHASE5.md)      | Technical review and deployment considerations |

---

## Security and Access Control

Security is an important part of Assessly's architecture.

- Backend-enforced teacher and student role authorization.
- JWT-based authentication and session validation.
- Resource ownership checks for protected operations.
- Private Supabase Storage for uploaded documents.
- Backend-only management of sensitive API credentials.
- Protected assessment answer keys and result-release workflows.

**Security Note:** Never commit `.env` files, API keys, database credentials, or other sensitive information to the repository.

---

## Project Information

| Attribute    | Details                                                     |
| ------------ | ----------------------------------------------------------- |
| Project Name | Assessly                                                    |
| Version      | V20                                                         |
| Category     | AI-Powered Assessment Management System                     |
| Architecture | Full-Stack Monolithic Application                           |
| Repository   | [GitHub – Assessly](https://github.com/subhdeeep/Assesslyy) |

---

_Assessly — Making academic assessment more organised, accessible, and efficient._

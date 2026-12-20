# Smart Citizen Service Request System

A full-stack citizen service management platform that lets residents submit, track, confirm, and rate local service requests while administrators triage and respond to those requests.

[![Live Frontend](https://img.shields.io/badge/Live%20Frontend-Vercel-000000?logo=vercel)](https://smart-citizen-service-request-syste.vercel.app)
[![Backend](https://img.shields.io/badge/Backend-Render-46E3B7?logo=render)](https://scrs-api.onrender.com/health)
[![Node.js](https://img.shields.io/badge/Node.js-18+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MySQL](https://img.shields.io/badge/MySQL-8+-4479A1?logo=mysql&logoColor=white)](https://www.mysql.com/)

## Overview

The Smart Citizen Service Request System provides a transparent digital channel between citizens and municipal departments. Citizens can report issues with images and locations, receive notifications, follow request progress, confirm submitted details, and provide ratings. Administrators can filter and update requests, assign priority, add internal notes, publish official responses, and monitor service activity.

## Key Features

### Citizens
- Register, verify email by OTP, sign in, and manage a profile
- Submit categorized requests with title, description, address, priority, and up to five images
- Track open, in-progress, resolved, and rejected requests
- View official responses, timelines, and attached evidence
- Confirm requests within the 24-hour review window
- Edit or delete requests while they remain open
- Rate completed service and submit written feedback
- Earn points, levels, streaks, and achievements

### Administrators
- Monitor service totals and status counts
- Search, filter, sort, and page through requests
- Change request status and priority
- Add internal/admin notes and public official responses
- Delete requests and review citizen, category, and attachment details
- Receive high-level operational statistics through the admin dashboard

### Platform
- JWT authentication and role-based authorization
- Password hashing with bcrypt
- OTP verification and email notifications with Nodemailer
- Helmet security headers and Express rate limiting
- Image uploads with MIME and size validation
- MySQL transaction-friendly schema and indexed request fields
- Separate Vercel frontend and Render backend deployments

## Architecture

```text
Frontend (HTML/CSS/Vanilla JavaScript)
  ├── frontend/index.html
  ├── frontend/js/api.js
  └── frontend/js/app.js
            │ REST / JSON
            ▼
Backend (Node.js + Express)
  └── backend/server.js
            │ mysql2/promise
            ▼
MySQL Database
  └── Users, Departments, Categories, Requests,
      Attachments, Timeline, Responses, and Ratings
```

The repository also contains standalone and alternate backend/controller files for development history. `backend/server.js` is the active entry point declared in `backend/package.json`.

## Technology Stack

| Area | Technology |
|---|---|
| Frontend | HTML5, CSS3, vanilla JavaScript |
| Backend | Node.js, Express.js |
| Database | MySQL / MariaDB-compatible SQL |
| Authentication | JWT, bcryptjs |
| Email | Nodemailer with Gmail transport |
| Uploads | Multer with local disk storage |
| Security | Helmet, CORS, express-rate-limit |
| Backend hosting | Render |
| Frontend hosting | Vercel |

## Project Structure

```text
.
├── backend/
│   ├── server.js                # Active Express API
│   ├── db.js                    # Alternate MySQL connection
│   ├── database/
│   │   ├── schema_fixed.sql     # Consolidated application schema
│   │   └── schema.sql           # Extended schema and migrations
│   └── package.json
├── frontend/
│   ├── index.html
│   ├── css/styles.css
│   └── js/
│       ├── api.js               # REST API client
│       └── app.js               # UI and application state
├── database/schema.sql
├── render.yaml                  # Render deployment configuration
├── vercel.json                  # Vercel static deployment configuration
└── package.json                 # npm workspace entry
```

## Local Development

### Prerequisites

- Node.js 18 or newer
- npm
- MySQL 8 or compatible server
- A Gmail account or SMTP provider for OTP/email testing

### 1. Clone the repository

```bash
git clone https://github.com/Samuel-AKINGENEYE/Smart-Citizen-Service-Request-System.git
cd Smart-Citizen-Service-Request-System
```

### 2. Create the database

Import the consolidated schema:

```bash
mysql -u <database-user> -p < backend/database/schema_fixed.sql
```

The schema creates the `smart_city` database and default departments/categories. Review `backend/database/schema.sql` for additional tables and schema changes if installing on an existing database.

### 3. Configure the backend

Create `backend/.env`:

```env
PORT=3000
NODE_ENV=development
JWT_SECRET=replace-with-a-long-random-secret
BASE_URL=http://localhost:3000

DB_HOST=localhost
DB_PORT=3306
DB_USER=<mysql-user>
DB_PASSWORD=<mysql-password>
DB_NAME=smart_city

EMAIL_USER=<gmail-address>
EMAIL_PASS=<gmail-app-password>
```

Without `EMAIL_USER`, the backend logs OTP codes in development mode instead of sending email.

> Never commit `.env` files or real database credentials. For production, rotate any credentials that may have been used in an earlier configuration.

### 4. Install and start

```bash
npm install
npm run dev --workspace backend
```

The API is available at `http://localhost:3000` and the health check is `http://localhost:3000/health`.

### 5. Serve the frontend

Open `frontend/index.html` directly, or run a static server:

```bash
npx serve frontend
```

Set `window.__API_URL__` before loading `js/api.js` if you need to override the API base URL. The default API is `http://localhost:3000/api` on localhost and the deployed Render API elsewhere.

## API Overview

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| `GET` | `/health` | Public | Health check |
| `POST` | `/api/auth/register` | Public | Create citizen account |
| `POST` | `/api/auth/verify-otp` | Public | Verify email OTP |
| `POST` | `/api/auth/resend-otp` | Public | Resend verification OTP |
| `POST` | `/api/auth/login` | Public | Sign in and receive JWT |
| `GET` | `/api/categories` | Public | List active categories |
| `POST` | `/api/requests` | Citizen | Submit request with images |
| `GET` | `/api/requests/my-requests` | Citizen | List current user's requests |
| `GET`, `PUT`, `DELETE` | `/api/requests/:id` | Citizen | Retrieve, update, or delete owned request |
| `POST` | `/api/requests/:id/confirm` | Citizen | Confirm request details |
| `POST` | `/api/requests/:id/rate` | Citizen | Submit rating and feedback |
| `GET` | `/api/user/profile` | Citizen | Read profile and gamification status |
| `GET` | `/api/admin/stats` | Admin | Service statistics |
| `GET` | `/api/admin/requests` | Admin | List all requests |
| `GET` | `/api/admin/requests/:id` | Admin | Retrieve one request |
| `PUT` | `/api/admin/requests/:id/status` | Admin | Change request status |
| `PUT` | `/api/admin/requests/:id/priority` | Admin | Change request priority |
| `POST` | `/api/admin/requests/:id/notes` | Admin | Add internal note |
| `POST` | `/api/admin/requests/:id/response` | Admin | Publish public official response |
| `DELETE` | `/api/admin/requests/:id` | Admin | Delete a request |

API error responses use:

```json
{
  "success": false,
  "message": "Human-readable explanation"
}
```

## Database

Core tables include:

- `users`: authentication, roles, verification, and gamification
- `departments`: municipal departments
- `categories`: request types and SLA durations
- `requests`: citizen submissions and operational status
- `request_attachments`: uploaded image metadata
- `request_timeline`: public and administrative state history
- `request_responses`: official/admin responses
- `request_ratings`: citizen ratings and feedback

## Deployment

### Render backend

`render.yaml` defines the backend service. Configure these environment variables in Render:

- `NODE_ENV=production`
- `JWT_SECRET`
- `BASE_URL`
- `DB_HOST`
- `DB_PORT`
- `DB_USER`
- `DB_PASSWORD`
- `DB_NAME`
- `EMAIL_USER`
- `EMAIL_PASS`

The backend build command is `cd backend && npm install`; the start command is `cd backend && node server.js`.

### Vercel frontend

`vercel.json` serves the `frontend` directory as static files. Deploy the repository from Vercel or run:

```bash
npx vercel --prod
```

If the API domain changes, update `API_URL` in `frontend/js/api.js` or provide `window.__API_URL__` before loading the API script.

## Security Notes

- Use a strong, environment-specific JWT secret.
- Replace fallback database credentials and secrets before any public deployment.
- Restrict CORS origins and configure trusted frontend domains.
- Move request images to object storage for persistent production hosting.
- Add password-reset, refresh-token, automated testing, and audit logging before broad production use.
- Enforce HTTPS and rotate SMTP/database credentials regularly.

## Roadmap

GitHub Issues are used to track the PRD-based roadmap:

1. Production security and configuration hardening
2. Automated integration tests and CI
3. GPS coordinates and map-based request submission
4. SLA deadline tracking and breach alerts
5. Public request heatmap and analytics
6. Persistent cloud image storage
7. Password reset and account recovery
8. Department assignment and field-officer workflows

## Contributing

1. Create a feature branch from `main`.
2. Keep backend route changes consistent with `frontend/js/api.js`.
3. Update SQL schemas when changing persisted data.
4. Document environment variables and deployment changes.
5. Open a pull request with test evidence and relevant issue references.

## Maintainer

**Samuel AKINGENEYE** — <freshtalent491@gmail.com>

## License

License information has not yet been published for this project.

## Backend Testing

The backend uses Jest and Supertest for API integration testing against an isolated MySQL test database.

### Test Coverage

Current integration tests cover:

- Login with valid and invalid credentials
- Missing login credentials
- JWT authentication and rejection of invalid tokens
- Citizen request creation and validation
- Listing and retrieving citizen requests
- Request ownership and authorization
- Updating, confirming, rating, and deleting requests
- Admin access restrictions
- Admin request status and priority updates

Registration input-validation tests are included; email delivery and OTP verification tests are not included yet.

### Run Tests Locally

1. Install dependencies from the repository root:

```bash
npm ci
```

2. Create the isolated test database:

```sql
CREATE DATABASE smart_city_test;
```

3. Grant your local MySQL test user access to `smart_city_test`.

4. Ensure `backend/.env` contains your local MySQL connection credentials. The test setup loads these credentials but forces the database name to `smart_city_test`.

5. Import the test schema:

```bash
mysql -u <database-user> -p smart_city_test < backend/tests/fixtures/schema.sql
```

6. Run the integration tests from the repository root:

```bash
npm test --workspace=backend
```

### GitHub Actions CI

The `Backend API Tests` workflow runs automatically on:

- Pull requests targeting `main`
- Pushes to `main`

GitHub Actions provisions a temporary MySQL 8.0 service, imports the test schema, installs dependencies, and runs the backend integration tests.

CI uses isolated test credentials and does not require production database credentials.

### Test Safety

- Tests must run against `smart_city_test`.
- Test accounts and requests are temporary and cleaned up after each suite.
- Test email transport does not send real emails.
- Never use production credentials or production databases for integration tests.
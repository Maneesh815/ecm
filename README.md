# E-Courses Management System (ECMS)

Web Technologies project: a course-management web app with a **Node.js REST API + SQLite** backend and a single-page frontend.

- **Zero npm dependencies.** Uses only Node's built-in modules (`http`, `node:sqlite`, `crypto`).
- Passwords hashed with scrypt, login via signed JWT (HS256), role-based access (Student / Instructor / Admin).
- Frontend (`public/index.html`) is your original design, now loading everything from the API.

## Run it

Requires **Node.js 22.13 or newer**.

```bash
git clone <your-repo-url>
cd <repo>
cp .env.example .env        # optional for local use
npm start
```

Open http://localhost:3000. The database file is created automatically in `./data/`.

Run the tests: `npm test`

### Demo accounts (created on first run)

| Role       | Email                  | Password      |
|------------|------------------------|---------------|
| Student    | student@ecms.test      | student123    |
| Instructor | instructor@ecms.test   | instructor123 |
| Admin      | admin@ecms.test        | admin123      |

Set `SEED_DEMO_USERS=false` before the first run on any public deployment.

## API

All routes are under `/api`. Authenticated routes need `Authorization: Bearer <token>`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | - | Health check |
| POST | `/auth/register` | - | `{name,email,password}` (password 8+ chars). Always creates a Student |
| POST | `/auth/login` | - | `{email,password,role?}` returns `{token,user}` |
| GET | `/me` | user | Current user |
| GET | `/courses?q=&category=` | optional | List/search courses (adds `enrolled`, `progress` if signed in) |
| POST | `/courses` | Instructor/Admin | `{title,category,instructor?,icon?}` |
| DELETE | `/courses/:id` | Admin | Delete a course |
| POST | `/courses/:id/enroll` | user | Enrol (idempotent) |
| PATCH | `/courses/:id/progress` | user | `{progress: 0-100}` |
| GET | `/dashboard` | user | Stats + "continue learning" |
| GET | `/tasks` | user | Quizzes & assignments with `submitted` flag |
| POST | `/tasks/:id/submit` | user | Submit (idempotent) |
| GET | `/books` | user | E-textbooks |
| GET | `/certificates` | user | Courses at 100% progress |
| GET | `/mentors` | optional | Mentor list with `following` flag |
| POST | `/mentors/:id/follow` | user | Toggle follow |
| GET | `/users` | Admin | List users |
| PATCH | `/users/:id/role` | Admin | `{role}` promote/demote |

Categories: `Frontend`, `Backend`, `Database`, `AI/ML`.

## Project layout

```
server.js          entry point (reads env vars)
src/app.js         routes, validation, auth middleware, static serving
src/auth.js        password hashing + JWT
src/db.js          SQLite schema + seed data
public/index.html  frontend
test/api.test.js   API tests (npm test)
```

## Deploying

GitHub itself only hosts static files (GitHub Pages), so the backend needs a Node host such as Render, Railway or Fly.io.

1. Push this repo to GitHub.
2. Create a Web Service on your host from the repo. Build: none. Start command: `npm start`.
3. Set environment variables: `NODE_ENV=production`, `JWT_SECRET=<long random string>`, `TRUST_PROXY=true`, `SEED_DEMO_USERS=false`.
4. **Persistence:** SQLite is a file. Attach a persistent disk/volume and point `DB_PATH` at it (e.g. `/data/ecms.db`), otherwise data resets on redeploy.

A `Dockerfile` is included if your host supports containers: `docker build -t ecms . && docker run -p 3000:3000 -v ecms-data:/data -e JWT_SECRET=... ecms`.

### Frontend on GitHub Pages (optional)

Serve `public/index.html` from Pages and set the backend URL by adding this line in a script tag above the main script:

```html
<script>window.ECMS_API_BASE = "https://your-backend.onrender.com"</script>
```

Then set `CORS_ORIGIN=https://<username>.github.io` on the backend.

## Notes

- Self-signup only creates Students; an Admin promotes others via `PATCH /users/:id/role`.
- Login and register are rate-limited per IP.
- "Open", "Read" and "Download" buttons are still placeholders (toasts), as in the original page; there is no course-content or file storage yet.

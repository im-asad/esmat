# Appointment request workspace

This repository contains a Vercel-ready admin workspace and scheduled appointment availability monitor for Barcelona. It stores customer identity fields encrypted, follows the user-confirmed portal steps in a headless browser, and emails the admin when the `/acCitar` screen may show availability or differs from the known no-appointments state. Appointment booking remains manual.

## Current foundation

- PostgreSQL data model for organizations, admin users, customer requests, availability observations, and email notification status.
- Identifying customer fields are named as ciphertext fields so the application can enforce encryption at rest before storing values.
- Barcelona is the initial province (`8`); procedure code remains configurable because the screenshots do not expose the official code.
- The checker opens the Barcelona procedure page directly (`/icpplustieb/citar?p=8&locale=es`), skipping the province page. The path is `PROCEDURE_PAGE_PATH` in `src/appointments/portal-checker.ts`.
- On that page, the portal presents separate procedure dropdowns: **TRÁMITES OFICINAS DE EXTRANJERÍA** (which includes **PRESENTACIÓN DE DOCUMENTOS**) and **TRÁMITES POLICÍA NACIONAL** (which includes fingerprinting). These are tracked as separate candidate flows; the screenshots do not show their option values or establish that both should be selected in one submission. The next `#btnAceptar` advances after the intended trámite is selected.
- After choosing a trámite, `/acInfo` offers **Presentación sin Cl@ve**. The user-provided markup identifies this as `#btnEntrar`; activating it submits the form and advances directly, without a separate `Aceptar` click. This confirms the non-Cl@ve entry path exists for the selected province/trámite, not that appointments are available.
- The next page, `/acEntrada`, asks for the customer's NIE, full name, and nationality, then uses `#btnEnviar` (**Aceptar**) to continue. The portal warns that NIE, name/surnames, and nationality must exactly match the assigned citizen details or the appointment will not be honoured. The admin-entered values therefore need to be preserved exactly; avoid trimming, transliteration, or case conversion when submitting them. The request model stores these identity fields as ciphertext.
- `/acValidarEntrada` is a review screen showing the identity associated with the appointment request. The next control is `#btnEnviar` (**Solicitar Cita**, `enviar('solicitud')`). Treat this as an explicit review checkpoint: compare the displayed details with the admin-entered record before continuing. The provided screenshot then shows an options page (request appointment, view/cancel appointments, exit); it does not show a selected date or a completed booking. Personal values visible in screenshots are not copied into project files.
- SMTP configuration is in `.env.example`; admin recipients are configurable with `ADMIN_EMAILS`.
- `src/appointments/portal-checker.ts` runs the browser flow from the procedure page through `/acCitar`. It preserves the admin-entered name and NIE, selects nationality only by an exact visible option match, and checks the identity review screen before continuing. It does not solve CAPTCHA or book an appointment.
- `src/appointments/page-monitor.mjs` classifies the final page. The known no-appointments message is recorded quietly; a page with possible appointment controls, a CAPTCHA/access check, or an unfamiliar page sends a Nodemailer review email. Alert emails contain a request reference and state only, not the page HTML or customer identity.
- After every authenticated scheduled run, Nodemailer sends an admin summary with run ID, counts, result, and safe reason codes for any task needing review. A dispatcher-level failure also sends a failed-run email where SMTP is available. SMTP failure is logged without printing credentials or customer details.
- The initial sign-in uses one shared admin password. Add an identity provider and per-user access controls before inviting multiple staff members.
- Vercel Schedules calls `/api/cron/enqueue` every twenty minutes. Each invocation queues and processes up to five browser tasks, sequentially, within the 300-second function limit. A request never gets a second queued task while one is already waiting or running. The current schedule intentionally uses a cadence longer than Schedules' maximum 15-minute jitter window. Set `CRON_SECRET` to authenticate the scheduled request.

## Run it locally

You need Node.js 24, pnpm, Google Chrome and Docker Desktop (running). The portal appears to accept connections only from some networks, so use a system-wide VPN connected to Spain; a browser-extension VPN will not work.

```sh
git clone https://github.com/im-asad/esmat.git && cd esmat
pnpm install
pnpm local:setup   # creates .env, starts the local database, applies migrations
pnpm dev           # http://localhost:3000, password: ADMIN_PASSWORD in .env
```

Add a request in the dashboard, then run the checker once from another terminal:

```sh
pnpm check:now              # opens Chrome so you can watch each step
pnpm check:now --headless   # same check without a window
```

The Chrome window stays on the final page for 10 seconds before closing. Nothing runs on a schedule locally. Each command checks up to five active requests immediately, ignoring the wait between checks. If the portal is unreachable, it stops before recording anything. Without SMTP credentials, emails are printed in the terminal.

The local database is separate from production. `pnpm local:setup` never changes an existing `.env`. If you point `.env` at the production database, `check:now` processes real requests, and `DATA_ENCRYPTION_KEY` must match production. Stop the local database with `docker compose down`; add `-v` only if you also want to delete its data.

## Supabase database setup

1. Create a Supabase project and open its **Connect** panel.
2. Set `DATABASE_URL` to the **Transaction pooler** connection string (port `6543`) and add `pgbouncer=true` to the query parameters. This is the runtime connection for Vercel functions.
3. Set `DIRECT_URL` to the **Session pooler** connection string (port `5432`), or the direct connection if your network supports IPv6. Prisma uses this for schema operations.
4. Copy `.env.example` to `.env`, fill in both URLs and SMTP credentials, then install dependencies with `pnpm install`.
5. Generate Prisma Client with `pnpm db:generate` and apply checked-in migrations to the development project with `pnpm db:migrate`.

If you keep a local PostgreSQL database for development, set both `DATABASE_URL` and `DIRECT_URL` to that local connection string. Never set the browser to connect directly to Postgres; the Next.js server uses Prisma for database access.

The initial schema is captured in `prisma/migrations/20261219000000_initial`. For each schema change, create a named migration with `pnpm db:migrate --name describe_change`, review the generated SQL, and commit it with the Prisma schema. Before deploying a release, apply pending migrations to the target database with `pnpm db:migrate:deploy`; this command does not create migrations or require a shadow database. Do not run `db:push` against production.

If the Supabase database already has tables created with `db:push`, do not run the initial migration blindly: Prisma will report that the tables already exist. Verify the live schema matches the initial migration, then baseline that database with `pnpm exec prisma migrate resolve --applied 20261219000000_initial`. Supabase's dashboard provides the exact host and username; don't construct the pooler hostname manually. Percent-encode reserved characters in the database password.

## Vercel deployment

Deploy this repository as a Next.js project with the repository root as the project root. Vercel detects the framework; the build command runs `prisma generate` before `next build`. Use Node.js 22 or newer.

Set these project environment variables in Vercel before the first deployment:

- `DATABASE_URL`: Supabase transaction pooler URL (port `6543`) with `pgbouncer=true`.
- `DIRECT_URL`: Supabase session pooler URL (port `5432`) or direct URL for Prisma schema operations.
- `ADMIN_PASSWORD`: long random password for the initial single-admin sign-in.
- `ADMIN_SESSION_SECRET`: at least 32 random characters used to sign the HttpOnly session cookie.
- `CRON_SECRET`: random header-safe value used to authorize the scheduled queue endpoint.
- `DATA_ENCRYPTION_KEY`: base64 encoding of exactly 32 random bytes (for example, generate locally with `openssl rand -base64 32`). Keep a secure backup; changing it makes existing customer records unreadable.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, and `ADMIN_EMAILS` for review alerts.
- `ICP_BASE_URL`: `https://icp.administracionelectronica.gob.es/icpplustieb` unless the official portal moves.

The app uses Node.js API routes for Prisma and Nodemailer, not the Edge runtime. Apply schema changes to production through reviewed migrations; do not run `db:push` against production.

## Runtime limitations

The worker uses Vercel Node.js functions with `puppeteer-core` and `@sparticuz/chromium`. Vercel's 300-second maximum function duration bounds each run to five serial browser checks; at a 20-minute schedule, more than five due requests carry over to later runs. With 100 active customers, a full pass takes at least about 6 hours 40 minutes before schedule jitter. Vercel's outbound IP may not be accepted by the government portal. If the portal refuses the connection, the worker marks the check for review and emails the admin; it does not use a proxy or bypass the portal's access controls. Verify the first live run in Vercel function logs and the admin inbox.

The local `appointments-page.html` capture is ignored by Git because it contains customer identity and session-specific data. The code only inspects the rendered page in memory and stores a short state/fingerprint observation. It never saves portal HTML, cookies, or screenshots.

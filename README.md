# Appointment request workspace

This repository contains a Vercel-ready admin MVP for managing customer requests for Barcelona immigration appointments. It supports encrypted request storage, a scheduled queueing endpoint, and a reusable page-change email detector. The scheduled endpoint is not yet connected to a portal checker; staff complete any booking on the official portal.

## Current foundation

- PostgreSQL data model for organizations, admin users, customer requests, availability observations, and email notification status.
- Identifying customer fields are named as ciphertext fields so the application can enforce encryption at rest before storing values.
- Barcelona is the initial province (`8`); procedure code remains configurable because the screenshots do not expose the official code.
- The user-confirmed first transition selects the Barcelona option (`/icpplustieb/citar?p=8&locale=es`) and activates `#btnAceptar` (`Aceptar`).
- On the next screen, the portal presents separate procedure dropdowns: **TRÁMITES OFICINAS DE EXTRANJERÍA** (which includes **PRESENTACIÓN DE DOCUMENTOS**) and **TRÁMITES POLICÍA NACIONAL** (which includes fingerprinting). These are tracked as separate candidate flows; the screenshots do not show their option values or establish that both should be selected in one submission. The next `#btnAceptar` advances after the intended trámite is selected.
- After choosing a trámite, `/acInfo` offers **Presentación sin Cl@ve**. The user-provided markup identifies this as `#btnEntrar`; activating it submits the form and advances directly, without a separate `Aceptar` click. This confirms the non-Cl@ve entry path exists for the selected province/trámite, not that appointments are available.
- The next page, `/acEntrada`, asks for the customer's NIE, full name, and nationality, then uses `#btnEnviar` (**Aceptar**) to continue. The portal warns that NIE, name/surnames, and nationality must exactly match the assigned citizen details or the appointment will not be honoured. The admin-entered values therefore need to be preserved exactly; avoid trimming, transliteration, or case conversion when submitting them. The request model stores these identity fields as ciphertext.
- `/acValidarEntrada` is a review screen showing the identity associated with the appointment request. The next control is `#btnEnviar` (**Solicitar Cita**, `enviar('solicitud')`). Treat this as an explicit review checkpoint: compare the displayed details with the admin-entered record before continuing. The provided screenshot then shows an options page (request appointment, view/cancel appointments, exit); it does not show a selected date or a completed booking. Personal values visible in screenshots are not copied into project files.
- SMTP configuration is in `.env.example`; admin recipients are configurable with `ADMIN_EMAILS`.
- `src/appointments/page-monitor.mjs` classifies appointment-page HTML and emails admins through Nodemailer when the known no-appointments message is absent or appointment controls appear. It deduplicates identical alerts for the lifetime of the running process and does not include page text or customer identity in the email.
- The initial sign-in uses one shared admin password. Add an identity provider and per-user access controls before inviting multiple staff members.
- Vercel Schedules calls `/api/cron/enqueue` every twenty minutes and queues up to 25 due requests per run. The cadence is longer than Schedules' maximum 15-minute jitter window. Set `CRON_SECRET` to authenticate the scheduled request.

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

The app uses Node.js API routes for Prisma and Nodemailer, not the Edge runtime. Apply schema changes to production through reviewed migrations; do not run `db:push` against production.

## What is not established yet

The screenshots show the fingerprinting flow and an availability message that says appointments are available only with Cl@ve PIN for that selected procedure at that time. They do not establish that all Barcelona document submission procedures share that restriction, nor do they identify the desired procedure code. The first navigation transition is user-confirmed; later page transitions still need to be mapped. The pasted proposal's proxy, CAPTCHA, endpoint, and timing claims have not been independently verified and are not implemented here.

Before adding an availability integration, confirm the exact Barcelona procedure and whether an official API or permitted integration exists. This schema intentionally has no fields for portal passwords, session cookies, CAPTCHA tokens, or automated booking credentials.

The monitor is a page-analysis and notification component, not a live portal checker: a future permitted integration must supply the rendered page HTML to `createAppointmentPageMonitor`. The local `appointments-page.html` capture is the current no-availability reference and is intentionally ignored by Git because it contains customer identity and session-specific page data. Unknown page states and calendar/date/slot controls trigger a review email; the monitor never clicks booking controls. The Vercel schedule currently queues work only; no consumer is connected yet.

# Appointment request workspace

This repository contains a Vercel-ready admin MVP for managing customer requests for Barcelona immigration appointments. It supports encrypted request storage and a reusable page-change email detector. A live appointment watcher is not connected yet, and staff complete any booking on the official portal.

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

## Local setup

1. Copy `.env.example` to `.env` and set `DATABASE_URL` and SMTP credentials.
2. Install workspace dependencies with `pnpm install`.
3. Generate the Prisma client with `pnpm db:generate`.
4. Apply the schema to a development database with `pnpm db:push`.

`db:push` is intended for development. Use reviewed migrations for production.

## Vercel deployment

Deploy this repository as a Next.js project with the repository root as the project root. Vercel detects the framework; the build command runs `prisma generate` before `next build`. Use Node.js 22 or newer.

Set these project environment variables in Vercel before the first deployment:

- `DATABASE_URL`: managed PostgreSQL URL (use the provider's pooled URL for runtime access).
- `ADMIN_PASSWORD`: long random password for the initial single-admin sign-in.
- `ADMIN_SESSION_SECRET`: at least 32 random characters used to sign the HttpOnly session cookie.
- `DATA_ENCRYPTION_KEY`: base64 encoding of exactly 32 random bytes (for example, generate locally with `openssl rand -base64 32`). Keep a secure backup; changing it makes existing customer records unreadable.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, and `ADMIN_EMAILS` for review alerts.

The app uses Node.js API routes for Prisma and Nodemailer, not the Edge runtime. Apply schema changes to production through reviewed migrations; do not run `db:push` against production.

## What is not established yet

The screenshots show the fingerprinting flow and an availability message that says appointments are available only with Cl@ve PIN for that selected procedure at that time. They do not establish that all Barcelona document submission procedures share that restriction, nor do they identify the desired procedure code. The first navigation transition is user-confirmed; later page transitions still need to be mapped. The pasted proposal's proxy, CAPTCHA, endpoint, and timing claims have not been independently verified and are not implemented here.

Before adding an availability integration, confirm the exact Barcelona procedure and whether an official API or permitted integration exists. This schema intentionally has no fields for portal passwords, session cookies, CAPTCHA tokens, or automated booking credentials.

The monitor is a page-analysis and notification component, not a live watcher: a future permitted integration must supply the rendered page HTML to `createAppointmentPageMonitor`. The local `appointments-page.html` capture is the current no-availability reference and is intentionally ignored by Git because it contains customer identity and session-specific page data. Unknown page states and calendar/date/slot controls trigger a review email; the monitor never clicks booking controls.

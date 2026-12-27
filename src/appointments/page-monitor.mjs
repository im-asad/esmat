import { createHash } from 'node:crypto';
import nodemailer from 'nodemailer';

const EMPTY_STATE_TEXT = 'En este momento no hay citas disponibles para la reserva sin cl@ve.';

function visibleText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&amp;/gi, '&')
    .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) =>
      String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)),
    )
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Classify a rendered appointment page without retaining or emailing identity data. */
export function classifyAppointmentPage(html) {
  const text = visibleText(html);
  const knownEmpty = text.toLocaleLowerCase('es').includes(EMPTY_STATE_TEXT.toLocaleLowerCase('es'));
  // Every portal page loads date-picker scripts, so look only at the page body.
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  const selectableSlots =
    /type\s*=\s*["'](?:date|radio)["']/i.test(body) ||
    /seleccion(?:e|a)\s+(?:una\s+)?(?:fecha|hora)/i.test(text);
  // Names alone are weak evidence: they do not override an explicit "no appointments" message.
  const possibleAvailability = selectableSlots || (!knownEmpty && /(?:datepicker|calendar|calendario|slot)/i.test(body));

  if (knownEmpty && !possibleAvailability) {
    return { state: 'known-empty', shouldNotify: false, fingerprint: fingerprint('known-empty', 'no-slots-message') };
  }

  const state = possibleAvailability ? 'possible-availability' : 'unrecognized-page';
  // Keep the change key independent of customer identity and page-specific tokens.
  // We only need one admin review alert per detected state; no captured page text is stored.
  return { state, shouldNotify: true, fingerprint: fingerprint(state, state) };
}

function fingerprint(state, text) {
  return createHash('sha256').update(`${state}\n${text}`).digest('hex');
}

/** Create a process-local deduplicating monitor for successive page snapshots. */
export function createAppointmentPageMonitor({ sendAlert }) {
  let lastAlertFingerprint = null;

  return async function inspect(html) {
    const result = classifyAppointmentPage(html);
    if (!result.shouldNotify || result.fingerprint === lastAlertFingerprint) return result;

    // Record only after successful delivery so SMTP errors can be retried.
    await sendAlert({ state: result.state, fingerprint: result.fingerprint });
    lastAlertFingerprint = result.fingerprint;
    return result;
  };
}

export async function sendAppointmentReviewEmail({ state, fingerprint, requestId }) {
  const { recipients, transporter } = mailSetup();

  await transporter.sendMail({
    from: process.env.MAIL_FROM,
    to: recipients,
    subject: 'Appointment portal check needs review',
    text: [
      'The Barcelona appointment monitor needs an admin to review the portal state.',
      requestId ? `Admin request reference: ${requestId}` : '',
      `Detected state: ${state}`,
      `State reference: ${fingerprint}`,
      'Please open the official portal and check how to proceed. The monitor did not complete an appointment booking.',
    ].join('\n\n'),
  });
}

/**
 * @param {{
 *   runId: string,
 *   status: 'SUCCESS' | 'ATTENTION' | 'FAILED',
 *   startedAt: Date,
 *   finishedAt: Date,
 *   enqueued: number,
 *   remaining: number,
 *   outcomes?: Array<{ status: string, state: string }>,
 *   reason?: string,
 * }} report
 */
export async function sendWorkerRunEmail({ runId, status, startedAt, finishedAt, enqueued, remaining, outcomes = [], reason }) {
  const { recipients, transporter } = mailSetup();
  const succeeded = outcomes.filter((item) => item.status === 'SUCCEEDED').length;
  const needsReview = outcomes.filter((item) => item.status === 'NEEDS_REVIEW').length;
  const reasons = outcomes.reduce((counts, item) => {
    if (item.status !== 'SUCCEEDED') counts.set(item.state, (counts.get(item.state) ?? 0) + 1);
    return counts;
  }, new Map());
  const reasonLines = [...reasons].map(([state, count]) => `- ${readableReason(state)}: ${count}`);
  const subject = status === 'SUCCESS'
    ? 'Appointment checker run completed'
    : status === 'ATTENTION'
      ? 'Appointment checker run needs review'
      : 'Appointment checker run failed';

  await transporter.sendMail({
    from: process.env.MAIL_FROM,
    to: recipients,
    subject,
    text: [
      `Run reference: ${runId}`,
      `Result: ${status}`,
      `Started (UTC): ${startedAt.toISOString()}`,
      `Finished (UTC): ${finishedAt.toISOString()}`,
      `Tasks enqueued: ${enqueued}`,
      `Tasks processed: ${outcomes.length}`,
      `Checks completed: ${succeeded}`,
      `Checks needing review: ${needsReview}`,
      `Due requests remaining: ${remaining}`,
      ...(reason ? [`Run failure reason: ${reason}`] : []),
      ...(reasonLines.length ? ['Review reasons:', ...reasonLines] : []),
      ...(outcomes.length === 0 ? ['No worker tasks were available in this run.'] : []),
      'This report includes no customer identity or portal page content.',
    ].join('\n'),
  });
}

function readableReason(reason) {
  return reason.replace(/-at-/g, ' during ').replace(/-/g, ' ');
}

function mailSetup() {
  const recipients = (process.env.ADMIN_EMAILS ?? '').split(',').map((address) => address.trim()).filter(Boolean);
  const smtpConfigured = process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS;
  if (process.env.NODE_ENV !== 'production' && !smtpConfigured) {
    // Local development without SMTP: show the email in the terminal instead.
    const transporter = {
      /** @param {{ subject: string, text: string }} message */
      sendMail: async ({ subject, text }) => { console.log(`\n[email not sent: SMTP is not configured]\n${subject}\n${text}\n`); },
    };
    return { recipients, transporter };
  }
  if (!recipients.length) throw new Error('ADMIN_EMAILS is required');
  for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']) {
    if (!process.env[key]) throw new Error(`${key} is required for email delivery`);
  }
  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  return { recipients, transporter };
}

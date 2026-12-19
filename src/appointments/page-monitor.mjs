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
  const appointmentControls =
    /type\s*=\s*["'](?:date|radio)["']/i.test(html) ||
    /(?:datepicker|calendar|calendario|slot)/i.test(html) ||
    /seleccion(?:e|a)\s+(?:una\s+)?(?:fecha|hora)/i.test(text);
  const possibleAvailability = appointmentControls;

  if (knownEmpty && !possibleAvailability) {
    return { state: 'known-empty', shouldNotify: false, fingerprint: fingerprint('known-empty', text) };
  }

  const state = possibleAvailability ? 'possible-availability' : 'unrecognized-page';
  return { state, shouldNotify: true, fingerprint: fingerprint(state, text) };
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

export async function sendAppointmentReviewEmail({ state, fingerprint }) {
  const recipients = (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean);

  if (!recipients.length) throw new Error('ADMIN_EMAILS must contain at least one recipient');
  for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']) {
    if (!process.env[key]) throw new Error(`${key} is required to send appointment review alerts`);
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });

  await transporter.sendMail({
    from: process.env.MAIL_FROM,
    to: recipients,
    subject: 'Appointment page needs review',
    text: [
      'The Barcelona appointment page differs from the known no-appointments page or may show an availability option.',
      `Detected state: ${state}`,
      `Page fingerprint: ${fingerprint}`,
      'Please open the official portal and check how to proceed. No booking was made by this monitor.',
    ].join('\n\n'),
  });
}

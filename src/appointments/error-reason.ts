/**
 * Prisma often leaves errorCode empty on startup failures, so classify by message.
 * Returns a fixed token only: raw messages can contain hosts and usernames.
 */
export function databaseStartupReason(error: unknown) {
  if (!(error instanceof Error) || error.name !== 'PrismaClientInitializationError') return undefined;
  const message = error.message;
  if (/Environment variable not found|resolved to an empty string/i.test(message)) return 'DATABASE_URL_MISSING';
  if (/must start with the protocol|database string is invalid|parsing connection string/i.test(message)) return 'DATABASE_URL_INVALID';
  if (/query engine|prisma engines/i.test(message)) return 'PRISMA_ENGINE_UNAVAILABLE';
  if (/tenant\/user|tenant or user not found/i.test(message)) return 'DATABASE_PROJECT_OR_USER_NOT_FOUND';
  if (/authentication failed|SASL/i.test(message)) return 'DATABASE_AUTHENTICATION_FAILED';
  if (/too many (?:clients|connections)|max clients|connection slots/i.test(message)) return 'DATABASE_CONNECTION_LIMIT';
  if (/can't reach database server/i.test(message)) return 'DATABASE_UNREACHABLE';
  if (/timed out|timeout/i.test(message)) return 'DATABASE_TIMEOUT';
  if (/database .* does not exist/i.test(message)) return 'DATABASE_NOT_FOUND';
  return 'DATABASE_STARTUP_FAILED';
}

/** Return a low detail, non-sensitive diagnostic for worker failures. */
export function safeWorkerErrorReason(error: unknown, phase = 'worker') {
  const candidate = error as { code?: unknown; errorCode?: unknown; name?: unknown; message?: unknown } | null;
  const code = typeof candidate?.code === 'string'
    ? candidate.code
    : typeof candidate?.errorCode === 'string' ? candidate.errorCode : '';
  const name = typeof candidate?.name === 'string' ? candidate.name : '';
  const message = typeof candidate?.message === 'string' ? candidate.message : '';
  const networkMatch = message.match(/net::ERR_([A-Z_]+)|\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/i);
  const networkCode = (networkMatch?.[1] ?? networkMatch?.[2])?.toLowerCase().replace(/_/g, '-');

  let reason: string;
  if (phase === 'extract-chromium-binary') reason = 'chromium-binary-extraction-failed';
  else if (phase === 'prepare-chromium-arguments') reason = 'chromium-arguments-failed';
  else if (phase === 'launch-chromium-process') reason = 'chromium-process-failed';
  else if (phase === 'create-browser-page') reason = 'browser-page-creation-failed';
  else if (code === 'P1001') reason = 'database-unreachable';
  else if (code === 'P1002') reason = 'database-timeout';
  else if (code === 'P1003') reason = 'database-not-found';
  else if (code === 'P2021' || code === 'P2022') reason = 'database-schema-mismatch';
  else if (/DATA_ENCRYPTION_KEY|authenticate data|authentication tag/i.test(message)) reason = 'encryption-key-invalid';
  else if (/timeout|timed out/i.test(name) || /timeout|timed out/i.test(message)) reason = 'portal-timeout';
  else if (networkCode) reason = `portal-network-error-${networkCode}`;
  else if (/net::ERR_|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i.test(message)) reason = 'portal-network-error';
  else if (/browser|chromium|executablepath/i.test(message) || /TargetClosedError|ProtocolError/.test(name)) reason = 'browser-launch-failed';
  else if (/PrismaClient/.test(name)) reason = 'database-error';
  else reason = 'portal-check-failed';

  return `${reason}-at-${phase}`;
}

/** Return only a known network error token, never the URL or raw message. */
export function safeWorkerErrorDetail(error: unknown) {
  const candidate = error as { message?: unknown; code?: unknown } | null;
  const message = typeof candidate?.message === 'string' ? candidate.message : '';
  const match = message.match(/net::ERR_([A-Z_]+)|\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/i);
  if (match) return (match[1] ? `ERR_${match[1]}` : match[2]).toUpperCase();
  const code = typeof candidate?.code === 'string' ? candidate.code : '';
  return /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code) ? code : undefined;
}

/** Startup failures occur before portal data is loaded; expose a short redacted detail in runtime logs. */
export function safeBrowserStartupDetail(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (!message) return undefined;
  return message
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/(?:\/Users\/|\/home\/|\/tmp\/|\/var\/task\/|\/var\/runtime\/)[^\s:'"]+/g, '[path]')
    .replace(/\s+/g, ' ')
    .slice(0, 240);
}

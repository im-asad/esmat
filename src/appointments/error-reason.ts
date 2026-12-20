/** Return a low detail, non-sensitive diagnostic for worker failures. */
export function safeWorkerErrorReason(error: unknown, phase = 'worker') {
  const candidate = error as { code?: unknown; errorCode?: unknown; name?: unknown; message?: unknown } | null;
  const code = typeof candidate?.code === 'string'
    ? candidate.code
    : typeof candidate?.errorCode === 'string' ? candidate.errorCode : '';
  const name = typeof candidate?.name === 'string' ? candidate.name : '';
  const message = typeof candidate?.message === 'string' ? candidate.message : '';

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
  else if (/net::ERR_|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i.test(message)) reason = 'portal-network-error';
  else if (/browser|chromium|executablepath/i.test(message) || /TargetClosedError|ProtocolError/.test(name)) reason = 'browser-launch-failed';
  else if (/PrismaClient/.test(name)) reason = 'database-error';
  else reason = 'portal-check-failed';

  return `${reason}-at-${phase}`;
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

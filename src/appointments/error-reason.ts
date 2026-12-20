/** Return a low detail, non-sensitive diagnostic for worker failures. */
export function safeWorkerErrorReason(error: unknown, phase = 'worker') {
  const candidate = error as { code?: unknown; errorCode?: unknown; name?: unknown; message?: unknown } | null;
  const code = typeof candidate?.code === 'string'
    ? candidate.code
    : typeof candidate?.errorCode === 'string' ? candidate.errorCode : '';
  const name = typeof candidate?.name === 'string' ? candidate.name : '';
  const message = typeof candidate?.message === 'string' ? candidate.message : '';

  let reason: string;
  if (code === 'P1001') reason = 'database-unreachable';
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

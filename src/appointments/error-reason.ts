/** Return a low detail, non-sensitive diagnostic for worker failures. */
export function safeWorkerErrorReason(error: unknown) {
  const candidate = error as { code?: unknown; errorCode?: unknown; name?: unknown; message?: unknown } | null;
  const code = typeof candidate?.code === 'string'
    ? candidate.code
    : typeof candidate?.errorCode === 'string' ? candidate.errorCode : '';
  const name = typeof candidate?.name === 'string' ? candidate.name : '';
  const message = typeof candidate?.message === 'string' ? candidate.message : '';

  if (code === 'P1001') return 'database-unreachable';
  if (code === 'P1002') return 'database-timeout';
  if (code === 'P1003') return 'database-not-found';
  if (code === 'P2021' || code === 'P2022') return 'database-schema-mismatch';
  if (/DATA_ENCRYPTION_KEY|authenticate data|authentication tag/i.test(message)) return 'encryption-key-invalid';
  if (/timeout|timed out/i.test(name) || /timeout|timed out/i.test(message)) return 'portal-timeout';
  if (/net::ERR_|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i.test(message)) return 'portal-network-error';
  if (/browser|chromium|executablepath/i.test(message) || /TargetClosedError|ProtocolError/.test(name)) return 'browser-launch-failed';
  if (/PrismaClient/.test(name)) return 'database-error';
  return 'portal-check-failed';
}

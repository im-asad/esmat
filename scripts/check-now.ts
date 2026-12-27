// Runs the same job as the Vercel schedule, once, from this machine.
import { connect } from 'node:net';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { headless: { type: 'boolean', default: false } } });
// Show the browser by default so each portal step can be watched.
if (!values.headless) process.env.CHECKER_SHOW_BROWSER = '1';

function canConnect(url: URL) {
  return new Promise<boolean>((resolve) => {
    const port = Number(url.port) || (url.protocol === 'http:' ? 80 : 443);
    const socket = connect({ host: url.hostname, port });
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(8_000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function main() {
  const { PORTAL_BASE_URL } = await import('@/appointments/portal-checker');
  const { runAppointmentChecks } = await import('@/server/run-checks');
  const portal = new URL(PORTAL_BASE_URL);

  // Stop before claiming tasks, so a missing VPN does not record failed checks.
  console.log(`Connecting to ${portal.hostname}…`);
  if (!(await canConnect(portal))) {
    console.error('The portal is not reachable. Connect a system-wide VPN to Spain and try again (a browser-extension VPN will not work).');
    return 1;
  }

  console.log('Portal reachable. Running checks…');
  const result = await runAppointmentChecks({ ignoreInterval: true });
  if (result.status === 'FAILED') {
    console.error(`Run failed: ${result.reason}`);
    return 1;
  }
  for (const item of result.processed) console.log(`${item.status}  ${item.state}`);
  if (result.processed.length === 0) {
    console.log('Nothing to check. Add an active request in the dashboard. If you interrupted a run, wait five minutes for its task to be released.');
  }
  if (result.remaining > 0) console.log(`${result.remaining} active requests were not checked in this run. Run the command again to check the next ones.`);
  return 0;
}

main().then((code) => process.exit(code), (error) => { console.error(error); process.exit(1); });

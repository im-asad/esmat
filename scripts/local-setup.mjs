// Prepares a laptop for local development. Safe to run again: an existing .env is never changed.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const LOCAL_URL = 'postgresql://postgres:postgres@localhost:54329/esmat';

function run(command, args, hint) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    console.error(`\nSetup stopped: "${command} ${args.join(' ')}" failed.${hint ? `\n${hint}` : ''}`);
    process.exit(1);
  }
}

if (existsSync('.env')) {
  console.log('Using the existing .env.');
} else {
  const values = {
    DATABASE_URL: LOCAL_URL,
    DIRECT_URL: LOCAL_URL,
    ADMIN_PASSWORD: randomBytes(9).toString('base64url'),
    ADMIN_SESSION_SECRET: randomBytes(32).toString('hex'),
    DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    CRON_SECRET: randomBytes(32).toString('hex'),
  };
  let env = readFileSync('.env.example', 'utf8');
  for (const [name, value] of Object.entries(values)) {
    env = env.replace(new RegExp(`^${name}=.*$`, 'm'), () => `${name}="${value}"`);
  }
  writeFileSync('.env', env, { mode: 0o600 });
  console.log('Created .env with new local secrets.');
}

process.loadEnvFile('.env');
run('pnpm', ['exec', 'prisma', 'generate']);

let databaseHost = '';
try {
  databaseHost = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL || '').hostname;
} catch {
  console.error('Setup stopped: DATABASE_URL or DIRECT_URL in .env is missing or invalid.');
  process.exit(1);
}

if (['localhost', '127.0.0.1'].includes(databaseHost)) {
  if ((process.env.DATABASE_URL ?? '') === LOCAL_URL) {
    run('docker', ['compose', 'up', '-d', '--wait', 'db'], 'Install and start Docker Desktop, then run this again.');
  }
  run('pnpm', ['exec', 'prisma', 'migrate', 'deploy']);
} else {
  console.log('.env points to a remote database, so no migrations were applied.');
}

console.log(`
Ready.
  1. pnpm dev               open http://localhost:3000 and add a request
                            (the password is ADMIN_PASSWORD in .env)
  2. Connect your VPN to Spain
  3. pnpm check:now --show  run the checker once and watch it in Chrome
`);

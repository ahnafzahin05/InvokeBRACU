// Copies your keys from the laptop project into Cloudflare's encrypted secrets.
// Values are sent through stdin and are never printed or put on a command line.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfDir = path.resolve(here, '..');
const root = path.resolve(cfDir, '..');

function readEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

for (const f of ['.env', 'credentials.json', 'token.json']) {
  if (!existsSync(path.join(root, f))) {
    console.error(`Missing ${f} in ${root}`);
    process.exit(1);
  }
}

const env = readEnvFile(path.join(root, '.env'));
const creds = JSON.parse(readFileSync(path.join(root, 'credentials.json'), 'utf8'));
const c = creds.installed ?? creds.web ?? {};
const token = JSON.parse(readFileSync(path.join(root, 'token.json'), 'utf8'));

const secrets = {
  TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID: env.TELEGRAM_CHAT_ID,
  GEMINI_API_KEY: env.GEMINI_API_KEY,
  GOOGLE_CLIENT_ID: c.client_id,
  GOOGLE_CLIENT_SECRET: c.client_secret,
  GOOGLE_REFRESH_TOKEN: token.refresh_token,
  GOOGLE_LOGIN_HINT: env.GOOGLE_LOGIN_HINT,
};

let failed = 0;
for (const [name, value] of Object.entries(secrets)) {
  if (!value) {
    console.log(`- ${name}: no value found, skipped`);
    if (name !== 'GOOGLE_LOGIN_HINT') failed++;
    continue;
  }
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', name], {
    cwd: cfDir, input: value, encoding: 'utf8', shell: true,
  });
  if (r.status === 0) console.log(`✓ ${name} saved`);
  else {
    failed++;
    console.log(`✗ ${name} failed:\n${(r.stderr || r.stdout || '').slice(0, 600)}`);
  }
}
console.log(failed ? `\n${failed} problem(s). Fix them and run this again.` : '\nAll secrets saved.');
process.exit(failed ? 1 : 0);

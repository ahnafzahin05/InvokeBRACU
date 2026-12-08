// Connects your bot to the Worker so Telegram commands work.
// Usage: npm run webhook -- https://uni-alert-bot.YOURNAME.workers.dev
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMAND_MENU } from '../src/commands.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfDir = path.resolve(here, '..');
const root = path.resolve(cfDir, '..');

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/i.test(base)) {
  console.error('Give your Worker address, for example:\n  npm run webhook -- https://uni-alert-bot.yourname.workers.dev');
  process.exit(1);
}

function readEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}
const token = readEnvFile(path.join(root, '.env')).TELEGRAM_BOT_TOKEN;
if (!token) { console.error('TELEGRAM_BOT_TOKEN not found in .env'); process.exit(1); }

// 1. A fresh random secret, stored in Cloudflare. Telegram will send it with every message.
const secret = crypto.randomBytes(32).toString('hex');
const put = spawnSync('npx', ['wrangler', 'secret', 'put', 'TELEGRAM_WEBHOOK_SECRET'], {
  cwd: cfDir, input: secret, encoding: 'utf8', shell: true,
});
if (put.status !== 0) {
  console.error('Could not save the secret in Cloudflare:\n' + (put.stderr || put.stdout || '').slice(0, 600));
  process.exit(1);
}
console.log('✓ webhook secret saved in Cloudflare');

// 2. Tell Telegram where to send your messages. (Errors never print the URL: it contains your bot token.)
async function telegram(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`${method} failed: ${data.description ?? res.status}`);
}

try {
  await telegram('setWebhook', {
    url: `${base}/telegram`,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  console.log('✓ Telegram will now send your messages to the Worker');
  await telegram('setMyCommands', { commands: COMMAND_MENU });
  console.log('✓ command menu added to the bot');
  console.log('\nDone. Open your bot in Telegram and send /help');
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

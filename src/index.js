import { readFile, appendFile } from 'node:fs/promises';
import { env, requireEnv } from './env.js';
import { p } from './paths.js';
import { getAuthClient } from './auth.js';
import { listRecent, getMessage } from './gmail.js';
import { classifyByRules, parseFrom } from './classifier.js';
import { analyze } from './gemini.js';
import { cleanText } from './clean.js';
import { sendTelegram } from './telegram.js';
import { loadState, saveState } from './state.js';

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');                 // classify and print; send nothing, save nothing
const ONCE = args.has('--once') || DRY;        // one poll, then exit
const BACKFILL = args.has('--backfill');       // on first run, alert about recent mail too

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

function fallbackSummary(email) {
  return cleanText(email.body).replace(/\s+/g, ' ').trim().slice(0, 220) || '(no text)';
}

async function decide(email, cfg, budget) {
  const rule = classifyByRules(email, cfg);
  let level = rule.level === 'ask' ? rule.fallback : rule.level;
  let summary = '';
  let eventDate = '';

  const wantsAi = rule.level === 'ask' || level !== 'ignore';
  if (wantsAi && budget.left > 0 && env.geminiKey) {
    budget.left--;
    try {
      const ai = await analyze(email, cfg);
      summary = ai.summary;
      eventDate = ai.eventDate;
      if (rule.level === 'ask') {                   // rules keep control of the clear cases
        level = ai.level;
        if (rule.floor === 'important' && level === 'ignore') level = 'important';
      }
      await sleep(1500);                           // stay under free-tier rate limits
    } catch (e) {
      log('Gemini unavailable, using rule result:', e.message);
    }
  }
  if (level !== 'ignore' && !summary) summary = fallbackSummary(email);
  return { level, reason: rule.reason, summary, eventDate };
}

function formatAlert(email, d, cfg) {
  const from = parseFrom(email.from);
  const link = `https://mail.google.com/mail/?authuser=${encodeURIComponent(cfg.googleAccount ?? '')}#all/${email.id}`;
  return [
    d.level === 'urgent' ? '🚨 URGENT' : '📌 Important',
    email.subject,
    '',
    d.summary,
    d.eventDate ? `📅 ${d.eventDate}` : null,
    `From: ${from.name || from.addr}`,
    link,
  ].filter((x) => x !== null).join('\n');
}

async function poll(auth, cfg, state) {
  const list = await listRecent(auth, { days: cfg.lookbackDays, max: cfg.maxPerPoll });
  const seen = new Set(state.seen);

  // First ever run: mark current mail as seen so you are not flooded with old messages.
  if (!state.initialized && !BACKFILL && !DRY) {
    state.seen.push(...list.map((m) => m.id));
    state.initialized = true;
    await saveState(state);
    await sendTelegram('✅ Uni Alert Bot is running. Existing mail was marked as seen. From now on I will message you only about important new mail.');
    log(`first run: marked ${list.length} existing messages as seen`);
    return;
  }

  const fresh = (DRY ? [...list] : list.filter((m) => !seen.has(m.id))).reverse(); // oldest first
  const budget = { left: cfg.maxLlmCallsPerPoll };

  for (const m of fresh) {
    try {
      const email = await getMessage(auth, m.id);
      const d = await decide(email, cfg, budget);

      if (DRY) {
        const from = parseFrom(email.from);
        console.log(`\n[${d.level.toUpperCase()}] ${email.subject}\n  from: ${from.name} <${from.addr}>\n  why:  ${d.reason}${d.summary && d.level !== 'ignore' ? `\n  says: ${d.summary}` : ''}`);
        continue;
      }

      await appendFile(p('decisions.log'), JSON.stringify({
        ts: new Date().toISOString(), id: m.id, from: parseFrom(email.from).addr,
        subject: email.subject, level: d.level, reason: d.reason,
      }) + '\n');

      if (d.level !== 'ignore') {
        await sendTelegram(formatAlert(email, d, cfg));
        state.history.push({ ts: Date.now(), level: d.level, subject: email.subject });
      }
      state.seen.push(m.id);          // only after a successful send, so failures retry next poll
      await saveState(state);
    } catch (e) {
      log(`skipped message ${m.id}:`, e.message);
    }
  }
  if (!DRY) { state.initialized = true; await saveState(state); }
}

// Daily "I'm alive" message. If it ever doesn't arrive, the bot is down.
async function morningCheck(cfg, state) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (t) => parts.find((x) => x.type === t).value;
  const today = `${get('year')}-${get('month')}-${get('day')}`;
  const hhmm = `${get('hour')}:${get('minute')}`;

  if (state.lastMorning === today || hhmm < cfg.morningCheck) return;
  if (hhmm >= '12:00') { state.lastMorning = today; await saveState(state); return; } // too late to be useful

  const since = Date.now() - 24 * 3600_000;
  const items = state.history.filter((h) => h.ts >= since);
  const lines = items.length
    ? items.slice(-8).map((h) => `${h.level === 'urgent' ? '🚨' : '📌'} ${h.subject}`)
    : ['No important messages found in your Gmail in the last 24 hours.'];

  await sendTelegram([
    '☀️ Good morning. The bot is running.',
    ...lines,
    '',
    'Checked: Gmail (including Slack email notifications). Not connected yet: Discord, Google Classroom.',
  ].join('\n'));
  state.lastMorning = today;
  await saveState(state);
}

async function onFailure(e, state) {
  const msg = String(e?.message ?? e);
  log('poll failed:', msg);
  const authProblem = /invalid_grant|NOT_LOGGED_IN|invalid_client|unauthorized/i.test(msg);
  if (authProblem && !DRY && Date.now() - state.lastAuthAlert > 6 * 3600_000) {
    try {
      await sendTelegram('⚠️ I cannot read your Gmail (login expired). On your laptop, run: npm run login');
      state.lastAuthAlert = Date.now();
      await saveState(state);
    } catch { /* ignore */ }
  }
}

async function main() {
  requireEnv(...(DRY ? ['GEMINI_API_KEY'] : ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'GEMINI_API_KEY']));
  const cfg = JSON.parse(await readFile(p('config', 'semester.json'), 'utf8'));
  cfg.googleAccount = process.env.GOOGLE_LOGIN_HINT ?? '';
  const daysArg = [...args].find((a) => a.startsWith('--days='));
  if (daysArg) {                                   // e.g. npm run dry -- --days=30
    cfg.lookbackDays = Math.min(Math.max(parseInt(daysArg.split('=')[1], 10) || 3, 1), 60);
    cfg.maxPerPoll = 100;
    cfg.maxLlmCallsPerPoll = 80;
  }
  const state = await loadState();

  let auth;
  try {
    auth = await getAuthClient();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }

  log(`Uni Alert Bot started (${cfg.semester})${DRY ? ' [dry run]' : ''}`);
  do {
    try {
      await poll(auth, cfg, state);
      if (!DRY) await morningCheck(cfg, state);
    } catch (e) {
      await onFailure(e, state);
    }
    if (ONCE) break;
    await sleep(cfg.pollMinutes * 60_000);
  } while (true);
}

main();

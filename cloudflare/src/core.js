// The cloud version of the bot. Same rules and Gemini checks as the laptop version.
import cfg from '../../config/semester.json' with { type: 'json' };
import { classifyByRules, parseFrom } from '../../src/classifier.js';
import { cleanText } from '../../src/clean.js';
import { systemPrompt, requestBody, buildUserText, extractText, validate } from '../../src/ai-shared.js';
import { listRecent, getMessage } from './gmail-rest.js';

const REQUIRED = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'GEMINI_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'];
const DEFAULT_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash,gemini-2.5-flash';
const SUBREQUEST_LIMIT = 48;     // Cloudflare's free plan allows 50 outgoing requests per run
const PER_MESSAGE_RESERVE = 6;   // worst case for one email: read + 3 Gemini tries + Telegram + save
const MAX_SEEN = 300;

// Counts every outgoing request so one run never goes over the limit.
function makeNet() {
  const net = { n: 0 };
  net.fetch = (url, init = {}) => {
    net.n++;
    return fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  };
  return net;
}

const freshState = () => ({ initialized: false, seen: [], history: [], lastMorning: '', lastAuthAlert: 0 });

async function loadState(env, net) {
  net.n++;
  const saved = await env.STATE.get('state', 'json');
  return { ...freshState(), ...(saved ?? {}) };
}

async function saveState(env, net, state) {
  state.seen = state.seen.slice(-MAX_SEEN);
  state.history = state.history.slice(-100);
  net.n++;
  await env.STATE.put('state', JSON.stringify(state));
}

async function accessToken(env, net) {
  const res = await net.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Google token refresh failed: ${data.error ?? res.status}`);
  return data.access_token;
}

// Never log this URL: it contains the bot token. Plain text only, so email text cannot inject formatting.
async function sendTelegram(env, net, text) {
  const res = await net.fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: String(text).slice(0, 4000), disable_web_page_preview: true }),
  });
  if (!res.ok) throw new Error(`Telegram sendMessage failed with HTTP ${res.status}`);
}

async function analyze(env, net, email) {
  const today = new Intl.DateTimeFormat('en-GB', { timeZone: cfg.timezone, dateStyle: 'full' }).format(new Date());
  const body = JSON.stringify(requestBody(systemPrompt(cfg, today), buildUserText(email, cleanText)));
  const models = (env.GEMINI_MODELS || DEFAULT_MODELS).split(',').map((s) => s.trim()).filter(Boolean).slice(0, 3);

  let last = 'no model configured';
  for (const model of models) {
    let res;
    try {
      res = await net.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body,
      });
    } catch {
      last = `${model}: network error`;
      continue;
    }
    if (res.ok) return validate(extractText(await res.json()));
    last = `${model}: HTTP ${res.status}`;
    if (res.status === 400) throw new Error(`Gemini rejected the request (${last})`);
  }
  throw new Error(`Gemini failed (${last})`);
}

const fallbackSummary = (email) => cleanText(email.body).replace(/\s+/g, ' ').trim().slice(0, 220) || '(no text)';

async function decide(env, net, email) {
  const rule = classifyByRules(email, cfg);
  let level = rule.level === 'ask' ? rule.fallback : rule.level;
  let summary = '';
  let eventDate = '';

  if (rule.level === 'ask' || level !== 'ignore') {
    try {
      const ai = await analyze(env, net, email);
      summary = ai.summary;
      eventDate = ai.eventDate;
      if (rule.level === 'ask') {
        level = ai.level;
        if (rule.floor === 'important' && level === 'ignore') level = 'important';
      }
    } catch (e) {
      console.log('Gemini unavailable, using rule result:', e.message);
    }
  }
  if (level !== 'ignore' && !summary) summary = fallbackSummary(email);
  return { level, reason: rule.reason, summary, eventDate };
}

function formatAlert(env, email, d) {
  const from = parseFrom(email.from);
  const link = `https://mail.google.com/mail/?authuser=${encodeURIComponent(env.GOOGLE_LOGIN_HINT ?? '')}#all/${email.id}`;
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

async function poll(env, net, token, state) {
  const list = await listRecent(net, token, { days: cfg.lookbackDays, max: cfg.maxPerPoll });
  const seen = new Set(state.seen);

  // First run in the cloud: mark current mail as seen so you are not flooded.
  if (!state.initialized) {
    state.seen.push(...list.map((m) => m.id));
    state.initialized = true;
    await saveState(env, net, state);
    await sendTelegram(env, net, '☁️ Uni Alert Bot is now running in the cloud. Existing mail was marked as seen; from now on I will message you only about important new mail.');
    console.log(`first cloud run: marked ${list.length} messages as seen`);
    return;
  }

  const fresh = list.filter((m) => !seen.has(m.id)).reverse(); // oldest first
  let dirty = false;

  for (const m of fresh) {
    if (net.n + PER_MESSAGE_RESERVE > SUBREQUEST_LIMIT) {
      console.log('request budget reached; the rest will be handled on the next run');
      break;
    }
    try {
      const email = await getMessage(net, token, m.id);
      const d = await decide(env, net, email);
      console.log(JSON.stringify({ level: d.level, reason: d.reason, from: parseFrom(email.from).addr, subject: email.subject }));

      if (d.level !== 'ignore') {
        await sendTelegram(env, net, formatAlert(env, email, d));
        state.history.push({ ts: Date.now(), level: d.level, subject: email.subject });
        state.seen.push(m.id);
        await saveState(env, net, state);   // save right after an alert, so a crash cannot cause a repeat
        dirty = false;
      } else {
        state.seen.push(m.id);
        dirty = true;
      }
    } catch (e) {
      console.log(`skipped message ${m.id}:`, e.message);
    }
  }
  if (dirty) await saveState(env, net, state);
}

// Daily "I'm alive" message. If it ever doesn't arrive, the bot is down.
async function morningCheck(env, net, state, now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t) => parts.find((x) => x.type === t).value;
  const today = `${get('year')}-${get('month')}-${get('day')}`;
  const hhmm = `${get('hour')}:${get('minute')}`;

  if (state.lastMorning === today || hhmm < cfg.morningCheck) return;
  if (hhmm >= '12:00') { state.lastMorning = today; await saveState(env, net, state); return; }

  const since = now.getTime() - 24 * 3600_000;
  const items = state.history.filter((h) => h.ts >= since);
  const lines = items.length
    ? items.slice(-8).map((h) => `${h.level === 'urgent' ? '🚨' : '📌'} ${h.subject}`)
    : ['No important messages found in your Gmail in the last 24 hours.'];

  await sendTelegram(env, net, [
    '☀️ Good morning. The cloud bot is running.',
    ...lines,
    '',
    'Checked: Gmail (including Slack email notifications). Not connected yet: Discord, Google Classroom.',
  ].join('\n'));
  state.lastMorning = today;
  await saveState(env, net, state);
}

async function onFailure(env, net, e, state) {
  const msg = String(e?.message ?? e);
  console.log('run failed:', msg);
  const authProblem = /invalid_grant|invalid_client|HTTP 401|HTTP 403|unauthorized/i.test(msg);
  if (authProblem && Date.now() - state.lastAuthAlert > 6 * 3600_000) {
    try {
      await sendTelegram(env, net, '⚠️ The cloud bot cannot read your Gmail (login problem). On your laptop run: npm run login, then in the cloudflare folder run: npm run secrets');
      state.lastAuthAlert = Date.now();
      await saveState(env, net, state);
    } catch { /* ignore */ }
  }
}

export async function run(env, now = new Date()) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length) {
    console.log('Missing secrets:', missing.join(', '));
    return;
  }
  const net = makeNet();
  const state = await loadState(env, net);
  try {
    const token = await accessToken(env, net);
    await poll(env, net, token, state);
    await morningCheck(env, net, state, now);
  } catch (e) {
    await onFailure(env, net, e, state);
  }
}

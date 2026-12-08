// Offline tests for the Telegram commands and the payment-deadline reminders.
import assert from 'node:assert/strict';
import { run } from '../src/core.js';
import { processUpdate, handleTelegram } from '../src/commands.js';
import { reminderFor, splitDateAndTitle, daysBetween } from '../src/dues.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

const mailbox = [];            // newest first
const telegram = [];           // { text, markup }
const sentEmails = [];
const callbacks = [];
let geminiOk = true;
let sendOk = true;

const kvData = new Map();
const env = {
  TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '777', GEMINI_API_KEY: 'g', TELEGRAM_WEBHOOK_SECRET: 'sekret',
  GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs', GOOGLE_REFRESH_TOKEN: 'rt', GOOGLE_LOGIN_HINT: 'me@example.com',
  STATE: { async get(k) { return kvData.has(k) ? JSON.parse(kvData.get(k)) : null; }, async put(k, v) { kvData.set(k, v); } },
};

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'at' });
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
    if (!sendOk) return json({ error: 'forbidden' }, 403);
    sentEmails.push(JSON.parse(init.body).raw);
    return json({ id: 'sent1' });
  }
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) {
    const max = Number(new URL(u).searchParams.get('maxResults'));
    return json({ messages: mailbox.slice(0, max).map((m) => ({ id: m.id })) });
  }
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/')) {
    const id = decodeURIComponent(u.split('/messages/')[1].split('?')[0]);
    const m = mailbox.find((x) => x.id === id);
    const headers = [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }, { name: 'Date', value: 'x' }];
    if (u.includes('format=metadata')) return json({ id, payload: { headers } });
    return json({ id, payload: { headers, mimeType: 'text/plain', body: { data: b64(m.body) } } });
  }
  if (u.startsWith('https://generativelanguage.googleapis.com/')) {
    if (!geminiOk) return json({ error: 'down' }, 429);
    const req = JSON.parse(init.body);
    const text = req.contents[0].parts[0].text;
    if (req.generationConfig.responseSchema?.type === 'ARRAY') {
      const n = text.split('\n').length;
      return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(Array.from({ length: n }, (_, i) => `Short title ${i + 1}`)) }] } }] });
    }
    if (req.systemInstruction.parts[0].text.startsWith('Summarize this email')) {
      return json({ candidates: [{ content: { parts: [{ text: 'SUMMARY: the key points.' }] } }] });
    }
    return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ level: 'ignore', summary: 'x', event_date: '' }) }] } }] });
  }
  if (u.includes('/answerCallbackQuery')) { callbacks.push(JSON.parse(init.body)); return json({ ok: true }); }
  if (u.startsWith('https://api.telegram.org/')) {
    const b = JSON.parse(init.body);
    telegram.push({ text: b.text, markup: b.reply_markup });
    return json({ ok: true });
  }
  throw new Error(`unexpected request: ${u.slice(0, 70)}`);
};

const quiet = console.log;
const silent = async (fn) => { console.log = () => {}; try { return await fn(); } finally { console.log = quiet; } };
const msg = (text) => ({ message: { chat: { id: 777 }, from: { id: 777 }, text } });
const send = (text, now) => silent(() => processUpdate(env, msg(text), now));
const last = () => telegram.at(-1)?.text ?? '';
let passed = 0;
const ok = (name) => { passed++; quiet(`PASS  ${name}`); };
const addMail = (id, from, subject, body = 'body text') => mailbox.push({ id, from, subject, body });
const dhaka = (iso, hh = 9) => new Date(`${iso}T${String(hh - 6).padStart(2, '0')}:00:00Z`); // Dhaka is UTC+6

// ---------- security ----------
{
  const ctx = { waitUntil: (p) => p };
  let r = await handleTelegram(new Request('https://x/telegram', { method: 'POST', body: '{}' }), env, ctx);
  assert.equal(r.status, 404);
  r = await handleTelegram(new Request('https://x/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: '{}' }), env, ctx);
  assert.equal(r.status, 404);
  r = await handleTelegram(new Request('https://x/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'sekret' }, body: '{}' }), env, ctx);
  assert.equal(r.status, 200);
  ok('webhook rejects requests without the secret');

  await silent(() => processUpdate(env, { message: { chat: { id: 999 }, from: { id: 999 }, text: '/help' } }));
  await silent(() => processUpdate(env, { message: { chat: { id: 777 }, from: { id: 999 }, text: '/help' } }));
  assert.equal(telegram.length, 0);
  ok('messages from anyone but you are ignored');
}

// ---------- email commands ----------
addMail('m1', 'Registrar <reg@g.bracu.ac.bd>', 'Midterm Exam Schedule: Fall 2026', 'See the schedule.');
addMail('m2', 'Dr Karim <karim@bracu.ac.bd>', 'Re: Meeting about the CSE220 project team formation and room booking', 'Come at 3pm.');
addMail('m3', 'Shop <promo@shop.example>', 'Black Friday 50% off', 'Buy.');
addMail('m4', 'Slack <notification@slack.com>', 'Someone has mentioned everyone in #x', 'Lab update.');
addMail('m5', 'Classroom <no-reply@classroom.google.com>', 'New assignment: "Assignment 1"', 'Due Sunday.');

await send('/titles 3');
assert.match(last(), /Last 3 emails/); assert.match(last(), /1\. Short title 1/); assert.match(last(), /3\. Short title 3/);
assert.ok(!/4\./.test(last()));
ok('/titles 3 lists three short titles');

await send('/titles');
assert.match(last(), /Last 5 emails/);
await send('list the last 2 emails');
assert.match(last(), /Last 2 emails/);
ok('/titles default and plain-English version work');

await send('/last');
assert.match(last(), /Midterm Exam Schedule/); assert.match(last(), /SUMMARY: the key points/);
await send('summarize last mail');
assert.match(last(), /SUMMARY/);
await send('/read 2');
assert.match(last(), /Meeting about the CSE220/);
await send('/read 9');
assert.match(last(), /only found 5 emails/);
ok('/last, /read N and plain-English summary work');

geminiOk = false;
await send('/titles 2');
assert.match(last(), /1\. Midterm Exam Schedule/);
await send('/last');
assert.match(last(), /Gemini is unavailable/);
geminiOk = true;
ok('commands still answer when Gemini is down');

// ---------- date parsing ----------
assert.deepEqual(splitDateAndTitle('2026-12-20 Tuition fee'), { due: '2026-12-20', title: 'Tuition fee' });
assert.deepEqual(splitDateAndTitle('20/12/2026 Tuition fee'), { due: '2026-12-20', title: 'Tuition fee' });
assert.deepEqual(splitDateAndTitle('5-1-2027 Lab fee'), { due: '2027-01-05', title: 'Lab fee' });
assert.equal(splitDateAndTitle('2026-02-31 Nope'), null);
assert.equal(splitDateAndTitle('Tuition fee'), null);
assert.equal(daysBetween('2026-12-08', '2026-12-20'), 12);
ok('date formats parse correctly');

// ---------- deadline commands ----------
telegram.length = 0;
const D8 = dhaka('2026-12-08', 10);
await send('/due tomorrow Tuition', D8);
assert.match(last(), /Use: \/due/);
await send('/due 2026-12-01 Old fee', D8);
assert.match(last(), /already passed/);
await send('/due 2026-12-20 Tuition fee installment', D8);   // 12 days away: no immediate reminder
assert.match(last(), /Added #1/); assert.equal(telegram.filter((x) => /Payment due in/.test(x.text)).length, 0);
await send('/dues', D8);
assert.match(last(), /#1 Tuition fee installment/); assert.match(last(), /12 days left/);
ok('/due and /dues work; far-away deadlines wait for day 10');

// ---------- the reminder schedule, day by day through the real scheduled run ----------
kvData.set('state', JSON.stringify({ initialized: true, seen: [], history: [], lastMorning: '', lastAuthAlert: 0, lastDueCheck: '' }));
mailbox.length = 0;
telegram.length = 0;
const sentDays = [];
for (let day = 8; day <= 22; day++) {
  const iso = `2026-12-${String(day).padStart(2, '0')}`;
  const before = telegram.length;
  await silent(() => run(env, dhaka(iso, 9)));
  await silent(() => run(env, dhaka(iso, 9)));      // a second run the same day must not repeat
  const todays = telegram.slice(before).filter((t) => /Payment due in|PAYMENT DEADLINE TODAY/.test(t.text));
  assert.ok(todays.length <= 1, `day ${iso} sent ${todays.length} reminders`);
  if (todays.length) sentDays.push(`${iso}:${/TODAY/.test(todays[0].text) ? 'TODAY' : todays[0].text.match(/in (\d+) day/)[1]}`);
}
assert.deepEqual(sentDays, ['2026-12-10:10', '2026-12-12:8', '2026-12-14:6', '2026-12-16:4', '2026-12-18:2', '2026-12-20:TODAY']);
assert.equal(sentEmails.length, 1);
const raw = Buffer.from(sentEmails[0], 'base64url').toString('utf8');
assert.match(raw, /^To: me@example\.com/);
const subjectB64 = raw.match(/Subject: =\?UTF-8\?B\?(.+?)\?=/)[1];
assert.match(Buffer.from(subjectB64, 'base64').toString(), /^\[Uni Alert Bot\] Payment deadline TODAY: Tuition fee installment/);
assert.ok(telegram.some((t) => t.markup?.inline_keyboard?.[0]?.[0]?.callback_data === 'paid:1'));
ok('reminders at 10, 8, 6, 4, 2 days and on the day; one email; nothing repeated or sent after');

// ---------- paying stops reminders (button) ----------
await silent(() => processUpdate(env, { callback_query: { id: 'cb1', data: 'paid:1', from: { id: 777 }, message: { chat: { id: 777 } } } }));
assert.match(last(), /Marked as paid/); assert.equal(callbacks.length, 1);
await send('/dues', dhaka('2026-12-20', 9));
assert.match(last(), /paid/);
ok('"I paid this" button stops reminders');

// ---------- paid midway ----------
kvData.set('dues', JSON.stringify({ nextId: 1, items: [] }));
kvData.set('state', JSON.stringify({ initialized: true, seen: [], history: [], lastMorning: '', lastAuthAlert: 0, lastDueCheck: '' }));
sentEmails.length = 0; telegram.length = 0;
await send('/due 2026-12-20 Lab fee', dhaka('2026-12-09', 10));
const got = [];
for (let day = 10; day <= 21; day++) {
  const iso = `2026-12-${String(day).padStart(2, '0')}`;
  if (day === 13) await send('/paid 1', dhaka(iso, 8));
  const before = telegram.length;
  await silent(() => run(env, dhaka(iso, 9)));
  if (telegram.slice(before).some((t) => /Payment due in|PAYMENT DEADLINE/.test(t.text))) got.push(day);
}
assert.deepEqual(got, [10, 12]);
assert.equal(sentEmails.length, 0);
ok('/paid stops reminders and the deadline-day email');

// ---------- added late: immediate reminder, then the normal rhythm ----------
kvData.set('dues', JSON.stringify({ nextId: 1, items: [] }));
kvData.set('state', JSON.stringify({ initialized: true, seen: [], history: [], lastMorning: '', lastAuthAlert: 0, lastDueCheck: '' }));
telegram.length = 0;
await send('/due 2026-12-20 Exam fee', dhaka('2026-12-13', 10));  // 7 days left
assert.ok(telegram.some((t) => /Payment due in 7 days/.test(t.text)));
const late = [];
for (let day = 14; day <= 20; day++) {
  const iso = `2026-12-${String(day).padStart(2, '0')}`;
  const before = telegram.length;
  await silent(() => run(env, dhaka(iso, 9)));
  if (telegram.slice(before).some((t) => /Payment due in|PAYMENT DEADLINE/.test(t.text))) late.push(day);
}
assert.deepEqual(late, [14, 16, 18, 20]);
ok('late-added deadline: immediate reminder, then every 2 days');

// ---------- email permission problem ----------
kvData.set('dues', JSON.stringify({ nextId: 2, items: [{ id: 1, title: 'Fee', due: '2026-12-30', paid: false, lastRemindedDay: null, emailSent: false }] }));
kvData.set('state', JSON.stringify({ initialized: true, seen: [], history: [], lastMorning: '', lastAuthAlert: 0, lastDueCheck: '' }));
sendOk = false; telegram.length = 0;
await silent(() => run(env, dhaka('2026-12-30', 9)));
assert.ok(telegram.some((t) => /PAYMENT DEADLINE TODAY/.test(t.text)));
assert.ok(telegram.some((t) => /could not email you/.test(t.text)));
sendOk = true;
ok('if the email cannot be sent you are told on Telegram');

// ---------- the bot ignores its own deadline email ----------
kvData.set('state', JSON.stringify({ initialized: true, seen: [], history: [], lastMorning: '2026-12-31', lastAuthAlert: 0, lastDueCheck: '2026-12-31' }));
mailbox.length = 0;
addMail('own1', 'me@example.com', '[Uni Alert Bot] Payment deadline TODAY: Fee', 'Payment deadline today');
telegram.length = 0;
await silent(() => run(env, dhaka('2026-12-31', 9)));
assert.equal(telegram.filter((t) => /Important|URGENT/.test(t.text)).length, 0);
ok("the bot's own deadline email does not trigger an alert");

// ---------- reminderFor edge cases ----------
const base = { paid: false, lastRemindedDay: null, due: '2026-12-20' };
assert.equal(reminderFor(base, '2026-12-05'), null);             // 15 days: too early
assert.equal(reminderFor({ ...base, paid: true }, '2026-12-10'), null);
assert.equal(reminderFor(base, '2026-12-21'), null);             // overdue: no spam
ok('schedule edge cases');

quiet(`\nAll ${passed} command and deadline tests passed`);

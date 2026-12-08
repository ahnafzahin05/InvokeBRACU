// Offline test of the Worker logic with fake Google, Gemini, Telegram and KV. No network, no keys.
import assert from 'node:assert/strict';
import { run } from '../src/core.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');

// ---- fake world ----
const mailbox = [];            // newest first
const telegram = [];
let geminiMode = 'ok';         // 'ok' | 'fail'
let tokenMode = 'ok';          // 'ok' | 'invalid_grant'
let fetchCount = 0;

const kvData = new Map();
const env = {
  TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', GEMINI_API_KEY: 'g',
  GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs', GOOGLE_REFRESH_TOKEN: 'rt',
  GOOGLE_LOGIN_HINT: 'me@example.com',
  STATE: {
    async get(k) { return kvData.has(k) ? JSON.parse(kvData.get(k)) : null; },
    async put(k, v) { kvData.set(k, v); },
  },
};

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (url, init = {}) => {
  fetchCount++;
  const u = String(url);
  if (u.startsWith('https://oauth2.googleapis.com/token')) {
    return tokenMode === 'ok' ? json({ access_token: 'at' }) : json({ error: 'invalid_grant' }, 400);
  }
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) {
    return json({ messages: mailbox.map((m) => ({ id: m.id })) });
  }
  if (u.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/')) {
    const id = decodeURIComponent(u.split('/messages/')[1].split('?')[0]);
    const m = mailbox.find((x) => x.id === id);
    return json({
      id,
      payload: {
        headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }, { name: 'Date', value: 'Tue, 8 Dec 2026 10:00:00 +0600' }],
        mimeType: 'multipart/alternative',
        parts: [{ mimeType: 'text/plain', body: { data: b64(m.body) } }],
      },
    });
  }
  if (u.startsWith('https://generativelanguage.googleapis.com/')) {
    if (geminiMode === 'fail') return json({ error: 'rate limited' }, 429);
    const text = JSON.parse(init.body).contents[0].parts[0].text;
    let out = { level: 'ignore', summary: 'Routine post.', event_date: '' };
    if (/Subject: New material/.test(text)) out = { level: 'ignore', summary: 'Lecture slides posted.', event_date: '' };
    else if (/mentioned everyone/.test(text)) out = { level: 'important', summary: 'CSE220 lab update posted.', event_date: '' };
    else if (/Convocation/.test(text)) out = { level: 'urgent', summary: 'University closed on 3 December.', event_date: '2026-12-03' };
    return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] });
  }
  if (u.startsWith('https://api.telegram.org/')) {
    telegram.push(JSON.parse(init.body).text);
    return json({ ok: true });
  }
  throw new Error(`unexpected request: ${u.slice(0, 60)}`);
};

const quiet = console.log;
const add = (id, from, subject, body = 'text') => mailbox.unshift({ id, from, subject, body });
const reg = "'Office of the Registrar' via BRACU Current Student <bracu-student@g.bracu.ac.bd>";
const classroom = 'Mr Hasan (Classroom) <no-reply@classroom.google.com>';
const noise = 'BRACU Announcement (No-Reply) <announcement@g.bracu.ac.bd>';
const slack = 'Slack <notification@slack.com>';
const NOON = new Date('2026-12-08T06:00:00Z'); // 12:00 in Dhaka, before the morning window is irrelevant here (past noon)
let passed = 0;
const ok = (name) => { passed++; quiet(`PASS  ${name}`); };

// 1. first run marks old mail as seen and says hello
add('o1', noise, 'Old event'); add('o2', slack, 'Teacher has mentioned everyone in #x'); add('o3', reg, 'Old notice');
console.log = () => {};
await run(env, NOON);
console.log = quiet;
assert.equal(telegram.length, 1); assert.match(telegram[0], /running in the cloud/);
ok('first run sends hello and does not alert on old mail');

// 2. new mail: only the important ones alert
telegram.length = 0;
add('n1', reg, '18th Convocation of BRAC University and Class Schedule', 'The university will remain closed on 3 December. No classes will take place.');
add('n2', slack, 'Abu Ibrahim Iqra [AIB] has mentioned everyone in #announcements-and-resources', 'Lab 3 part 2 released.');
add('n3', classroom, 'New material: "Linear Independence"', 'New material posted in MAT 216.');
add('n4', noise, 'Invitation: Spotlight Conversation on the TRIPS Agreement', 'Register now.');
add('n5', 'Grammarly <hello@mail.grammarly.com>', 'Cyber Monday: 55% off', 'Buy now');
console.log = () => {};
await run(env, NOON);
console.log = quiet;
assert.equal(telegram.length, 2, `expected 2 alerts, got ${telegram.length}`);
assert.match(telegram[0], /URGENT/); assert.match(telegram[0], /University closed on 3 December/); assert.match(telegram[0], /2026-12-03/);
assert.match(telegram[1], /Important/);
assert.ok(telegram.every((t) => !/Linear Independence|Grammarly|TRIPS/.test(t)));
ok('only urgent and important mail alerts (slides, events, promos ignored)');

// 3. same mailbox again: no repeats
telegram.length = 0;
console.log = () => {};
await run(env, NOON);
console.log = quiet;
assert.equal(telegram.length, 0);
ok('no repeated alerts');

// 4. Gemini down: rules still alert
geminiMode = 'fail';
add('n6', classroom, 'New announcement: "Dear Students, team sheet"', 'Please write your team member names in the sheet.');
add('n7', reg, 'Scholarship Opportunity: Chinese Government Scholarship', 'Applications are open.');
console.log = () => {};
await run(env, NOON);
console.log = quiet;
assert.equal(telegram.length, 2);
assert.ok(telegram.every((t) => /Important/.test(t)));
geminiMode = 'ok';
ok('alerts still work when Gemini is unavailable');

// 5. request budget: 50 ignorable mails never exceed 50 outgoing requests per run
telegram.length = 0;
for (let i = 0; i < 49; i++) add(`b${i}`, 'Shop <promo@shop.example>', `Promo ${i}`);
fetchCount = 0;
console.log = () => {};
await run(env, NOON);
console.log = quiet;
assert.ok(fetchCount <= 50, `used ${fetchCount} requests`);
const afterFirst = JSON.parse(kvData.get('state')).seen.length;
fetchCount = 0;
console.log = () => {};
await run(env, NOON);
console.log = quiet;
assert.ok(fetchCount <= 50);
ok(`request budget respected (${fetchCount} requests on the second pass)`);

// 6. morning message once per day at 06:40 Dhaka
telegram.length = 0;
const MORNING = new Date('2026-12-09T00:40:00Z');
console.log = () => {};
await run(env, MORNING);
await run(env, MORNING);
console.log = quiet;
const mornings = telegram.filter((t) => /Good morning/.test(t));
assert.equal(mornings.length, 1);
ok('morning message sent once');

// 7. login broken: one warning, not a flood
telegram.length = 0;
tokenMode = 'invalid_grant';
console.log = () => {};
await run(env, NOON);
await run(env, NOON);
console.log = quiet;
assert.equal(telegram.filter((t) => /cannot read your Gmail/.test(t)).length, 1);
ok('login problem warns once');

// 8. missing secrets: quiet exit
const bad = { ...env, GEMINI_API_KEY: undefined };
console.log = () => {};
await run(bad, NOON);
console.log = quiet;
ok('missing secrets do not crash');

quiet(`\nAll ${passed} Worker tests passed`);

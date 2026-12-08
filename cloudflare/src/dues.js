// Payment deadline reminders: 10 days before, then every 2 days while unpaid,
// and on the deadline day a Telegram alert plus an email to yourself.
import cfg from '../../config/semester.json' with { type: 'json' };
import { sendTelegram } from './net.js';

const KEY = 'dues';
const REQUEST_LIMIT = 50;

// ---------- dates (Dhaka time) ----------
function parts(now) {
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const g = (t) => p.find((x) => x.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, hhmm: `${g('hour')}:${g('minute')}` };
}
export const todayIn = (now) => parts(now).date;
export const timeIn = (now) => parts(now).hhmm;

export function daysBetween(fromIso, toIso) {
  const [a, b] = [fromIso, toIso].map((s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86_400_000);
}

const validDate = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// Accepts "2026-12-20 Title" or "20/12/2026 Title" or "20-12-2026 Title".
export function splitDateAndTitle(arg = '') {
  const text = arg.trim();
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+([\s\S]+)$/);
  if (m && validDate(+m[1], +m[2], +m[3])) return { due: iso(+m[1], +m[2], +m[3]), title: m[4].trim() };
  m = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})\s+([\s\S]+)$/);
  if (m && validDate(+m[3], +m[2], +m[1])) return { due: iso(+m[3], +m[2], +m[1]), title: m[4].trim() };
  return null;
}

// ---------- storage ----------
export async function loadDues(env, net) {
  net.n++;
  return (await env.STATE.get(KEY, 'json')) ?? { nextId: 1, items: [] };
}
export async function saveDues(env, net, dues) {
  net.n++;
  await env.STATE.put(KEY, JSON.stringify(dues));
}

export function addDue(dues, title, due, today) {
  // keep the list small: forget deadlines that were paid or are long past
  dues.items = dues.items.filter((i) => !(i.paid || daysBetween(today, i.due) < -30)).slice(-49);
  const item = { id: dues.nextId++, title: title.slice(0, 100), due, paid: false, lastRemindedDay: null, emailSent: false };
  dues.items.push(item);
  return item;
}

// ---------- schedule ----------
// Returns what to do today for one deadline, or null.
export function reminderFor(item, today) {
  if (item.paid) return null;
  const left = daysBetween(today, item.due);
  const first = Math.max(...cfg.dueReminderDays);
  if (left < 0 || left > first) return null;
  if (item.lastRemindedDay === today) return null;
  if (left === 0) return { kind: 'deadline', left };
  if (cfg.dueReminderDays.includes(left) || item.lastRemindedDay == null) return { kind: 'reminder', left };
  return null;
}

export function reminderText(item, left) {
  if (left === 0) {
    return `🚨 PAYMENT DEADLINE TODAY\n${item.title}\nDue: ${item.due}\nNot marked as paid. I am also emailing you.`;
  }
  return `⏰ Payment due in ${left} day${left === 1 ? '' : 's'}\n${item.title}\nDue: ${item.due}\nNot marked as paid yet.`;
}

export const paidButton = (item) => ({ inline_keyboard: [[{ text: '✅ I paid this', callback_data: `paid:${item.id}` }]] });

// ---------- email to yourself ----------
const b64 = (str) => {
  let bin = '';
  for (const byte of new TextEncoder().encode(str)) bin += String.fromCharCode(byte);
  return btoa(bin);
};

export function buildRawEmail(to, subject, text) {
  const body = (b64(text).match(/.{1,76}/g) ?? []).join('\r\n');
  const raw = [
    `To: ${to}`,
    `Subject: =?UTF-8?B?${b64(subject)}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
  return b64(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Only ever emails your own address (GOOGLE_LOGIN_HINT).
export async function sendSelfEmail(env, net, token, subject, text) {
  if (!env.GOOGLE_LOGIN_HINT) throw new Error('GOOGLE_LOGIN_HINT is not set');
  const res = await net.fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw: buildRawEmail(env.GOOGLE_LOGIN_HINT, subject, text) }),
  });
  if (!res.ok) throw new Error(`Gmail send failed: HTTP ${res.status}`);
}

export const EMAIL_TAG = '[Uni Alert Bot]';

// Sends the Telegram reminder (and, on the deadline day, the email) and records it on the item.
export async function fireReminder(env, net, getToken, item, r, today) {
  await sendTelegram(env, net, reminderText(item, r.left), paidButton(item));
  item.lastRemindedDay = today;
  if (r.kind === 'deadline' && !item.emailSent) {
    try {
      const token = await getToken();
      await sendSelfEmail(
        env, net, token,
        `${EMAIL_TAG} Payment deadline TODAY: ${item.title}`,
        `Payment deadline today (${item.due}): ${item.title}\n\nThis was not marked as paid in the bot. To stop reminders, send /paid ${item.id} in Telegram.`,
      );
      item.emailSent = true;
    } catch (e) {
      await sendTelegram(env, net, `⚠️ I could not email you the deadline reminder (${e.message}). If this says HTTP 403, run npm run login and then npm run secrets on your laptop.`);
    }
  }
}

// Called by the scheduled run. Returns today's date when the daily check finished, else null.
export async function runDueReminders(env, net, getToken, now, lastDueCheck) {
  const today = todayIn(now);
  if (lastDueCheck === today || timeIn(now) < cfg.dueReminderTime) return null;

  const dues = await loadDues(env, net);
  for (const item of dues.items) {
    const r = reminderFor(item, today);
    if (!r) continue;
    if (net.n + 6 > REQUEST_LIMIT) return null; // out of requests: finish on the next run
    await fireReminder(env, net, getToken, item, r, today);
    await saveDues(env, net, dues);             // save after each reminder, so a crash cannot cause a repeat
  }
  return today;
}

import { google } from 'googleapis';

const MAX_BODY = 6000;

const decode = (data = '') =>
  Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function htmlToText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function collect(part, out) {
  if (!part) return;
  const mime = part.mimeType ?? '';
  if (part.body?.data && mime === 'text/plain') out.plain.push(decode(part.body.data));
  else if (part.body?.data && mime === 'text/html') out.html.push(decode(part.body.data));
  for (const child of part.parts ?? []) collect(child, out);
}

export async function listRecent(auth, { days, max }) {
  const gmail = google.gmail({ version: 'v1', auth });
  const res = await gmail.users.messages.list({
    userId: 'me',
    q: `in:inbox newer_than:${Number(days) || 3}d`,
    maxResults: Math.min(Number(max) || 50, 100),
  });
  return res.data.messages ?? []; // newest first
}

export async function getMessage(auth, id) {
  const gmail = google.gmail({ version: 'v1', auth });
  const { data } = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });

  const headers = Object.fromEntries(
    (data.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]),
  );
  const out = { plain: [], html: [] };
  collect(data.payload, out);
  const body = (out.plain.join('\n') || htmlToText(out.html.join('\n'))).slice(0, MAX_BODY);

  return {
    id,
    from: headers.from ?? '',
    subject: headers.subject ?? '(no subject)',
    date: headers.date ?? '',
    body,
  };
}

// Gmail over plain HTTPS (the googleapis library does not run in Workers).
const MAX_BODY = 6000;

function b64urlDecode(data = '') {
  try {
    const b = data.slice(0, 80000).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return '';
  }
}

function htmlToText(html) {
  return html.slice(0, 80000)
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
  if (part.body?.data && mime === 'text/plain') out.plain.push(b64urlDecode(part.body.data));
  else if (part.body?.data && mime === 'text/html') out.html.push(b64urlDecode(part.body.data));
  for (const child of part.parts ?? []) collect(child, out);
}

const api = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const auth = (token) => ({ authorization: `Bearer ${token}` });

export async function listRecent(net, token, { days, max }) {
  const q = encodeURIComponent(`in:inbox newer_than:${Number(days) || 3}d`);
  const res = await net.fetch(`${api}?q=${q}&maxResults=${Math.min(Number(max) || 50, 100)}`, { headers: auth(token) });
  if (!res.ok) throw new Error(`Gmail list failed: HTTP ${res.status}`);
  return (await res.json()).messages ?? []; // newest first
}

export async function getMessage(net, token, id) {
  const res = await net.fetch(`${api}/${encodeURIComponent(id)}?format=full`, { headers: auth(token) });
  if (!res.ok) throw new Error(`Gmail get failed: HTTP ${res.status}`);
  const data = await res.json();
  const headers = Object.fromEntries((data.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]));
  const out = { plain: [], html: [] };
  collect(data.payload, out);
  const body = (out.plain.join('\n') || htmlToText(out.html.join('\n'))).slice(0, MAX_BODY);
  return { id, from: headers.from ?? '', subject: headers.subject ?? '(no subject)', date: headers.date ?? '', body };
}

// ---- helpers for Telegram commands ----
export async function listLatest(net, token, max) {
  const q = encodeURIComponent('in:inbox');
  const res = await net.fetch(`${api}?q=${q}&maxResults=${Math.min(Number(max) || 5, 20)}`, { headers: auth(token) });
  if (!res.ok) throw new Error(`Gmail list failed: HTTP ${res.status}`);
  return (await res.json()).messages ?? []; // newest first
}

export async function getHeaders(net, token, id) {
  const url = `${api}/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
  const res = await net.fetch(url, { headers: auth(token) });
  if (!res.ok) throw new Error(`Gmail get failed: HTTP ${res.status}`);
  const data = await res.json();
  const h = Object.fromEntries((data.payload?.headers ?? []).map((x) => [x.name.toLowerCase(), x.value]));
  return { id, from: h.from ?? '', subject: h.subject ?? '(no subject)', date: h.date ?? '' };
}

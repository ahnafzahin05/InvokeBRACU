import { env } from './env.js';

// Never log this URL: it contains the bot token.
const endpoint = (method) => `https://api.telegram.org/bot${env.telegramToken}/${method}`;

// Plain text only (no parse_mode), so characters in an email can't break or inject formatting.
export async function sendTelegram(text) {
  const res = await fetch(endpoint('sendMessage'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.telegramChatId,
      text: String(text).slice(0, 4000),
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Telegram sendMessage failed with HTTP ${res.status}`);
}

export async function getUpdates() {
  const res = await fetch(endpoint('getUpdates'), { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Telegram getUpdates failed with HTTP ${res.status}`);
  return (await res.json()).result ?? [];
}

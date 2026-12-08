// Outgoing-request counter and Telegram helpers shared by the scheduled run and the command handler.

// Counts every outgoing request so one run never goes over Cloudflare's free-plan limit.
export function makeNet() {
  const net = { n: 0 };
  net.fetch = (url, init = {}) => {
    net.n++;
    return fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  };
  return net;
}

// Never log these URLs: they contain the bot token. Plain text only, so email text cannot inject formatting.
export async function sendTelegram(env, net, text, replyMarkup) {
  const body = { chat_id: env.TELEGRAM_CHAT_ID, text: String(text).slice(0, 4000), disable_web_page_preview: true };
  if (replyMarkup) body.reply_markup = replyMarkup;
  const res = await net.fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Telegram sendMessage failed with HTTP ${res.status}`);
}

export async function answerCallback(env, net, callbackId, text) {
  try {
    await net.fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackId, text: String(text).slice(0, 180) }),
    });
  } catch { /* the button spinner just times out; not critical */ }
}

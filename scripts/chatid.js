import { requireEnv } from '../src/env.js';
import { getUpdates } from '../src/telegram.js';

requireEnv('TELEGRAM_BOT_TOKEN');
const updates = await getUpdates();
const chats = new Map();
for (const u of updates) {
  const c = u.message?.chat;
  if (c && c.type === 'private') chats.set(c.id, c);
}
if (!chats.size) {
  console.log('No messages found. Open your bot in Telegram, send it "hi", then run this again.');
} else {
  for (const [id, c] of chats) {
    console.log(`Chat with ${c.first_name ?? ''} ${c.last_name ?? ''}`.trim());
    console.log(`TELEGRAM_CHAT_ID=${id}`);
  }
  console.log('\nCopy the TELEGRAM_CHAT_ID line into your .env file.');
}

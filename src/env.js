import dotenv from 'dotenv';
import { p } from './paths.js';

dotenv.config({ path: p('.env'), quiet: true });

export const env = {
  telegramToken: process.env.TELEGRAM_BOT_TOKEN,
  telegramChatId: process.env.TELEGRAM_CHAT_ID,
  geminiKey: process.env.GEMINI_API_KEY,
  // Tried in order. If one is retired or unavailable, the next is used.
  geminiModels: (process.env.GEMINI_MODELS ?? 'gemini-3.5-flash-lite,gemini-3.5-flash,gemini-2.5-flash')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
};

export function requireEnv(...names) {
  const map = {
    TELEGRAM_BOT_TOKEN: env.telegramToken,
    TELEGRAM_CHAT_ID: env.telegramChatId,
    GEMINI_API_KEY: env.geminiKey,
  };
  const missing = names.filter((n) => !map[n]);
  if (missing.length) {
    console.error(`Missing in .env: ${missing.join(', ')}`);
    process.exit(1);
  }
}

import { env } from './env.js';
import { cleanText } from './clean.js';
import { systemPrompt, requestBody, buildUserText, extractText, validate } from './ai-shared.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function analyze(email, cfg) {
  const today = new Intl.DateTimeFormat('en-GB', { timeZone: cfg.timezone, dateStyle: 'full' }).format(new Date());
  const body = JSON.stringify(requestBody(systemPrompt(cfg, today), buildUserText(email, cleanText)));

  let lastError = 'no model configured';
  for (const model of env.geminiModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': env.geminiKey },
            body,
            signal: AbortSignal.timeout(30_000),
          },
        );
      } catch {
        lastError = `${model}: network error`;
        await sleep(2000);
        continue;
      }
      if (res.ok) return validate(extractText(await res.json()));
      lastError = `${model}: HTTP ${res.status}`;
      if (res.status === 404 || res.status === 403) break;          // model unavailable: try the next one
      if (res.status === 400) throw new Error(`Gemini rejected the request (${lastError})`);
      await sleep(attempt === 0 ? 3000 : 8000);                      // 429 / 5xx: back off, retry
    }
  }
  throw new Error(`Gemini failed (${lastError})`);
}

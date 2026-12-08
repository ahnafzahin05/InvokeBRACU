// General Gemini call used by the Telegram commands (summaries and short titles).
import { extractText } from '../../src/ai-shared.js';

const DEFAULT_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash,gemini-2.5-flash';

export async function generate(env, net, { system, userText, schema }) {
  const generationConfig = { temperature: 0.2 };
  if (schema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = schema;
  }
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig,
  });
  const models = (env.GEMINI_MODELS || DEFAULT_MODELS).split(',').map((s) => s.trim()).filter(Boolean).slice(0, 3);

  let last = 'no model configured';
  for (const model of models) {
    let res;
    try {
      res = await net.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body,
      });
    } catch {
      last = `${model}: network error`;
      continue;
    }
    if (res.ok) return extractText(await res.json());
    last = `${model}: HTTP ${res.status}`;
    if (res.status === 400) break;
  }
  throw new Error(`Gemini failed (${last})`);
}

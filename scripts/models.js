import { env, requireEnv } from '../src/env.js';

requireEnv('GEMINI_API_KEY');
const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
  headers: { 'x-goog-api-key': env.geminiKey },
  signal: AbortSignal.timeout(20_000),
});
if (!res.ok) { console.error(`Could not list models (HTTP ${res.status}).`); process.exit(1); }
const { models = [] } = await res.json();
const usable = models
  .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
  .map((m) => m.name.replace(/^models\//, ''))
  .filter((n) => /flash/i.test(n));
console.log('Models you can use (put one or more, comma-separated, in .env as GEMINI_MODELS=...):\n');
console.log(usable.join('\n'));

import { run } from './core.js';
import { handleTelegram } from './commands.js';

export default {
  // Runs on the schedule in wrangler.toml (every 5 minutes).
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(run(env));
  },
  // The only web address: Telegram's webhook. It needs a secret header, so everything else gets a 404.
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (request.method === 'POST' && pathname === '/telegram') return handleTelegram(request, env, ctx);
    return new Response('Not found', { status: 404 });
  },
};

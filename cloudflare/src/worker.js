import { run } from './core.js';

export default {
  // Runs on the schedule in wrangler.toml (every 5 minutes).
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(run(env));
  },
  // No web interface: nothing here can be triggered from the internet.
  async fetch() {
    return new Response('Not found', { status: 404 });
  },
};

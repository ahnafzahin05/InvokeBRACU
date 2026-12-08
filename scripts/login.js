import { loginInteractive } from '../src/auth.js';

loginInteractive().catch((e) => {
  console.error('Login failed:', e.message);
  process.exit(1);
});

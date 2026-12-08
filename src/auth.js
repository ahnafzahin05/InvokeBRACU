import { google } from 'googleapis';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { p } from './paths.js';

// Read Gmail, and send (only used by the cloud bot to email you deadline reminders).
// Classroom scopes are added in a later phase.
export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];

const CREDENTIALS = p('credentials.json');
const TOKEN = p('token.json');

async function readCredentials() {
  let raw;
  try {
    raw = JSON.parse(await readFile(CREDENTIALS, 'utf8'));
  } catch {
    throw new Error('credentials.json not found or unreadable in the project folder');
  }
  const c = raw.installed ?? raw.web;
  if (!c?.client_id || !c?.client_secret) throw new Error('credentials.json is not a valid OAuth client file');
  return c;
}

async function saveToken(tokens) {
  await writeFile(TOKEN, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  try { await chmod(TOKEN, 0o600); } catch { /* Windows ignores this */ }
}

// Normal use: load the saved login. Never opens a browser.
export async function getAuthClient() {
  const c = await readCredentials();
  const client = new google.auth.OAuth2(c.client_id, c.client_secret);
  let tokens;
  try {
    tokens = JSON.parse(await readFile(TOKEN, 'utf8'));
  } catch {
    throw new Error('NOT_LOGGED_IN: run "npm run login" first');
  }
  client.setCredentials(tokens);
  // Google sends a refresh_token only once; keep it when new access tokens arrive.
  client.on('tokens', async (t) => {
    try { await saveToken({ ...tokens, ...t }); } catch { /* non-fatal */ }
  });
  return client;
}

// One-time login: opens a local listener on 127.0.0.1, uses PKCE and a random state value.
export async function loginInteractive() {
  const c = await readCredentials();
  const state = crypto.randomBytes(24).toString('hex');

  const server = http.createServer();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const redirect = `http://127.0.0.1:${server.address().port}`;

  const client = new google.auth.OAuth2(c.client_id, c.client_secret, redirect);
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const url = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    login_hint: process.env.GOOGLE_LOGIN_HINT || undefined,
  });

  console.log('\nOpen this link in your browser and sign in with your BRACU account:\n');
  console.log(url + '\n');

  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Login timed out after 5 minutes')), 5 * 60_000);
    server.on('request', (req, res) => {
      const u = new URL(req.url, redirect);
      if (u.searchParams.get('state') !== state) {
        res.writeHead(400).end('Invalid state. Please try again.');
        return;
      }
      const err = u.searchParams.get('error');
      const got = u.searchParams.get('code');
      if (!err && !got) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        .end(err ? 'Login failed. You can close this tab.' : 'Login complete. You can close this tab and go back to the terminal.');
      clearTimeout(timer);
      err ? reject(new Error(`Google returned an error: ${err}`)) : resolve(got);
    });
  }).finally(() => server.close());

  const { tokens } = await client.getToken({ code, codeVerifier });
  if (!tokens.refresh_token) throw new Error('No refresh token received. Remove the app at myaccount.google.com/permissions and run login again.');
  await saveToken(tokens);
  console.log('Logged in. token.json saved.');
}

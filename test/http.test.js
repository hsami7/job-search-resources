import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { setup } from './helpers.js';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

async function serve(ctx, access = null) {
  const server = createServer(createApp({ ...ctx, webDir, artifactsDir: ctx.outDir, access, log: () => {} }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('HTTP: facts save with version check; a stale version gets 409', async (t) => {
  const ctx = setup();
  const { base, close } = await serve(ctx);
  t.after(close);
  const got = await (await fetch(`${base}/api/facts`)).json();
  const ok = await fetch(`${base}/api/facts`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facts: got.facts, version: got.version }) });
  assert.equal(ok.status, 200);
  const stale = await fetch(`${base}/api/facts`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facts: got.facts, version: got.version }) });
  assert.equal(stale.status, 409);
});

test('HTTP: cross-origin writes are refused', async (t) => {
  const ctx = setup();
  const { base, close } = await serve(ctx);
  t.after(close);
  const res = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ job: { title: 'x' } }) });
  assert.equal(res.status, 403);
});

test('HTTP: API keys never come back from the server', async (t) => {
  const ctx = setup();
  const { base, close } = await serve(ctx);
  t.after(close);
  const text = await (await fetch(`${base}/api/providers`)).text();
  assert.doesNotMatch(text, /sk-test/);
  assert.match(text, /••••test/);
});

test('HTTP: static files stay inside web/, HTML has a CSP, unknown routes get the app shell', async (t) => {
  const ctx = setup();
  const { base, close } = await serve(ctx);
  t.after(close);
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e/server/app.js`)).status, 404);
  assert.equal((await fetch(`${base}/manifest.webmanifest`)).headers.get('content-type'), 'application/manifest+json');
});

test('tailnet access: wrong host 403, no session 401, token makes a random session cookie', async (t) => {
  const ctx = setup();
  const access = { hosts: new Set(['pc.tail.ts.net']), token: 'secret-token-123' };
  const { base, close } = await serve(ctx, access);
  t.after(close);
  // fetch() cannot set Host, so use node:http directly.
  const { request } = await import('node:http');
  const port = new URL(base).port;
  const get = (p, headers) => new Promise((resolve) => {
    request({ host: '127.0.0.1', port, path: p, headers }, (res) => { res.resume(); res.on('end', () => resolve(res)); }).end();
  });
  assert.equal((await get('/api/health', { host: 'evil.example' })).statusCode, 403);
  assert.equal((await get('/api/health', { host: 'pc.tail.ts.net' })).statusCode, 401);
  // The install file and icons load without a session (needed to install the app); nothing else does.
  assert.equal((await get('/manifest.webmanifest', { host: 'pc.tail.ts.net' })).statusCode, 200);
  assert.equal((await get('/icons/icon-192.png', { host: 'pc.tail.ts.net' })).statusCode, 200);
  assert.equal((await get('/app.js', { host: 'pc.tail.ts.net' })).statusCode, 401);
  // A browser opening the app gets a sign-in page; the API still answers JSON.
  const page = await new Promise((resolve) => {
    request({ host: '127.0.0.1', port, path: '/', headers: { host: 'pc.tail.ts.net', accept: 'text/html' } }, (res) => {
      let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ res, text }));
    }).end();
  });
  assert.equal(page.res.statusCode, 401);
  assert.match(page.res.headers['content-type'], /text\/html/);
  assert.match(page.text, /name="token"/);
  // The sign-in form posts the token; a wrong one gets the page again, a right one a session.
  const post = (body, origin) => new Promise((resolve) => {
    request({ host: '127.0.0.1', port, path: '/signin', method: 'POST', headers: { host: 'pc.tail.ts.net', 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) } },
      (res) => { res.resume(); res.on('end', () => resolve(res)); }).end(body);
  });
  assert.equal((await post('token=wrong')).statusCode, 401);
  // What a real browser sends from the sign-in form: its own origin, or "null".
  assert.equal((await post('token=secret-token-123', 'https://pc.tail.ts.net')).statusCode, 303);
  assert.equal((await post('token=secret-token-123', 'null')).statusCode, 303);
  assert.equal((await post('token=secret-token-123', 'https://evil.example')).statusCode, 403);
  const posted = await post('token=secret-token-123');
  assert.equal(posted.statusCode, 303);
  assert.match(posted.headers['set-cookie'][0], /^jp_sid=/);
  const login = await get('/?token=secret-token-123', { host: 'pc.tail.ts.net' });
  assert.equal(login.statusCode, 302);
  const cookie = login.headers['set-cookie'][0];
  assert.doesNotMatch(cookie, /secret-token-123/, 'the token itself is never the cookie');
  assert.match(cookie, /HttpOnly; Secure; SameSite=Lax; Max-Age=15552000/);
  const sid = cookie.split(';')[0];
  assert.equal((await get('/api/health', { host: 'pc.tail.ts.net', cookie: sid })).statusCode, 200);
  // A session with under 20 days left is renewed on use, so an active device never expires.
  ctx.db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() + 10 * 86_400_000).toISOString());
  const renewed = await get('/api/health', { host: 'pc.tail.ts.net', cookie: sid });
  assert.equal(renewed.statusCode, 200);
  assert.match(renewed.headers['set-cookie']?.[0] ?? '', /Max-Age=15552000/);
  assert.ok(ctx.db.prepare('SELECT expires_at FROM sessions WHERE id = ?').get(sid.split('=')[1]).expires_at > new Date(Date.now() + 25 * 86_400_000).toISOString());
  assert.equal((await get('/api/health', { host: 'pc.tail.ts.net', cookie: 'jp_sid=forged' })).statusCode, 401);
  // A phone session can never read the token; signing out ends the session.
  assert.equal((await get('/api/access', { host: 'pc.tail.ts.net', cookie: sid })).statusCode, 403);
  const out = await new Promise((resolve) => {
    request({ host: '127.0.0.1', port, path: '/api/logout', method: 'POST', headers: { host: 'pc.tail.ts.net', cookie: sid, 'content-type': 'application/json' } },
      (res) => { res.resume(); res.on('end', () => resolve(res)); }).end('{}');
  });
  assert.equal(out.statusCode, 200);
  assert.match(out.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await get('/api/health', { host: 'pc.tail.ts.net', cookie: sid })).statusCode, 401, 'the old session no longer works');
  assert.equal((await get('/api/health', { host: '127.0.0.1' })).statusCode, 200, 'the PC itself needs nothing');
  // Through a proxy (Tailscale Serve adds these headers) a forged loopback Host is not "the PC".
  assert.equal((await get('/api/facts', { host: '127.0.0.1', 'x-forwarded-for': '100.71.69.111' })).statusCode, 403);
  assert.equal((await get('/api/facts', { host: 'localhost', 'tailscale-user-login': 'someone@example.com' })).statusCode, 403);
});

test('HTTP: settings validate time and keep the SMTP password out of responses', async (t) => {
  const ctx = setup();
  const { base, close } = await serve(ctx);
  t.after(close);
  const put = (settings) => fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) });
  assert.equal((await put({ schedule: { enabled: true, time: '25:99', queries: [] } })).status, 422);
  const ok = await (await put({ schedule: { enabled: true, time: '07:30', queries: [{ query: 'node', kind: 'job' }] }, smtp: { host: 'smtp.example', user: 'me', password: 'hunter2' }, limits: { dailySpend: '', dailyApplications: '5' } })).json();
  assert.equal(ok.settings.schedule.time, '07:30');
  assert.equal(ok.settings.limits.dailySpend, null, 'empty means no limit');
  assert.equal(ok.settings.limits.dailyApplications, 5);
  assert.equal(ok.settings.smtp.hasPassword, true);
  assert.doesNotMatch(JSON.stringify(ok), /hunter2/);
});

test('HTTP: AI fill without an AI set up answers 409 with a clear code', async (t) => {
  const ctx = setup();
  ctx.db.prepare("DELETE FROM settings WHERE key = 'agents'").run();
  const { base, close } = await serve(ctx);
  t.after(close);
  const res = await fetch(`${base}/api/facts/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'My resume' }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'ai_not_configured');
});

test('sites: a custom site never stores company slugs as text', async () => {
  const { siteFromInput } = await import('../server/sites/index.js');
  const s = siteFromInput({ name: 'x', kind: 'custom', config: { searchUrl: 'https://a.example/?q={query}', companies: 'abc, def' } });
  assert.equal(s.config.companies, undefined);
  const g = siteFromInput({ name: 'g', kind: 'greenhouse', config: { companies: 'Stripe, airbnb' } });
  assert.deepEqual(g.config.companies, ['stripe', 'airbnb']);
});


test('HTTP: saved accounts encrypt, keep, replace and remove passwords; reject unknown sites', async (t) => {
  const ctx = setup();
  const { getSetting } = await import('../server/settings.js');
  const { base, close } = await serve(ctx);
  t.after(close);
  const sites = await (await fetch(`${base}/api/sites`)).json();
  const id = sites.sites[0].id;
  const save = (items) => fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: { savedPasswords: { enabled: true, items } } }) });
  assert.equal((await save({ [id]: { username: 'me@example.com', password: 'private-one' } })).status, 200);
  const stored = () => getSetting(ctx.db, 'savedPasswords').items[id];
  assert.equal(ctx.secrets.open(stored().passEnc), 'private-one');
  assert.doesNotMatch(JSON.stringify(stored()), /private-one/);
  const response = await (await fetch(`${base}/api/settings`)).text();
  assert.doesNotMatch(response, /private-one|passEnc/);
  await save({ [id]: { username: 'new@example.com', password: '' } });
  assert.equal(stored().username, 'new@example.com');
  assert.equal(ctx.secrets.open(stored().passEnc), 'private-one');
  await save({ [id]: { username: 'new@example.com', password: 'private-two' } });
  assert.equal(ctx.secrets.open(stored().passEnc), 'private-two');
  await save({ [id]: null });
  assert.equal(stored(), undefined);
  assert.notEqual((await save({ nonexistent: { username: 'x', password: 'x' } })).status, 200);
});

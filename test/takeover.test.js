import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { createTakeover } from '../server/takeover.js';
import { upsertPosting } from '../server/jobs.js';
import { getFacts } from '../server/facts.js';
import { searchSite } from '../server/sites/index.js';
import { GOOD_DRAFT, fakePage, fakeVendor, passVerdict, setup } from './helpers.js';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const fakeInbox = () => { const items = []; return { items, add: (i) => items.push(i), closeTakeover: (id, a) => items.push({ closed: id, a }) }; };

test('take control: your clicks, scrolls and typing reach the same tab', async () => {
  const inbox = fakeInbox();
  const tk = createTakeover({ inbox });
  const page = fakePage();
  const s = tk.open({ page, kind: 'login', title: 'LinkedIn', reason: 'sign in' });
  assert.equal(inbox.items[0].takeoverId, s.id);
  await tk.input(s.id, { type: 'down', x: 100, y: 200 });
  await tk.input(s.id, { type: 'up', x: 100, y: 200 });
  await tk.input(s.id, { type: 'text', text: 'me@example.com' });
  await tk.input(s.id, { type: 'key', key: 'Enter' });
  await tk.input(s.id, { type: 'wheel', x: 10, y: 10, dx: 0, dy: 400 });
  const methods = page.sent.map((c) => `${c.method}:${c.params?.type ?? c.params?.text ?? ''}`);
  assert.ok(methods.includes('Input.dispatchMouseEvent:mousePressed'));
  assert.ok(methods.includes('Input.dispatchMouseEvent:mouseReleased'));
  assert.ok(methods.includes('Input.insertText:me@example.com'));
  assert.ok(methods.includes('Input.dispatchKeyEvent:rawKeyDown'));
  assert.ok(methods.includes('Input.dispatchMouseEvent:mouseWheel'));
  const pressed = page.sent.find((c) => c.params?.type === 'mousePressed');
  assert.deepEqual([pressed.params.x, pressed.params.y], [100, 200]);
  assert.equal((await tk.input(s.id, { type: 'goto', url: 'javascript:alert(1)' })).error, 'invalid_url');
  assert.equal((await tk.input(s.id, { type: 'key', key: 'F13' })).error, 'unknown_key');
});

test('take control: Done runs the follow-up, closes the page and the Inbox item', async () => {
  const inbox = fakeInbox();
  const tk = createTakeover({ inbox });
  const page = fakePage();
  let finished = null;
  const s = tk.open({ page, kind: 'blocked', title: 'Emploi.ma', reason: 'check', onFinish: async (r) => { finished = r; } });
  assert.deepEqual(await tk.finish(s.id, 'done'), { result: 'done' });
  assert.equal(finished, 'done');
  assert.equal(page.closed, true);
  assert.ok(inbox.items.some((i) => i.closed === s.id));
  assert.equal((await tk.input(s.id, { type: 'text', text: 'x' })).error, 'not_found', 'a finished session takes no input');
  assert.equal(tk.list().length, 0);
});

test('take control: closing the tab ends the session; popups (SSO) are followed', async () => {
  const tk = createTakeover({ inbox: fakeInbox() });
  const page = fakePage();
  let finished = null;
  const s = tk.open({ page, kind: 'login', title: 'Indeed', reason: 'x', onFinish: async (r) => { finished = r; } });
  const popup = fakePage('https://accounts.google.com/');
  page.emit('popup', popup);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(tk.get(s.id).url, 'https://accounts.google.com/');
  await popup.close();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(finished, 'closed');
});

test('blocked site: the page is handed to you, and Done searches the site again', async () => {
  const inbox = fakeInbox();
  const tk = createTakeover({ inbox });
  const page = fakePage();
  page.title = async () => 'Just a moment...';
  page.evaluate = async () => 'Performing security verification';
  let retried = null;
  const deps = { browser: { newPage: async () => page }, takeover: tk, retry: async (site) => { retried = site.id; }, fetchImpl: async () => new Response('') };
  const site = { id: 'emploima', name: 'Emploi.ma', kind: 'custom', config: { searchUrl: 'https://cf.example/s?q={query}', mode: 'browser', selectors: {} }, needsLogin: false, rateMs: 1000, maxResults: 10 };
  const error = await searchSite(site, { query: 'dev' }, deps).catch((e) => e);
  assert.equal(error.name, 'SiteBlocked');
  assert.ok(error.takeoverId);
  assert.equal(page.closed, false, 'the page stays open for you');
  assert.match(inbox.items[0].message, /Take control/);
  await tk.finish(error.takeoverId, 'done');
  assert.equal(retried, 'emploima');
});

test('apply by link: the form is filled, handed to you, and only your "I submitted it" marks it sent', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://jobs.example/1',
    description: 'Node.js JavaScript REST APIs. '.repeat(30) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  const result = await ctx.pipeline.send(application.id);
  assert.equal(result.status, 'form_open');
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'form_open');
  assert.ok(ctx.inbox.list().some((i) => i.takeoverId === result.takeoverId));
  await ctx.takeover.finish(result.takeoverId, 'submitted');
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'sent');
  assert.equal(ctx.sent.length, 0, 'nothing was emailed');
});

test('apply by link: cancelling puts the application back in the queue', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://jobs.example/1',
    description: 'Node.js JavaScript REST APIs. '.repeat(30) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  const { takeoverId } = await ctx.pipeline.send(application.id);
  await ctx.takeover.finish(takeoverId, 'cancel');
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'queued');
  assert.match(app.error, /without submitting/);
});

test('HTTP: the frame stream sends frames; input needs same origin', async (t) => {
  const ctx = setup();
  const server = createServer(createApp({ ...ctx, webDir, artifactsDir: ctx.outDir, access: null, log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = fakePage();
  const s = ctx.takeover.open({ page, kind: 'login', title: 'X', reason: 'y', notify: false });
  const controller = new AbortController();
  const res = await fetch(`${base}/api/takeovers/${s.id}/stream`, { signal: controller.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body.getReader();
  await new Promise((r) => setTimeout(r, 20));
  page.frame('SkFQRw==', 412, 860);
  let text = '';
  while (!text.includes('event: frame')) text += new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /"width":412/);
  controller.abort();
  const cross = await fetch(`${base}/api/takeovers/${s.id}/input`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ type: 'text', text: 'x' }) });
  assert.equal(cross.status, 403);
  const ok = await fetch(`${base}/api/takeovers/${s.id}/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'text', text: 'x' }) });
  assert.equal(ok.status, 200);
  assert.equal((await fetch(`${base}/api/takeovers/nope`)).status, 404);
});

test('searches run one at a time, in the order asked', async () => {
  const { createSearchQueue } = await import('../server/agents/scout.js');
  const q = createSearchQueue();
  const order = [];
  const job = (name, ms) => () => new Promise((r) => setTimeout(() => { order.push(name); r(name); }, ms));
  assert.equal(q.busy(), false);
  const a = q.add('first', job('first', 40));
  const b = q.add('second', job('second', 5));
  assert.equal(q.busy(), true);
  assert.equal(q.status().waiting.length, 2);
  await Promise.all([a, b]);
  assert.deepEqual(order, ['first', 'second'], 'the short second search waited for the first');
  await assert.rejects(q.add('broken', async () => { throw new Error('x'); }));
  assert.equal(await q.add('after', async () => 'ok'), 'ok', 'a failed search does not block the queue');
});

test('HTTP: site Test reports a block without opening take-control', async (t) => {
  const ctx = setup();
  const server = createServer(createApp({ ...ctx, webDir, artifactsDir: ctx.outDir, access: null, log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  ctx.browser.newPage = async () => { const p = fakePage(); p.title = async () => 'Just a moment...'; p.evaluate = async () => 'verify you are human'; return p; };
  const res = await (await fetch(`${base}/api/sites/test`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ site: { name: 'CF', kind: 'custom', config: { searchUrl: 'https://cf.example/s?q={query}', mode: 'browser' } }, query: 'dev' }) })).json();
  assert.match(res.error, /CAPTCHA|block/i);
  assert.equal(ctx.takeover.list().length, 0);
  assert.equal(ctx.inbox.list().length, 0);
});

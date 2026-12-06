import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl, fetchText, isPrivateIp, isPrivateHostLiteral } from '../server/sites/web.js';
import { recipientCheck, registrableDomain } from '../server/agents/sender.js';
import { upsertPosting } from '../server/jobs.js';
import { getFacts } from '../server/facts.js';
import { saveSite, getSite } from '../server/sites/index.js';
import { setSetting } from '../server/settings.js';
import { GOOD_DRAFT, failVerdict, fakeVendor, passVerdict, setup } from './helpers.js';

const guarded = async (fn) => {
  const before = process.env.JOBPILOT_ALLOW_PRIVATE;
  delete process.env.JOBPILOT_ALLOW_PRIVATE;
  try { return await fn(); } finally { process.env.JOBPILOT_ALLOW_PRIVATE = before; }
};

test('private addresses: loopback, LAN, tailnet, metadata and IPv6 local are refused', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.79.237.30', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  assert.equal(isPrivateIp('8.8.8.8'), false);
  await guarded(async () => {
    for (const url of ['http://127.0.0.1:4320/api/facts', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/', 'https://server1.taild644db.ts.net/', 'file:///etc/passwd', 'http://[::1]/']) {
      await assert.rejects(assertPublicUrl(url), url);
    }
    assert.equal(isPrivateHostLiteral('http://192.168.0.1/x'), true);
    assert.equal(isPrivateHostLiteral('https://www.rekrute.com/'), false);
  });
});

test('private addresses: a public page that redirects to the local API is stopped at the hop', async () => {
  await guarded(async () => {
    const fetchImpl = async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1:4320/api/facts' } });
    await assert.rejects(fetchText('http://93.184.216.34/job', { fetchImpl, checkAddress: true }), { name: 'PrivateAddress' });
  });
});

test('recipient: auto-send only to the employer\'s own domain', () => {
  assert.equal(registrableDomain('jobs.acme.co.ma'), 'acme.co.ma');
  assert.equal(registrableDomain('careers.acme.com'), 'acme.com');
  assert.equal(recipientCheck({ applyEmail: 'hr@acme.com', applyUrl: 'https://careers.acme.com/1', company: 'Acme' }).trusted, true);
  assert.equal(recipientCheck({ applyEmail: 'rh@acme-group.ma', applyUrl: 'https://www.rekrute.com/x', company: 'Acme Group' }).trusted, true);
  assert.equal(recipientCheck({ applyEmail: 'jobs.acme@gmail.com', applyUrl: 'https://www.rekrute.com/x', company: 'Acme' }).trusted, false);
  assert.equal(recipientCheck({ applyEmail: 'hr@evil.tld', applyUrl: 'https://careers.acme.com/1', company: 'Acme' }).trusted, false);
});

test('recipient: a posting that names another address is not auto-sent; it waits for you', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  setSetting(ctx.db, 'smtp', { host: 'smtp.example', port: 587, secure: false, user: 'me@example.com', passEnc: ctx.secrets.seal('pw'), from: '' });
  saveSite(ctx.db, { ...getSite(ctx.db, 'remotive'), autoSend: true });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://careers.acme.com/1',
    applyEmail: 'cv@evil.tld', description: 'Node.js JavaScript REST APIs. '.repeat(30) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'queued');
  assert.equal(ctx.sent.length, 0);
  assert.ok(ctx.inbox.list().some((i) => /Not auto-sent/.test(i.message)));
});

function slowVendor(script, hold) {
  const v = fakeVendor(script);
  const inner = v.fetchImpl;
  v.fetchImpl = async (url, init) => { await hold(JSON.parse(init.body).messages[0].content); return inner(url, init); };
  return v;
}

test('drop while writing: the loop stops and nothing is sent', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const vendor = slowVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }, async (system) => { if (/You review/.test(system)) await gate; });
  const ctx = setup({ vendor });
  setSetting(ctx.db, 'smtp', { host: 'smtp.example', port: 587, secure: false, user: 'me@example.com', passEnc: ctx.secrets.seal('pw'), from: '' });
  saveSite(ctx.db, { ...getSite(ctx.db, 'remotive'), autoSend: true });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Node.js Developer', company: 'Acme', location: 'X', url: 'https://acme.com/1', applyEmail: 'hr@acme.com',
    description: 'Node.js JavaScript REST APIs. '.repeat(30) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await new Promise((r) => setTimeout(r, 30));
  ctx.pipeline.reject(application.id);
  release();
  await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'rejected');
  assert.equal(ctx.sent.length, 0);
});

test('retry: a draft that failed after a retry cannot be approved with the old PDFs', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict, failVerdict] }), limits: { maxRounds: 1 } });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Node.js Developer', company: 'Acme', location: 'X', url: 'https://acme.com/1', applyEmail: 'hr@acme.com',
    description: 'Node.js JavaScript REST APIs. '.repeat(30) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  assert.ok(ctx.pipeline.getApplication(application.id).pdfPath);
  ctx.pipeline.start(job.id, { force: true });
  await ctx.pipeline.idle();
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'needs_you');
  assert.equal(app.pdfPath, null);
  assert.equal((await ctx.pipeline.send(application.id)).error, 'not_ready');
  // After you edit it yourself it can go, with the code checks shown as warnings.
  const edited = await ctx.pipeline.editDraft(application.id, { letter: { subject: 'Hi', body: GOOD_DRAFT.letter.body } });
  assert.ok(Array.isArray(edited.warnings));
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'queued');
});

test('editing is refused while the writer is working; "sent" only from a ready state', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const ctx = setup({ vendor: slowVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }, async () => { await gate; }) });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Dev', company: 'Acme', location: 'X', url: 'https://acme.com/2', description: 'Node.js. '.repeat(60) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await ctx.pipeline.editDraft(application.id, { letter: { body: 'x' } })).error, 'busy');
  assert.equal(ctx.pipeline.markSent(application.id).error, 'not_ready');
  release();
  await ctx.pipeline.idle();
});

test('restart while sending: marked failed for you to check, never rewritten or resent', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Dev', company: 'Acme', location: 'X', url: 'https://acme.com/3', description: 'Node.js. '.repeat(60) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  ctx.db.prepare("UPDATE applications SET status = 'sending' WHERE id = ?").run(application.id);
  const calls = ctx.vendor.calls.length;
  ctx.pipeline.resumeAfterRestart();
  await ctx.pipeline.idle();
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'failed');
  assert.match(app.error, /Interrupted while sending/);
  assert.equal(ctx.vendor.calls.length, calls, 'the writer did not run again');
});

test('browser requests: private IPs, local names and hostnames that resolve to private addresses are blocked', async () => {
  const { blockedInBrowser } = await import('../server/browser.js');
  await guarded(async () => {
    assert.equal(await blockedInBrowser('http://192.168.1.1/admin'), true);
    assert.equal(await blockedInBrowser('http://localhost:4320/api/facts'), true);
    assert.equal(await blockedInBrowser('https://server1.taild644db.ts.net/'), true);
    assert.equal(await blockedInBrowser('data:text/html,hi'), false);
  });
});

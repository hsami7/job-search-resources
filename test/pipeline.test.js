import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertPosting, getJob } from '../server/jobs.js';
import { getFacts } from '../server/facts.js';
import { getSetting } from '../server/settings.js';
import { saveSite, searchSite, getSite } from '../server/sites/index.js';
import { FACTS, GOOD_DRAFT, failVerdict, fakeVendor, passVerdict, setup } from './helpers.js';

function addJob(ctx, extra = {}) {
  return upsertPosting(ctx.db, 'remotive', {
    title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://jobs.example/1',
    description: 'We need a Node.js and JavaScript developer to build REST APIs. '.repeat(12), ...extra,
  }, { facts: getFacts(ctx.db).facts, weights: getSetting(ctx.db, 'weights') }).job;
}

test('loop: the writer fixes what the reviewer asked, passes in round 3, waits for approval', async () => {
  const vendor = fakeVendor({ writer: [GOOD_DRAFT], reviewer: [failVerdict, failVerdict, passVerdict] });
  const ctx = setup({ vendor });
  const job = addJob(ctx);
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'queued');
  assert.equal(app.round, 3);
  assert.equal(app.review.rounds.length, 3);
  assert.ok(app.pdfPath.endsWith('-resume.pdf'));
  // Round 2's writer prompt carries the reviewer's notes from round 1.
  const writerCalls = vendor.calls.filter((c) => c.agent === 'writer');
  assert.equal(writerCalls.length, 3);
  assert.doesNotMatch(writerCalls[0].user, /reviewer rejected/);
  assert.match(writerCalls[1].user, /Lead with the REST API bullet/);
  assert.equal(ctx.sent.length, 0, 'nothing is sent without approval');
  assert.ok(ctx.inbox.list().some((i) => i.kind === 'ready'));
});

test('loop: after the round limit it stops and asks you', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [failVerdict] }), limits: { maxRounds: 5 } });
  const job = addJob(ctx);
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'needs_you');
  assert.equal(app.round, 5);
  assert.equal(ctx.vendor.calls.filter((c) => c.agent === 'writer').length, 5);
  assert.ok(ctx.inbox.list().some((i) => i.kind === 'review_failed'));
});

test('loop: a writer that invents facts never passes, even when the model reviewer approves', async () => {
  const lying = structuredClone(GOOD_DRAFT);
  lying.resume.skills.push('Kubernetes');
  const ctx = setup({ vendor: fakeVendor({ writer: [lying], reviewer: [passVerdict] }), limits: { maxRounds: 2 } });
  const { application } = ctx.pipeline.start(addJob(ctx).id);
  await ctx.pipeline.idle();
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'needs_you');
  assert.match(JSON.stringify(app.review.last.problems), /Kubernetes/);
});

test('approve: email offers are sent with the PDFs and the job moves to applied', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  const { setSetting } = await import('../server/settings.js');
  setSetting(ctx.db, 'smtp', { host: 'smtp.example', port: 587, secure: false, user: 'me@example.com', passEnc: ctx.secrets.seal('pw'), from: '' });
  const job = addJob(ctx, { applyEmail: 'hr@acme.example' });
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'queued');
  const result = await ctx.pipeline.send(application.id);
  assert.equal(result.status, 'sent');
  assert.equal(ctx.sent[0].to, 'hr@acme.example');
  assert.equal(ctx.sent[0].attachments.length, 3);
  assert.deepEqual(ctx.sent[0].attachments.map((a) => a.filename), ['Sami_Test_CV_EN.pdf', 'Sami_Test_CV_FR.pdf', 'Sami_Test_Letter_EN.pdf']);
  assert.equal(getJob(ctx.db, job.id).state, 'applied');
});

test('auto-send: only for sites you switched on, and within the daily cap', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }), limits: { dailyApplications: 1 } });
  const { setSetting } = await import('../server/settings.js');
  setSetting(ctx.db, 'smtp', { host: 'smtp.example', port: 587, secure: false, user: 'me@example.com', passEnc: ctx.secrets.seal('pw'), from: '' });
  saveSite(ctx.db, { ...getSite(ctx.db, 'remotive'), autoSend: true });
  const one = addJob(ctx, { applyEmail: 'a@acme.example' });
  const two = addJob(ctx, { title: 'Backend Developer', url: 'https://jobs.example/2', applyEmail: 'b@acme.example' });
  ctx.pipeline.start(one.id);
  ctx.pipeline.start(two.id);
  await ctx.pipeline.idle();
  const statuses = ctx.db.prepare('SELECT status FROM applications ORDER BY created_at').all().map((r) => r.status).sort();
  assert.deepEqual(statuses, ['queued', 'sent'], 'the second one waits: cap of 1 per day');
  assert.equal(ctx.sent.length, 1);
});

test('limits: the daily spend cap pauses the loop instead of spending more', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [failVerdict] }), limits: { dailySpend: 0.003 } });
  const { application } = ctx.pipeline.start(addJob(ctx).id);
  await ctx.pipeline.idle();
  const app = ctx.pipeline.getApplication(application.id);
  assert.equal(app.status, 'paused');
  assert.match(app.error, /spend cap/);
  // Each fake call costs $0.002 (1000 in at $1/M + 500 out at $2/M): two calls, then the cap stops it.
  assert.equal(ctx.vendor.calls.length, 2);
});

test('facts must be reviewed before the agents may use them', async () => {
  const ctx = setup({ facts: { ...FACTS, reviewed: false } });
  const { application } = ctx.pipeline.start(addJob(ctx).id);
  await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'paused');
  assert.equal(ctx.vendor.calls.length, 0);
});

test('auto-start: only good matches without an application go to the writer', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }), limits: { dailySpend: 5 } });
  addJob(ctx);
  upsertPosting(ctx.db, 'remotive', { title: 'Accountant', company: 'B', location: 'Paris', url: 'https://jobs.example/9', description: 'Excel' }, { facts: getFacts(ctx.db).facts, weights: {} });
  assert.equal(ctx.pipeline.autoStart(), 1);
  await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.autoStart(), 0, 'no second application for the same job');
});

test('custom site: the scout reads a page with AI and returns its listings', async () => {
  const vendor = fakeVendor({ listings: [{ listings: [{ title: 'Node Dev', company: 'Acme', location: 'Rabat', url: 'https://site.example/job/1' }] }] });
  const ctx = setup({ vendor });
  const page = '<html><body><a href="/job/1">Node Dev</a> Acme Rabat</body></html>';
  const fetchImpl = async (url) => new Response(String(url).endsWith('robots.txt') ? '' : page, { status: 200 });
  const site = { id: 'x', name: 'Example', kind: 'custom', config: { searchUrl: 'https://site.example/search?q={query}', mode: 'fetch', selectors: {} }, needsLogin: false, rateMs: 1000, maxResults: 10 };
  const postings = await searchSite(site, { query: 'node' }, { ai: ctx.ai, browser: ctx.browser, fetchImpl });
  assert.equal(postings[0].url, 'https://site.example/job/1');
  const call = vendor.calls.find((c) => c.agent === 'listings');
  assert.match(call.user, /<untrusted_page>/);
  assert.match(call.user, /Node Dev \[https:\/\/site\.example\/job\/1\]/);
});

test('custom site: a block page is reported as blocked, not bypassed', async () => {
  const ctx = setup();
  const fetchImpl = async (url) => new Response(String(url).endsWith('robots.txt') ? '' : '<title>Just a moment...</title> verify you are human', { status: 200 });
  const site = { id: 'x', name: 'Blocky', kind: 'custom', config: { searchUrl: 'https://blocky.example/s?q={query}', mode: 'fetch', selectors: {} }, needsLogin: false, rateMs: 1000, maxResults: 10 };
  await assert.rejects(searchSite(site, { query: 'node' }, { ai: ctx.ai, browser: ctx.browser, fetchImpl }), { name: 'SiteBlocked' });
});

test('loop: an unreadable posting page does not fail the application', async () => {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  // Short description forces a page fetch; the test browser/fetch cannot reach it.
  const job = addJob(ctx, { description: 'Node.js developer', url: 'http://127.0.0.1:9/never' });
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'queued');
  assert.ok(ctx.inbox.list().some((i) => i.kind === 'posting_unreadable'));
});

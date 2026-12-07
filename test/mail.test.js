import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertPosting, getJob } from '../server/jobs.js';
import { getFacts } from '../server/facts.js';
import { getSetting, setSetting } from '../server/settings.js';
import { classifyMail, createMailbox, nextState, normalizeMessage } from '../server/mailbox.js';
import { FACTS, GOOD_DRAFT, fakeVendor, passVerdict, setup } from './helpers.js';

test('classify: rejection beats interview wording; French works; acknowledgements are not replies', () => {
  assert.equal(classifyMail('Unfortunately we will not be moving forward. Thanks for the interview.'), 'rejected');
  assert.equal(classifyMail("Malheureusement votre candidature n'a pas été retenue"), 'rejected');
  assert.equal(classifyMail('We would like to schedule a call next week'), 'interview');
  assert.equal(classifyMail('Nous vous invitons à un entretien'), 'interview');
  assert.equal(classifyMail('We are pleased to offer you the position'), 'offer');
  assert.equal(classifyMail('Thank you for applying, we have received your application'), 'ack');
  assert.equal(classifyMail('Can you send your portfolio?'), 'reply');
});

test('state moves forward only; end states and acknowledgements never move', () => {
  assert.equal(nextState('applied', 'reply'), 'replied');
  assert.equal(nextState('replied', 'interview'), 'interview');
  assert.equal(nextState('interview', 'reply'), null);
  assert.equal(nextState('applied', 'ack'), null);
  assert.equal(nextState('offer', 'rejected'), null);
  assert.equal(nextState('interview', 'rejected'), 'rejected');
});

test('normalizeMessage tolerates field-name variants and drops id-less mail', () => {
  const m = normalizeMessage({ messageId: 'm1', threadId: 't1', sender: 'HR <hr@acme.com>', subject: 'Hi', messageText: 'x', messageTimestamp: '2026-12-01T10:00:00Z' });
  assert.deepEqual([m.id, m.threadId, m.sender], ['m1', 't1', 'hr@acme.com']);
  assert.equal(normalizeMessage({ subject: 'no id' }), null);
});

async function sentApplication(composio) {
  const vendor = fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] });
  const ctx = setup({ vendor, composio });
  setSetting(ctx.db, 'mail', { provider: 'composio', syncMinutes: 15, lastSync: '' });
  const job = upsertPosting(ctx.db, 'remotive', {
    title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://jobs.example/1', applyEmail: 'hr@acme.com',
    description: 'We need a Node.js and JavaScript developer to build REST APIs. '.repeat(12),
  }, { facts: getFacts(ctx.db).facts, weights: getSetting(ctx.db, 'weights') }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  const result = await ctx.pipeline.send(application.id);
  return { ctx, job, application, result };
}

test('composio provider: sends through GMAIL_SEND_EMAIL with both PDFs and remembers the thread', async () => {
  const calls = [];
  const composio = async (slug, args) => { calls.push({ slug, args }); return { successful: true, data: { id: 'gm-1', threadId: 'th-1' } }; };
  const { ctx, application, result } = await sentApplication(composio);
  assert.equal(result.status, 'sent');
  assert.equal(ctx.sent.length, 0, 'SMTP is not used');
  assert.equal(calls[0].slug, 'GMAIL_SEND_EMAIL');
  assert.equal(calls[0].args.recipient_email, 'hr@acme.com');
  assert.equal(calls[0].args.attachment.length, 3);
  assert.equal(ctx.pipeline.getApplication(application.id).threadId, 'th-1');
});

test('mailbox: an employer reply on the thread moves the job; unrelated mail is ignored; a second sync adds nothing', async () => {
  const inboxMail = [
    { messageId: 'r1', threadId: 'th-1', sender: 'Acme HR <hr@acme.com>', subject: 'Re: Node.js Developer', messageText: 'We would like to schedule a call next week', messageTimestamp: '2026-12-02T09:00:00Z' },
    { messageId: 'n1', threadId: 'zz', sender: 'news@shop.com', subject: 'Sale', messageText: 'big sale', messageTimestamp: '2026-12-02T09:00:00Z' },
  ];
  const composio = async (slug) => (slug === 'GMAIL_SEND_EMAIL'
    ? { successful: true, data: { id: 'gm-1', threadId: 'th-1' } }
    : { successful: true, data: { messages: inboxMail } });
  const { ctx, job, application } = await sentApplication(composio);
  const box = createMailbox({ db: ctx.db, inbox: ctx.inbox, run: composio });
  assert.deepEqual(await box.sync(), { fetched: 2, stored: 1, moved: 1 });
  assert.equal(getJob(ctx.db, job.id).state, 'interview');
  assert.equal(box.list(application.id)[0].class, 'interview');
  assert.deepEqual(await box.sync(), { fetched: 2, stored: 0, moved: 0 });
  assert.ok(ctx.notes.some((n) => /interview/.test(n)));
});

test('mailbox: SMTP provider does not touch Composio', async () => {
  const ctx = setup();
  let called = false;
  const box = createMailbox({ db: ctx.db, inbox: ctx.inbox, run: async () => { called = true; return {}; } });
  assert.deepEqual(await box.sync(), { skipped: 'provider' });
  assert.equal(called, false);
});

test('retry or reject while sending is refused (no double send)', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const composio = async () => { await gate; return { successful: true, data: { id: 'g', threadId: 't' } }; };
  const vendor = fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] });
  const ctx = setup({ vendor, composio });
  setSetting(ctx.db, 'mail', { provider: 'composio', syncMinutes: 15, lastSync: '' });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://jobs.example/9', applyEmail: 'hr@acme.com', description: 'Node.js REST API developer. '.repeat(20) }, { facts: getFacts(ctx.db).facts, weights: getSetting(ctx.db, 'weights') }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  const sending = ctx.pipeline.send(application.id);
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'sending');
  assert.deepEqual(ctx.pipeline.start(job.id, { force: true }), { error: 'busy' });
  assert.deepEqual(ctx.pipeline.reject(application.id), { error: 'busy' });
  release();
  assert.equal((await sending).status, 'sent');
});

test('gmail connect: only an https composio.dev link is passed on; the status says connected or why not', async () => {
  const { linkUrl, gmailStatus } = await import('../server/composio.js');
  assert.equal(linkUrl('note\n{"redirect_url":"https://connect.composio.dev/link/lk_x"}'), 'https://connect.composio.dev/link/lk_x');
  for (const bad of ['https://evil.example/link', 'http://connect.composio.dev/x', 'https://composio.dev.evil.example/x', 'javascript:alert(1)']) {
    assert.throws(() => linkUrl(JSON.stringify({ redirect_url: bad })), undefined, bad);
  }
  assert.deepEqual(await gmailStatus(async () => ({ data: { emailAddress: 'a@b.c' } })), { connected: true, email: 'a@b.c' });
  assert.equal((await gmailStatus(async () => { throw new Error('No active connection'); })).connected, false);
});

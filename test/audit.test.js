import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertPosting, updateJob } from '../server/jobs.js';
import { getFacts } from '../server/facts.js';
import { setSetting } from '../server/settings.js';
import { matchApplication } from '../server/mailbox.js';
import { funnel } from '../server/stats.js';
import { GOOD_DRAFT, fakeVendor, passVerdict, setup } from './helpers.js';

async function ready(applyEmail = 'hr@acme.com') {
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }) });
  const job = upsertPosting(ctx.db, 'remotive', { title: 'Dev', company: 'Acme', location: 'X', url: 'https://acme.com/9', applyEmail, description: 'Node.js. '.repeat(60) }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id);
  await ctx.pipeline.idle();
  return { ctx, job, id: application.id };
}

test('a failed PDF rebuild after an edit leaves nothing to send', async () => {
  const { ctx, id } = await ready();
  ctx.db.prepare("UPDATE templates SET body = body WHERE id = 'default-resume-html'").run();
  const { createPipeline } = await import('../server/agents/pipeline.js');
  const broken = createPipeline({ ...ctx, outDir: ctx.outDir, render: async () => { throw new Error('no chromium'); } });
  await assert.rejects(broken.editDraft(id, { letter: { body: 'new text' } }));
  assert.equal(broken.getApplication(id).pdfPath, null);
  assert.equal((await broken.send(id)).error, 'not_ready');
});

test('a send that timed out is not repeated without asking', async () => {
  const { ctx, id } = await ready();
  setSetting(ctx.db, 'smtp', { host: 'smtp.example', port: 587, secure: false, user: 'me@example.com', passEnc: ctx.secrets.seal('pw'), from: '' });
  const { createPipeline } = await import('../server/agents/pipeline.js');
  let calls = 0;
  const flaky = createPipeline({ ...ctx, liveFetch: async () => new Response('Node.js developer wanted'), mailer: () => ({ sendMail: async () => { calls += 1; if (calls === 1) throw new Error('connection timed out'); return { messageId: 'x' }; } }) });
  await flaky.send(id);
  assert.equal((await flaky.send(id)).error, 'maybe_sent');
  assert.equal(calls, 1);
  assert.equal((await flaky.send(id, { force: true })).status, 'sent');
});

test('mail from a shared domain matches only the exact address', async () => {
  const { ctx, id } = await ready('hr.acme@gmail.com');
  ctx.db.prepare("UPDATE applications SET status = 'sent' WHERE id = ?").run(id);
  assert.equal(matchApplication(ctx.db, { sender: 'friend@gmail.com' }), null);
  assert.equal(matchApplication(ctx.db, { sender: 'hr.acme@gmail.com' }), id);
});

test('a job rejected without ever being sent is not counted as applied', async () => {
  const { ctx, job } = await ready();
  updateJob(ctx.db, job.id, { state: 'rejected' });
  assert.equal(funnel(ctx.db).total.applied, 0);
  updateJob(ctx.db, job.id, { state: 'applied' });
  updateJob(ctx.db, job.id, { state: 'rejected' });
  assert.equal(funnel(ctx.db).total.applied, 1);
});

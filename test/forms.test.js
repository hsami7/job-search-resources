import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseOption } from '../server/agents/sender.js';
import { importPosting, parsePosting } from '../server/import.js';
import { getFacts } from '../server/facts.js';
import { fakeVendor, setup } from './helpers.js';

const facts = { contact: { country: 'Maroc', city: 'Casablanca' }, answers: { workPermit: 'Citoyen marocain, aucun permis requis', noticePeriod: 'Immédiate', availability: '1 month' } };

test('drop-downs: only what the facts answer exactly is chosen', () => {
  const yn = ['Select...', 'Yes', 'No'];
  assert.equal(chooseOption({ hint: 'Are you legally authorized to work in Morocco?', options: yn }, facts), 'Yes');
  assert.equal(chooseOption({ hint: 'Are you legally authorized to work', options: yn }, { ...facts, answers: { workPermit: 'I need visa sponsorship' } }), '');
  assert.equal(chooseOption({ hint: 'Are you legally authorized to work', options: yn }, { ...facts, answers: { workPermit: '' } }), '');
  assert.equal(chooseOption({ hint: 'Country', options: ['', 'France', 'Morocco'] }, facts), 'Morocco');
  assert.equal(chooseOption({ hint: 'Notice period', options: ['Immédiate', '1 month'] }, facts), 'Immédiate');
  assert.equal(chooseOption({ hint: 'How did you hear about us', options: ['LinkedIn', 'Other'] }, facts), '');
});

test('import by link: JSON-LD JobPosting is read; plain pages fall back to their title', async () => {
  const ld = { '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Développeur Node.js', hiringOrganization: { name: 'Atlas Digital' }, jobLocation: { address: { addressLocality: 'Casablanca', addressCountry: 'MA' } },
    employmentType: 'FULL_TIME', description: '<p>Envoyez votre CV à rh@atlasdigital.ma</p>', validThrough: '2027-03-31T00:00:00Z', baseSalary: { currency: 'MAD', value: { minValue: 9000, maxValue: 12000 } } };
  const p = parsePosting(`<html><script type="application/ld+json">${JSON.stringify(ld)}</script></html>`, 'https://x.example/j/1');
  assert.deepEqual([p.title, p.company, p.location, p.deadline, p.applyEmail, p.salary], ['Développeur Node.js', 'Atlas Digital', 'Casablanca, MA', '2027-03-31', 'rh@atlasdigital.ma', '9000-12000 MAD']);
  const plain = parsePosting('<html><head><title>Stage PFE - Casablanca Tech Labs</title></head><body><h1>Stage PFE</h1><p>mail stage@ctl.ma</p></body></html>', 'https://x.example/j/2');
  assert.equal(plain.title, 'Stage PFE'); assert.equal(plain.applyEmail, 'stage@ctl.ma');
  assert.equal(parsePosting('<html><body>nothing</body></html>', 'https://x.example'), null);
  const ctx = setup();
  const page = `<script type="application/ld+json">${JSON.stringify(ld)}</script>`;
  const fetchImpl = async () => new Response(page, { status: 200 });
  const r = await importPosting(ctx.db, { url: 'https://x.example/j/1', facts: getFacts(ctx.db).facts, weights: {}, fetchImpl });
  assert.equal(r.job.company, 'Atlas Digital'); assert.equal(r.job.applyEmail, 'rh@atlasdigital.ma');
  assert.equal((await importPosting(ctx.db, { url: 'ftp://x', facts: {}, weights: {} })).error, 'invalid_url');
});

test('enrich: a company or city the imported link lacked is filled in from the posting, a known one is kept', async () => {
  const { enrichJob, upsertPosting } = await import('../server/jobs.js');
  const ctx = setup();
  const { job } = upsertPosting(ctx.db, 'import', { title: 'Stage PFE', url: 'https://x.example/j/2', description: 'x' }, { facts: getFacts(ctx.db).facts, weights: {} });
  const done = enrichJob(ctx.db, job.id, { description: 'long text', company: 'Casablanca Tech Labs', location: 'Casablanca' }, { facts: getFacts(ctx.db).facts, weights: {} });
  assert.equal(done.company, 'Casablanca Tech Labs'); assert.equal(done.location, 'Casablanca');
  const again = enrichJob(ctx.db, job.id, { company: 'Someone Else' }, { facts: getFacts(ctx.db).facts, weights: {} });
  assert.equal(again.company, 'Casablanca Tech Labs');
});

test('HTTP: a stored resume with no readable text gets its own message, not "upload a resume"', async () => {
  const { createServer } = await import('node:http');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { createApp } = await import('../server/app.js');
  const ctx = setup();
  ctx.db.prepare("INSERT INTO resumes (sha256, filename, bytes, content_type, path, text, stored_at) VALUES ('a', 'scan.pdf', 5, 'application/pdf', '/x', '', ?)").run(new Date().toISOString());
  const server = createServer(createApp({ ...ctx, webDir: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web'), artifactsDir: ctx.outDir, access: null, log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/facts/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 422); assert.equal((await res.json()).error, 'resume_has_no_text');
  } finally { await new Promise((r) => server.close(r)); }
});

test('liveness: 404, a Greenhouse error redirect and a "position filled" page are closed; blocked or offline is unknown', async () => {
  const { checkLive } = await import('../server/liveness.js');
  const reply = (status, body = '', headers = {}) => async () => new Response(body, { status, headers });
  assert.equal((await checkLive('https://jobs.lever.co/acme/1', { fetchImpl: reply(404) })).live, false);
  assert.equal((await checkLive('https://boards.greenhouse.io/acme/jobs/1', { fetchImpl: async (u) => (String(u).includes('error=true') ? new Response('<p>jobs</p>') : new Response('', { status: 302, headers: { location: 'https://boards.greenhouse.io/acme?error=true' } })) })).live, false);
  assert.equal((await checkLive('https://x.example/j', { fetchImpl: reply(200, '<p>Sorry, this position has been filled.</p>') })).live, false);
  assert.equal((await checkLive('https://x.example/j', { fetchImpl: reply(200, '<p>Node.js developer wanted. Apply now.</p>') })).live, true);
  assert.equal((await checkLive('https://x.example/j', { fetchImpl: reply(403) })).live, null);
  assert.equal((await checkLive('https://www.linkedin.com/jobs/view/1', { fetchImpl: reply(404) })).live, null);
});

test('pipeline: a posting that looks closed is flagged once before any AI money is spent; asking again writes anyway', async () => {
  const { GOOD_DRAFT, passVerdict, fakeVendor } = await import('./helpers.js');
  const { upsertPosting } = await import('../server/jobs.js');
  const ctx = setup({ vendor: fakeVendor({ writer: [GOOD_DRAFT], reviewer: [passVerdict] }), liveFetch: async () => new Response('gone', { status: 404 }) });
  const job = upsertPosting(ctx.db, 'manual', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', url: 'https://jobs.lever.co/acme/1', description: 'Node.js SQL' }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const { application } = ctx.pipeline.start(job.id); await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'needs_you');
  assert.equal(ctx.vendor.calls.length, 0, 'no AI call was made');
  ctx.pipeline.start(job.id, { force: true }); await ctx.pipeline.idle();
  assert.equal(ctx.pipeline.getApplication(application.id).status, 'queued');
});

test('coach: a follow-up that invents an employer is sent back once; prep answers are truth-checked', async () => {
  const { writeFollowUp, prepSheet } = await import('../server/agents/coach.js');
  const { upsertPosting } = await import('../server/jobs.js');
  const lie = { subject: 'Suivi', body: 'Bonjour, ayant travaillé chez Google pendant des années, je me permets de relancer ma candidature pour le poste de Node.js Developer chez Acme.' };
  const good = { subject: 'Suivi de candidature', body: 'Bonjour, je me permets de relancer ma candidature pour le poste de Node.js Developer chez Acme. Mon stage chez Acme sur une API REST utilisée par 3 équipes correspond à vos besoins. Cordialement.' };
  const ctx = setup({ vendor: fakeVendor({ other: [lie, good] }) });
  const job = upsertPosting(ctx.db, 'manual', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', description: 'Node.js REST' }, { facts: getFacts(ctx.db).facts, weights: {} }).job;
  const r = await writeFollowUp(ctx.ai, { facts: getFacts(ctx.db).facts, job });
  assert.equal(ctx.vendor.calls.length, 2); assert.deepEqual(r.warnings, []); assert.match(r.draft.body, /Acme/);
  const c2 = setup({ vendor: fakeVendor({ other: [{ questions: [{ question: 'Parlez-moi de vous', answer: 'J’ai passé trois ans chez Google.', gap: '' }, { question: 'Une API ?', answer: 'Built a REST API used by 3 teams at Acme.' }], askThem: ['Quelle stack ?'], brief: 'x' }] }) });
  const j2 = upsertPosting(c2.db, 'manual', { title: 'Node.js Developer', company: 'Acme', location: 'Casablanca', description: 'Node.js REST' }, { facts: getFacts(c2.db).facts, weights: {} }).job;
  const sheet = await prepSheet(c2.ai, { facts: getFacts(c2.db).facts, job: j2 });
  assert.equal(sheet.questions.length, 2); assert.ok(sheet.warnings.some((w) => /Google/.test(w.issue)));
});

test('challenge: captcha, Cloudflare, OTP and account-lock pages are recognised; a normal job page is not', async () => {
  const { classifyChallenge } = await import('../server/challenge.js');
  assert.equal(classifyChallenge({ url: 'https://x.example/jobs', title: 'Just a moment...', signals: ['cloudflare-block'] }).type, 'cloudflare');
  assert.equal(classifyChallenge({ url: 'https://x.example/login', title: 'Sign in', signals: ['captcha-widget'] }).type, 'captcha');
  assert.equal(classifyChallenge({ url: 'https://x.example/', title: 'Login', text: 'We sent a code to your phone' }).type, 'otp');
  assert.equal(classifyChallenge({ url: 'https://x.example/checkpoint/lg', title: 'x' }).challenge, true);
  assert.equal(classifyChallenge({ url: 'https://x.example/jobs/42', title: 'Node.js Developer', text: 'Join our team. Apply now.' }).challenge, false);
});

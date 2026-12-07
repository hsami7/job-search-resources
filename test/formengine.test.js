import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { browserPath } from '../server/browser.js';
import { prefillForm, readAnswers, applyEntryUrl, atsOf, MANUAL_ONLY } from '../server/agents/sender.js';
import { bankAnswer, learnAnswers, getFacts } from '../server/facts.js';
import { FACTS, GOOD_DRAFT, setup } from './helpers.js';

const FORM = `<form><h1>Apply</h1>
<label for="fn">First name *</label><input id="fn" name="first_name" required>
<label for="em">Email *</label><input id="em" name="email" type="email" required>
<label for="cv">Resume/CV *</label><input id="cv" name="resume" type="file">
<fieldset><legend>Are you legally authorized to work in Morocco? *</legend>
 <label><input type="radio" name="auth" value="y"> Yes</label><label><input type="radio" name="auth" value="n"> No</label></fieldset>
<div><p>Do you need visa sponsorship?</p><label><input type="radio" name="spons" value="y"> Yes</label><label><input type="radio" name="spons" value="n"> No</label></div>
<label for="co">Country</label><select id="co" name="country"><option value="">Select</option><option>France</option><option>Morocco</option></select>
<label for="why">Why do you want to work here? *</label><input id="why" name="why">
<label><input type="checkbox" name="consent"> I agree to the privacy policy</label></form>`;

test('form engine in a real browser: radios and drop-downs from facts, consent left alone, typed answers saved and reused', async (t) => {
  const exe = browserPath();
  if (!exe) return t.skip('no Chrome/Chromium on this machine');
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<html><body>${FORM}</body></html>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  t.after(async () => { await browser.close(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jp-form-')); const pdf = path.join(dir, 'cv.pdf'); writeFileSync(pdf, '%PDF-1.4 x');
  const ctx = setup();
  const facts = { ...FACTS, contact: { ...FACTS.contact, country: 'Maroc' }, answers: { workPermit: 'Citoyen marocain, aucun permis requis', noticePeriod: '', availability: '', other: '', bank: [] } };

  const page1 = await browser.newPage(); await page1.goto(url);
  const r1 = await prefillForm(page1, { facts, draft: GOOD_DRAFT, pdfPath: pdf });
  assert.equal(await page1.locator('input[name=auth][value=y]').isChecked(), true, 'work authorization radio chosen from your answer');
  assert.equal(await page1.locator('select[name=country]').inputValue(), 'Morocco');
  assert.equal(await page1.locator('input[name=consent]').isChecked(), false, 'consent is never ticked for you');
  assert.equal(await page1.locator('input[name=spons][value=y]').isChecked() || await page1.locator('input[name=spons][value=n]').isChecked(), false, 'no sponsorship answer in the facts: left to you');
  assert.ok(r1.unknown.some((u) => /sponsorship/i.test(u)) && r1.unknown.some((u) => /Why do you want/i.test(u)));

  // you answer by hand; the answers are read, saved, and used on the next form
  await page1.fill('#why', 'I like backend work in Casablanca'); await page1.check('input[name=spons][value=n]');
  const typed = await readAnswers(page1, r1.asked);
  assert.ok(typed.some((a) => /Why do you want/.test(a.question) && a.answer === 'I like backend work in Casablanca'));
  assert.ok(typed.some((a) => /sponsorship/i.test(a.question) && a.answer === 'No'));
  learnAnswers(ctx.db, typed);
  const saved = { ...facts, answers: { ...facts.answers, bank: getFacts(ctx.db).facts.answers.bank } };
  assert.equal(bankAnswer(saved, 'Why do you want to work here? *'), 'I like backend work in Casablanca');

  const page2 = await browser.newPage(); await page2.goto(url);
  const r2 = await prefillForm(page2, { facts: saved, draft: GOOD_DRAFT, pdfPath: pdf });
  assert.equal(await page2.inputValue('#why'), 'I like backend work in Casablanca');
  assert.equal(await page2.locator('input[name=spons][value=n]').isChecked(), true);
  assert.equal(r2.unknown.length, 1, `only the consent box is left: ${r2.unknown}`);
});

test('ATS links: Lever and Ashby open the form page; Workday, LinkedIn and Indeed are manual', () => {
  assert.equal(applyEntryUrl('https://jobs.lever.co/acme/123e4567-e89b'), 'https://jobs.lever.co/acme/123e4567-e89b/apply');
  assert.equal(applyEntryUrl('https://jobs.lever.co/acme/123e4567-e89b/apply'), 'https://jobs.lever.co/acme/123e4567-e89b/apply');
  assert.equal(applyEntryUrl('https://jobs.ashbyhq.com/acme/abc-def'), 'https://jobs.ashbyhq.com/acme/abc-def/application');
  assert.equal(applyEntryUrl('https://boards.greenhouse.io/acme/jobs/1'), 'https://boards.greenhouse.io/acme/jobs/1');
  for (const u of ['https://acme.wd3.myworkdayjobs.com/en-US/x/job/y', 'https://www.linkedin.com/jobs/view/1', 'https://ma.indeed.com/viewjob?jk=1']) assert.ok(MANUAL_ONLY.has(atsOf(u)), u);
  assert.equal(atsOf('https://example.com/job'), '');
});

test('form engine: a lone "Name" field is filled, facts without a saved-answers block do not crash, and an embedded Greenhouse form is opened', async (t) => {
  const exe = browserPath();
  if (!exe) return t.skip('no Chrome/Chromium on this machine');
  const embed = '<form><label for="n">Name</label><input id="n" name="_systemfield_name"><label for="e">Email</label><input id="e" name="email" type="email"><label for="w">Work permit?</label><input id="w" name="permit"></form>';
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url.startsWith('/embed/job_app') ? `<html><body>${embed}</body></html>` : `<html><body><h1>Careers</h1><iframe src="/embed/job_app?for=x"></iframe></body></html>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/embed/job_app?for=x`);
  const facts = { ...FACTS, answers: undefined };
  const r = await prefillForm(page, { facts, draft: GOOD_DRAFT, pdfPath: '/dev/null' });
  assert.equal(await page.locator('#n').inputValue(), FACTS.contact.name, 'a single Name field gets the full name');
  assert.ok(r.filled >= 2);
});

test('challenge in a real browser: a captcha widget on a form is left to you, and a Cloudflare-style wall is detected', async (t) => {
  const exe = browserPath();
  if (!exe) return t.skip('no Chrome/Chromium on this machine');
  const { detectChallenge } = await import('../server/challenge.js');
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url === '/wall' ? '<html><head><title>Just a moment...</title></head><body><form id="challenge-form"></form></body></html>'
      : '<html><body><form><label for="n">Name</label><input id="n"><div class="g-recaptcha" data-sitekey="x"></div></form></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  t.after(async () => { await browser.close(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage();
  await page.goto(`${base}/form`);
  const r = await prefillForm(page, { facts: FACTS, draft: GOOD_DRAFT, pdfPath: '/dev/null' });
  assert.ok(r.unknown.some((u) => /CAPTCHA/.test(u)), `captcha listed for you: ${r.unknown}`);
  await page.goto(`${base}/wall`);
  const wall = await detectChallenge(page);
  assert.equal(wall.challenge, true); assert.equal(wall.type, 'cloudflare');
  await page.goto(`${base}/form`);
  assert.equal((await detectChallenge(page)).type, 'captcha');
});

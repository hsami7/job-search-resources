import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseOption } from '../server/agents/sender.js';
import { importPosting, parsePosting } from '../server/import.js';
import { getFacts } from '../server/facts.js';
import { setup } from './helpers.js';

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

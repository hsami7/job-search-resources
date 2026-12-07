import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { translateResume } from '../server/agents/translate.js';

const resume = { summary: 'Cut load time by 40%.', experience: [{ title: 'Intern', company: 'Acme', bullets: ['Built an API.'] }] };
const says = (data) => ({ chatJson: async () => ({ data: structuredClone(data) }) });

test('translation keeps company names and refuses changed numbers or dropped bullets', async () => {
  const fr = await translateResume(says({ summary: 'Chargement réduit de 40 %.', experience: [{ title: 'Stagiaire', company: 'Acmé', bullets: ['Développé une API.'] }] }), resume, 'fr');
  assert.equal(fr.experience[0].company, 'Acme');
  assert.equal(fr.experience[0].title, 'Stagiaire');
  await assert.rejects(translateResume(says({ summary: 'Réduit de 60 %.', experience: resume.experience }), resume, 'fr'));
  await assert.rejects(translateResume(says({ summary: resume.summary, experience: [{ title: 'Intern', company: 'Acme', bullets: [] }] }), resume, 'fr'));
});

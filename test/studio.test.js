import { FACTS } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { atsScore, factsText } from '../server/ats.js';
import { coachChat, fixResume, mergeFacts, unknownNumbers } from '../server/agents/studio.js';
import { normalizeFacts } from '../server/facts.js';

test('ATS score: a fuller resume scores higher; a posting adds keyword match', () => {
  const thin = atsScore('John');
  const full = atsScore(factsText(normalizeFacts(FACTS)));
  assert.ok(full.score > thin.score + 30);
  const matched = atsScore(factsText(normalizeFacts(FACTS)), 'We need Node.js and Kubernetes. Kubernetes daily.');
  assert.ok(matched.keywords.found.includes('node.js'));
  assert.ok(matched.keywords.missing.includes('kubernetes'));
});

test('proposals add and update but never remove, and invented numbers are flagged', () => {
  const facts = normalizeFacts(FACTS);
  const next = mergeFacts(facts, { experience: [{ title: 'Web Developer Intern', company: 'Acme', bullets: ['Cut load time by 40%.'] }], skills: ['Docker'] });
  assert.equal(next.experience.length, 1);
  assert.deepEqual(next.experience[0].bullets, ['Cut load time by 40%.']);
  assert.equal(next.experience[0].start, '2025-02');
  assert.equal(next.skills.length, facts.skills.length + 1);
  assert.deepEqual(unknownNumbers({ experience: [{ bullets: ['Cut load time by 40%.'] }] }, 'I made it faster'), ['40']);
});

test('coach: junk from the model is not turned into a proposal', async () => {
  const ai = { chatJson: async () => ({ data: { reply: 'What tools?', add: { skills: [], contact: {}, admin: true } } }) };
  assert.deepEqual(await coachChat(ai, { facts: normalizeFacts(FACTS), history: [], message: 'hi' }), { reply: 'What tools?', add: null });
});

test('AI fix rewords lines, rejects invented numbers, and members or engineered now count', async () => {
  const facts = normalizeFacts(FACTS);
  const [first] = facts.experience;
  const reply = (line) => ({ chatJson: async () => ({ data: { experience: [{ bullets: first.bullets.map((b, i) => (i ? b : line)) }] } }) });
  const good = await fixResume(reply('Engineered the site.'), { facts, lost: [] });
  assert.equal(good.facts.experience[0].bullets[0], 'Engineered the site.');
  assert.equal(good.changes.length, 1);
  assert.equal((await fixResume(reply('Cut costs by 77%.'), { facts, lost: [] })).changes.length, 0);
  const points = (text) => Object.fromEntries(atsScore(text).parts.map((p) => [p.id, p.points]));
  assert.deepEqual([points('Engineered tools for 50+ members').verbs > 0, points('Engineered tools for 50+ members').numbers, points('Follows RFC 2131').numbers], [true, 5, 0]);
});

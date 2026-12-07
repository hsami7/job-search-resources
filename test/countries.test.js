import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inCountries } from '../web/countries.js';
import { searchSite } from '../server/sites/index.js';

test('country filter: names, cities, regions and "anywhere"', () => {
  for (const [where, codes] of [['Berlin', ['DE']], ['Casablanca, Maroc', ['MA']], ['Remote', ['MA']], ['Worldwide', ['JP']], ['Europe', ['FR']], ['Remote - US', ['US']], ['', ['MA']], ['Paris', []]]) assert.equal(inCountries(where, codes), true, where);
  for (const [where, codes] of [['Berlin', ['MA']], ['Remote - US', ['FR']], ['Nigeria', ['NE']], ['USA only', ['MA', 'FR']]]) assert.equal(inCountries(where, codes), false, where);
});

test('search: {location} sites are asked once per country; Morocco boards only for Morocco', async () => {
  const asked = [];
  const deps = { fetchImpl: async (url) => { asked.push(String(url)); return new Response('<a href="https://x.test/1">Dev</a>'); }, ai: { chatJson: async () => ({ data: { listings: [] } }) } };
  const site = { kind: 'custom', region: 'world', maxResults: 5, rateMs: 1, config: { searchUrl: 'https://x.test/s?q={query}&l={location}', mode: 'fetch' } };
  await searchSite(site, { query: 'dev', countries: ['MA', 'FR'] }, deps);
  assert.deepEqual(asked.filter((u) => u.includes('/s?')).map((u) => new URL(u).searchParams.get('l')), ['Morocco', 'France']);
  asked.length = 0;
  assert.deepEqual(await searchSite({ ...site, region: 'morocco' }, { query: 'dev', countries: ['FR'] }, deps), []);
  assert.equal(asked.length, 0);
});

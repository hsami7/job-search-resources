// Sites seeded on first start, all switched off. Custom presets are best-effort
// search URLs: sites change their layout, so press "Test" before relying on one
// and fix the URL or add selectors in Settings -> Sites.
const custom = (id, name, region, searchUrl, extra = {}) => ({
  id, name, region, kind: 'custom',
  config: { searchUrl, mode: extra.mode ?? 'fetch', selectors: extra.selectors ?? {} },
  needsLogin: Boolean(extra.needsLogin),
  rateMs: extra.rateMs ?? 4000,
  note: extra.note ?? 'preset: press Test before use',
});

export const PRESETS = Object.freeze([
  // Public APIs, built in.
  { id: 'remotive', name: 'Remotive', region: 'world', kind: 'remotive', note: 'public API, remote jobs' },
  { id: 'arbeitnow', name: 'Arbeitnow', region: 'world', kind: 'arbeitnow', note: 'public API, Europe' },
  { id: 'remoteok', name: 'Remote OK', region: 'world', kind: 'remoteok', note: 'public JSON feed, remote jobs' },
  { id: 'jobicy', name: 'Jobicy', region: 'world', kind: 'jobicy', note: 'public API, remote jobs worldwide' },
  { id: 'himalayas', name: 'Himalayas', region: 'world', kind: 'himalayas', note: 'public API, remote jobs worldwide' },
  // Company boards: add company slugs (the part after boards.greenhouse.io/, jobs.lever.co/, jobs.ashbyhq.com/).
  { id: 'greenhouse', name: 'Greenhouse boards', region: 'world', kind: 'greenhouse', config: { companies: [] }, note: 'add company slugs' },
  { id: 'lever', name: 'Lever boards', region: 'world', kind: 'lever', config: { companies: [] }, note: 'add company slugs' },
  { id: 'ashby', name: 'Ashby boards', region: 'world', kind: 'ashby', config: { companies: [] }, note: 'add company slugs' },

  // Logged-in browser sites. Their terms forbid automated use; the account risk is yours.
  custom('linkedin', 'LinkedIn Jobs', 'world', 'https://www.linkedin.com/jobs/search/?keywords={query}&location={location}',
    { mode: 'browser', needsLogin: true, rateMs: 8000, note: 'log in first; terms forbid automation, account risk is yours' }),
  custom('indeed', 'Indeed', 'world', 'https://www.indeed.com/jobs?q={query}&l={location}',
    { mode: 'browser', needsLogin: true, rateMs: 8000, note: 'log in first; terms forbid automation, account risk is yours' }),
  custom('glassdoor', 'Glassdoor', 'world', 'https://www.glassdoor.com/Job/jobs.htm?sc.keyword={query}',
    { mode: 'browser', needsLogin: true, rateMs: 8000, note: 'log in first; terms forbid automation, account risk is yours' }),
  custom('wellfound', 'Wellfound', 'world', 'https://wellfound.com/jobs?q={query}', { mode: 'browser', needsLogin: true, rateMs: 8000 }),

  // Public search pages, read by AI.
  custom('weworkremotely', 'We Work Remotely', 'world', 'https://weworkremotely.com/remote-jobs/search?term={query}', { mode: 'browser' }),
  custom('wttj', 'Welcome to the Jungle', 'world', 'https://www.welcometothejungle.com/en/jobs?query={query}', { mode: 'browser' }),
  custom('hellowork', 'Hellowork', 'world', 'https://www.hellowork.com/fr-fr/emploi/recherche.html?k={query}&l={location}',
    { note: 'its robots.txt forbids the search page today, so the app refuses it' }),
  custom('internshala', 'Internshala', 'world', 'https://internshala.com/internships/keywords-{query}/'),
  custom('bayt', 'Bayt', 'world', 'https://www.bayt.com/en/international/jobs/{query}-jobs/'),

  // Morocco.
  // Selectors below come from v1's adapters (verified there 2026-10-22); press Test, layouts change.
  custom('rekrute', 'Rekrute', 'morocco', 'https://www.rekrute.com/offres.html?s=1&p=1&o=1&query={query}',
    { mode: 'browser', selectors: { item: '.post-id', title: 'a.titreJob', link: 'a.titreJob' } }),
  custom('emploima', 'Emploi.ma', 'morocco', 'https://www.emploi.ma/recherche-jobs-maroc/{query}', { mode: 'browser' }),
  custom('marocannonces', 'MarocAnnonces (emploi)', 'morocco', 'https://www.marocannonces.com/maroc/offres-emploi-b309.html?kw={query}',
    { mode: 'browser', selectors: { item: 'ul.cars-list > li', link: 'a[href*="/annonce/"]' } }),
  custom('dreamjob', 'Dreamjob.ma', 'morocco', 'https://www.dreamjob.ma/?s={query}', { mode: 'browser' }),
  custom('alwadifa', 'Alwadifa Maroc', 'morocco', 'https://alwadifa-maroc.com/?s={query}'),
  custom('indeed-ma', 'Indeed Maroc', 'morocco', 'https://ma.indeed.com/jobs?q={query}&l={location}',
    { mode: 'browser', needsLogin: true, rateMs: 8000, note: 'log in first; terms forbid automation, account risk is yours' }),
  custom('optioncarriere', 'Optioncarrière Maroc', 'morocco', 'https://www.optioncarriere.ma/emploi?s={query}&l={location}', { mode: 'browser' }),
  custom('bayt-ma', 'Bayt Maroc', 'morocco', 'https://www.bayt.com/en/morocco/jobs/{query}-jobs/'),
  custom('avito-emploi', 'Avito (emploi)', 'morocco', 'https://www.avito.ma/fr/maroc/offres_d_emploi?keys={query}', { mode: 'browser' }),
]);

// Site adapters. Built-in kinds call public APIs; "custom" covers every other
// site: a search URL read by AI, or by CSS selectors when you give them.
import { randomUUID } from 'node:crypto';
import { now, parseJson } from '../db.js';
import { logEvent } from '../events.js';
import { UNTRUSTED_RULE, untrusted } from '../ai.js';
import { PRESETS } from './presets.js';
import { countryName, inCountries } from '../../web/countries.js';
import { detectChallenge } from '../challenge.js';
import { SiteBlocked, assertPublicUrl, checkBlocked, fetchJson, fetchText, fillTemplateUrl, htmlToText, matchesQuery, robotsAllows, sleep } from './web.js';

const strip = (html) => htmlToText(String(html ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));

const ADAPTERS = {
  async remotive({ query, max, deps }) {
    const data = await fetchJson(`https://remotive.com/api/remote-jobs?search=${encodeURIComponent(query)}&limit=${max}`, deps);
    return (data.jobs ?? []).map((j) => ({
      title: j.title, company: j.company_name, location: j.candidate_required_location || 'Remote', remote: 'Remote',
      contract: j.job_type, salary: j.salary, skills: j.tags, description: strip(j.description), url: j.url,
    })).filter((p) => matchesQuery(p, query));
  },

  async arbeitnow({ query, max, site, deps }) {
    const out = [];
    for (let page = 1; page <= 5 && out.length < max; page += 1) {
      const data = await fetchJson(`https://www.arbeitnow.com/api/job-board-api?page=${page}`, deps);
      for (const j of data.data ?? []) {
        const p = { title: j.title, company: j.company_name, location: j.location, remote: j.remote ? 'Remote' : '',
          contract: (j.job_types ?? []).join(', '), skills: j.tags, description: strip(j.description), url: j.url };
        if (matchesQuery(p, query)) out.push(p);
      }
      if (!data.links?.next) break;
      await sleep(site.rateMs);
    }
    return out;
  },

  async remoteok({ query, deps }) {
    const data = await fetchJson('https://remoteok.com/api', deps);
    return (Array.isArray(data) ? data.slice(1) : [])
      .map((j) => ({ title: j.position, company: j.company, location: j.location || 'Remote', remote: 'Remote',
        salary: j.salary_min ? `${j.salary_min}-${j.salary_max} USD` : '', skills: j.tags, description: strip(j.description), url: j.url }))
      .filter((p) => matchesQuery(p, query));
  },

  async jobicy({ query, max, deps }) {
    const word = encodeURIComponent(query.split(/\s+/)[0]); // its "tag" search takes one word; the rest is matched here
    const data = await fetchJson(`https://jobicy.com/api/v2/remote-jobs?count=${Math.min(max, 100)}&tag=${word}`, deps);
    return (data.jobs ?? []).map((j) => ({
      title: j.jobTitle, company: j.companyName, location: j.jobGeo || 'Remote', remote: 'Remote', contract: [j.jobType].flat().join(', '),
      description: strip(j.jobDescription), url: j.url,
    })).filter((p) => matchesQuery(p, query));
  },

  async himalayas({ query, deps }) {
    const data = await fetchJson(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(query)}`, deps);
    return (data.jobs ?? []).map((j) => ({
      title: j.title, company: j.companyName, location: (j.locationRestrictions ?? []).join(', ') || 'Remote', remote: 'Remote',
      contract: j.employmentType, description: strip(j.description), url: j.applicationLink,
    }));
  },

  // Company boards: config.companies is a list of board slugs.
  async greenhouse({ query, site, config, deps }) {
    return perCompany(config, site, async (slug) => {
      const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`, deps);
      return (data.jobs ?? []).map((j) => ({ title: j.title, company: config.names?.[slug] ?? slug, location: j.location?.name,
        description: strip(j.content), url: j.absolute_url }));
    }, query);
  },
  async lever({ query, site, config, deps }) {
    return perCompany(config, site, async (slug) => {
      const data = await fetchJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`, deps);
      return (Array.isArray(data) ? data : []).map((j) => ({ title: j.text, company: config.names?.[slug] ?? slug,
        location: j.categories?.location, contract: j.categories?.commitment, description: j.descriptionPlain ?? strip(j.description), url: j.hostedUrl }));
    }, query);
  },
  async ashby({ query, site, config, deps }) {
    return perCompany(config, site, async (slug) => {
      const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`, deps);
      return (data.jobs ?? []).map((j) => ({ title: j.title, company: config.names?.[slug] ?? slug, location: j.location,
        remote: j.isRemote ? 'Remote' : '', contract: j.employmentType, description: j.descriptionPlain, url: j.jobUrl }));
    }, query);
  },

  async custom({ query, location, max, site, config, deps, forceBrowser }) {
    if (!config.searchUrl) throw new Error('this site has no search URL');
    const url = fillTemplateUrl(config.searchUrl, { query, location });
    const host = new URL(url).host;
    const useBrowser = forceBrowser || config.mode === 'browser' || site.needsLogin || hasSelectors(config);
    // Public pages respect robots.txt in both modes; pages behind your own login do not apply.
    if (!site.needsLogin && !(await robotsAllows(url, deps))) throw new Error(`${host} robots.txt does not allow this page`);

    if (!useBrowser) {
      let text;
      try {
        text = htmlToText(await fetchText(url, deps), url);
        checkBlocked(text, host);
      } catch (error) {
        // A plain request cannot pass a check; offer the page in the browser instead.
        if (error instanceof SiteBlocked && deps.takeover) {
          const page = await openPage(deps, url).catch(() => null);
          if (page) await handOver(deps, site, page, error);
        }
        throw error;
      }
      return extractListings(deps.ai, { text, url, max, siteName: site.name });
    }

    const page = await openPage(deps, url);
    let handed = false;
    try {
      const status = page.jobpilotStatus;
      await page.waitForTimeout(hasSelectors(config) ? 1500 : 2500);
      try {
        checkStatus(status, host);
        checkBlocked(`${await page.title().catch(() => '')}\n${await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')}`, host);
        const wall = await detectChallenge(page);
        if (wall.challenge) throw new SiteBlocked(`${host} shows a ${wall.type} check`);
      } catch (error) {
        if (error instanceof SiteBlocked) handed = await handOver(deps, site, page, error);
        throw error;
      }
      if (hasSelectors(config)) {
        const items = await page.$$eval(config.selectors.item, (nodes, sel) => nodes.map((node) => {
          const pick = (q) => (q ? node.querySelector(q) : null);
          const link = pick(sel.link) ?? node.querySelector('a[href]');
          let title = (pick(sel.title)?.textContent ?? '').replace(/\s+/g, ' ').trim();
          let location = (pick(sel.location)?.textContent ?? '').trim();
          const lines = (node.innerText ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
          if (!title) { title = lines[0] ?? ''; if (!location && !sel.location) location = lines[1] ?? ''; }
          else if (!location && title.includes(' | ')) { const [t, ...rest] = title.split(' | '); title = t.trim(); location = rest.join(' ').trim(); }
          return { title, company: (pick(sel.company)?.textContent ?? '').trim(), location, url: link?.href ?? '' };
        }), config.selectors);
        return items.slice(0, max);
      }
      const text = htmlToText(await page.content(), page.url());
      return extractListings(deps.ai, { text, url, max, siteName: site.name });
    } finally {
      if (!handed) await page.close().catch(() => {});
    }
  },
};

async function openPage(deps, url) {
  if (!deps.fetchImpl) await assertPublicUrl(url);
  const page = await deps.browser.newPage();
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => null);
  page.jobpilotStatus = res?.status?.() ?? 0;
  return page;
}

function checkStatus(status, host) {
  if (status === 403 || status === 429 || status === 503) throw new SiteBlocked(`${host} answered ${status}`);
}

// Blocked page -> "Take control": you solve the check or log in yourself in
// the streamed tab; when you press Done the site is searched again.
async function handOver(deps, site, page, error) {
  if (!deps.takeover) { await page.close().catch(() => {}); return false; }
  const session = deps.takeover.open({
    page, kind: 'blocked', title: site.name, siteId: site.id,
    reason: deps.inbox?.msg ? deps.inbox.msg('tc_blocked', { error: error.message }) : `${error.message}. Take control to sign in or pass the check yourself, then press Done; the site is searched again.`,
    // The re-search waits its turn in the search queue; your Done answers at once.
    onFinish: async (result) => { if (result === 'done' && deps.retry) deps.retry(site).catch(() => {}); },
  });
  error.takeoverId = session.id;
  return true;
}

const hasSelectors = (config) => Boolean(config.selectors?.item);

async function perCompany(config, site, fetchCompany, query) {
  const out = [];
  for (const slug of config.companies ?? []) {
    try {
      out.push(...(await fetchCompany(slug)).filter((p) => matchesQuery(p, query)));
    } catch (error) {
      if (error instanceof SiteBlocked) throw error;
      // One wrong slug must not stop the other companies.
    }
    await sleep(site.rateMs);
  }
  return out;
}

export async function extractListings(ai, { text, url, max, siteName }) {
  const { data } = await ai.chatJson('scout', {
    system: `You read job search result pages. ${UNTRUSTED_RULE}
Return only JSON: {"listings":[{"title":"","company":"","location":"","url":"","contract":"","salary":""}]}.
List each distinct job or internship on the page, at most ${max}. Use the exact link shown in [...] after each listing title for "url". Skip ads, navigation and filters. If there are none, return {"listings":[]}.`,
    user: `Site: ${siteName}\nPage: ${url}\n${untrusted('page', text.slice(0, 60_000))}`,
    maxTokens: 6000,
  });
  return cleanListings(Array.isArray(data?.listings) ? data.listings : [], { text, url }).slice(0, max);
}

// Keep only real postings: a link that is on the page, is not the search page
// itself, and appears once. Stops a model from returning navigation or made-up links.
export function cleanListings(listings, { text, url }) {
  const bare = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return ''; } };
  const page = bare(url);
  const seen = new Set();
  return listings.filter((l) => {
    const link = bare(l?.url);
    if (!link || link === page || seen.has(link)) return false;
    if (!String(text).includes(String(l.url).replace(/#.*$/, ''))) return false;
    if (!String(l?.title ?? '').trim()) return false;
    seen.add(link);
    return true;
  });
}

export async function searchSite(site, { query, location = '', countries = [], max, forceBrowser = false }, deps) {
  const adapter = ADAPTERS[site.kind];
  if (!adapter) throw new Error(`unknown site kind ${site.kind}`);
  const config = site.config ?? {};
  const limit = Math.min(max ?? site.maxResults, site.maxResults);
  const run = (where) => adapter({ query, location: where, max: limit, site, config, deps, forceBrowser });
  if (!countries.length) return (await run(location)).slice(0, limit);
  // A Morocco board only has Moroccan jobs: all of it or none of it.
  if (site.region === 'morocco') return countries.includes('MA') ? (await run(location)).slice(0, limit) : [];
  // A search address with {location} is asked once per country; every other source is read once and filtered.
  if (site.kind === 'custom' && config.searchUrl?.includes('{location}')) {
    const out = [];
    for (const [i, code] of countries.entries()) {
      if (i) await sleep(site.rateMs);
      out.push(...(await run([location, countryName(code)].filter(Boolean).join(', '))).slice(0, limit));
    }
    return out;
  }
  return (await run(location)).filter((p) => inCountries(p.location, countries)).slice(0, limit);
}

// Full posting text for listings that only had a title and a link.
export async function fetchPostingText(url, { needsLogin, deps }) {
  const host = new URL(url).host;
  if (!deps.fetchImpl) await assertPublicUrl(url);
  if (needsLogin) {
    return deps.browser.withPage(async (page) => {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForTimeout(1500);
      checkStatus(res?.status() ?? 0, host);
      const text = htmlToText(await page.content(), page.url());
      checkBlocked(`${await page.title().catch(() => '')}\n${text}`, host);
      return text;
    });
  }
  if (!(await robotsAllows(url, deps))) throw new Error(`${host} robots.txt does not allow this page`);
  const text = htmlToText(await fetchText(url, deps), url);
  checkBlocked(text, host);
  return text;
}

// --- site rows -------------------------------------------------------------

export const SITE_KINDS = Object.freeze(Object.keys(ADAPTERS));

export function seedSites(db) {
  const insert = db.prepare(`INSERT INTO sites (id, name, kind, config, enabled, needs_login, rate_ms, max_results, region, note, builtin, created_at)
    VALUES (?, ?, ?, ?, 0, ?, ?, 50, ?, ?, 1, ?) ON CONFLICT (id) DO NOTHING`);
  for (const p of PRESETS) {
    insert.run(p.id, p.name, p.kind, JSON.stringify(p.config ?? {}), p.needsLogin ? 1 : 0, p.rateMs ?? 3000, p.region, p.note ?? '', now());
  }
}

export function listSites(db) {
  return db.prepare('SELECT * FROM sites ORDER BY region, builtin DESC, name COLLATE NOCASE').all().map(rowToSite);
}

export function getSite(db, id) {
  const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
  return row ? rowToSite(row) : null;
}

// Validates a site from the form. Used for saving and for "Test" (no write).
export function siteFromInput(input = {}) {
  const kind = SITE_KINDS.includes(input.kind) ? input.kind : 'custom';
  const config = typeof input.config === 'object' && input.config ? { ...input.config } : {};
  if (kind === 'custom') {
    if (!/^https?:\/\//.test(String(config.searchUrl ?? ''))) return { error: 'search_url_required' };
    config.mode = config.mode === 'browser' ? 'browser' : 'fetch';
    const sel = config.selectors ?? {};
    config.selectors = Object.fromEntries(['item', 'title', 'link', 'company', 'location'].map((k) => [k, String(sel[k] ?? '').trim().slice(0, 300)]));
    if (config.loginUrl && !/^https?:\/\//.test(String(config.loginUrl))) delete config.loginUrl;
  }
  if (!['greenhouse', 'lever', 'ashby'].includes(kind)) delete config.companies;
  if (['greenhouse', 'lever', 'ashby'].includes(kind)) {
    config.companies = (Array.isArray(config.companies) ? config.companies : String(config.companies ?? '').split(/[\s,]+/))
      .map((x) => String(x).trim().toLowerCase()).filter((x) => /^[a-z0-9._-]+$/.test(x));
  }
  return {
    id: input.id || randomUUID(),
    name: String(input.name ?? '').trim().slice(0, 100) || 'Site',
    kind,
    config,
    enabled: Boolean(input.enabled),
    autoSend: Boolean(input.autoSend),
    needsLogin: Boolean(input.needsLogin),
    rateMs: Math.min(Math.max(Math.round(Number(input.rateMs) || 3000), 1000), 120_000),
    maxResults: Math.min(Math.max(Math.round(Number(input.maxResults) || 50), 1), 200),
    region: ['world', 'morocco'].includes(input.region) ? input.region : 'world',
    note: String(input.note ?? '').slice(0, 500),
  };
}

export function saveSite(db, input) {
  const site = siteFromInput(input);
  if (site.error) return site;
  const existing = db.prepare('SELECT builtin FROM sites WHERE id = ?').get(site.id);
  db.prepare(`INSERT INTO sites (id, name, kind, config, enabled, auto_send, needs_login, rate_ms, max_results, region, note, builtin, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, config = excluded.config, enabled = excluded.enabled,
    auto_send = excluded.auto_send, needs_login = excluded.needs_login, rate_ms = excluded.rate_ms, max_results = excluded.max_results,
    region = excluded.region, note = excluded.note`)
    .run(site.id, site.name, site.kind, JSON.stringify(site.config), site.enabled ? 1 : 0, site.autoSend ? 1 : 0, site.needsLogin ? 1 : 0,
      site.rateMs, site.maxResults, site.region, site.note, now());
  logEvent(db, existing ? 'site.updated' : 'site.created', site.id, { name: site.name, kind: site.kind, enabled: site.enabled, autoSend: site.autoSend });
  return { site: getSite(db, site.id) };
}

export function deleteSite(db, id) {
  const info = db.prepare('DELETE FROM sites WHERE id = ?').run(id);
  if (info.changes) logEvent(db, 'site.deleted', id, {});
  return info.changes > 0;
}

function rowToSite(row) {
  return {
    id: row.id, name: row.name, kind: row.kind, config: parseJson(row.config, {}), enabled: Boolean(row.enabled),
    autoSend: Boolean(row.auto_send), needsLogin: Boolean(row.needs_login), rateMs: row.rate_ms, maxResults: row.max_results,
    region: row.region, note: row.note, builtin: Boolean(row.builtin),
  };
}

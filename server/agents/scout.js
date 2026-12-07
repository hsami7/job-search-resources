// Scout: runs a search across every enabled site, merges postings into jobs,
// and reads the full posting for the ones good enough to write for.
import { randomUUID } from 'node:crypto';
import { now, parseJson } from '../db.js';
import { UNTRUSTED_RULE, untrusted } from '../ai.js';
import { getFacts } from '../facts.js';
import { enrichJob, getJob, upsertPosting } from '../jobs.js';
import { getSetting } from '../settings.js';
import { SiteBlocked, sleep } from '../sites/web.js';
import { fetchPostingText, listSites, searchSite } from '../sites/index.js';

// Searches run one after another, never at the same time: the same sites are
// not hit twice at once, and a blocked site cannot open two take-control pages.
export function createSearchQueue() {
  let tail = Promise.resolve();
  const waiting = [];
  let current = null;
  return {
    add(label, task) {
      const entry = { label, queuedAt: new Date().toISOString() };
      waiting.push(entry);
      const run = tail.then(async () => {
        waiting.splice(waiting.indexOf(entry), 1);
        current = { ...entry, startedAt: new Date().toISOString() };
        try { return await task(); } finally { current = null; }
      });
      tail = run.catch(() => {});
      return run;
    },
    status: () => ({ running: current, waiting: [...waiting] }),
    busy: () => Boolean(current) || waiting.length > 0,
  };
}

export async function runSearch({ db, deps, query, location = '', countries = [], kind = 'any', siteIds, forceBrowser = false, onProgress = () => {} }) {
  const id = randomUUID();
  const started = now();
  db.prepare("INSERT INTO searches (id, query, location, kind, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)").run(id, query, [location, ...countries].filter(Boolean).join(', '), kind, started);
  const { facts } = getFacts(db);
  const weights = getSetting(db, 'weights');
  const sites = listSites(db).filter((s) => (siteIds ? siteIds.includes(s.id) : s.enabled));
  const summary = { sites: [], found: 0, created: 0, merged: 0 };
  const q = kind === 'internship' && !/intern|stage|stagiaire/i.test(query) ? `${query} internship` : query;

  for (const site of sites) {
    const entry = { siteId: site.id, name: site.name, found: 0, created: 0, status: 'ok', error: '' };
    onProgress({ searchId: id, site: site.name, status: 'running' });
    try {
      // After you clear a block in "Take control", search that site again in the browser.
      const retry = (blockedSite) => {
        const again = () => runSearch({ db, deps, query, location, countries, kind, siteIds: [blockedSite.id], forceBrowser: true });
        return (deps.searchQueue ? deps.searchQueue.add(`${query} (${blockedSite.name})`, again) : again())
          .then(({ summary: done }) => deps.inbox?.add({ kind: 'search_done', code: 'site_again', params: { name: blockedSite.name, found: done.found, created: done.created } }));
      };
      const postings = await searchSite(site, { query: q, location, countries, forceBrowser }, { ...deps, retry });
      for (const p of postings) {
        const result = upsertPosting(db, site.id, p, { facts, weights });
        if (!result) continue;
        entry.found += 1;
        if (result.created) {
          entry.created += 1;
          const alertAt = Number(getSetting(db, 'alerts').minScore) || 0;
          if (alertAt && result.job.score >= alertAt && (summary.alerts = (summary.alerts ?? 0) + 1) <= 5) {
            deps.inbox?.add({ kind: 'good_match', code: 'good_match', params: { title: result.job.title, company: result.job.company, score: result.job.score }, silent: false });
          }
        }
      }
    } catch (error) {
      entry.status = error?.takeoverId ? 'needs_you' : error instanceof SiteBlocked ? 'blocked' : 'failed';
      entry.error = String(error?.message ?? error).slice(0, 300);
      entry.takeoverId = error?.takeoverId ?? null;
      // A take-control session already put its own item in the Inbox.
      if (!error?.takeoverId) deps.inbox?.add({ kind: entry.status === 'blocked' ? 'site_blocked' : 'site_failed', code: entry.status === 'blocked' ? 'site_blocked' : 'site_failed', params: { name: site.name, error: entry.error } });
    }
    summary.sites.push(entry);
    summary.found += entry.found;
    summary.created += entry.created;
    onProgress({ searchId: id, site: site.name, status: entry.status, found: entry.found });
    await sleep(Math.min(site.rateMs, 10_000));
  }
  summary.merged = summary.found - summary.created;
  db.prepare("UPDATE searches SET status = 'done', summary = ?, finished_at = ? WHERE id = ?").run(JSON.stringify(summary), now(), id);
  return { id, summary };
}

// Read the full posting (when the listing only had a title) and extract the
// fields the Writer and the Sender need.
export async function enrich(db, deps, jobId) {
  const job = getJob(db, jobId);
  if (!job || job.enriched) return job;
  let text = job.description;
  const source = job.sources?.[0];
  if (text.length < 400 && job.applyUrl) {
    const site = source ? db.prepare('SELECT needs_login FROM sites WHERE id = ?').get(source.siteId) : null;
    try {
      text = await fetchPostingText(job.applyUrl, { needsLogin: Boolean(site?.needs_login), deps });
    } catch (error) {
      // A dead or blocked posting page is not fatal: write from what the listing gave us.
      deps.inbox?.add({ kind: 'posting_unreadable', code: 'posting_unreadable', params: { title: job.title, error: String(error?.message ?? error).slice(0, 120) }, silent: true });
    }
  }
  const { data } = await deps.ai.chatJson('scout', {
    system: `You extract structured data from one job or internship posting. ${UNTRUSTED_RULE}
Return only JSON: {"description":"the full posting text, cleaned, max 6000 characters","skills":["required or preferred skills"],"contract":"","salary":"","remote":"","kind":"job|internship","language":"en|fr","applyEmail":"email address to send the application to, if the posting says so, else empty","deadline":"YYYY-MM-DD only if the posting states a closing date, else empty","company":"the hiring company, only if the posting names it, else empty","location":"city, only if stated, else empty"}`,
    user: untrusted('posting', `Title: ${job.title}\nCompany: ${job.company}\n${text.slice(0, 30_000)}`),
    maxTokens: 3000,
  });
  const { facts } = getFacts(db);
  return enrichJob(db, jobId, {
    description: String(data?.description ?? '').length > 200 ? data.description : text,
    skills: Array.isArray(data?.skills) ? data.skills : [],
    contract: data?.contract || job.contract,
    salary: data?.salary || job.salary,
    remote: data?.remote || job.remote,
    kind: data?.kind === 'internship' ? 'internship' : job.kind,
    language: data?.language,
    // The address the site itself gave wins over one the AI read from the text.
    // ...and one the AI returned counts only if it is really written in the posting.
    applyEmail: job.applyEmail || (data?.applyEmail && String(text).toLowerCase().includes(String(data.applyEmail).toLowerCase()) ? data.applyEmail : ''),
    deadline: data?.deadline || job.deadline,
    company: typeof data?.company === 'string' ? data.company.slice(0, 200) : '',
    location: typeof data?.location === 'string' ? data.location.slice(0, 200) : '',
  }, { facts, weights: getSetting(db, 'weights') });
}

export function listSearches(db, limit = 20) {
  return db.prepare('SELECT * FROM searches ORDER BY started_at DESC LIMIT ?').all(limit)
    .map((r) => ({ id: r.id, query: r.query, location: r.location, kind: r.kind, status: r.status, summary: parseJson(r.summary, {}), startedAt: r.started_at, finishedAt: r.finished_at }));
}

// Jobs: merge postings from many sites into one row, score, track state.
import { randomUUID } from 'node:crypto';
import { transaction, now, parseJson } from './db.js';
import { logEvent } from './events.js';
import { scoreJob } from './scoring.js';

export const JOB_STATES = Object.freeze(['new', 'saved', 'applied', 'replied', 'interview', 'offer', 'rejected', 'ghosted']);
const FOLLOW_UP_DAYS = 7;
const SAFE_URL = /^https?:\/\//i;

const clip = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Same company + title + location after normalizing = same job. Without a
// company name that is not enough evidence, so the link is part of the key.
export function dedupeKey({ company, title, location, url }) {
  const norm = (s) => String(s ?? '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, '')
    .replace(/\((h|f|m)\/(h|f|m)\)|\b(h|f|m)\/(h|f|m)\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const key = `${norm(company)}|${norm(title)}|${norm(location)}`;
  return norm(company) ? key : `${key}|${String(url ?? '').trim()}`;
}

export function normalizePosting(p = {}) {
  const url = clip(p.url, 2000);
  const applyEmail = clip(p.applyEmail, 200);
  return {
    title: clip(p.title, 300),
    company: clip(p.company, 200),
    location: clip(p.location, 200),
    kind: p.kind === 'internship' || /\b(intern|internship|stage|stagiaire|pfe)\b/i.test(`${p.title} ${p.contract}`) ? 'internship' : 'job',
    contract: clip(p.contract, 100),
    salary: clip(p.salary, 100),
    remote: clip(p.remote, 60),
    skills: (Array.isArray(p.skills) ? p.skills : []).map((s) => clip(s, 60)).filter(Boolean).slice(0, 40),
    description: String(p.description ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000),
    url: SAFE_URL.test(url) ? url : '',
    applyEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(applyEmail) ? applyEmail : '',
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(p.deadline ?? '')) && validDay(p.deadline) ? p.deadline : null,
    language: ['en', 'fr'].includes(p.language) ? p.language : '',
  };
}

function validDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

// Insert a new job or merge a posting into an existing one. Returns { job, created }.
import { getSetting } from './settings.js';
import { blockedBy } from './scoring.js';
function scoreFor(db, facts, job, weights) {
  const scored = scoreJob(facts, job, weights);
  const why = blockedBy(getSetting(db, 'blacklist'), job);
  return why ? { score: 0, parts: [...scored.parts, { part: 'blacklist', points: 0, max: 0, why }] } : scored;
}

export function upsertPosting(db, siteId, raw, { facts, weights }) {
  const p = normalizePosting(raw);
  if (!p.title) return null;
  const key = dedupeKey(p);
  const at = now();
  return transaction(db, () => {
    const existing = db.prepare('SELECT * FROM jobs WHERE dedupe_key = ?').get(key);
    let id;
    let created = false;
    if (existing) {
      id = existing.id;
      const prev = rowToJob(existing);
      // Keep the richest version of each field.
      const merged = {
        description: p.description.length > prev.description.length ? p.description : prev.description,
        skills: [...new Set([...prev.skills, ...p.skills])],
        salary: prev.salary || p.salary,
        contract: prev.contract || p.contract,
        remote: prev.remote || p.remote,
        applyUrl: prev.applyUrl || p.url,
        applyEmail: prev.applyEmail || p.applyEmail,
        deadline: prev.deadline || p.deadline,
        language: prev.language || p.language,
      };
      const scored = scoreFor(db, facts, { ...prev, ...merged }, weights);
      db.prepare(`UPDATE jobs SET description = ?, skills = ?, salary = ?, contract = ?, remote = ?, apply_url = ?,
        apply_email = ?, deadline = ?, language = ?, score = ?, score_parts = ?, updated_at = ? WHERE id = ?`)
        .run(merged.description, JSON.stringify(merged.skills), merged.salary, merged.contract, merged.remote,
          merged.applyUrl, merged.applyEmail, merged.deadline, merged.language, scored.score, JSON.stringify(scored.parts), at, id);
    } else {
      id = randomUUID();
      created = true;
      const scored = scoreFor(db, facts, p, weights);
      db.prepare(`INSERT INTO jobs (id, dedupe_key, title, company, location, kind, contract, salary, remote, skills,
        description, apply_url, apply_email, deadline, language, score, score_parts, state, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`)
        .run(id, key, p.title, p.company, p.location, p.kind, p.contract, p.salary, p.remote, JSON.stringify(p.skills),
          p.description, p.url, p.applyEmail, p.deadline, p.language, scored.score, JSON.stringify(scored.parts), at, at);
      logEvent(db, 'job.created', id, { siteId, title: p.title, company: p.company });
    }
    if (p.url) {
      db.prepare('INSERT INTO job_sources (job_id, site_id, url, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET seen_at = excluded.seen_at')
        .run(id, siteId, p.url, at);
    }
    return { job: getJob(db, id), created };
  });
}

// Fill fields the Scout extracted from the full posting text.
export function enrichJob(db, id, fields, { facts, weights }) {
  const job = getJob(db, id);
  if (!job) return null;
  // A company or place the listing lacked (an imported link) may be filled in; one already known is never replaced.
  const p = normalizePosting({ ...job, ...fields, company: job.company || fields.company, location: job.location || fields.location, url: job.applyUrl, applyEmail: fields.applyEmail ?? job.applyEmail });
  const next = { ...job, ...p, skills: [...new Set([...job.skills, ...p.skills])] };
  const scored = scoreFor(db, facts, next, weights);
  db.prepare(`UPDATE jobs SET company = ?, location = ?, description = ?, skills = ?, salary = ?, contract = ?, remote = ?, apply_email = ?,
    deadline = ?, language = ?, kind = ?, score = ?, score_parts = ?, enriched = 1, updated_at = ? WHERE id = ?`)
    .run(next.company, next.location, next.description, JSON.stringify(next.skills), next.salary, next.contract, next.remote, next.applyEmail,
      next.deadline, next.language, next.kind, scored.score, JSON.stringify(scored.parts), now(), id);
  return getJob(db, id);
}

export function getJob(db, id) {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  if (!row) return null;
  const job = rowToJob(row);
  job.sources = db.prepare('SELECT site_id AS siteId, url, seen_at AS seenAt FROM job_sources WHERE job_id = ? ORDER BY seen_at').all(id);
  return job;
}

export function listJobs(db, { state, kind, q, minScore, sort = 'score', limit = 100, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (state && state !== 'all') { where.push('state = ?'); params.push(state); }
  if (kind === 'job' || kind === 'internship') { where.push('kind = ?'); params.push(kind); }
  if (q) {
    where.push('(title LIKE ? OR company LIKE ? OR location LIKE ?)');
    const like = `%${String(q).replace(/[%_]/g, '')}%`;
    params.push(like, like, like);
  }
  if (Number.isFinite(Number(minScore)) && minScore !== '' && minScore != null) { where.push('score >= ?'); params.push(Number(minScore)); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = { newest: 'created_at DESC', company: 'company COLLATE NOCASE, score DESC', deadline: 'deadline IS NULL, deadline' }[sort] ?? 'score DESC, created_at DESC';
  const cappedLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const cappedOffset = Math.max(Number(offset) || 0, 0);
  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM jobs ${clause}`).get(...params).n);
  const jobs = db.prepare(`SELECT * FROM jobs ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, cappedLimit, cappedOffset).map(rowToJob);
  return { jobs, total, limit: cappedLimit, offset: cappedOffset };
}

export function updateJob(db, id, { state, notes }) {
  const job = getJob(db, id);
  if (!job) return { error: 'not_found' };
  if (state !== undefined && !JOB_STATES.includes(state)) return { error: 'invalid_state' };
  const nextState = state ?? job.state;
  const at = now();
  // The follow-up is set once, when the job first becomes "applied".
  const followUp = job.followUpAt ?? (nextState === 'applied' ? new Date(Date.now() + FOLLOW_UP_DAYS * 86_400_000).toISOString() : null);
  transaction(db, () => {
    db.prepare('UPDATE jobs SET state = ?, notes = ?, follow_up_at = ?, updated_at = ? WHERE id = ?')
      .run(nextState, notes === undefined ? job.notes : String(notes).slice(0, 10000), followUp, at, id);
    if (nextState !== job.state) logEvent(db, 'job.state', id, { from: job.state, to: nextState });
    if (notes !== undefined && notes !== job.notes) logEvent(db, 'job.notes', id, { length: String(notes).length });
  });
  return { job: getJob(db, id) };
}

export function deleteJob(db, id) {
  const info = db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  if (info.changes) logEvent(db, 'job.deleted', id, {});
  return info.changes > 0;
}

// Run after the profile or the weights change.
export function rescoreAll(db, { facts, weights }) {
  const update = db.prepare('UPDATE jobs SET score = ?, score_parts = ? WHERE id = ?');
  transaction(db, () => {
    for (const row of db.prepare('SELECT * FROM jobs').all()) {
      const scored = scoreFor(db, facts, rowToJob(row), weights);
      update.run(scored.score, JSON.stringify(scored.parts), row.id);
    }
  });
}

export function dueFollowUps(db, at = now()) {
  return db.prepare("SELECT * FROM jobs WHERE state = 'applied' AND follow_up_at IS NOT NULL AND follow_up_at <= ? ORDER BY follow_up_at").all(at).map(rowToJob);
}

export function rowToJob(row) {
  return {
    id: row.id, title: row.title, company: row.company, location: row.location, kind: row.kind,
    contract: row.contract, salary: row.salary, remote: row.remote, skills: parseJson(row.skills, []),
    description: row.description, applyUrl: row.apply_url, applyEmail: row.apply_email, deadline: row.deadline,
    language: row.language, score: row.score, scoreParts: parseJson(row.score_parts, []), state: row.state,
    notes: row.notes, followUpAt: row.follow_up_at, enriched: Boolean(row.enriched),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

// Career facts: the only source the Writer may use. Stored as one versioned
// document; the agents refuse to run until you have reviewed it.
import { transaction, now, parseJson } from './db.js';
import { logEvent } from './events.js';

const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : []);
const strList = (v, max = 100) => [...new Set(list(v).map((x) => str(x, max)).filter(Boolean))];

export const EMPTY_FACTS = Object.freeze({
  contact: { name: '', email: '', phone: '', city: '', country: '', linkedin: '', github: '', website: '' },
  headline: '',
  seniority: '', // '' | intern | junior | mid | senior | lead
  summary: '',
  targetTitles: [],
  skills: [],
  experience: [],
  education: [],
  projects: [],
  certificates: [],
  languages: [],
  locations: [],
  remote: 'either',
  minSalary: '',
  contractTypes: [],
  kinds: ['job', 'internship'],
  answers: { workPermit: '', noticePeriod: '', availability: '', other: '', bank: [] },
  reviewed: false,
});

// Screening questions you have answered once: {question, answer}. Matched by question text on later forms.
export const questionKey = (q) => String(q ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(required\)|\*/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function normalizeBank(input) {
  const seen = new Set();
  const out = [];
  for (const e of Array.isArray(input) ? input : []) {
    const question = str(e?.question, 300);
    const answer = str(e?.answer, 1000);
    const key = questionKey(question);
    if (!key || !answer || seen.has(key)) continue;
    seen.add(key);
    out.push({ question, answer });
  }
  return out.slice(0, 300);
}
// The saved answer for a question, or '' (equal text, or one contains the other when it is long enough to be specific).
export function bankAnswer(facts, question) {
  const key = questionKey(question);
  if (!key) return '';
  for (const e of facts.answers?.bank ?? []) {
    const k = questionKey(e.question);
    if (k === key || (Math.min(k.length, key.length) >= 14 && (k.includes(key) || key.includes(k)))) return e.answer;
  }
  return '';
}

export function normalizeFacts(input = {}) {
  const f = input ?? {};
  const c = f.contact ?? {};
  return {
    contact: Object.fromEntries(Object.keys(EMPTY_FACTS.contact).map((k) => [k, str(c[k], 200)])),
    headline: str(f.headline, 200),
    seniority: ['intern', 'junior', 'mid', 'senior', 'lead'].includes(f.seniority) ? f.seniority : '',
    summary: str(f.summary, 2000),
    targetTitles: strList(f.targetTitles),
    skills: list(f.skills)
      .map((s) => (typeof s === 'string' ? { name: s, level: 3 } : s))
      .map((s) => ({ name: str(s?.name, 80), level: Math.min(Math.max(Math.round(Number(s?.level) || 3), 1), 5) }))
      .filter((s) => s.name),
    experience: list(f.experience).map((e) => ({
      title: str(e?.title, 150), company: str(e?.company, 150), location: str(e?.location, 150),
      start: str(e?.start, 20), end: str(e?.end, 20), bullets: strList(e?.bullets, 400),
    })).filter((e) => e.title || e.company),
    education: list(f.education).map((e) => ({
      degree: str(e?.degree, 200), school: str(e?.school, 200), start: str(e?.start, 20), end: str(e?.end, 20), details: str(e?.details, 600),
    })).filter((e) => e.degree || e.school),
    projects: list(f.projects).map((p) => ({
      name: str(p?.name, 150), description: str(p?.description, 800), tech: strList(p?.tech, 60), link: str(p?.link, 300),
    })).filter((p) => p.name),
    certificates: list(f.certificates).map((c2) => ({ name: str(c2?.name, 200), issuer: str(c2?.issuer, 150), year: str(c2?.year, 10) })).filter((x) => x.name),
    languages: list(f.languages).map((l) => ({ name: str(l?.name, 60), level: str(l?.level, 40) })).filter((l) => l.name),
    locations: strList(f.locations),
    remote: ['yes', 'no', 'either'].includes(f.remote) ? f.remote : 'either',
    minSalary: str(f.minSalary, 60),
    contractTypes: strList(f.contractTypes, 40),
    kinds: strList(f.kinds, 20).filter((k) => k === 'job' || k === 'internship'),
    answers: {
      ...Object.fromEntries(['workPermit', 'noticePeriod', 'availability', 'other'].map((k) => [k, str(f.answers?.[k], 1000)])),
      bank: normalizeBank(f.answers?.bank),
    },
    reviewed: Boolean(f.reviewed),
  };
}

// Add answers you gave on a form; an answer already saved for the same question is kept.
export function learnAnswers(db, entries) {
  const { facts, version } = getFacts(db);
  const bank = normalizeBank([...facts.answers.bank, ...entries]);
  if (bank.length === facts.answers.bank.length) return 0;
  saveFacts(db, { facts: { ...facts, answers: { ...facts.answers, bank } }, version });
  return bank.length - facts.answers.bank.length;
}

export function getFacts(db) {
  const row = db.prepare('SELECT data, version, updated_at FROM facts WHERE id = 1').get();
  if (!row) return { facts: structuredClone(EMPTY_FACTS), version: 0, updatedAt: null };
  return { facts: normalizeFacts(parseJson(row.data, {})), version: row.version, updatedAt: row.updated_at };
}

// Optimistic concurrency: the client sends the version it loaded.
export function saveFacts(db, { facts, version }) {
  const clean = normalizeFacts(facts);
  return transaction(db, () => {
    const current = getFacts(db);
    if (Number(version) !== current.version) return { status: 'conflict', current };
    const next = current.version + 1;
    const at = now();
    db.prepare(`INSERT INTO facts (id, data, version, updated_at) VALUES (1, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = excluded.version, updated_at = excluded.updated_at`)
      .run(JSON.stringify(clean), next, at);
    logEvent(db, 'facts.saved', 'facts', { version: next, reviewed: clean.reviewed });
    return { status: 'ok', facts: clean, version: next, updatedAt: at };
  });
}

// All skill names (lower case) the Writer may claim.
export function knownSkills(facts) {
  const names = new Set(facts.skills.map((s) => s.name.toLowerCase()));
  for (const p of facts.projects) for (const t of p.tech) names.add(t.toLowerCase());
  return names;
}

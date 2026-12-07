// Code-level checks the Reviewer's verdict cannot override. The model may
// rephrase, choose and order your facts; it may not add employers, titles,
// dates, schools, degrees, skills, project tech, certificates, languages,
// links, email addresses or numbers that are not in your facts.
import { foreignLinks } from '../guard.js';
import { knownSkills } from '../facts.js';
import { canonicalSkill } from '../scoring.js';

// Letters of any script survive (Arabic, Cyrillic, CJK); only Latin accents and Arabic vowel marks are folded away.
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, '').replace(/[^\p{L}\p{N}+#.]+/gu, ' ').trim();
const PRESENT = new Set(['', 'present', 'current', 'now', 'today', 'ongoing', 'aujourd hui', 'actuel', 'actuellement', 'en cours', 'a ce jour', 'heute']);
const endOf = (v) => (PRESENT.has(norm(v)) ? '' : norm(v));

const escapeRe = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DEGREE_WORDS = /\b(?:ph\.?d|doctorate|doctorat|master(?:'?s)?|m\.?sc|mba|bachelor(?:'?s)?|b\.?sc|licence|dipl[oô]me|ing[ée]nieur)\b/giu;
// "at Google", "from MIT", "chez Capgemini": a capitalised name right after a linking word.
const ENTITY_AFTER = /\b(?:[Aa]t|[Ff]rom|[Cc]hez|[Dd]e|[Dd]u|[Ww]ith|[Aa]vec|[Ff]or|[Pp]our)[ \t]+((?:\p{Lu}[\p{L}\p{N}_&.'-]*)(?:[ \t]+\p{Lu}[\p{L}\p{N}_&.'-]*){0,3})/gu;
const ENTITY_STOP = new Set(['the', 'your', 'my', 'our', 'this', 'that', 'these', 'those', 'a', 'an', 'all', 'every', 'each', 'both', 'me', 'you', 'we', 'us',
  'it', 'his', 'her', 'their', 'i', 'la', 'le', 'les', 'un', 'une', 'votre', 'notre', 'mon', 'ma', 'mes', 'vos', 'nos', 'ce', 'cette', 'ces', 'vous', 'nous',
  'je', 'moi', 'team', 'équipe', 'equipe', 'company', 'entreprise', 'dear', 'best', 'kind', 'regards', 'sincerely', 'cordialement', 'monsieur', 'madame']);

export function truthProblems(facts, draft, job = null) {
  const problems = [];
  const add = (issue, fix) => problems.push({ area: 'truth', issue, fix });
  const resume = draft?.resume ?? {};
  for (const link of foreignLinks(facts, JSON.stringify([resume, draft?.letter ?? {}]).replace(/\\[nrt]/g, ' '))) add(`"${link}" is not one of your links or addresses.`, 'Remove it.');

  // Experience: the same company can hold several roles, so match company + title.
  for (const e of resume.experience ?? []) {
    const atCompany = facts.experience.filter((f) => norm(f.company) === norm(e.company));
    if (!atCompany.length) { add(`Experience at "${e.company}" is not in your facts.`, 'Remove it or use only employers from the facts.'); continue; }
    const match = atCompany.find((f) => norm(f.title) === norm(e.title));
    if (!match) {
      add(`Title "${e.title}" at ${e.company} is not in the facts (${atCompany.map((f) => `"${f.title}"`).join(', ')}).`, 'Use one of the exact titles from the facts.');
      continue;
    }
    if (norm(match.start) !== norm(e.start) || endOf(match.end) !== endOf(e.end)) add(`Dates for ${e.title} at ${e.company} differ from the facts.`, `Use ${match.start} – ${match.end || 'present'}.`);
  }
  for (const e of resume.education ?? []) {
    const atSchool = facts.education.filter((f) => norm(f.school) === norm(e.school));
    if (!atSchool.length) { add(`School "${e.school}" is not in your facts.`, 'Use only schools from the facts.'); continue; }
    const match = atSchool.find((f) => norm(f.degree) === norm(e.degree));
    if (!match) add(`Degree "${e.degree}" at ${e.school} is not in the facts.`, `Use the exact degree: ${atSchool.map((f) => `"${f.degree}"`).join(' or ')}.`);
    else if ((e.start && norm(e.start) !== norm(match.start)) || (e.end && endOf(e.end) !== endOf(match.end))) add(`Dates for ${e.degree} differ from the facts.`, `Use ${match.start} – ${match.end}.`);
  }
  for (const c of resume.certificates ?? []) {
    if (!facts.certificates.some((f) => norm(f.name) === norm(c.name))) add(`Certificate "${c.name}" is not in your facts.`, 'Remove it.');
  }
  const skills = knownSkills(facts);
  const canonical = new Set([...skills].map(canonicalSkill));
  const knownSkill = (s) => skills.has(String(s).toLowerCase()) || canonical.has(canonicalSkill(s));
  for (const p of resume.projects ?? []) {
    if (!facts.projects.some((f) => norm(f.name) === norm(p.name))) { add(`Project "${p.name}" is not in your facts.`, 'Use only projects from the facts.'); continue; }
    for (const tech of p.tech ?? []) if (!knownSkill(tech)) add(`"${tech}" in project ${p.name} is not in your facts.`, 'List only tech from the facts.');
  }
  for (const s of resume.skills ?? []) {
    if (!knownSkill(s)) add(`Skill "${s}" is not in your facts.`, 'Remove it, or add it to your facts if you really have it.');
  }
  for (const l of resume.languages ?? []) {
    const match = facts.languages.find((f) => norm(f.name) === norm(l.name));
    if (!match) add(`Language "${l.name}" is not in your facts.`, 'Remove it.');
    else if (l.level && match.level && norm(l.level) !== norm(match.level)) add(`${l.name} level "${l.level}" differs from the facts ("${match.level}").`, `Use "${match.level}".`);
  }

  const claimText = [resume.summary, resume.headline, ...(resume.experience ?? []).flatMap((e) => e.bullets ?? []),
    ...(resume.projects ?? []).map((p) => p.description), draft?.letter?.subject, draft?.letter?.body].join(' ');

  // Links and addresses: a posting could try to slip its own into your letter.
  const factText = JSON.stringify({ ...facts, skills: facts.skills.map((s) => s.name) }).toLowerCase();
  for (const link of new Set(claimText.match(/\b(?:https?:\/\/|www\.)[^\s)>"']+/gi) ?? [])) {
    const bare = link.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[.,;]+$/, '');
    if (!factText.includes(bare)) add(`The link "${link}" is not in your facts.`, 'Remove it.');
  }
  for (const email of new Set(claimText.match(/[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,}/gi) ?? [])) {
    if (!factText.includes(email.toLowerCase())) add(`The address "${email}" is not in your facts.`, 'Remove it.');
  }

  // Free text: degrees and named employers/schools/places in prose must trace to your facts or the posting.
  const allowed = norm(`${JSON.stringify({ ...facts, skills: facts.skills.map((s) => s.name) })} ${job?.company ?? ''} ${job?.title ?? ''} ${job?.location ?? ''} ${job?.description ?? ''}`);
  const known = (token) => new RegExp(`(^| )${escapeRe(norm(token))}( |$)`, 'u').test(allowed);
  const degreeFacts = norm(facts.education.map((e) => `${e.degree} ${e.field ?? ''}`).join(' ')).replace(/[^\p{L}\p{N}]/gu, '');
  for (const m of new Set(claimText.match(DEGREE_WORDS) ?? [])) {
    const key = norm(m).replace(/[^\p{L}\p{N}]/gu, '').replace(/s$/, '');
    if (!degreeFacts.includes(key)) add(`The text claims "${m}", which is not among your education facts.`, 'Remove the degree claim or use only degrees from the facts.');
  }
  for (const phrase of new Set([...claimText.matchAll(ENTITY_AFTER)].map((x) => x[1].trim()))) {
    // A name ends where its sentence ends: "with Docker. Please" names Docker only.
    const raw = phrase.split(/\s+/);
    const cut = raw.findIndex((t) => /[.,;:!?]$/.test(t));
    const tokens = (cut < 0 ? raw : raw.slice(0, cut + 1)).map((t) => t.replace(/[.,;:!?]+$/, '')).filter((t) => t && !ENTITY_STOP.has(t.toLowerCase()));
    if (tokens.length && !tokens.some(known)) add(`"${phrase}" is named in the text but is not in your facts or the posting.`, 'Remove it or use only employers, schools and places from the facts.');
  }

  // Numbers must come from your facts (not skill levels), the posting, or be a
  // count of years you can back with your own dates.
  const factNumbers = new Set(JSON.stringify({ ...facts, skills: facts.skills.map((s) => s.name) }).match(/\d+(?:[.,]\d+)?/g) ?? []);
  const postingNumbers = new Set(`${job?.company ?? ''} ${job?.title ?? ''} ${job?.description ?? ''} ${job?.salary ?? ''}`.match(/\d+(?:[.,]\d+)?/g) ?? []);
  const years = experienceYears(facts);
  for (const n of new Set(claimText.match(/\d+(?:[.,]\d+)?%?/g) ?? [])) {
    const bare = n.replace(/%$/, '');
    if (factNumbers.has(bare) || (!n.endsWith('%') && postingNumbers.has(bare))) continue;
    const asYears = new RegExp(`\\b${bare.replace('.', '\\.')}\\+?\\s*(years?|ans?|année?s?|months?|mois)\\b`, 'i');
    if (asYears.test(claimText) && Number(bare) <= Math.max(1, Math.ceil(years))) continue;
    add(`The number "${n}" does not appear in your facts.`, 'Remove the number or use one from the facts.');
  }
  return problems;
}

// Years covered by your experience and education dates (for "2 years of ...").
export function experienceYears(facts, nowYear = new Date().getFullYear()) {
  const year = (v) => {
    if (PRESENT.has(norm(v))) return nowYear;
    const m = String(v).match(/(19|20)\d{2}/);
    return m ? Number(m[0]) : null;
  };
  let total = 0;
  for (const e of [...facts.experience, ...facts.education]) {
    const start = year(e.start);
    const end = year(e.end || 'present');
    if (start && end && end >= start) total = Math.max(total, end - start + 1);
  }
  return total;
}

export function formatProblems(draft) {
  const problems = [];
  const add = (issue, fix) => problems.push({ area: 'format', issue, fix });
  const resume = draft?.resume ?? {};
  if (String(resume.summary ?? '').length > 700) add('The summary is longer than 700 characters.', 'Shorten it to 2-4 sentences.');
  for (const e of resume.experience ?? []) {
    if ((e.bullets ?? []).length > 6) add(`${e.company} has more than 6 bullets.`, 'Keep the 3-6 most relevant.');
  }
  const words = String(draft?.letter?.body ?? '').split(/\s+/).filter(Boolean).length;
  if (words < 120) add(`The letter has ${words} words.`, 'Write 150-400 words.');
  if (words > 450) add(`The letter has ${words} words.`, 'Cut it to at most 400 words.');
  if (!String(draft?.letter?.subject ?? '').trim()) add('The letter has no subject line.', 'Add a subject naming the role.');
  return problems;
}

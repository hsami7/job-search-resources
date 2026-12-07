// Keyword match score, 0-100. Free and explainable: every part says why it
// gave points. Weights come from settings.weights.

const ALIASES = {
  js: 'javascript', ecmascript: 'javascript', nodejs: 'node.js', node: 'node.js',
  reactjs: 'react', 'react.js': 'react', ts: 'typescript', py: 'python', golang: 'go',
  postgres: 'postgresql', k8s: 'kubernetes', ml: 'machine learning', pentest: 'penetration testing',
  infosec: 'cybersecurity', 'cyber security': 'cybersecurity',
};
const CONTRACTS = {
  'full-time': ['full-time', 'full time', 'fulltime', 'permanent', 'cdi'],
  'part-time': ['part-time', 'part time', 'temps partiel'],
  freelance: ['freelance', 'contractor', 'contract', 'freelancer', 'indépendant'],
  internship: ['internship', 'intern', 'stage', 'stagiaire', 'pfe', 'werkstudent'],
  'fixed-term': ['fixed-term', 'fixed term', 'cdd', 'temporary'],
};
const STOP = new Set(['the', 'and', 'for', 'with', 'de', 'des', 'du', 'et', 'la', 'le', 'les', 'en', 'h/f', 'f/h', 'm/f', 'senior', 'junior', 'sr', 'jr', 'lead', 'intern', 'stagiaire']);

export const canonicalSkill = (s) => {
  const k = String(s).toLowerCase().trim();
  return ALIASES[k] ?? k;
};

const words = (text) => String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}+#.]+/iu)
  .map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w));

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function mentions(haystack, term) {
  const t = String(term).toLowerCase().trim();
  if (!t) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(t)}($|[^\\p{L}\\p{N}])`, 'iu').test(haystack);
}

function contractOf(text) {
  const t = String(text ?? '').toLowerCase();
  return Object.keys(CONTRACTS).filter((key) => CONTRACTS[key].some((alias) => mentions(t, alias)));
}

// A posting from a company or about a topic you never want: score 0 and say why.
export function blockedBy(blacklist, job) {
  const company = String(job.company ?? '').toLowerCase();
  const hit = (blacklist?.companies ?? []).find((c) => c && company && (company === String(c).toLowerCase() || mentions(company, c)));
  if (hit) return `company "${hit}" is on your blacklist`;
  const text = `${job.title} ${job.description}`.toLowerCase();
  const word = (blacklist?.keywords ?? []).find((k) => k && mentions(text, k));
  return word ? `keyword "${word}" is on your blacklist` : '';
}

// Skills a posting lists, split into the ones you have and the ones you do not (never added to your CV by itself).
export function skillGap(facts, job) {
  const mine = new Set((facts.skills ?? []).map((s) => canonicalSkill(s.name)));
  const have = []; const missing = [];
  for (const s of job.skills ?? []) (mine.has(canonicalSkill(s)) ? have : missing).push(s);
  return { have, missing };
}

const LEVELS = ['intern', 'junior', 'mid', 'senior', 'lead'];
// The level a posting asks for, from its title first, then the years it demands. '' when it does not say.
export function levelOf(job) {
  const title = String(job.title ?? '').toLowerCase();
  const rules = [['intern', ['intern', 'internship', 'stage', 'stagiaire', 'pfe', 'alternance', 'apprenti']], ['lead', ['lead', 'principal', 'head of', 'staff', 'manager', 'responsable', 'directeur', 'architect']],
    ['senior', ['senior', 'sr', 'confirmé', 'confirme', 'expérimenté', 'experimente']], ['junior', ['junior', 'jr', 'débutant', 'debutant', 'entry level', 'entry-level', 'graduate']]];
  for (const [level, terms] of rules) if (terms.some((t) => mentions(title, t))) return level;
  const years = Math.max(0, ...[...`${job.title} ${job.description}`.matchAll(/(\d{1,2})\s*\+?\s*(?:ans|years?|yrs?)\b/gi)].map((m) => Number(m[1])).filter((n) => n < 30));
  if (!years) return '';
  return years >= 8 ? 'lead' : years >= 5 ? 'senior' : years >= 2 ? 'mid' : 'junior';
}

export function scoreJob(facts, job, weights) {
  const w = { skills: 45, title: 25, location: 15, contract: 10, salary: 5, seniority: 10, ...weights };
  const text = `${job.title} ${job.description} ${(job.skills ?? []).join(' ')}`.toLowerCase();
  const parts = [];

  // Skills: weighted by your level, so a level-5 skill counts more.
  const skills = facts.skills ?? [];
  if (skills.length) {
    let got = 0;
    let total = 0;
    const hits = [];
    for (const s of skills) {
      total += s.level;
      const names = new Set([s.name.toLowerCase(), canonicalSkill(s.name)]);
      for (const [alias, canon] of Object.entries(ALIASES)) if (canon === canonicalSkill(s.name)) names.add(alias);
      if ([...names].some((n) => mentions(text, n))) { got += s.level; hits.push(s.name); }
    }
    // Hitting a third of your weighted skills already earns full marks; a
    // posting never lists everything you know.
    const ratio = Math.min(1, total ? got / (total / 3) : 0);
    parts.push({ part: 'skills', points: Math.round(ratio * w.skills), max: w.skills, why: hits.length ? `matches ${hits.slice(0, 8).join(', ')}` : 'no skill matches' });
  } else parts.push({ part: 'skills', points: Math.round(w.skills / 2), max: w.skills, why: 'no skills in profile' });

  // Title: best overlap with any target title.
  const titleWords = new Set(words(job.title));
  let best = 0;
  let bestTitle = '';
  for (const target of facts.targetTitles ?? []) {
    const tw = words(target);
    if (!tw.length) continue;
    const overlap = tw.filter((x) => titleWords.has(x)).length / tw.length;
    if (overlap > best) { best = overlap; bestTitle = target; }
  }
  parts.push({ part: 'title', points: facts.targetTitles?.length ? Math.round(best * w.title) : Math.round(w.title / 2), max: w.title, why: bestTitle ? `close to "${bestTitle}"` : 'no title match' });

  // Location and remote.
  const loc = `${job.location} ${job.remote}`.toLowerCase();
  const isRemote = /remote|télétravail|teletravail|anywhere|worldwide/.test(loc);
  let locPoints = 0;
  let locWhy = 'location does not match';
  if (isRemote && facts.remote !== 'no') { locPoints = w.location; locWhy = 'remote'; }
  else if ((facts.locations ?? []).some((l) => mentions(loc, l))) { locPoints = w.location; locWhy = 'in one of your locations'; }
  else if (!(facts.locations ?? []).length) { locPoints = Math.round(w.location / 2); locWhy = 'no locations in profile'; }
  else if (!job.location) { locPoints = Math.round(w.location / 2); locWhy = 'posting has no location'; }
  parts.push({ part: 'location', points: locPoints, max: w.location, why: locWhy });

  // Contract type (job vs internship included).
  const wanted = new Set((facts.contractTypes ?? []).map((c) => contractOf(c)[0] ?? c.toLowerCase()));
  if ((facts.kinds ?? []).includes('internship')) wanted.add('internship');
  const offered = contractOf(`${job.contract} ${job.title} ${job.kind === 'internship' ? 'internship' : ''}`);
  let cPoints = Math.round(w.contract / 2);
  let cWhy = 'contract unknown';
  if (offered.length && wanted.size) {
    const match = offered.some((o) => wanted.has(o));
    cPoints = match ? w.contract : 0;
    cWhy = match ? `contract ${offered.join('/')}` : `contract ${offered.join('/')} not wanted`;
  }
  parts.push({ part: 'contract', points: cPoints, max: w.contract, why: cWhy });

  // Salary: only scored when both sides give a number.
  const want = Number(String(facts.minSalary ?? '').replace(/[^\d]/g, ''));
  const offeredSalary = Math.max(0, ...String(job.salary ?? '').replace(/(\d)[ ,.](\d{3})/g, '$1$2').match(/\d{3,}/g)?.map(Number) ?? [0]);
  let sPoints = Math.round(w.salary / 2);
  let sWhy = 'salary unknown';
  if (want && offeredSalary) { sPoints = offeredSalary >= want ? w.salary : 0; sWhy = offeredSalary >= want ? 'meets your minimum' : 'below your minimum'; }
  parts.push({ part: 'salary', points: sPoints, max: w.salary, why: sWhy });

  // Seniority: same level full, one step apart half, further apart nothing; unknown on either side is neutral.
  const mine = LEVELS.indexOf(facts.seniority);
  const asked = levelOf(job);
  const theirs = LEVELS.indexOf(asked);
  let rPoints = Math.round(w.seniority / 2);
  let rWhy = !asked ? 'posting does not say the level' : 'no level in profile';
  if (mine >= 0 && theirs >= 0) {
    const gap = Math.abs(mine - theirs);
    rPoints = gap === 0 ? w.seniority : gap === 1 ? Math.round(w.seniority / 2) : 0;
    rWhy = gap === 0 ? `level ${asked}` : `asks ${asked}, you are ${facts.seniority}`;
  }
  parts.push({ part: 'seniority', points: rPoints, max: w.seniority, why: rWhy });

  const max = parts.reduce((sum, p) => sum + p.max, 0) || 1;
  const score = Math.round((parts.reduce((sum, p) => sum + p.points, 0) / max) * 100);
  return { score, parts };
}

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

export function scoreJob(facts, job, weights) {
  const w = { skills: 45, title: 25, location: 15, contract: 10, salary: 5, ...weights };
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

  const max = parts.reduce((sum, p) => sum + p.max, 0) || 1;
  const score = Math.round((parts.reduce((sum, p) => sum + p.points, 0) / max) * 100);
  return { score, parts };
}

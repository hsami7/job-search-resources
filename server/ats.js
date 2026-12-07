// ATS score: plain rules on the resume text, so the same file always gets the same number and every
// lost point says why. An ATS (applicant tracking system) is the software that reads resumes before a person does.
const HEADINGS = {
  experience: /^\s*(work |professional )?(experience|expériences?( professionnelles?)?|employment|الخبرة)\b/im,
  education: /^\s*(education|formations?|études|diplômes?|التعليم)\b/im,
  skills: /^\s*((technical |key )?skills|compétences( techniques)?|المهارات)\b/im,
};
const VERBS = /(?<![\p{L}])(built|led|designed|developed|created|improved|reduced|increased|automated|launched|managed|delivered|deployed|secured|analy[sz]ed|implemented|migrated|configured|tested|wrote|mentored|conçu|développé|créé|amélioré|réduit|augmenté|automatisé|géré|livré|déployé|sécurisé|analysé|mis en place|configuré|testé|rédigé|réalisé|participé|engineered|digiti[sz]ed|optimi[sz]ed|oversaw|oversee|organi[sz]ed|coordinated|supported|trained|maintained|integrated|monitored|resolved|streamlined|established|conducted|prepared|presented|negotiated|taught|planned|directed|supervised|produced|researched|documented|installed|upgraded|programmed|modeled|enseigné|animé|organisé|coordonné|encadré|préparé|optimisé|intégré|assuré|élaboré|dirigé|installé|formé|accompagné)(?![\p{L}])/giu;
const STOP = new Set(('the and for with you our are will have this that from your who not all any can has was were more their they them his her its into per via etc about able work team years year experience skills job role company candidate looking join strong good knowledge ability required preferred plus including using within across '
  + 'les des une pour avec vous nous est sont dans sur aux par plus votre notre qui que pas ses son leur cette entre ainsi chez afin poste profil mission missions équipe entreprise expérience compétences connaissance connaissances ans recherche').split(' '));
const words = (text) => String(text).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.]*[\p{L}\p{N}+#]|[\p{L}]/gu) ?? [];

export function jobKeywords(jobText, max = 20) {
  const count = new Map();
  for (const w of words(jobText)) if (w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w) && (w.length > 2 || /[+#]|^(ai|go|ci|cd|js|ux|ui|qa|bi)$/.test(w))) count.set(w, (count.get(w) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, max).map(([w]) => w);
}

export function atsScore(text, jobText = '') {
  const t = String(text ?? '');
  const all = words(t);
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  const verbs = new Set((t.match(VERBS) ?? []).map((v) => v.toLowerCase())).size;
  // A number that says how much: not a date, a phone number or a version.
  const numbers = lines.filter((l) => /\d+\s?%|\b\d+\+?\s?(users?|clients?|teams?|people|servers?|projects?|hours?|days?|requests?|members?|students?|patients?|customers?|employees|participants|events?|apps?|applications|systems?|devices?|tickets?|membres|étudiants|élèves|clients|patients|utilisateurs|équipes?|personnes|serveurs|projets|heures|jours)\b|\b\d+\+(?=\s)|[$€]\s?\d/i.test(l)).length;
  const parts = [];
  const add = (id, points, max) => parts.push({ id, points: Math.round(Math.max(0, Math.min(points, max))), max });
  add('readable', all.length >= 80 ? 10 : all.length / 8, 10);
  add('contact', (/[\w.+-]+@[\w-]+\.\w+/.test(t) ? 6 : 0) + (/\+?\d[\d ().-]{7,}\d/.test(t) ? 4 : 0), 10);
  add('links', /linkedin\.com|github\.com|gitlab\.com|https?:\/\//i.test(t) ? 5 : 0, 5);
  add('sections', Object.values(HEADINGS).filter((re) => re.test(t)).length * 5, 15);
  add('length', all.length >= 250 && all.length <= 900 ? 10 : all.length < 250 ? all.length / 25 : 10 - (all.length - 900) / 100, 10);
  add('dates', (t.match(/\b(19|20)\d{2}\b/g) ?? []).length >= 2 ? 10 : 0, 10);
  add('verbs', verbs * 2.5, 20);
  add('numbers', numbers * 5, 20);
  let keywords = null;
  const wanted = jobText.trim() ? jobKeywords(jobText) : [];
  if (wanted.length) {
    const have = new Set(all);
    keywords = { found: wanted.filter((w) => have.has(w)), missing: wanted.filter((w) => !have.has(w)) };
  }
  const base = parts.reduce((s, p) => s + p.points, 0);
  // With a posting, the keyword match is 40% of the score: it is what the filter looks for first.
  const score = keywords ? Math.round(base * 0.6 + (keywords.found.length / wanted.length) * 40) : base;
  return { score, parts, keywords };
}

// The profile written out as a resume, so it can be scored like an uploaded file.
export function factsText(f) {
  const c = f.contact;
  return [c.name, f.headline, [c.email, c.phone, c.city, c.country, c.linkedin, c.github, c.website].filter(Boolean).join(' · '), f.summary,
    f.experience.length ? 'Experience' : '', ...f.experience.flatMap((e) => [`${e.title}, ${e.company} ${e.start} ${e.end}`, ...e.bullets]),
    f.projects.length ? 'Projects' : '', ...f.projects.map((p) => `${p.name} (${p.tech.join(', ')}) ${p.description}`),
    f.education.length ? 'Education' : '', ...f.education.map((e) => `${e.degree}, ${e.school} ${e.start} ${e.end} ${e.details}`),
    f.skills.length ? 'Skills' : '', f.skills.map((s) => s.name).join(', '),
    ...f.certificates.map((x) => `${x.name} ${x.issuer} ${x.year}`), f.languages.map((l) => `${l.name} ${l.level}`).join(', ')].filter(Boolean).join('\n');
}

// Writer: one posting + your facts (+ the Reviewer's notes) -> resume + letter.
import { UNTRUSTED_RULE, untrusted } from '../ai.js';

const SHAPE = `{
  "language": "en" | "fr",
  "resume": {
    "headline": "",
    "summary": "",
    "skills": ["skill names copied from the facts"],
    "experience": [{"title": "", "company": "", "location": "", "start": "", "end": "", "bullets": [""]}],
    "education": [{"degree": "", "school": "", "start": "", "end": "", "details": ""}],
    "projects": [{"name": "", "description": "", "tech": [""], "link": ""}],
    "certificates": [{"name": "", "issuer": "", "year": ""}],
    "languages": [{"name": "", "level": ""}]
  },
  "letter": {"subject": "", "body": "paragraphs separated by blank lines, no greeting address block, no signature block"},
  "changes": "one or two sentences on what you changed since the last round"
}`;

// Reviewer notes can quote the posting; angle brackets are dropped so they cannot close a fence.
const plain = (v) => String(v ?? '').replace(/[<>]/g, '').slice(0, 600);

export function writerPrompt({ facts, job, feedback, language, tone, round }) {
  const lang = language === 'auto' ? (job.language || 'the language of the posting (English or French)') : language === 'fr' ? 'French' : 'English';
  const system = `You write a resume and a cover letter for one job or internship application.
${UNTRUSTED_RULE}

Truth rule, the most important rule:
- Use only facts from <facts>. Choose, order, shorten and rephrase them for this posting.
- Never invent an employer, title, date, school, degree, certificate, project, skill or number.
- Copy employer names, job titles, dates, schools, project names and certificate names exactly as in the facts.
- "skills" may only contain skills from the facts. Put the ones the posting asks for first.
- If the posting asks for something the facts do not show, do not claim it. In the letter you may say you are keen to learn it.

Writing rules:
- Language: ${lang}. Tone: ${tone}.
- Resume: 3-6 bullets per role, strongest and most relevant first, start bullets with a verb, use the posting's key terms where the facts support them (ATS filters read them).
- Letter: 150-400 words, name the company and the role, link 2-3 concrete facts to the posting's needs, end with a call to action.
- Contact details are added by the app; do not write them.

Return only JSON with this shape:
${SHAPE}`;

  const posting = JSON.stringify({
    title: job.title, company: job.company, location: job.location, kind: job.kind, contract: job.contract,
    salary: job.salary, skills: job.skills, description: job.description.slice(0, 12_000),
  });
  const notes = feedback?.length
    ? `\n\nRound ${round}. The reviewer rejected the last version. Fix every point:\n${feedback.map((p, i) => `${i + 1}. [${p.area}] ${plain(p.issue)} -> ${plain(p.fix)}`).join('\n')}`
    : '';
  const user = `<facts>\n${JSON.stringify({ ...facts, contact: undefined, reviewed: undefined, minSalary: undefined, answers: undefined })}\n</facts>\n\n${untrusted('posting', posting)}${notes}`;
  return { system, user };
}

export async function runWriter(ai, { facts, job, feedback, language, tone, round, applicationId }) {
  const { system, user } = writerPrompt({ facts, job, feedback, language, tone, round });
  const { data } = await ai.chatJson('writer', { system, user, applicationId, round, maxTokens: 6000 });
  return normalizeDraft(data);
}

const arr = (v) => (Array.isArray(v) ? v : []);
const s = (v, max = 2000) => String(v ?? '').trim().slice(0, max);

export function normalizeDraft(data = {}) {
  const r = data.resume ?? {};
  return {
    language: data.language === 'fr' ? 'fr' : 'en',
    resume: {
      headline: s(r.headline, 200),
      summary: s(r.summary, 1500),
      skills: arr(r.skills).map((x) => s(x, 60)).filter(Boolean).slice(0, 40),
      experience: arr(r.experience).map((e) => ({ title: s(e?.title, 150), company: s(e?.company, 150), location: s(e?.location, 150),
        start: s(e?.start, 20), end: s(e?.end, 20), bullets: arr(e?.bullets).map((b) => s(b, 400)).filter(Boolean).slice(0, 10) })),
      education: arr(r.education).map((e) => ({ degree: s(e?.degree, 200), school: s(e?.school, 200), start: s(e?.start, 20), end: s(e?.end, 20), details: s(e?.details, 600) })),
      projects: arr(r.projects).map((p) => ({ name: s(p?.name, 150), description: s(p?.description, 800), tech: arr(p?.tech).map((t) => s(t, 60)), link: s(p?.link, 300) })),
      certificates: arr(r.certificates).map((c) => ({ name: s(c?.name, 200), issuer: s(c?.issuer, 150), year: s(c?.year, 10) })),
      languages: arr(r.languages).map((l) => ({ name: s(l?.name, 60), level: s(l?.level, 40) })),
    },
    letter: { subject: s(data.letter?.subject, 200), body: s(data.letter?.body, 6000) },
    changes: s(data.changes, 500),
  };
}

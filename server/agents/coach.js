// After you apply: follow-up and thank-you emails, and an interview prep sheet.
// Both are written only from your facts and the posting, and pass the same truth check as applications.
import { UNTRUSTED_RULE, untrusted } from '../ai.js';
import { truthProblems } from './truth.js';

const clean = (facts) => JSON.stringify({ ...facts, contact: { name: facts.contact.name }, reviewed: undefined, minSalary: undefined, answers: undefined });
const postingOf = (job) => untrusted('posting', JSON.stringify({ title: job.title, company: job.company, location: job.location, description: String(job.description ?? '').slice(0, 8000) }));
const plain = (v) => String(v ?? '').replace(/[<>]/g, '').slice(0, 600);

export function followUpPrompt({ facts, job, kind, language, notes = [] }) {
  const lang = language === 'fr' ? 'French' : language === 'en' ? 'English' : (job.language === 'fr' ? 'French' : 'English');
  const what = kind === 'thanks' ? 'a thank-you email after an interview' : 'a polite follow-up email about an application sent about a week ago';
  const system = `You write a short email: ${what}.
${UNTRUSTED_RULE}
Truth rule: use only facts from <facts>. Never invent an interview detail, name, date, number, employer or skill.
Language: ${lang}. 60-140 words. Name the role and the company. One concrete reason you fit, taken from the facts. A clear, humble closing. No signature block (the app adds your name).
Return only JSON: {"subject":"","body":""}`;
  const fix = notes.length ? `\n\nThe last draft broke the truth rule. Fix every point:\n${notes.map((p, i) => `${i + 1}. ${plain(p.issue)} -> ${plain(p.fix)}`).join('\n')}` : '';
  return { system, user: `<facts>\n${clean(facts)}\n</facts>\n\n${postingOf(job)}${fix}` };
}

export async function writeFollowUp(ai, { facts, job, kind = 'followup', language }) {
  let notes = [];
  let draft = { subject: '', body: '' };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { system, user } = followUpPrompt({ facts, job, kind, language, notes });
    const { data } = await ai.chatJson('writer', { system, user, maxTokens: 800 });
    draft = { subject: String(data?.subject ?? '').trim().slice(0, 200), body: String(data?.body ?? '').trim().slice(0, 3000) };
    notes = truthProblems(facts, { resume: {}, letter: draft }, job);
    if (!notes.length) break;
  }
  return { draft, warnings: notes };
}

export async function prepSheet(ai, { facts, job }) {
  const system = `You prepare a candidate for one interview.
${UNTRUSTED_RULE}
Truth rule: every answer uses only facts from <facts>. Never invent a project, number, employer, tool or result. If the facts do not cover a question, say so in "gap" instead of making something up.
Return only JSON: {"questions":[{"question":"likely question for this role","why":"what the interviewer wants to learn","answer":"a short answer in STAR form (situation, task, action, result) built from the facts","gap":"empty, or what the facts do not cover"}],"askThem":["three good questions to ask the interviewer"],"brief":"three sentences about the company and role, taken only from the posting"}
Give 6 questions: two about the posting's main skills, two behavioural, one about weak points, one about motivation.`;
  const { data } = await ai.chatJson('writer', { system, user: `<facts>\n${clean(facts)}\n</facts>\n\n${postingOf(job)}`, maxTokens: 3000 });
  const questions = (Array.isArray(data?.questions) ? data.questions : []).slice(0, 10).map((q) => ({
    question: String(q?.question ?? '').slice(0, 300), why: String(q?.why ?? '').slice(0, 300), answer: String(q?.answer ?? '').slice(0, 1200), gap: String(q?.gap ?? '').slice(0, 300),
  })).filter((q) => q.question);
  const text = questions.map((q) => q.answer).join('\n');
  const warnings = truthProblems(facts, { resume: {}, letter: { subject: '', body: text } }, job).filter((p) => p.area === 'truth');
  return { questions, askThem: (Array.isArray(data?.askThem) ? data.askThem : []).slice(0, 6).map((x) => String(x).slice(0, 300)), brief: String(data?.brief ?? '').slice(0, 800), warnings };
}

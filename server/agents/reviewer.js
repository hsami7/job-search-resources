// Reviewer: grades the draft on five checks. The code decides pass/fail from
// the scores plus its own truth and format checks; a truth problem always fails.
import { UNTRUSTED_RULE, untrusted } from '../ai.js';
import { formatProblems, truthProblems } from './truth.js';

export const CHECKS = Object.freeze(['truth', 'fit', 'keywords', 'language', 'format']);
export const PASS_SCORE = 7;

export function reviewerPrompt({ facts, job, draft }) {
  const system = `You review a job application (resume + cover letter) before it is sent.
${UNTRUSTED_RULE}
Score each check from 0 to 10:
- truth: every claim is supported by <facts>; nothing is invented or inflated.
- fit: the posting's main requirements are answered with relevant facts.
- keywords: the posting's important terms appear where the facts support them.
- language: correct language for the posting, no spelling or grammar errors, the right tone.
- format: clear structure, concise bullets, letter 150-400 words with a subject.
List every problem with a concrete fix the writer can apply. Do not ask for facts that are not in <facts>.
Return only JSON: {"scores":{"truth":0,"fit":0,"keywords":0,"language":0,"format":0},"problems":[{"area":"truth|fit|keywords|language|format","issue":"","fix":""}],"summary":""}`;
  const user = `<facts>\n${JSON.stringify({ ...facts, contact: undefined, reviewed: undefined, minSalary: undefined, answers: undefined })}\n</facts>\n\n${untrusted('posting', JSON.stringify({
    title: job.title, company: job.company, description: job.description.slice(0, 12_000), skills: job.skills,
  }))}\n\n<application>\n${JSON.stringify({ resume: draft.resume, letter: draft.letter, language: draft.language })}\n</application>`;
  return { system, user };
}

export async function runReviewer(ai, { facts, job, draft, applicationId, round }) {
  const { system, user } = reviewerPrompt({ facts, job, draft });
  const { data } = await ai.chatJson('reviewer', { system, user, applicationId, round, maxTokens: 3000 });
  return decide(data, { facts, draft, job });
}

export function decide(data, { facts, draft, job = null }) {
  const scores = Object.fromEntries(CHECKS.map((c) => [c, Math.min(10, Math.max(0, Number(data?.scores?.[c]) || 0))]));
  const modelProblems = (Array.isArray(data?.problems) ? data.problems : [])
    .map((p) => ({ area: CHECKS.includes(p?.area) ? p.area : 'fit', issue: String(p?.issue ?? '').slice(0, 500), fix: String(p?.fix ?? '').slice(0, 500) }))
    .filter((p) => p.issue);
  const codeProblems = [...truthProblems(facts, draft, job), ...formatProblems(draft)];
  if (codeProblems.some((p) => p.area === 'truth')) scores.truth = Math.min(scores.truth, 3);
  const low = CHECKS.filter((c) => scores[c] < PASS_SCORE);
  const problems = [...codeProblems, ...modelProblems];
  // A low score with no reason given still needs something to act on.
  for (const c of low) if (!problems.some((p) => p.area === c)) problems.push({ area: c, issue: `${c} scored ${scores[c]}/10.`, fix: `Improve ${c}.` });
  const pass = low.length === 0 && codeProblems.length === 0;
  return { pass, scores, problems: pass ? modelProblems : problems, summary: String(data?.summary ?? '').slice(0, 1000) };
}

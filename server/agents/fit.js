// On-demand semantic fit: one model call that reads your facts and the posting and gives a 0-100 fit with reasons.
// Keyword scoring misses synonyms across French, English and Arabic; this reads meaning. It only advises: it never edits your score.
import { UNTRUSTED_RULE, untrusted } from '../ai.js';

const clean = (facts) => JSON.stringify({ ...facts, contact: { name: facts.contact.name }, reviewed: undefined, minSalary: undefined, answers: undefined });

export async function semanticFit(ai, { facts, job }) {
  const system = `You judge how well one candidate fits one job posting.
${UNTRUSTED_RULE}
Use only <facts> for the candidate. Judge meaning, not keywords: a synonym or a related tool counts.
Return only JSON: {"fit":0-100,"strengths":["up to 3 short points"],"gaps":["up to 3 short points"],"verdict":"one sentence"}`;
  const posting = untrusted('posting', JSON.stringify({ title: job.title, company: job.company, location: job.location, description: String(job.description ?? '').slice(0, 8000) }));
  const { data } = await ai.chatJson('scout', { system, user: `<facts>\n${clean(facts)}\n</facts>\n\n${posting}`, maxTokens: 600 });
  const fit = Number(data?.fit);
  if (!Number.isFinite(fit)) return { error: 'ai_bad_answer' };
  const list = (v) => (Array.isArray(v) ? v : []).slice(0, 3).map((x) => String(x).replace(/[<>]/g, '').slice(0, 200)).filter(Boolean);
  return { fit: Math.min(100, Math.max(0, Math.round(fit))), strengths: list(data?.strengths), gaps: list(data?.gaps), verdict: String(data?.verdict ?? '').replace(/[<>]/g, '').slice(0, 300) };
}

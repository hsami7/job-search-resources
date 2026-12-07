// The resume in the other language (French or English). A translation may not change what the resume
// claims, so the shape and every number are checked and names are copied from the original.
import { UNTRUSTED_RULE } from '../ai.js';
import { unknownNumbers } from './studio.js';

const KEYS = ['headline', 'summary', 'skills', 'experience', 'education', 'projects', 'certificates', 'languages'];
const NAMES = { experience: ['company'], education: ['school'], projects: ['name', 'tech', 'link'], certificates: ['issuer', 'year'] };
const same = (a, b) => (Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  : a && typeof a === 'object' ? Boolean(b) && typeof b === 'object' && Object.entries(a).every(([k, x]) => same(x, b[k]))
    : !a || (typeof b === typeof a && b !== ''));

export async function translateResume(ai, resume, language, applicationId = null) {
  const source = Object.fromEntries(KEYS.filter((k) => resume?.[k] !== undefined).map((k) => [k, resume[k]]));
  const target = language === 'fr' ? 'French' : 'English';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data } = await ai.chatJson('writer', {
      system: `You translate a resume into ${target}. ${UNTRUSTED_RULE}
Return only the same JSON with the same keys, the same number of entries and bullets, in the same order. Translate the text; keep text that is already in ${target}.
Do not add, drop, shorten or improve anything. Keep company, school, product and technology names, and every number, exactly.`,
      user: JSON.stringify(source),
      applicationId,
      maxTokens: 8000,
    });
    if (same(source, data) && !unknownNumbers(data, JSON.stringify(source)).length) {
      const out = Object.fromEntries(Object.keys(source).map((k) => [k, data[k]]));
      for (const [section, fields] of Object.entries(NAMES)) {
        out[section]?.forEach((entry, i) => { for (const f of fields) if (source[section][i][f] !== undefined) entry[f] = source[section][i][f]; });
      }
      return out;
    }
  }
  throw new Error('the translation changed the content of the resume twice; try again');
}

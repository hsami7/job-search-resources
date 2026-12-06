// Sender: email applications are sent for you; site forms are filled in your
// browser and left open for you to check and submit. The app never clicks a
// site's final submit button, because a form can ask things your facts cannot
// answer and a wrong click cannot be undone.
import { readFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import { getSetting } from '../settings.js';
import { DEFAULT_RUN, gmailSend } from '../composio.js';

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.fr', 'hotmail.com', 'hotmail.fr', 'outlook.com', 'outlook.fr',
  'live.com', 'live.fr', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'gmx.com', 'gmx.fr', 'proton.me', 'protonmail.com', 'yandex.com',
  'mail.com', 'menara.ma', 'laposte.net', 'orange.fr', 'free.fr', 'sfr.fr']);
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'gouv']);

// example.co.ma -> example.co.ma, jobs.example.com -> example.com
export function registrableDomain(host) {
  const parts = String(host ?? '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const take = SECOND_LEVEL.has(parts[parts.length - 2]) && parts[parts.length - 1].length === 2 ? 3 : 2;
  return parts.slice(-take).join('.');
}

// Hosts of job boards and ATS vendors. An address on one of these belongs to the
// listing site, not to the employer, so it never counts as "the employer's domain".
const BOARD_DOMAINS = new Set(['remotive.com', 'arbeitnow.com', 'remoteok.com', 'greenhouse.io', 'lever.co', 'ashbyhq.com', 'workable.com',
  'myworkdayjobs.com', 'workday.com', 'smartrecruiters.com', 'recruitee.com', 'teamtailor.com', 'bamboohr.com', 'icims.com', 'jobvite.com',
  'linkedin.com', 'indeed.com', 'glassdoor.com', 'welcometothejungle.com', 'wellfound.com', 'angel.co', 'weworkremotely.com', 'internshala.com',
  'rekrute.com', 'emploi.ma', 'bayt.com', 'dreamjob.ma', 'optioncarriere.ma', 'marocannonces.com', 'alwadifa-maroc.com', 'anapec.org',
  'monster.com', 'ziprecruiter.com', 'jooble.org', 'adzuna.com', 'talent.com', 'jobrapido.com', 'careerjet.com', 'google.com', 'facebook.com']);
const NAME_NOISE = new Set(['group', 'groupe', 'corp', 'inc', 'llc', 'ltd', 'sa', 'sarl', 'sas', 'plc', 'gmbh', 'co', 'company']);
const squash = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]/gu, '');

// Auto-send only to an address that clearly belongs to the employer: the same
// registrable domain as the employer's own apply link (never a job board's), or
// a domain whose name IS the company name (a decorated lookalike like
// "acme-recruitment-ma.com" does not count). Anything else waits for approval.
export function recipientCheck(job) {
  const email = String(job.applyEmail ?? '').trim().toLowerCase();
  const domain = email.split('@')[1] ?? '';
  if (!domain || email.split('@').length !== 2) return { trusted: false, code: 'rc_no_email', reason: 'no email address' };
  if (FREE_MAIL.has(domain)) return { trusted: false, code: 'rc_personal', params: { email }, reason: `${email} is a personal mailbox, not the company's domain` };
  const reg = registrableDomain(domain);
  if (BOARD_DOMAINS.has(reg)) return { trusted: false, code: 'rc_mismatch', params: { email }, reason: `${email} is on a job board's domain, not the employer's` };
  // Only the employer's own apply link counts; the listing sites in job.sources are not the employer.
  const own = (() => { try { return registrableDomain(new URL(job.applyUrl).hostname); } catch { return ''; } })();
  if (own && !BOARD_DOMAINS.has(own) && own === reg) return { trusted: true, code: 'rc_same_domain', reason: 'same domain as the posting' };
  // The domain label must equal the company name, optionally plus a legal suffix such as "group".
  const company = squash(job.company);
  const parts = reg.split('.')[0].split(/[-_]/).map(squash).filter(Boolean);
  const core = parts.filter((p) => !NAME_NOISE.has(p)).join('');
  if (company.length >= 2 && (core === company || squash(reg.split('.')[0]) === company)) return { trusted: true, code: 'rc_company', reason: 'the email domain matches the company name' };
  return { trusted: false, code: 'rc_mismatch', params: { email }, reason: `${email} does not match the company or the posting's site` };
}

export function sentToday(db, at = new Date()) {
  const start = new Date(at);
  start.setHours(0, 0, 0, 0);
  return Number(db.prepare("SELECT COUNT(*) AS n FROM applications WHERE sent_at >= ? AND status = 'sent'").get(start.toISOString()).n);
}

export function canSendMore(db) {
  const cap = getSetting(db, 'limits').dailyApplications;
  return cap == null || sentToday(db) < Number(cap);
}

const mailText = (facts, draft) => `${draft.letter.body}\n\n${facts.contact.name}\n${[facts.contact.email, facts.contact.phone].filter(Boolean).join(' · ')}`;

export async function sendEmail({ db, secrets, transportFactory = nodemailer.createTransport, composio = DEFAULT_RUN }, { job, facts, draft, pdfPath, letterPdfPath }) {
  if (getSetting(db, 'mail').provider === 'composio') {
    const subject = draft.letter.subject || `${job.title}${facts.contact.name ? ` - ${facts.contact.name}` : ''}`;
    const sent = await gmailSend(composio, { to: job.applyEmail, subject, body: mailText(facts, draft), attachments: [pdfPath, letterPdfPath].filter(Boolean) });
    return sent;
  }
  const smtp = getSetting(db, 'smtp');
  if (!smtp.host || !smtp.user || !smtp.passEnc) throw new Error('email is not set up (Settings -> Email)');
  const transport = transportFactory({
    host: smtp.host, port: Number(smtp.port) || 587, secure: Boolean(smtp.secure),
    auth: { user: smtp.user, pass: secrets.open(smtp.passEnc) },
  });
  const name = facts.contact.name || 'resume';
  const safeName = name.replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '_') || 'resume';
  const attachments = [{ filename: `${safeName}_CV.pdf`, content: readFileSync(pdfPath), contentType: 'application/pdf' }];
  if (letterPdfPath) attachments.push({ filename: `${safeName}_Letter.pdf`, content: readFileSync(letterPdfPath), contentType: 'application/pdf' });
  const info = await transport.sendMail({
    from: smtp.from || `"${name}" <${smtp.user}>`,
    to: job.applyEmail,
    replyTo: facts.contact.email || undefined,
    subject: draft.letter.subject || `${job.title}${facts.contact.name ? ` - ${facts.contact.name}` : ''}`,
    text: mailText(facts, draft),
    attachments,
  });
  return { messageId: info.messageId ?? '', threadId: '' };
}

// Field guesses from label, name, id, placeholder and aria-label.
const FIELD_RULES = [
  { re: /first.?name|pr[ée]nom|given/i, value: (f) => f.contact.name.split(' ')[0] },
  { re: /last.?name|family|surname|^nom$|\bnom\b(?!.*pr)/i, value: (f) => f.contact.name.split(' ').slice(1).join(' ') },
  { re: /full.?name|your name|nom complet|^name$/i, value: (f) => f.contact.name },
  { re: /e-?mail|courriel/i, value: (f) => f.contact.email },
  { re: /phone|mobile|t[ée]l[ée]phone|portable/i, value: (f) => f.contact.phone },
  { re: /linkedin/i, value: (f) => f.contact.linkedin },
  { re: /github/i, value: (f) => f.contact.github },
  { re: /website|portfolio|site web/i, value: (f) => f.contact.website },
  { re: /\bcity\b|ville|location/i, value: (f) => f.contact.city },
  { re: /notice|pr[ée]avis/i, value: (f) => f.answers.noticePeriod },
  { re: /availab|disponib|start date/i, value: (f) => f.answers.availability },
  { re: /work permit|authori[sz]ed|visa|permis/i, value: (f) => f.answers.workPermit },
];

// Fills what your facts can answer on an already-open page. Only visible
// fields; your CV goes only into a CV/resume upload (or the single file field
// when there is just one). Everything it cannot answer is listed for you.
export async function prefillForm(page, { facts, draft, pdfPath }) {
  await page.waitForTimeout(2000);
  const fields = await page.$$eval('input, textarea, select', (nodes) => nodes.map((n, i) => {
    n.setAttribute('data-jobpilot', String(i));
    const label = (n.id && document.querySelector(`label[for="${CSS.escape(n.id)}"]`)?.textContent) || n.closest('label')?.textContent || '';
    const box = n.getBoundingClientRect();
    const style = getComputedStyle(n);
    const visible = (box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none') || n.type === 'file';
    const parts = [label, n.getAttribute('aria-label'), n.placeholder, n.name, n.id].map((x) => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const hint = [...new Set(parts.map((x) => x.toLowerCase()))].map((x) => parts.find((p) => p.toLowerCase() === x)).join(' ');
    const shown = parts.find((p) => p === label.trim() || p === n.getAttribute('aria-label') || p === n.placeholder) || parts[0] || '';
    return { i, tag: n.tagName.toLowerCase(), type: (n.getAttribute('type') || '').toLowerCase(), hint, shown, filled: Boolean(n.value), visible, required: n.required };
  }));
  let filled = 0;
  const unknown = [];
  const ask = (f) => { if (f.shown) unknown.push(`${f.shown.slice(0, 80)}${f.required ? ' (required)' : ''}`); };
  const files = fields.filter((f) => f.type === 'file');
  for (const f of fields) {
    const target = page.locator(`[data-jobpilot="${f.i}"]`);
    if (!f.visible || ['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search'].includes(f.type)) continue;
    if (f.type === 'file') {
      const isCv = /\b(cv|resume|résumé|curriculum)\b/i.test(f.hint) || (files.length === 1 && !/photo|picture|image|avatar|id card|identit/i.test(f.hint));
      if (isCv) await target.setInputFiles(pdfPath).then(() => { filled += 1; }).catch(() => ask(f));
      else ask(f);
      continue;
    }
    // Choices and consent boxes are yours to make.
    if (['checkbox', 'radio'].includes(f.type) || f.tag === 'select') { ask(f); continue; }
    if (f.filled) continue;
    if (f.tag === 'textarea' && /cover|letter|lettre|motivation|message/i.test(f.hint)) {
      await target.fill(draft.letter.body).then(() => { filled += 1; }).catch(() => ask(f));
      continue;
    }
    const rule = FIELD_RULES.find((r) => r.re.test(f.hint));
    const value = rule?.value(facts);
    if (value) await target.fill(value).then(() => { filled += 1; }).catch(() => ask(f));
    else ask(f);
  }
  return { filled, unknown: [...new Set(unknown)].slice(0, 20) };
}

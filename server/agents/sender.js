// Sender: email applications are sent for you; site forms are filled in your
// browser and left open for you to check and submit. The app never clicks a
// site's final submit button, because a form can ask things your facts cannot
// answer and a wrong click cannot be undone.
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { getSetting } from '../settings.js';
import { DEFAULT_RUN, gmailSend } from '../composio.js';
import { bankAnswer } from '../facts.js';
import { detectChallenge } from '../challenge.js';

export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.fr', 'hotmail.com', 'hotmail.fr', 'outlook.com', 'outlook.fr',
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
export const BOARD_DOMAINS = new Set(['remotive.com', 'arbeitnow.com', 'remoteok.com', 'greenhouse.io', 'lever.co', 'ashbyhq.com', 'workable.com',
  'myworkdayjobs.com', 'workday.com', 'smartrecruiters.com', 'recruitee.com', 'teamtailor.com', 'bamboohr.com', 'icims.com', 'jobvite.com',
  'linkedin.com', 'indeed.com', 'glassdoor.com', 'welcometothejungle.com', 'wellfound.com', 'angel.co', 'weworkremotely.com', 'internshala.com',
  'rekrute.com', 'emploi.ma', 'bayt.com', 'dreamjob.ma', 'optioncarriere.ma', 'marocannonces.com', 'alwadifa-maroc.com', 'anapec.org',
  'monster.com', 'ziprecruiter.com', 'jooble.org', 'adzuna.com', 'talent.com', 'jobrapido.com', 'careerjet.com', 'google.com', 'facebook.com']);
const NAME_NOISE = new Set(['group', 'groupe', 'corp', 'inc', 'llc', 'ltd', 'sa', 'sarl', 'sas', 'plc', 'gmbh', 'co', 'company', 'maroc', 'morocco']);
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
  const company = String(job.company ?? '').split(/[\s,]+/).filter((w) => !NAME_NOISE.has(squash(w))).map(squash).join('') || squash(job.company);
  const parts = reg.split('.')[0].split(/[-_]/).map(squash).filter(Boolean);
  const core = parts.filter((p) => !NAME_NOISE.has(p)).join('');
  if (company.length >= 2 && (core === company || squash(reg.split('.')[0]) === company)) return { trusted: true, code: 'rc_company', reason: 'the email domain matches the company name' };
  return { trusted: false, code: 'rc_mismatch', params: { email }, reason: `${email} does not match the company or the posting's site` };
}

// "Sami_Test_CV_FR.pdf": your name, what it is, and its language. Used for downloads and attachments alike.
export function documentName(person, what, language) {
  const name = String(person ?? '').replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').trim().replace(/\s+/g, '_');
  return `${[name, what, language?.toUpperCase()].filter(Boolean).join('_')}.pdf`;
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

export async function sendEmail({ db, secrets, transportFactory = nodemailer.createTransport, composio = DEFAULT_RUN }, { job, facts, draft, pdfPath, altPdfPath, letterPdfPath }) {
  const name = facts.contact.name;
  const [first, second] = draft.language === 'fr' ? ['fr', 'en'] : ['en', 'fr'];
  const files = [[pdfPath, documentName(name, 'CV', first)], [altPdfPath, documentName(name, 'CV', second)], [letterPdfPath, documentName(name, 'Letter', first)]].filter(([file]) => file);
  if (getSetting(db, 'mail').provider === 'composio') {
    const subject = draft.letter.subject || `${job.title}${facts.contact.name ? ` - ${facts.contact.name}` : ''}`;
    // Composio names an attachment after its file, so the files are copied under readable names first.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'jobpilot-mail-'));
    try {
      const attachments = files.map(([file, as]) => { const copy = path.join(dir, as); copyFileSync(file, copy); return copy; });
      return await gmailSend(composio, { to: job.applyEmail, subject, body: mailText(facts, draft), attachments });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const smtp = getSetting(db, 'smtp');
  if (!smtp.host || !smtp.user || !smtp.passEnc) throw new Error('email is not set up (Settings -> Email)');
  const transport = transportFactory({
    host: smtp.host, port: Number(smtp.port) || 587, secure: Boolean(smtp.secure),
    auth: { user: smtp.user, pass: secrets.open(smtp.passEnc) },
  });
  const attachments = files.map(([file, as]) => ({ filename: as, content: readFileSync(file), contentType: 'application/pdf' }));
  const info = await transport.sendMail({
    from: smtp.from || `"${name || 'Candidate'}" <${smtp.user}>`,
    to: job.applyEmail,
    replyTo: facts.contact.email || undefined,
    subject: draft.letter.subject || `${job.title}${facts.contact.name ? ` - ${facts.contact.name}` : ''}`,
    text: mailText(facts, draft),
    attachments,
  });
  return { messageId: info.messageId ?? '', threadId: '' };
}

// Which application system a link belongs to. Lever and Ashby keep the form one page behind the posting;
// Workday needs an account and LinkedIn / Indeed forbid automation, so those are opened for you to do yourself.
export function atsOf(url) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return ''; }
  const is = (d) => host === d || host.endsWith(`.${d}`);
  if (is('lever.co')) return 'lever';
  if (is('ashbyhq.com')) return 'ashby';
  if (is('greenhouse.io')) return 'greenhouse';
  if (is('myworkdayjobs.com') || is('myworkdaysite.com')) return 'workday';
  if (is('linkedin.com')) return 'linkedin';
  if (is('indeed.com') || is('indeed.fr') || is('indeed.ma')) return 'indeed';
  return '';
}
export const MANUAL_ONLY = new Set(['workday', 'linkedin', 'indeed']);
export function applyEntryUrl(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    if (atsOf(url) === 'lever' && parts.length === 2) { u.pathname = `/${parts.join('/')}/apply`; return u.href; }
    if (atsOf(url) === 'ashby' && parts.length === 2) { u.pathname = `/${parts.join('/')}/application`; return u.href; }
  } catch { /* keep */ }
  return url;
}

const COUNTRY_NAMES = new Set(['maroc', 'morocco', 'المغرب']);
const AFFIRMATIVE = /citoyen|citizen|national|\boui\b|\byes\b|authori[sz]ed|aucun (permis|visa)|no (permit|visa|sponsorship)|pas besoin|not (required|needed)|sans permis/i;

// Pure: which option of a drop-down your own facts answer, or '' when they do not (you decide then).
export function chooseOption({ hint, options }, facts) {
  const opts = (options ?? []).map((o) => String(o).trim()).filter((o) => o && !/^(select|choose|choisir|s[ée]lectionn|please|--|—)/i.test(o));
  const find = (...values) => { for (const v of values) { const n = squash(v); if (n) { const hit = opts.find((o) => squash(o) === n); if (hit) return hit; } } return ''; };
  const a = facts.answers ?? {};
  if (/authori[sz]ed|legally|work permit|permis de travail|right to work|eligible to work|autoris/i.test(hint)) return a.workPermit && AFFIRMATIVE.test(a.workPermit) ? find('Yes', 'Oui') : '';
  if (/country|pays/i.test(hint)) return find(facts.contact.country, ...(COUNTRY_NAMES.has(squash(facts.contact.country)) ? ['Morocco', 'Maroc', 'المغرب'] : []));
  if (/\bcity\b|ville/i.test(hint)) return find(facts.contact.city);
  if (/notice|pr[ée]avis/i.test(hint)) return find(a.noticePeriod);
  if (/availab|disponib|start date/i.test(hint)) return find(a.availability);
  return '';
}

// Equal-opportunity questions are never learned into the answer bank.
const SENSITIVE = /gender|ethnic|race|racial|disabilit|veteran|sexual|orientation|religio|pronoun|age\b|nationalit.*origin/i;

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
  { re: /salary|salaire|pr[ée]tention|compensation/i, value: (f) => f.minSalary },
  { re: /notice|pr[ée]avis/i, value: (f) => f.answers?.noticePeriod },
  { re: /availab|disponib|start date/i, value: (f) => f.answers?.availability },
  { re: /work permit|authori[sz]ed|visa|permis/i, value: (f) => f.answers?.workPermit },
];

// Fills what your facts can answer on an already-open page. Only visible
// fields; your CV goes only into a CV/resume upload (or the single file field
// when there is just one). Everything it cannot answer is listed for you.
// A posting page often has only an "Apply" link; the form is one click behind it.
// Company career pages (gh_jid) embed the Greenhouse form in an iframe the filler cannot reach: open the embed itself.
async function openEmbeddedForm(page) {
  const frame = page.frames().find((f) => f !== page.mainFrame() && /^https:\/\/[\w.-]*greenhouse\.io\/embed\/job_app/i.test(f.url()));
  if (!frame) return false;
  await page.goto(frame.url(), { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  return true;
}

async function followApplyLink(page) {
  if (await openEmbeddedForm(page)) return true;
  const inputs = await page.$$eval('input, textarea, select', (nodes) => nodes.filter((n) => !['hidden', 'submit', 'button', 'search', 'image'].includes((n.getAttribute('type') || '').toLowerCase()) && n.getBoundingClientRect().width > 0).length).catch(() => null);
  if (typeof inputs !== 'number' || inputs >= 3) return false;
  const label = /^\s*(apply( now| here| for this job| to this job)?|postuler( maintenant)?|candidater|je postule|apply & upload)\s*$/i;
  const link = page.getByRole('link', { name: label }).first();
  if (!(await link.count())) return false;
  const href = await link.getAttribute('href').catch(() => null);
  if (href && /^(https?:|\/|\.)/.test(href)) await page.goto(new URL(href, page.url()).href, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
  else await link.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  return true;
}

export async function prefillForm(page, { facts, draft, pdfPath, letterPath }) {
  await page.waitForTimeout(2000);
  await followApplyLink(page).catch(() => false);
  const fields = await page.$$eval('input, textarea, select', (nodes) => nodes.map((n, i) => {
    n.setAttribute('data-jobpilot', String(i));
    const label = (n.id && document.querySelector(`label[for="${CSS.escape(n.id)}"]`)?.textContent) || n.closest('label')?.textContent || '';
    const box = n.getBoundingClientRect();
    const style = getComputedStyle(n);
    const visible = (box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none') || n.type === 'file';
    const parts = [label, n.getAttribute('aria-label'), n.placeholder, n.name, n.id].map((x) => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const hint = [...new Set(parts.map((x) => x.toLowerCase()))].map((x) => parts.find((p) => p.toLowerCase() === x)).join(' ');
    const shown = parts.find((p) => p === label.trim() || p === n.getAttribute('aria-label') || p === n.placeholder) || parts[0] || '';
    // A radio button's question is the text around its group, not its own label.
    let question = '';
    if (n.type === 'radio' && n.name) {
      const group = [...document.querySelectorAll(`input[type=radio][name="${CSS.escape(n.name)}"]`)];
      let a = n.parentElement;
      while (a && !group.every((r) => a.contains(r))) a = a.parentElement;
      question = n.closest('fieldset')?.querySelector('legend')?.textContent ?? '';
      if (!question && a) {
        const clone = a.cloneNode(true);
        clone.querySelectorAll('label').forEach((l) => { if (l.querySelector('input[type=radio]') || group.some((r) => r.id && l.getAttribute('for') === r.id)) l.remove(); });
        clone.querySelectorAll('input, select, textarea, button').forEach((x) => x.remove());
        const own = [...clone.querySelectorAll('label')];
        question = (own[0]?.textContent || clone.textContent || '').replace(/\s+/g, ' ').trim();
      }
    }
    return { i, tag: n.tagName.toLowerCase(), type: (n.getAttribute('type') || '').toLowerCase(), name: n.name || '', hint, shown, question: question.replace(/\s+/g, ' ').trim(), optionLabel: label.replace(/\s+/g, ' ').trim() || n.value,
      filled: Boolean(n.value), visible, required: n.required, options: n.tagName === 'SELECT' ? [...n.options].map((o) => o.textContent.trim()) : [] };
  }));
  let filled = 0;
  const unknown = [];
  const asked = []; // fields left to you: kept so the answers you type can be saved for next time
  const ask = (f) => { if (f.shown || f.question) { unknown.push(`${(f.question || f.shown).slice(0, 80)}${f.required ? ' (required)' : ''}`); asked.push(f); } };
  const files = fields.filter((f) => f.type === 'file');
  const radios = new Map();
  for (const f of fields) {
    if (!f.visible || ['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search'].includes(f.type)) continue;
    if (f.type === 'radio') { const g = radios.get(f.name || `r${f.i}`) ?? []; g.push(f); radios.set(f.name || `r${f.i}`, g); continue; }
    const target = page.locator(`[data-jobpilot="${f.i}"]`);
    if (f.type === 'file') {
      const isCv = /\b(cv|resume|résumé|curriculum)\b/i.test(f.hint) || (files.length === 1 && !/photo|picture|image|avatar|id card|identit/i.test(f.hint));
      if (isCv) await target.setInputFiles(pdfPath).then(() => { filled += 1; }).catch(() => ask(f));
      else if (letterPath && /cover|lettre|motivation/i.test(f.hint)) await target.setInputFiles(letterPath).then(() => { filled += 1; }).catch(() => ask(f));
      else ask(f);
      continue;
    }
    // Consent boxes are yours to tick. A drop-down is filled only when your facts or saved answers answer it exactly.
    if (f.tag === 'select') {
      const choice = chooseOption(f, facts) || chooseSaved(f.options, bankAnswer(facts, f.shown || f.hint));
      if (choice) await target.selectOption({ label: choice }).then(() => { filled += 1; }).catch(() => ask(f));
      else ask(f);
      continue;
    }
    if (f.type === 'checkbox') { ask(f); continue; }
    if (f.filled) continue;
    if (f.tag === 'textarea' && /cover|letter|lettre|motivation|message/i.test(f.hint)) {
      await target.fill(draft.letter.body).then(() => { filled += 1; }).catch(() => ask(f));
      continue;
    }
    const rule = FIELD_RULES.find((r) => r.re.test(f.shown) || r.re.test(f.hint));
    const value = rule?.value(facts) || bankAnswer(facts, f.shown || f.hint);
    if (value) await target.fill(value).then(() => { filled += 1; }).catch(() => ask(f));
    else ask(f);
  }
  for (const group of radios.values()) {
    const question = group[0].question || group[0].shown;
    const labels = group.map((r) => r.optionLabel);
    const choice = chooseOption({ hint: question, options: labels }, facts) || chooseSaved(labels, bankAnswer(facts, question));
    const pick = group.find((r) => r.optionLabel === choice);
    if (pick) await page.locator(`[data-jobpilot="${pick.i}"]`).check().then(() => { filled += 1; }).catch(() => ask({ ...group[0], question }));
    else ask({ ...group[0], question });
  }
  const wall = await detectChallenge(page).catch(() => ({ challenge: false }));
  if (wall.challenge && wall.type !== 'security-challenge') unknown.push(`${wall.type === 'otp' ? 'verification code' : 'CAPTCHA'} (you solve it)`);
  return { filled, unknown: [...new Set(unknown)].slice(0, 20), asked };
}

// An answer from the saved bank is used only when it equals one of the options.
export function chooseSaved(options, answer) {
  const n = squash(answer);
  return n ? (options ?? []).find((o) => squash(o) === n) ?? '' : '';
}

// While the form is open, remember what you type into the fields we left to you,
// so the next form asking the same question is filled. Called again on a timer; returns the latest answers.
export async function readAnswers(page, asked) {
  const out = [];
  for (const f of asked) {
    const question = (f.question || f.shown || '').replace(/\s*\*\s*$/, '').trim();
    if (!question || f.type === 'file' || f.type === 'checkbox' || SENSITIVE.test(question)) continue;
    const value = f.type === 'radio'
      ? await page.evaluate((name) => { const r = [...document.querySelectorAll(`input[type=radio][name="${CSS.escape(name)}"]`)].find((x) => x.checked); return r ? (document.querySelector(`label[for="${CSS.escape(r.id)}"]`)?.textContent ?? r.closest('label')?.textContent ?? r.value).trim() : ''; }, f.name).catch(() => '')
      : f.tag === 'select'
        ? await page.locator(`[data-jobpilot="${f.i}"]`).evaluate((el) => (el.selectedIndex > 0 ? el.options[el.selectedIndex].textContent.trim() : '')).catch(() => '')
        : await page.locator(`[data-jobpilot="${f.i}"]`).inputValue().catch(() => '');
    if (value) out.push({ question, answer: value });
  }
  return out;
}

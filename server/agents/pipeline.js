// The agent loop:  Scout (enrich) -> Writer <-> Reviewer (max N rounds)
//                  -> approval queue (or auto-send) -> Sender -> tracker.
// One application is processed at a time so spend and rate limits stay simple.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { now, parseJson, transaction } from '../db.js';
import { logEvent } from '../events.js';
import { AiNotConfigured, AiUnavailable, LimitReached, logAiError } from '../ai.js';
import { getFacts, learnAnswers } from '../facts.js';
import { getJob, updateJob } from '../jobs.js';
import { getSetting } from '../settings.js';
import { documentData, getTemplate, renderPdf } from '../templates.js';
import { enrich } from './scout.js';
import { runReviewer } from './reviewer.js';
import { runWriter } from './writer.js';
import { translateResume } from './translate.js';
import { looksInjected } from '../guard.js';
import { MANUAL_ONLY, applyEntryUrl, atsOf, canSendMore, prefillForm, readAnswers, recipientCheck, sendEmail } from './sender.js';
import { formatProblems, truthProblems } from './truth.js';
import { assertPublicUrl } from '../sites/web.js';
import { checkLive } from '../liveness.js';

export const APP_STATUSES = Object.freeze(['writing', 'paused', 'needs_you', 'queued', 'sending', 'form_open', 'sent', 'failed', 'rejected']);
const ACTIVE = new Set(['writing', 'queued', 'sending', 'form_open', 'sent']);

export function createPipeline({ db, ai, secrets, browser, inbox, takeover, outDir, render = renderPdf, mailer, composio, liveFetch }) {
  const warnedClosed = new Set(); // a closed-looking posting is flagged once; asking again means "write anyway"
  const queue = [];
  let running = false;
  let idle = Promise.resolve();

  // Old "ready", "review failed" and "limit" notes stop being true the moment the application moves on.
  const settle = (id, status) => {
    if (['writing', 'sending', 'sent', 'rejected'].includes(status)) inbox.closeForApplication?.(id);
  };

  const setApp = (id, fields) => {
    const cols = Object.keys(fields);
    db.prepare(`UPDATE applications SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...cols.map((c) => (typeof fields[c] === 'object' && fields[c] !== null ? JSON.stringify(fields[c]) : fields[c])), now(), id);
    if (fields.status) { logEvent(db, 'application.status', id, { status: fields.status }); settle(id, fields.status); }
  };

  // Move an application only if it is still in the expected status, so a
  // Drop or a manual "sent" made meanwhile is never overwritten by the loop.
  const setAppIf = (id, expected, fields) => {
    const cols = Object.keys(fields);
    const info = db.prepare(`UPDATE applications SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND status = ?`)
      .run(...cols.map((c) => (typeof fields[c] === 'object' && fields[c] !== null ? JSON.stringify(fields[c]) : fields[c])), now(), id, expected);
    if (info.changes && fields.status) { logEvent(db, 'application.status', id, { status: fields.status }); settle(id, fields.status); }
    return info.changes > 0;
  };
  const stillWriting = (id) => db.prepare('SELECT status FROM applications WHERE id = ?').get(id)?.status === 'writing';

  function getApplication(id) {
    const row = db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
    return row ? rowToApp(row) : null;
  }

  function start(jobId, { force = false } = {}) {
    const job = getJob(db, jobId);
    if (!job) return { error: 'job_not_found' };
    const existing = db.prepare('SELECT * FROM applications WHERE job_id = ?').get(jobId);
    if (existing && ACTIVE.has(existing.status) && !force) return { application: rowToApp(existing), already: true };
    if (existing?.status === 'sent') return { error: 'already_sent' };
    // An email may be leaving right now: a retry would send it twice and lose the "sent" record.
    if (existing?.status === 'sending') return { error: 'busy' };
    const id = existing?.id ?? randomUUID();
    transaction(db, () => {
      if (existing) {
        // A retry throws away the old PDFs: only a passing or hand-edited draft may be sent.
        setApp(id, { status: 'writing', round: 0, error: '', review: {}, pdf_path: null });
      } else {
        db.prepare("INSERT INTO applications (id, job_id, status, created_at, updated_at) VALUES (?, ?, 'writing', ?, ?)").run(id, jobId, now(), now());
        logEvent(db, 'application.created', id, { jobId });
      }
    });
    enqueue(id);
    return { application: getApplication(id) };
  }

  function enqueue(id) {
    if (!queue.includes(id)) queue.push(id);
    if (!running) idle = drain();
  }

  async function drain() {
    running = true;
    try {
      while (queue.length) {
        const id = queue.shift();
        await processApplication(id).catch((error) => setAppIf(id, 'writing', { status: 'failed', error: String(error?.message ?? error).slice(0, 500) }));
      }
    } finally {
      running = false;
    }
  }

  async function processApplication(id) {
    const app = getApplication(id);
    if (!app || app.status !== 'writing') return;
    const { facts } = getFacts(db);
    if (!facts.reviewed) {
      setApp(id, { status: 'paused', error: inbox.msg('note_review_facts') });
      return;
    }
    const limits = getSetting(db, 'limits');
    const letterPrefs = getSetting(db, 'letter');
    const maxRounds = Math.min(Math.max(Number(limits.maxRounds) || 5, 1), 20);
    try {
      let job = getJob(db, app.jobId);
      if (job.applyUrl && !MANUAL_ONLY.has(atsOf(job.applyUrl)) && !warnedClosed.has(`write:${id}`)) {
        const live = await checkLive(job.applyUrl, { fetchImpl: liveFetch });
        if (live.live === false) {
          warnedClosed.add(`write:${id}`);
          if (setAppIf(id, 'writing', { status: 'needs_you', error: inbox.msg('note_closed', { reason: live.reason }) })) inbox.add({ kind: 'review_failed', applicationId: id, code: 'posting_closed', params: { title: job.title, reason: live.reason } });
          return;
        }
      }
      if (!job.enriched) job = (await enrich(db, { ai, browser, inbox }, job.id)) ?? job;
      let feedback = [];
      const rounds = [];
      for (let round = 1; round <= maxRounds; round += 1) {
        if (!stillWriting(id)) return;
        const draft = await runWriter(ai, { facts, job, feedback, language: letterPrefs.language, tone: letterPrefs.tone, round, applicationId: id });
        if (!stillWriting(id)) return;
        const review = await runReviewer(ai, { facts, job, draft, applicationId: id, round });
        rounds.push({ round, pass: review.pass, scores: review.scores, problems: review.problems, changes: draft.changes, at: now() });
        if (!setAppIf(id, 'writing', { round, draft, review: { last: review, rounds } })) return;
        if (review.pass) {
          await producePdfs(id, { facts, draft });
          if (!setAppIf(id, 'writing', { status: 'queued', error: '' })) return;
          const recipient = recipientCheck(job);
          const injected = looksInjected(`${job.title}\n${job.description}`);
          if (autoSendAllowed(job) && job.applyEmail && recipient.trusted && !injected && canSendMore(db)) await send(id);
          else {
            const why = injected ? inbox.msg('injection_suspected') : autoSendAllowed(job) && job.applyEmail && !recipient.trusted ? inbox.msg(recipient.code, recipient.params) : '';
            inbox.add({ kind: 'ready', applicationId: id, code: 'ready', params: { title: job.title, company: job.company, round, why } });
          }
          return;
        }
        feedback = review.problems;
      }
      if (setAppIf(id, 'writing', { status: 'needs_you', error: inbox.msg('note_rounds', { rounds: maxRounds }) })) {
        inbox.add({ kind: 'review_failed', applicationId: id, code: 'review_failed', params: { title: job.title, rounds: maxRounds } });
      }
    } catch (error) {
      if (error instanceof LimitReached || error instanceof AiNotConfigured || error instanceof AiUnavailable) {
        if (!setAppIf(id, 'writing', { status: 'paused', error: error.message })) return;
        inbox.add({ kind: 'limit', applicationId: id, code: 'paused', params: { error: error.message } });
        // Everything else in the queue would hit the same wall.
        for (const other of queue.splice(0)) setAppIf(other, 'writing', { status: 'paused', error: error.message });
        return;
      }
      logAiError(db, 'pipeline', id, error);
      if (!setAppIf(id, 'writing', { status: 'failed', error: String(error?.message ?? error).slice(0, 500) })) return;
      inbox.add({ kind: 'failed', applicationId: id, code: 'app_failed', params: { error: String(error?.message ?? error).slice(0, 200) } });
    }
  }

  function autoSendAllowed(job) {
    const ids = (job.sources ?? []).map((s) => s.siteId);
    if (!ids.length) return false;
    return db.prepare(`SELECT COUNT(*) AS n FROM sites WHERE auto_send = 1 AND id IN (${ids.map(() => '?').join(',')})`).get(...ids).n > 0;
  }

  async function producePdfs(id, { facts, draft }) {
    const choice = getSetting(db, 'templates');
    const resumeTpl = getTemplate(db, choice.resume) ?? getTemplate(db, 'default-resume-html');
    const letterTpl = getTemplate(db, choice.letter) ?? getTemplate(db, 'default-letter-html');
    const data = documentData({ facts, draft, language: draft.language });
    // Every application carries the resume twice: in the posting's language and in the other one (French / English).
    const other = draft.language === 'fr' ? 'en' : 'fr';
    const altData = documentData({ facts, draft: { ...draft, resume: await translateResume(ai, draft.resume, other, id) }, language: other });
    mkdirSync(outDir, { recursive: true });
    const resumePath = path.join(outDir, `${id}-resume.pdf`);
    const letterPath = path.join(outDir, `${id}-letter.pdf`);
    writeFileSync(resumePath, await render(resumeTpl, data));
    writeFileSync(path.join(outDir, `${id}-resume-alt.pdf`), await render(resumeTpl, altData));
    writeFileSync(letterPath, await render(letterTpl, data));
    setApp(id, { pdf_path: resumePath, template_id: resumeTpl.id });
    return { resumePath, letterPath };
  }

  async function send(id, { force = false } = {}) {
    const app = getApplication(id);
    if (!app) return { error: 'not_found' };
    // PDFs exist only for a draft that passed review or that you edited yourself.
    if (!['queued', 'failed', 'form_open', 'needs_you'].includes(app.status) || !app.pdfPath) return { error: 'not_ready' };
    if (app.status === 'needs_you' && !app.review?.edited) return { error: 'edit_first' };
    if (!force && db.prepare('SELECT maybe_sent FROM applications WHERE id = ?').get(id).maybe_sent) return { error: 'maybe_sent' };
    if (!canSendMore(db)) {
      inbox.add({ kind: 'limit', applicationId: id, code: 'cap_reached' });
      return { error: 'daily_cap_reached' };
    }
    const job = getJob(db, app.jobId);
    const { facts } = getFacts(db);
    const letterPath = app.pdfPath.replace(/-resume\.pdf$/, '-letter.pdf');
    if (!setAppIf(id, app.status, { status: 'sending' })) return { error: 'not_ready' };
    try {
      if (job.applyUrl && !MANUAL_ONLY.has(atsOf(job.applyUrl)) && !warnedClosed.has(`send:${id}`)) {
        const live = await checkLive(job.applyUrl, { fetchImpl: liveFetch });
        if (live.live === false) { warnedClosed.add(`send:${id}`); setAppIf(id, 'sending', { status: app.status }); return { error: 'posting_closed', message: inbox.msg('note_closed', { reason: live.reason }) }; }
      }
      const altPath = app.pdfPath.replace(/-resume\.pdf$/, '-resume-alt.pdf');
      // Written before both languages existed: make the missing one now.
      if (!existsSync(altPath)) await producePdfs(id, { facts, draft: app.draft });
      if (job.applyEmail) {
        const sent = await sendEmail({ db, secrets, transportFactory: mailer, ...(composio ? { composio } : {}) }, { job, facts, draft: app.draft, pdfPath: app.pdfPath, altPdfPath: altPath, letterPdfPath: letterPath });
        // The Gmail thread lets the mailbox sync match the employer's reply to this application.
        db.prepare('UPDATE applications SET thread_id = ?, message_id = ? WHERE id = ?').run(sent?.threadId || null, sent?.messageId || null, id);
        markSent(id, 'email');
        return { status: 'sent', via: 'email' };
      }
      if (job.applyUrl) {
        // Fill what the facts answer, then hand the page to you ("Take control").
        // You check it, submit it on the site yourself, and press "I submitted it".
        const ats = atsOf(job.applyUrl);
        const entry = applyEntryUrl(job.applyUrl);
        await assertPublicUrl(entry);
        const page = await browser.newPage();
        await page.goto(entry, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
        // Workday needs an account; LinkedIn and Indeed forbid automation: those pages are opened for you, not filled.
        const result = MANUAL_ONLY.has(ats) ? { filled: 0, unknown: [], asked: [], manual: ats }
          : await prefillForm(page, { facts, draft: app.draft, pdfPath: app.pdfPath, letterPath }).catch(() => ({ filled: 0, unknown: [], asked: [] }));
        setAppIf(id, 'sending', { status: 'form_open', error: '' });
        // What you type into the fields we left to you is remembered for the next form that asks the same thing.
        const typed = new Map();
        const watcher = setInterval(async () => { for (const a of await readAnswers(page, result.asked).catch(() => [])) typed.set(a.question, a); }, 2000);
        watcher.unref?.();
        const session = takeover.open({
          page, kind: 'form', title: job.title, applicationId: id, actions: ['submitted', 'cancel'],
          reason: result.manual ? inbox.msg('tc_manual', { site: result.manual }) : inbox.msg('tc_form', { filled: result.filled, missing: result.unknown.join('; ') }),
          onFinish: async (outcome) => {
            clearInterval(watcher);
            if (outcome === 'submitted') {
              for (const a of await readAnswers(page, result.asked).catch(() => [])) typed.set(a.question, a);
              if (typed.size) learnAnswers(db, [...typed.values()]);
              markSent(id, 'form');
            } else setAppIf(id, 'form_open', { status: 'queued', error: inbox.msg(outcome === 'timeout' ? 'note_form_timeout' : 'note_form_closed') });
          },
        });
        return { status: 'form_open', takeoverId: session.id, filled: result.filled, unknown: result.unknown };
      }
      setAppIf(id, 'sending', { status: 'queued', error: inbox.msg('note_no_target') });
      return { error: 'no_apply_target' };
    } catch (error) {
      const unsure = Boolean(job.applyEmail) && /timed? ?out|ETIMEDOUT|ECONNRESET|socket (hang up|closed)/i.test(`${error?.code} ${error?.message}`);
      setAppIf(id, 'sending', { status: 'failed', error: unsure ? inbox.msg('note_maybe_sent') : String(error?.message ?? error).slice(0, 500), ...(unsure ? { maybe_sent: 1 } : {}) });
      return { error: String(error?.message ?? error) };
    }
  }

  function markSent(id, via = 'manual') {
    const app = getApplication(id);
    if (!app) return { error: 'not_found' };
    if (!['queued', 'form_open', 'failed', 'needs_you', 'sending'].includes(app.status)) return { error: 'not_ready' };
    if (!setAppIf(id, app.status, { status: 'sent', sent_via: via, sent_at: now(), error: '' })) return { error: 'not_ready' };
    updateJob(db, app.jobId, { state: 'applied' });
    return { application: getApplication(id) };
  }

  function reject(id) {
    const app = getApplication(id);
    if (!app) return { error: 'not_found' };
    if (app.status === 'sent') return { error: 'already_sent' };
    if (app.status === 'sending') return { error: 'busy' };
    if (!setAppIf(id, app.status, { status: 'rejected' })) return { error: 'busy' };
    return { application: getApplication(id) };
  }

  // You edit the draft by hand; the PDFs are rebuilt and it waits for approval.
  async function editDraft(id, draft) {
    const app = getApplication(id);
    if (!app) return { error: 'not_found' };
    if (app.status === 'sent') return { error: 'already_sent' };
    if (['writing', 'sending'].includes(app.status)) return { error: 'busy' };
    const { facts } = getFacts(db);
    const merged = { ...app.draft, ...draft, resume: { ...app.draft.resume, ...(draft.resume ?? {}) }, letter: { ...app.draft.letter, ...(draft.letter ?? {}) } };
    // Your edit is yours to send, but the code checks still run and show up as warnings.
    const job = getJob(db, app.jobId);
    const warnings = [...truthProblems(facts, merged, job), ...formatProblems(merged)];
    // The old PDFs go first: a failed or slow rebuild leaves nothing that could be sent.
    if (!setAppIf(id, app.status, { draft: merged, review: { ...app.review, edited: true, editWarnings: warnings }, pdf_path: null })) return { error: 'busy' };
    await producePdfs(id, { facts, draft: merged });
    setAppIf(id, app.status, { status: 'queued', error: '' });
    return { application: getApplication(id), warnings };
  }

  // After a search: start the loop for good matches that have no application yet.
  function autoStart() {
    const limits = getSetting(db, 'limits');
    // Unattended writing needs a spend cap; without one nothing starts by itself.
    if (limits.autoWrite === false || limits.dailySpend == null || !ai.configured('writer') || !ai.configured('reviewer')) return 0;
    const { facts } = getFacts(db);
    if (!facts.reviewed) return 0;
    const kinds = facts.kinds.length ? facts.kinds : ['job', 'internship'];
    const rows = db.prepare(`SELECT j.id FROM jobs j LEFT JOIN applications a ON a.job_id = j.id
      WHERE a.id IS NULL AND j.state IN ('new', 'saved') AND j.score >= ? AND j.kind IN (${kinds.map(() => '?').join(',')})
      ORDER BY j.score DESC LIMIT ?`).all(Number(limits.minScore) || 0, ...kinds, Math.min(Math.max(Number(limits.maxAutoStart) || 10, 1), 100));
    for (const r of rows) start(r.id);
    return rows.length;
  }

  // After a restart: unfinished writing continues; an interrupted send is never
  // retried on its own (the email may already have left); open forms are gone.
  function resumeAfterRestart() {
    for (const r of db.prepare('SELECT id, status FROM applications WHERE status IN (\'writing\', \'sending\', \'form_open\')').all()) {
      if (r.status === 'writing') enqueue(r.id);
      else if (r.status === 'sending') {
        setApp(r.id, { status: 'failed', error: inbox.msg('note_send_interrupted'), maybe_sent: 1 });
        inbox.add({ kind: 'failed', applicationId: r.id, code: 'send_interrupted' });
      } else setApp(r.id, { status: 'queued', error: inbox.msg('note_form_restart') });
    }
  }

  function resumePaused() {
    const ids = db.prepare("SELECT id FROM applications WHERE status = 'paused'").all().map((r) => r.id);
    for (const id of ids) { setApp(id, { status: 'writing', error: '' }); enqueue(id); }
    return ids.length;
  }

  return { start, send, markSent, reject, editDraft, autoStart, resumeAfterRestart, resumePaused, getApplication, idle: () => idle, queued: () => [...queue] };
}

export function listApplications(db, { status } = {}) {
  const sql = `SELECT a.*, j.title AS job_title, j.company AS job_company, j.apply_email, j.apply_url, j.score
    FROM applications a JOIN jobs j ON j.id = a.job_id ${status ? 'WHERE a.status = ?' : ''} ORDER BY a.updated_at DESC LIMIT 500`;
  return (status ? db.prepare(sql).all(status) : db.prepare(sql).all()).map((row) => ({
    ...rowToApp(row), jobTitle: row.job_title, jobCompany: row.job_company, applyEmail: row.apply_email, applyUrl: row.apply_url, score: row.score,
  }));
}

function rowToApp(row) {
  return {
    id: row.id, jobId: row.job_id, status: row.status, round: row.round, draft: parseJson(row.draft, {}),
    review: parseJson(row.review, {}), pdfPath: row.pdf_path, error: row.error, sentVia: row.sent_via, sentAt: row.sent_at,
    createdAt: row.created_at, updatedAt: row.updated_at, threadId: row.thread_id ?? null,
  };
}

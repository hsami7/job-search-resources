// HTTP API. One small route table; every write checks the Origin.
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import { checkAccess, hostOf, isLocalRequest, logout, requireSameOrigin, signIn } from './auth.js';
import { disposition, readBody, readJson, sendFile, sendJson, serveStatic } from './http.js';
import { verifyEvents, listEvents } from './events.js';
import { getFacts, normalizeFacts, saveFacts } from './facts.js';
import { MAX_RESUME_BYTES, latestResume, storeResume } from './resume.js';
import { importPosting } from './import.js';
import { prepSheet, writeFollowUp } from './agents/coach.js';
import { DEFAULT_RUN, composioLink, gmailStatus } from './composio.js';
import { EFFORTS } from './cli-ai.js';
import { semanticFit } from './agents/fit.js';
import { CODES } from '../web/countries.js';
import { atsScore, factsText } from './ats.js';
import { translateResume } from './agents/translate.js';
import { coachChat, fixResume, mergeFacts, reviewResume, unknownNumbers } from './agents/studio.js';
import { funnel } from './stats.js';
import { buildIcs } from './calendar.js';
import { skillGap } from './scoring.js';
import { JOB_STATES, deleteJob, dueFollowUps, getJob, listJobs, rescoreAll, updateJob, upsertPosting } from './jobs.js';
import { allSettings, getSetting, setSetting } from './settings.js';
import { AiNotConfigured, LimitReached, PROVIDER_PRESETS, deleteProvider, listProviders, saveProvider, spentToday } from './ai.js';
import { deleteSite, getSite, listSites, saveSite, searchSite, siteFromInput } from './sites/index.js';
import { deleteTemplate, documentData, getTemplate, listTemplates, render, renderPdf, saveTemplate } from './templates.js';
import { listApplications, APP_STATUSES } from './agents/pipeline.js';
import { createSearchQueue, listSearches, runSearch } from './agents/scout.js';
import { parseResume } from './agents/parse.js';
import { documentName, recipientCheck, sentToday } from './agents/sender.js';

const SAMPLE = normalizeFacts({
  contact: { name: 'Sample Person', email: 'sample@example.com', phone: '+000 000 000', city: 'Your city' }, headline: 'This is an example: fill your profile to see yours',
  summary: 'A short profile of two or three lines about what you do and what you want.',
  experience: [{ title: 'Job title', company: 'Company', start: '2025', end: '2026', bullets: ['What you built or changed, and the result.', 'A second line that starts with a verb.'] }],
  education: [{ degree: 'Degree', school: 'School', start: '2022', end: '2025' }], skills: ['Skill one', 'Skill two', 'Skill three'], languages: [{ name: 'English', level: 'good' }],
});

export function createApp(ctx) {
  const { db, ai, secrets, browser, inbox, pipeline, mailbox, takeover, push, webDir, artifactsDir, access, log = defaultLog } = ctx;
  const searchQueue = ctx.searchQueue ?? createSearchQueue();
  const importFetch = ctx.fetchImpl; // tests only; production fetches with the address guard
  const searches = new Map(); // live progress of running searches

  const routes = [];
  const route = (method, pattern, handler, { write = method !== 'GET' } = {}) => routes.push({ method, pattern, handler, write });

  // --- status ---------------------------------------------------------------
  route('GET', /^\/api\/health$/, () => {
    const chain = verifyEvents(db);
    return [chain.ok ? 200 : 503, { ok: chain.ok, app: 'jobpilot', version: 2, host: os.hostname(), events: chain }];
  });
  route('GET', /^\/api\/state$/, (req) => {
    const count = (status) => Number(db.prepare('SELECT COUNT(*) AS n FROM applications WHERE status = ?').get(status).n);
    return [200, {
      inbox: inbox.count(),
      applications: Object.fromEntries(APP_STATUSES.map((s) => [s, count(s)])),
      jobs: Number(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n),
      spentToday: spentToday(db), sentToday: sentToday(db), limits: getSetting(db, 'limits'),
      ai: { scout: ai.configured('scout'), writer: ai.configured('writer'), reviewer: ai.configured('reviewer') },
      factsReviewed: getFacts(db).facts.reviewed,
      followUpsDue: dueFollowUps(db).length,
      warnings: stateWarnings(),
      local: isLocalRequest(req),
      browserOpen: browser.isOpen(),
      runningSearches: [...searches.values()],
    }];
  });

  // --- facts and resume -----------------------------------------------------
  route('GET', /^\/api\/facts$/, () => [200, getFacts(db)]);
  route('PUT', /^\/api\/facts$/, async (req) => {
    const body = await readJson(req);
    const result = saveFacts(db, { facts: body.facts, version: body.version });
    if (result.status === 'conflict') return [409, { error: 'version_conflict', current: result.current }];
    rescoreAll(db, { facts: result.facts, weights: getSetting(db, 'weights') });
    return [200, result];
  });
  route('POST', /^\/api\/facts\/parse$/, async (req) => {
    const body = await readJson(req);
    const stored = latestResume(db);
    const text = String(body.text ?? '').trim() || stored?.text || '';
    if (!text) return stored ? [422, { error: 'resume_has_no_text' }] : [422, { error: 'no_resume_text', message: 'Upload a resume or paste its text first.' }];
    return [200, { facts: await parseResume(ai, text) }];
  });
  route('POST', /^\/api\/resume$/, async (req) => {
    let filename;
    try { filename = decodeURIComponent(String(req.headers['x-filename'] ?? '')); } catch { return [400, { error: 'bad_filename' }]; }
    if (Number(req.headers['content-length'] ?? 0) > MAX_RESUME_BYTES) return [413, { error: 'file_too_large' }];
    const result = await storeResume(db, { buffer: await readBody(req, MAX_RESUME_BYTES + 1), filename, artifactsDir });
    if (result.status === 'invalid') return [422, { error: result.error }];
    return [200, { resume: result.resume, preview: result.text.slice(0, 2000) }];
  });
  route('GET', /^\/api\/resume$/, () => {
    const r = latestResume(db);
    return [200, { resume: r ? { sha256: r.sha256, filename: r.filename, bytes: r.bytes, storedAt: r.stored_at, chars: r.text.length } : null }];
  });
  route('GET', /^\/api\/resume\/file$/, (req, res) => {
    const r = latestResume(db);
    if (!r) return [404, { error: 'not_found' }];
    sendFile(res, r.path, { filename: r.filename, contentType: r.content_type });
    return null;
  });

  // --- resume studio ----------------------------------------------------------
  const studioText = (source) => (source === 'file' ? latestResume(db)?.text ?? '' : factsText(getFacts(db).facts));
  const chatLog = () => getSetting(db, 'studioChat') ?? [];
  route('POST', /^\/api\/studio\/score$/, async (req) => {
    const body = await readJson(req);
    const text = studioText(body.source);
    return text.trim() ? [200, atsScore(text, String(body.job ?? '').slice(0, 20_000))] : [422, { error: 'no_resume_text' }];
  });
  route('POST', /^\/api\/studio\/review$/, async (req) => {
    const body = await readJson(req);
    const text = studioText(body.source);
    return text.trim() ? [200, await reviewResume(ai, { text, jobText: String(body.job ?? '') })] : [422, { error: 'no_resume_text' }];
  });
  // Read the uploaded file into the profile: only adds and updates, and you can still edit it all under Profile.
  route('POST', /^\/api\/studio\/fix$/, async (req) => {
    const { job = '' } = await readJson(req);
    const { facts, version } = getFacts(db);
    const before = atsScore(factsText(facts), job);
    const fixed = await fixResume(ai, { facts, jobText: job, lost: before.parts.filter((p) => p.points < p.max).map((p) => p.id) });
    setSetting(db, 'studioFix', { facts: fixed.facts, version });
    return [200, { changes: fixed.changes, before: before.score, after: atsScore(factsText(fixed.facts), job).score }];
  });
  route('POST', /^\/api\/studio\/fix\/apply$/, () => {
    const fix = getSetting(db, 'studioFix');
    // The stored version makes this fail if the profile was edited after the rewrite.
    const saved = fix ? saveFacts(db, fix) : null;
    return saved?.status === 'ok' ? [200, saved] : [409, { error: 'version_conflict' }];
  });
  route('POST', /^\/api\/studio\/import$/, async () => {
    const text = latestResume(db)?.text;
    if (!text) return [422, { error: 'no_resume_text' }];
    const parsed = await parseResume(ai, text);
    const { facts, version } = getFacts(db);
    // A hand-edited entry wins over what the file says: the file only fills what is missing.
    const m = mergeFacts(parsed, facts);
    const read = Object.fromEntries(['contact', 'headline', 'summary', 'targetTitles', 'skills', 'experience', 'education', 'projects', 'certificates', 'languages'].map((k) => [k, m[k]]));
    const saved = saveFacts(db, { facts: { ...facts, ...read, reviewed: false }, version });
    return saved.status === 'ok' ? [200, saved] : [409, { error: 'version_conflict' }];
  });
  route('GET', /^\/api\/studio\/chat$/, () => [200, { messages: chatLog() }]);
  route('DELETE', /^\/api\/studio\/chat$/, () => { setSetting(db, 'studioChat', []); return [204, null]; });
  route('POST', /^\/api\/studio\/chat$/, async (req) => {
    const message = String((await readJson(req)).message ?? '').trim().slice(0, 4000);
    if (!message) return [422, { error: 'message_required' }];
    const { facts } = getFacts(db);
    const resumeText = latestResume(db)?.text ?? '';
    const history = chatLog();
    const { reply, add } = await coachChat(ai, { facts, resumeText, history, message });
    const known = [JSON.stringify(facts), resumeText, message, ...history.filter((m) => m.role === 'you').map((m) => m.text)].join(' ');
    const messages = [...chatLog(), { role: 'you', text: message }, { role: 'coach', text: reply, add, unknown: add ? unknownNumbers(add, known) : [] }].slice(-60);
    setSetting(db, 'studioChat', messages);
    return [200, { messages }];
  });
  route('POST', /^\/api\/studio\/apply$/, async (req) => {
    const index = Number((await readJson(req)).index);
    const messages = chatLog();
    const item = messages[index];
    if (!item?.add || item.added) return [404, { error: 'not_found' }];
    const { facts, version } = getFacts(db);
    const saved = saveFacts(db, { facts: mergeFacts(facts, item.add), version });
    if (saved.status !== 'ok') return [409, { error: 'version_conflict' }];
    item.added = true;
    setSetting(db, 'studioChat', messages);
    rescoreAll(db, { facts: saved.facts, weights: getSetting(db, 'weights') });
    return [200, { facts: saved.facts }];
  });
  // One model call per language and version of the profile; after that it comes from the store.
  async function inLanguage(resume, lang) {
    const hash = createHash('sha256').update(JSON.stringify(resume)).digest('hex');
    const store = getSetting(db, 'resumeTranslations') ?? {};
    if (store[lang]?.hash === hash) return store[lang].resume;
    const translated = await translateResume(ai, resume, lang);
    setSetting(db, 'resumeTranslations', { ...(getSetting(db, 'resumeTranslations') ?? {}), [lang]: { hash, resume: translated } });
    return translated;
  }
  const profileDocument = async (url) => {
    const template = getTemplate(db, url.searchParams.get('template'));
    if (!template || template.kind !== 'resume') return null;
    let { facts } = getFacts(db);
    // An empty profile would print a blank page: the preview shows a made-up person instead, never the download.
    const empty = !facts.contact.name && !facts.experience.length && !facts.education.length;
    if (empty) facts = SAMPLE;
    const lang = url.searchParams.get('lang');
    const { headline, summary, experience, education, projects, certificates, languages } = facts;
    let resume = { headline, summary, skills: facts.skills.map((s) => s.name), experience, education, projects, certificates, languages };
    if (!empty && (lang === 'en' || lang === 'fr')) resume = await inLanguage(resume, lang);
    const data = documentData({ facts, draft: { resume }, language: lang });
    return { template, data, empty };
  };
  route('GET', /^\/api\/studio\/preview$/, async (req, res, url) => {
    const doc = await profileDocument(url);
    if (!doc || doc.template.format !== 'html') return [404, { error: 'not_found' }];
    // A template is a file you may have uploaded: no scripts, nothing loaded from anywhere.
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox allow-same-origin" });
    res.end(render(doc.template.body, doc.data).replace('<style>', '<style>html{background:#fff;padding:24px}'));
    return null;
  });
  route('GET', /^\/api\/studio\/resume\.pdf$/, async (req, res, url) => {
    const doc = await profileDocument(url);
    if (!doc) return [404, { error: 'not_found' }];
    if (doc.empty) return [422, { error: 'profile_empty' }];
    const pdf = await renderPdf(doc.template, doc.data);
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': disposition('attachment', documentName(doc.data.contact.name, 'CV', ['en', 'fr'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : '')), 'cache-control': 'no-store' });
    res.end(pdf);
    return null;
  });

  // --- jobs -----------------------------------------------------------------
  route('GET', /^\/api\/jobs$/, (req, res, url) => [200, listJobs(db, Object.fromEntries(url.searchParams))]);
  route('POST', /^\/api\/jobs$/, async (req) => {
    const body = await readJson(req);
    const result = upsertPosting(db, 'manual', body.job ?? {}, { facts: getFacts(db).facts, weights: getSetting(db, 'weights') });
    if (!result) return [422, { error: 'title_required' }];
    return [200, result];
  });
  route('POST', /^\/api\/jobs\/import$/, async (req) => {
    const result = await importPosting(db, { url: (await readJson(req)).url, facts: getFacts(db).facts, weights: getSetting(db, 'weights'), fetchImpl: importFetch });
    return result.error ? [422, result] : [200, result];
  });
  route('GET', /^\/api\/jobs\/([\w-]+)$/, (req, res, url, [id]) => {
    const job = getJob(db, id);
    if (!job) return [404, { error: 'not_found' }];
    const app = db.prepare('SELECT id FROM applications WHERE job_id = ?').get(id);
    return [200, { job, gap: skillGap(getFacts(db).facts, job), applicationId: app?.id ?? null, events: listEvents(db, { entityId: id, limit: 50 }) }];
  });
  route('PATCH', /^\/api\/jobs\/([\w-]+)$/, async (req, res, url, [id]) => {
    const body = await readJson(req);
    const result = updateJob(db, id, { state: body.state, notes: body.notes });
    if (result.error === 'not_found') return [404, result];
    if (result.error) return [422, { ...result, allowed: JOB_STATES }];
    return [200, result];
  });
  route('DELETE', /^\/api\/jobs\/([\w-]+)$/, (req, res, url, [id]) => (deleteJob(db, id) ? [204, null] : [404, { error: 'not_found' }]));
  route('POST', /^\/api\/jobs\/([\w-]+)\/followup$/, async (req, res, url, [id]) => {
    const job = getJob(db, id);
    if (!job) return [404, { error: 'not_found' }];
    const body = await readJson(req);
    return [200, await writeFollowUp(ai, { facts: getFacts(db).facts, job, kind: body.kind === 'thanks' ? 'thanks' : 'followup', language: body.language })];
  });
  route('POST', /^\/api\/jobs\/([\w-]+)\/fit$/, async (req, res, url, [id]) => {
    const job = getJob(db, id);
    if (!job) return [404, { error: 'not_found' }];
    const result = await semanticFit(ai, { facts: getFacts(db).facts, job });
    return result.error ? [422, result] : [200, result];
  });
  route('GET', /^\/api\/stats$/, () => [200, funnel(db)]);
  route('POST', /^\/api\/jobs\/([\w-]+)\/prep$/, async (req, res, url, [id]) => {
    const job = getJob(db, id);
    if (!job) return [404, { error: 'not_found' }];
    return [200, await prepSheet(ai, { facts: getFacts(db).facts, job })];
  });
  route('POST', /^\/api\/jobs\/([\w-]+)\/apply$/, async (req, res, url, [id]) => {
    const body = await readJson(req);
    const result = pipeline.start(id, { force: Boolean(body.force) });
    return result.error ? [409, result] : [202, result];
  });

  // --- search ---------------------------------------------------------------
  route('POST', /^\/api\/search$/, async (req) => {
    const body = await readJson(req);
    const query = String(body.query ?? '').trim().slice(0, 200);
    if (!query) return [422, { error: 'query_required' }];
    const kind = ['job', 'internship', 'any'].includes(body.kind) ? body.kind : 'any';
    const enabled = listSites(db).filter((s) => s.enabled).length;
    if (!enabled && !body.siteIds) return [422, { error: 'no_sites_enabled', message: 'Turn on at least one site in Sites.' }];
    const countries = [...new Set(Array.isArray(body.countries) ? body.countries : [])].filter((c) => CODES.includes(c)).slice(0, 20);
    const key = randomUUID();
    const queued = searchQueue.busy();
    searches.set(key, { query, status: queued ? 'queued' : 'running', site: '' });
    if (queued) inbox.add({ kind: 'search_queued', code: 'search_queued', params: { query }, silent: true });
    searchQueue.add(query, () => runSearch({ db, deps: { ai, browser, inbox, takeover, searchQueue }, query, location: String(body.location ?? '').slice(0, 100), countries, kind, siteIds: body.siteIds,
      onProgress: (p) => searches.set(key, { query, status: 'running', site: p.site }) }))
      .then(({ summary }) => {
        const started = pipeline.autoStart();
        inbox.add({ kind: 'search_done', code: 'search_done', params: { query, found: summary.found, created: summary.created, started } });
      })
      .catch((error) => inbox.add({ kind: 'failed', code: 'search_failed', params: { query, error: error.message } }))
      .finally(() => searches.delete(key));
    return [202, { status: queued ? 'queued' : 'started' }];
  });
  route('GET', /^\/api\/searches$/, () => [200, { searches: listSearches(db), running: [...searches.values()] }]);

  // --- applications ---------------------------------------------------------
  route('GET', /^\/api\/applications$/, (req, res, url) => {
    const status = url.searchParams.get('status') || undefined;
    if (status && !APP_STATUSES.includes(status)) return [400, { error: 'invalid_status', allowed: APP_STATUSES }];
    return [200, { applications: listApplications(db, { status }) }];
  });
  route('GET', /^\/api\/applications\/([\w-]+)$/, (req, res, url, [id]) => {
    const app = pipeline.getApplication(id);
    if (!app) return [404, { error: 'not_found' }];
    const runs = db.prepare('SELECT agent, model, round, tokens_in, tokens_out, cost, result, created_at FROM agent_runs WHERE application_id = ? ORDER BY id').all(id);
    const job = getJob(db, app.jobId);
    const check = job.applyEmail ? recipientCheck(job) : null;
    return [200, { application: app, job, runs, recipient: check ? { email: job.applyEmail, ...check, reason: inbox.msg(check.code, check.params) } : null }];
  });
  route('POST', /^\/api\/applications\/([\w-]+)\/(approve|reject|sent|retry)$/, async (req, res, url, [id, action]) => {
    if (action === 'approve') {
      const result = await pipeline.send(id, { force: (await readJson(req)).force === true });
      return [result.error ? 409 : 200, result];
    }
    if (action === 'reject') return wrap(pipeline.reject(id));
    if (action === 'sent') return wrap(pipeline.markSent(id, 'manual'));
    const app = pipeline.getApplication(id);
    if (!app) return [404, { error: 'not_found' }];
    return wrap(pipeline.start(app.jobId, { force: true }));
  });
  // Mail tracking (Composio Gmail): status, manual sync, mail of one application.
  route('GET', /^\/api\/mail\/status$/, () => {
    const mail = getSetting(db, 'mail');
    return [200, { provider: mail.provider, syncMinutes: mail.syncMinutes, lastSync: mail.lastSync }];
  });
  route('GET', /^\/api\/mail\/connection$/, async () => [200, await gmailStatus(ctx.composioRun ?? DEFAULT_RUN)]);
  route('POST', /^\/api\/mail\/connect$/, async () => {
    try { return [200, { url: await (ctx.composioLink ?? composioLink)() }]; } catch (error) { return [502, { error: 'mail_connect_failed', detail: String(error.message).slice(0, 300) }]; }
  });
  route('POST', /^\/api\/mail\/sync$/, async () => {
    try { return [200, await mailbox.sync()]; } catch (error) { return [502, { error: 'mail_sync_failed', detail: String(error.message).slice(0, 300) }]; }
  });
  route('GET', /^\/api\/applications\/([\w-]+)\/mail$/, (req, res, url, [id]) => [200, { messages: mailbox.list(id) }]);
  route('PUT', /^\/api\/applications\/([\w-]+)\/draft$/, async (req, res, url, [id]) => wrap(await pipeline.editDraft(id, (await readJson(req)).draft ?? {})));
  route('GET', /^\/api\/applications\/([\w-]+)\/(resume|resume-alt|letter)\.pdf$/, (req, res, url, [id, which]) => {
    const app = pipeline.getApplication(id);
    if (!app?.pdfPath) return [404, { error: 'not_found' }];
    const file = app.pdfPath.replace(/-resume\.pdf$/, `-${which}.pdf`);
    const main = app.draft?.language === 'fr' ? 'fr' : 'en';
    const language = which === 'resume-alt' ? (main === 'fr' ? 'en' : 'fr') : main;
    sendFile(res, file, { filename: documentName(getFacts(db).facts.contact.name, which === 'letter' ? 'Letter' : 'CV', language), contentType: 'application/pdf' });
    return null;
  });
  route('POST', /^\/api\/pipeline\/resume$/, () => [200, { resumed: pipeline.resumePaused() }]);

  // --- sites ----------------------------------------------------------------
  route('GET', /^\/api\/sites$/, () => [200, { sites: listSites(db) }]);
  route('POST', /^\/api\/sites$/, async (req) => {
    const result = saveSite(db, (await readJson(req)).site ?? {});
    return result.error ? [422, result] : [200, result];
  });
  route('DELETE', /^\/api\/sites\/([\w-]+)$/, (req, res, url, [id]) => (deleteSite(db, id) ? [204, null] : [404, { error: 'not_found' }]));
  route('POST', /^\/api\/sites\/test$/, async (req) => {
    // Test a site as typed in the form, before (or without) saving it.
    const body = await readJson(req);
    const saved = siteFromInput(body.site ?? {});
    if (saved.error) return [422, saved];
    try {
      // A test only reports; it never opens take-control pages or Inbox items.
      const postings = await searchSite(saved, { query: String(body.query ?? 'developer'), location: String(body.location ?? ''), max: 10 }, { ai, browser });
      return [200, { postings: postings.slice(0, 10).map((p) => ({ title: p.title, company: p.company, location: p.location, url: p.url })) }];
    } catch (error) {
      return [200, { error: String(error?.message ?? error) }];
    }
  });
  // Open a site in the shared browser and hand it to you (sign in, pass a check).
  route('POST', /^\/api\/sites\/([\w-]+)\/login$/, async (req, res, url, [id]) => {
    const site = getSite(db, id);
    if (!site) return [404, { error: 'not_found' }];
    const target = site.config.loginUrl || (site.config.searchUrl ? new URL(site.config.searchUrl.replace(/\{\w+\}/g, '')).origin : '');
    if (!/^https?:\/\//.test(target)) return [422, { error: 'no_login_url' }];
    const page = await browser.openLogin(target, savedLogin(id));
    const session = takeover.open({ page, kind: 'login', title: site.name, siteId: id, notify: false, reason: inbox.msg('tc_login') });
    return [200, { takeoverId: session.id }];
  });

  // --- take control -----------------------------------------------------------
  route('GET', /^\/api\/takeovers$/, () => [200, { sessions: takeover.list(), desktopUrl: getSetting(db, 'desktopUrl') }]);
  route('GET', /^\/api\/takeovers\/([\w-]+)$/, (req, res, url, [id]) => {
    const session = takeover.get(id);
    return session ? [200, { session, desktopUrl: getSetting(db, 'desktopUrl') }] : [404, { error: 'not_found' }];
  });
  route('GET', /^\/api\/takeovers\/([\w-]+)\/stream$/, async (req, res, url, [id]) => ((await takeover.stream(id, req, res)) ? null : [404, { error: 'not_found' }]));
  route('POST', /^\/api\/takeovers\/([\w-]+)\/input$/, async (req, res, url, [id]) => {
    const result = await takeover.input(id, await readJson(req, 16 * 1024));
    return result.error === 'not_found' ? [404, result] : result.error ? [422, result] : [200, result];
  });
  route('POST', /^\/api\/takeovers\/([\w-]+)\/finish$/, async (req, res, url, [id]) => {
    const result = await takeover.finish(id, String((await readJson(req)).result ?? 'done'));
    return result.error ? [404, result] : [200, result];
  });
  route('POST', /^\/api\/browser\/close$/, async () => { await browser.close(); return [200, { closed: true }]; });

  // --- AI providers ---------------------------------------------------------
  route('GET', /^\/api\/providers$/, () => [200, { providers: listProviders(db, secrets), presets: PROVIDER_PRESETS }]);
  route('POST', /^\/api\/providers$/, async (req) => {
    const result = saveProvider(db, secrets, (await readJson(req)).provider ?? {});
    return result.error ? [422, result] : [200, result];
  });
  route('DELETE', /^\/api\/providers\/([\w-]+)$/, (req, res, url, [id]) => (deleteProvider(db, id) ? [204, null] : [404, { error: 'not_found' }]));
  route('POST', /^\/api\/providers\/([\w-]+)\/test$/, async (req, res, url, [id]) => [200, await ai.test(id, String((await readJson(req)).model ?? ''))]);
  route('GET', /^\/api\/usage$/, () => [200, {
    spentToday: spentToday(db),
    runs: db.prepare('SELECT agent, model, round, tokens_in AS tokensIn, tokens_out AS tokensOut, cost, result, created_at AS at FROM agent_runs ORDER BY id DESC LIMIT 100').all(),
  }]);

  route('GET', /^\/api\/calendar\.ics$/, (req, res) => {
    const ics = buildIcs(listJobs(db, { limit: 500 }).jobs);
    res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="jobpilot.ics"', 'cache-control': 'no-store' });
    res.end(ics);
    return null;
  });
  route('GET', /^\/api\/followups$/, () => [200, { jobs: dueFollowUps(db) }]);

  // --- this device: sign out, push notifications ----------------------------
  route('POST', /^\/api\/logout$/, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': logout(db, req), 'clear-site-data': '"cache", "storage"' });
    res.end('{"ok":true}');
    return null;
  });
  // The phone sign-in link, shown only on the PC itself.
  route('GET', /^\/api\/access$/, (req) => {
    if (!isLocalRequest(req)) return [403, { error: 'only_on_the_pc' }];
    return [200, { hosts: access ? [...access.hosts] : [], token: access?.token ?? null, publicUrl: access?.publicUrl ?? '' }];
  });
  route('GET', /^\/api\/push\/key$/, () => [200, { publicKey: push.publicKey(), devices: push.devices() }]);
  route('POST', /^\/api\/push\/subscribe$/, async (req) => {
    const result = push.subscribe((await readJson(req, 8 * 1024)).subscription);
    return result.error ? [422, result] : [200, result];
  });
  route('POST', /^\/api\/push\/unsubscribe$/, async (req) => [200, push.unsubscribe(String((await readJson(req)).endpoint ?? ''))]);
  route('POST', /^\/api\/push\/test$/, async () => [200, await push.send({ body: inbox.msg('push_test'), url: '/#/inbox' })]);

  // --- settings, templates, inbox, history -----------------------------------
  route('GET', /^\/api\/settings$/, () => [200, { settings: publicSettings() }]);
  route('PUT', /^\/api\/settings$/, async (req) => {
    const input = (await readJson(req)).settings ?? {};
    const result = applySettings(input);
    if (result.error) return [422, result];
    // A raised cap or a newly chosen model lets paused applications continue.
    if (input.limits || input.agents) pipeline.resumePaused();
    return [200, { settings: publicSettings() }];
  });
  route('GET', /^\/api\/templates$/, () => [200, { templates: listTemplates(db) }]);
  route('GET', /^\/api\/templates\/([\w-]+)$/, (req, res, url, [id]) => {
    const t = getTemplate(db, id);
    return t ? [200, { template: { ...t, builtin: Boolean(t.builtin) } }] : [404, { error: 'not_found' }];
  });
  route('POST', /^\/api\/templates$/, async (req) => {
    const result = saveTemplate(db, (await readJson(req, 600_000)).template ?? {});
    return result.error ? [422, result] : [200, result];
  });
  route('DELETE', /^\/api\/templates\/([\w-]+)$/, (req, res, url, [id]) => wrap(deleteTemplate(db, id)));
  route('GET', /^\/api\/inbox$/, (req, res, url) => [200, { items: inbox.list({ open: url.searchParams.get('all') !== '1' }) }]);
  route('POST', /^\/api\/inbox\/([\w-]+)\/answer$/, async (req, res, url, [id]) => (inbox.answer(id, (await readJson(req)).answer) ? [200, { ok: true }] : [404, { error: 'not_found' }]));
  route('GET', /^\/api\/events$/, (req, res, url) => [200, { events: listEvents(db, { entityId: url.searchParams.get('entityId') || undefined }) }]);

  // --- helpers --------------------------------------------------------------
  // A spend cap is useless when a chosen model has no price.
  function stateWarnings() {
    const out = [];
    if (getSetting(db, 'limits').dailySpend == null) return out;
    const agents = getSetting(db, 'agents');
    const providers = listProviders(db, secrets);
    for (const [name, choice] of Object.entries(agents)) {
      const model = providers.find((p) => p.id === choice.providerId)?.models.find((m) => m.id === choice.model);
      if (providers.find((p) => p.id === choice.providerId)?.format.endsWith('-cli')) continue;
      if (choice.model && (!model || (!model.inPrice && !model.outPrice))) out.push({ code: 'price_missing', agent: name, model: choice.model });
    }
    return out;
  }

  function wrap(result) {
    if (result?.error === 'not_found') return [404, result];
    if (result?.error) return [409, result];
    return [200, result];
  }

  function savedLogin(siteId) {
    const saved = getSetting(db, 'savedPasswords');
    const item = saved.enabled ? saved.items?.[siteId] : null;
    if (!item?.passEnc) return null;
    try { return { username: item.username, password: secrets.open(item.passEnc) }; } catch { return null; }
  }

  function publicSettings() {
    const s = allSettings(db);
    const { passEnc, ...smtp } = s.smtp;
    const { push: pushSettings, ...rest } = s;
    return {
      ...rest,
      pushDevices: (pushSettings?.subscriptions ?? []).length,
      smtp: { ...smtp, hasPassword: Boolean(passEnc) },
      savedPasswords: {
        enabled: Boolean(s.savedPasswords.enabled),
        items: Object.fromEntries(Object.entries(s.savedPasswords.items ?? {}).map(([k, v]) => [k, { username: v.username, hasPassword: Boolean(v.passEnc) }])),
      },
    };
  }

  function applySettings(input) {
    const num = (v, min, max) => (v === null || v === '' || v === undefined ? null : Math.min(Math.max(Number(v), min), max));
    if (input.language !== undefined) {
      if (!['en', 'fr', 'ar'].includes(input.language)) return { error: 'invalid_language' };
      setSetting(db, 'language', input.language);
    }
    if (input.schedule) {
      const time = String(input.schedule.time ?? '');
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: 'invalid_time' };
      const queries = (Array.isArray(input.schedule.queries) ? input.schedule.queries : []).slice(0, 20)
        .map((q) => ({ query: String(q?.query ?? '').trim().slice(0, 200), location: String(q?.location ?? '').slice(0, 100), kind: ['job', 'internship', 'any'].includes(q?.kind) ? q.kind : 'any' }))
        .filter((q) => q.query);
      setSetting(db, 'schedule', { enabled: Boolean(input.schedule.enabled) && Boolean(time), time, queries });
    }
    if (input.limits) {
      const l = input.limits;
      const spend = num(l.dailySpend, 0, 10_000);
      const apps = num(l.dailyApplications, 0, 1000);
      if (Number.isNaN(spend) || Number.isNaN(apps)) return { error: 'invalid_limits' };
      setSetting(db, 'limits', {
        dailySpend: spend, dailyApplications: apps == null ? null : Math.round(apps),
        maxRounds: Math.round(num(l.maxRounds, 1, 20) ?? 5), minScore: Math.round(num(l.minScore, 0, 100) ?? 60), autoWrite: l.autoWrite !== false,
        maxAutoStart: Math.round(num(l.maxAutoStart, 1, 100) ?? 10),
        dailyCliCalls: l.dailyCliCalls === undefined ? getSetting(db, 'limits').dailyCliCalls : num(l.dailyCliCalls, 0, 10_000),
      });
    }
    if (input.agents) {
      const agents = getSetting(db, 'agents');
      for (const name of ['scout', 'writer', 'reviewer']) {
        if (input.agents[name]) agents[name] = { providerId: String(input.agents[name].providerId ?? ''), model: String(input.agents[name].model ?? '').slice(0, 120), effort: EFFORTS.includes(input.agents[name].effort) ? input.agents[name].effort : '' };
      }
      setSetting(db, 'agents', agents);
    }
    if (input.desktopUrl !== undefined) {
      const link = String(input.desktopUrl ?? '').trim();
      if (link && !/^https?:\/\//.test(link)) return { error: 'invalid_desktop_url' };
      setSetting(db, 'desktopUrl', link.slice(0, 500));
    }
    if (input.letter) {
      setSetting(db, 'letter', { language: ['auto', 'en', 'fr'].includes(input.letter.language) ? input.letter.language : 'auto', tone: String(input.letter.tone ?? 'formal').slice(0, 40) || 'formal' });
    }
    if (input.templates) {
      const resume = getTemplate(db, input.templates.resume);
      const letter = getTemplate(db, input.templates.letter);
      if ((resume && resume.kind !== 'resume') || (letter && letter.kind !== 'letter')) return { error: 'template_kind_mismatch' };
      setSetting(db, 'templates', { resume: resume?.id ?? 'default-resume-html', letter: letter?.id ?? 'default-letter-html' });
    }
    if (input.alerts) setSetting(db, 'alerts', { minScore: Math.min(Math.max(Math.round(Number(input.alerts.minScore) || 0), 0), 100) });
    if (input.blacklist) {
      const clean = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 200);
      setSetting(db, 'blacklist', { companies: clean(input.blacklist.companies), keywords: clean(input.blacklist.keywords) });
      rescoreAll(db, { facts: getFacts(db).facts, weights: getSetting(db, 'weights') });
    }
    if (input.weights) {
      const w = Object.fromEntries(['skills', 'title', 'location', 'contract', 'salary'].map((k) => [k, Math.min(Math.max(Number(input.weights[k]) || 0, 0), 100)]));
      setSetting(db, 'weights', w);
      rescoreAll(db, { facts: getFacts(db).facts, weights: w });
    }
    if (input.mail) {
      const current = getSetting(db, 'mail');
      if (input.mail.provider !== undefined && !['smtp', 'composio'].includes(input.mail.provider)) return { error: 'invalid_mail' };
      setSetting(db, 'mail', { ...current, provider: input.mail.provider ?? current.provider, syncMinutes: Math.round(num(input.mail.syncMinutes, 5, 1440) ?? current.syncMinutes) });
    }
    if (input.smtp) {
      const current = getSetting(db, 'smtp');
      const s = input.smtp;
      setSetting(db, 'smtp', {
        host: String(s.host ?? '').trim().slice(0, 200), port: Math.round(num(s.port, 1, 65535) ?? 587), secure: Boolean(s.secure),
        user: String(s.user ?? '').trim().slice(0, 200), from: String(s.from ?? '').trim().slice(0, 200),
        passEnc: s.password ? secrets.seal(String(s.password)) : s.clearPassword ? '' : current.passEnc,
      });
    }
    if (input.savedPasswords) {
      const current = getSetting(db, 'savedPasswords');
      if (!input.savedPasswords.items || typeof input.savedPasswords.items !== 'object' || Array.isArray(input.savedPasswords.items)) return { error: 'invalid_accounts' };
      for (const [siteId, v] of Object.entries(input.savedPasswords.items)) {
        if (!getSite(db, siteId) && v !== null) return { error: 'invalid_accounts' };
        if (v !== null && (typeof v !== 'object' || Array.isArray(v) || typeof v.username !== 'string' || typeof v.password !== 'string' || v.username.length > 200 || v.password.length > 4096)) return { error: 'invalid_accounts' };
      }
      const items = { ...(current.items ?? {}) };
      for (const [siteId, v] of Object.entries(input.savedPasswords.items ?? {})) {
        if (v === null) { delete items[siteId]; continue; }
        items[siteId] = { username: String(v.username ?? '').slice(0, 200), passEnc: v.password ? secrets.seal(String(v.password)) : items[siteId]?.passEnc ?? '' };
      }
      setSetting(db, 'savedPasswords', { enabled: Boolean(input.savedPasswords.enabled), items });
    }
    return { ok: true };
  }

  return async function handler(req, res) {
    const started = Date.now();
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return sendJson(res, 400, { error: 'bad_request' }); }
    res.on('finish', () => log({ level: res.statusCode >= 500 ? 'error' : 'info', method: req.method, path: url.pathname, status: res.statusCode, ms: Date.now() - started }));
    try {
      // The sign-in form posts the token in the body, so it never lands in the address bar.
      if (req.method === 'POST' && url.pathname === '/signin' && access?.hosts.has(hostOf(req.headers.host))) {
        // Some browsers send "Origin: null" for a form post; signing in still needs the token itself.
        if (req.headers.origin !== 'null') requireSameOrigin(req);
        const token = new URLSearchParams((await readBody(req, 4096)).toString('utf8')).get('token');
        const cookie = signIn(db, access, token);
        if (!cookie) return sendSignIn(res, true);
        res.writeHead(303, { location: '/', 'set-cookie': cookie, 'cache-control': 'no-store' });
        return res.end();
      }
      let verdict = checkAccess(db, req, url, access);
      if (verdict?.renew) { res.setHeader('set-cookie', verdict.renew); verdict = null; }
      if (verdict?.redirect) {
        res.writeHead(302, { location: verdict.redirect, 'set-cookie': verdict.cookie, 'cache-control': 'no-store' });
        return res.end();
      }
      if (verdict) {
        // A person opening the app without a session gets a sign-in page, not JSON.
        const wantsPage = req.method === 'GET' && !url.pathname.startsWith('/api/') && String(req.headers.accept ?? '').includes('text/html');
        if (verdict.status === 401 && wantsPage) return sendSignIn(res, url.searchParams.has('token'));
        return sendJson(res, verdict.status, { error: verdict.error });
      }
      if (!url.pathname.startsWith('/api/')) return serveStatic(res, webDir, url.pathname);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.pattern);
        if (!m) continue;
        if (r.write) requireSameOrigin(req);
        const out = await r.handler(req, res, url, m.slice(1));
        if (out === null) return undefined;
        const [status, body] = out;
        if (status === 204) { res.writeHead(204); return res.end(); }
        return sendJson(res, status, body);
      }
      return sendJson(res, 404, { error: 'not_found' });
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      if (error instanceof AiNotConfigured) return sendJson(res, 409, { error: 'ai_not_configured', message: error.message });
      if (error instanceof LimitReached) return sendJson(res, 429, { error: 'limit_reached', message: error.message });
      log({ level: 'error', msg: 'unhandled', path: url.pathname, error: String(error?.message ?? error) });
      if (!res.headersSent) return sendJson(res, 500, { error: 'internal', message: String(error?.message ?? error).slice(0, 300) });
      return res.end();
    }
  };
}

const SIGN_IN = (wrong) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>jobPilot: sign in</title><style>
body{font:16px system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f6f7f9;color:#0f172a}
@media (prefers-color-scheme:dark){body{background:#0b1120;color:#e5e9f0}form{background:#111a2e!important;border-color:#24304a!important}input{background:#0b1120;color:#e5e9f0}}
form{background:#fff;border:1px solid #e3e6eb;border-radius:12px;padding:24px;max-width:360px;margin:16px}
h1{font-size:1.3rem;margin:0 0 8px}p{margin:0 0 12px;line-height:1.45}input{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid #9aa3b2;border-radius:8px;margin:0 0 12px}
button{font:inherit;width:100%;padding:10px;border:0;border-radius:8px;background:#2563eb;color:#fff}.bad{color:#b91c1c}small{color:#5b6474}
</style></head><body><form method="post" action="/signin"><h1>jobPilot</h1>
<p>${wrong ? '<span class="bad">That token is not right.</span> ' : ''}This device is not signed in yet. Paste your access token (on the PC: the file <code>data/access-token</code>, or Settings &rarr; Phone).</p>
<input name="username" type="text" autocomplete="username" value="jobpilot" hidden aria-hidden="true">
<input name="token" type="password" autocomplete="current-password" required aria-label="Access token" placeholder="Access token" autofocus>
<button type="submit">Sign in</button><p><small>Sign in once per device: it stays signed in while you use it (180 days, renewed as you go). Let your browser save the token to fill it in next time.</small></p></form></body></html>`;

function sendSignIn(res, wrong) {
  const body = SIGN_IN(wrong);
  res.writeHead(401, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body),
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
  });
  res.end(body);
}

function defaultLog(entry) {
  console.log(JSON.stringify({ t: new Date().toISOString(), ...entry }));
}

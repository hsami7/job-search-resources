// Boot: database, secrets, browser, agents, HTTP server and the daily run.
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { loadSecretKey, createSecrets } from './secrets.js';
import { createAi } from './ai.js';
import { createBrowser } from './browser.js';
import { createInbox, notifyDesktop } from './inbox.js';
import { createPush } from './push.js';
import { createTakeover } from './takeover.js';
import { createPipeline } from './agents/pipeline.js';
import { createSearchQueue, runSearch } from './agents/scout.js';
import { seedSites } from './sites/index.js';
import { seedTemplates } from './templates.js';
import { getSetting, setSetting } from './settings.js';
import { dueFollowUps } from './jobs.js';
import { loadAccess } from './auth.js';
import { createApp } from './app.js';
import { createMailbox } from './mailbox.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 4320);
const HOST = process.env.HOST ?? '127.0.0.1';
const DATA = path.resolve(process.env.JOBPILOT_DATA ?? path.join(root, 'data'));
const log = (entry) => console.log(JSON.stringify({ t: new Date().toISOString(), ...entry }));

const db = openDb(path.join(DATA, 'jobpilot.db'));
seedSites(db);
seedTemplates(db);
const secrets = createSecrets(loadSecretKey());
const ai = createAi({ db, secrets });
const browser = createBrowser({ profileDir: path.join(DATA, 'browser-profile') });
const push = createPush({ db, secrets, log });
// Every new Inbox item: a desktop pop-up on the PC and a push to your phone.
const inbox = createInbox(db, {
  notify: (title, body, item = {}) => {
    notifyDesktop(title, body);
    const url = item.takeoverId ? `/#/control/${item.takeoverId}` : item.applicationId ? `/#/app/${item.applicationId}` : '/#/inbox';
    push.send({ body, url, tag: item.takeoverId ?? item.kind }).catch(() => {});
  },
});
// Take-control sessions are live browser tabs; none survive a restart.
db.prepare("UPDATE inbox SET answer = 'expired', answered_at = ? WHERE kind = 'take_control' AND answered_at IS NULL").run(new Date().toISOString());
const takeover = createTakeover({ inbox, log });
const pipeline = createPipeline({ db, ai, secrets, browser, inbox, takeover, outDir: path.join(DATA, 'out') });
const mailbox = createMailbox({ db, inbox, log });
const access = loadAccess({ dataDir: DATA });
const searchQueue = createSearchQueue();

const server = createServer(createApp({
  db, ai, secrets, browser, inbox, pipeline, mailbox, takeover, push, access, searchQueue, log,
  webDir: path.join(root, 'web'), artifactsDir: path.join(DATA, 'artifacts'),
}));
server.on('error', (error) => { log({ level: 'error', msg: 'server failed', error: error.message }); process.exit(1); });
server.listen(PORT, HOST, () => {
  log({ level: 'info', msg: 'listening', url: `http://${HOST}:${PORT}`, data: DATA, tailnet: access ? [...access.hosts] : [], browserWindow: browser.headed });
  // In Docker the PC-only sign-in page is out of reach, so the link is printed once to the container log.
  if (access?.fresh && process.env.JOBPILOT_PRINT_LINK === '1') log({ level: 'info', msg: 'sign in', url: `${access.publicUrl || `http://localhost:${PORT}`}/?token=${access.token}` });
  pipeline.resumeAfterRestart();
});

// Daily run: at the time set in Settings, once per local day.
let dailyRunning = false;
async function tick() {
  const schedule = getSetting(db, 'schedule');
  const nowDate = new Date();
  const today = nowDate.toLocaleDateString('sv-SE');
  const hhmm = nowDate.toTimeString().slice(0, 5);
  const attempts = getSetting(db, 'dailyAttempts');
  const triedToday = attempts?.date === today ? attempts.count : 0;
  // "Done" is written only after a full run, so a run cut short by a crash or a
  // restart runs again; three tries a day at most, so a run that always crashes stops.
  if (!dailyRunning && schedule.enabled && schedule.time && hhmm >= schedule.time && getSetting(db, 'lastDailyRun') !== today && triedToday < 3) {
    dailyRunning = true;
    setSetting(db, 'dailyAttempts', { date: today, count: triedToday + 1 });
    try {
      pipeline.resumePaused(); // a new day: yesterday's spend cap no longer applies
      let found = 0;
      let created = 0;
      for (const q of schedule.queries) {
        const { summary } = await searchQueue.add(`${q.query} (daily)`, () => runSearch({ db, deps: { ai, browser, inbox, takeover, searchQueue }, ...q }));
        found += summary.found;
        created += summary.created;
      }
      const started = pipeline.autoStart();
      const due = dueFollowUps(db).length;
      setSetting(db, 'lastDailyRun', today);
      const ready = Number(db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind = 'ready' AND answered_at IS NULL").get().n);
      const replies = Number(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'replied'").get().n);
      inbox.add({ kind: 'daily_done', code: 'daily_done', params: { found, created, started, due, ready, replies } });
    } catch (error) {
      inbox.add({ kind: 'failed', code: 'daily_failed', params: { error: error.message } });
    } finally {
      dailyRunning = false;
    }
  }
}
setInterval(() => { tick().catch(() => {}); }, 30_000).unref();
// Mail sync: every few minutes when mail goes through Composio; a failure is logged, never fatal.
setInterval(() => { if (mailbox.due()) mailbox.sync().catch((e) => log({ level: 'warn', msg: 'mail sync failed', error: e.message })); }, 60_000).unref();

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  log({ level: 'info', msg: 'shutting down', signal });
  await browser.close();
  server.close(() => {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* best effort */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Mailbox: reads your Gmail (through Composio), matches mail to applications,
// classifies it and moves the job through replied / interview / offer / rejected.
// Classification is keyword rules in code (English + French), not a model: a
// wrong guess is visible in the application's mail list and one click fixes it.
import { now } from './db.js';
import { logEvent } from './events.js';
import { getSetting, setSetting } from './settings.js';
import { DEFAULT_RUN, gmailFetch, pick } from './composio.js';
import { BOARD_DOMAINS, FREE_MAIL, registrableDomain } from './agents/sender.js';
import { getJob, updateJob } from './jobs.js';

const RULES = [
  ['rejected', /\b(unfortunately|regret to inform|not (be )?moving forward|will not be moving|decided to (move forward|proceed) with other|other candidates|position has been filled|not selected|malheureusement|ne (pouvons|retenons|donnerons) pas|pas (été )?retenue?|n'a pas été retenue|pas de suite|d[ée]cid[ée] de ne pas)\b/i],
  ['offer', /\b(pleased to offer|offer letter|job offer|we('d| would) like to offer you|offre d'emploi|promesse d'embauche|nous avons le plaisir de vous (proposer|offrir))\b/i],
  ['interview', /\b(interview|entretien|schedule a (call|chat|meeting)|phone screen|video call|technical test|test technique|rendez-vous|disponible pour un|invite you to|vous invitons)\b/i],
  ['ack', /\b(received your application|thank you for (applying|your application|your interest)|application (has been )?received|bien re[çc]u|accus[ée] de r[ée]ception|nous avons re[çc]u votre candidature|merci pour votre candidature)\b/i],
];

// Pure: subject + snippet -> rejected | offer | interview | ack | reply
export function classifyMail(text) {
  for (const [cls, re] of RULES) if (re.test(String(text ?? ''))) return cls;
  return 'reply';
}

const RANK = { new: 0, saved: 0, applied: 1, replied: 2, interview: 3, offer: 4, rejected: 4 };
const TARGET = { reply: 'replied', interview: 'interview', offer: 'offer', rejected: 'rejected' };

// Pure: the state a mail class moves a job to, or null when it must not move it.
export function nextState(current, cls) {
  const target = TARGET[cls];
  if (!target) return null; // an acknowledgement is recorded but changes nothing
  if (current === 'offer' || current === 'rejected') return null; // end states are changed by hand
  return RANK[target] > (RANK[current] ?? 0) || target === 'rejected' ? target : null;
}

const addressOf = (from) => String(from ?? '').match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0]?.toLowerCase() ?? '';

// Pure: normalise one Gmail message from a Composio response. Field names are
// tried in order because tool versions differ; a message with no id is dropped.
export function normalizeMessage(m) {
  const id = String(pick(m, 'messageId', 'message_id', 'id') ?? '');
  if (!id) return null;
  const stamp = pick(m, 'messageTimestamp', 'internalDate', 'date', 'received_at');
  const when = new Date(/^\d{10,}$/.test(String(stamp)) ? Number(stamp) : stamp ?? Date.now());
  return {
    id,
    threadId: String(pick(m, 'threadId', 'thread_id') ?? ''),
    sender: addressOf(pick(m, 'sender', 'from', 'from_email') ?? ''),
    subject: String(pick(m, 'subject') ?? '').slice(0, 300),
    text: String(pick(m, 'messageText', 'snippet', 'body', 'preview') ?? '').replace(/\s+/g, ' ').slice(0, 4000),
    receivedAt: Number.isNaN(when.getTime()) ? now() : when.toISOString(),
    labels: pick(m, 'labelIds', 'labels') ?? [],
  };
}

// Pure-ish: which application does a mail belong to? Thread first, then the
// sender's domain against the address we applied to.
export function matchApplication(db, msg) {
  if (msg.threadId) {
    const byThread = db.prepare('SELECT id FROM applications WHERE thread_id = ?').get(msg.threadId);
    if (byThread) return byThread.id;
  }
  if (!msg.sender) return null;
  const domain = registrableDomain(msg.sender.split('@')[1]);
  const rows = db.prepare("SELECT a.id, j.apply_email FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status = 'sent' AND j.apply_email != '' ORDER BY a.sent_at DESC").all();
  // Anyone can have an address on gmail.com or a job board, so there only the very address we wrote to counts.
  const shared = FREE_MAIL.has(domain) || BOARD_DOMAINS.has(domain);
  return rows.find((r) => (shared ? String(r.apply_email).toLowerCase() === msg.sender : registrableDomain(String(r.apply_email).split('@')[1]) === domain))?.id ?? null;
}

export function createMailbox({ db, inbox, run = DEFAULT_RUN, log = () => {} }) {
  let syncing = null;

  async function sync() {
    const mail = getSetting(db, 'mail');
    if (mail.provider !== 'composio') return { skipped: 'provider' };
    const query = 'in:inbox newer_than:30d -category:promotions -category:social';
    const raw = await gmailFetch(run, { query, max: 100 });
    let stored = 0;
    let moved = 0;
    for (const item of raw) {
      const msg = normalizeMessage(item);
      if (!msg || msg.labels?.includes?.('SENT')) continue;
      if (db.prepare('SELECT 1 FROM mail_messages WHERE id = ?').get(msg.id)) continue;
      const applicationId = matchApplication(db, msg);
      if (!applicationId) continue; // unrelated mail is never stored
      const cls = classifyMail(`${msg.subject} ${msg.text}`);
      db.prepare('INSERT INTO mail_messages (id, thread_id, application_id, sender, subject, snippet, received_at, class) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(msg.id, msg.threadId, applicationId, msg.sender, msg.subject, msg.text.slice(0, 500), msg.receivedAt, cls);
      stored += 1;
      const app = db.prepare('SELECT job_id FROM applications WHERE id = ?').get(applicationId);
      const job = getJob(db, app.job_id);
      const target = job ? nextState(job.state, cls) : null;
      if (target) {
        updateJob(db, job.id, { state: target });
        logEvent(db, 'mail.state', applicationId, { mail: msg.id, class: cls, to: target });
        moved += 1;
        inbox?.add({ kind: 'mail', applicationId, message: `${job.company}: ${cls === 'reply' ? 'reply' : cls} - ${msg.subject}`.slice(0, 300) });
      }
    }
    setSetting(db, 'mail', { ...mail, lastSync: now() });
    log({ level: 'info', msg: 'mail sync', fetched: raw.length, stored, moved });
    return { fetched: raw.length, stored, moved };
  }

  return {
    // One sync at a time; a second caller gets the running one.
    sync: () => (syncing ??= sync().finally(() => { syncing = null; })),
    list: (applicationId) => db.prepare('SELECT id, thread_id AS threadId, sender, subject, snippet, received_at AS receivedAt, class FROM mail_messages WHERE application_id = ? ORDER BY received_at DESC').all(applicationId),
    due(at = Date.now()) {
      const mail = getSetting(db, 'mail');
      if (mail.provider !== 'composio') return false;
      return !mail.lastSync || at - Date.parse(mail.lastSync) >= Math.max(5, Number(mail.syncMinutes) || 15) * 60_000;
    },
  };
}

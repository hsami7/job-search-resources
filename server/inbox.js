// The Inbox: where agents ask you things and report blocks, limits and
// finished runs. Each new item also raises a desktop notification.
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { now } from './db.js';
import { createMessages } from './messages.js';

export function notifyDesktop(title, body) {
  try {
    const child = spawn('notify-send', ['-a', 'jobPilot', title, body], { stdio: 'ignore', detached: true });
    child.on('error', () => { /* no notifier on this PC */ });
    child.unref();
  } catch { /* best effort */ }
}

export function createInbox(db, { notify = notifyDesktop, msg = createMessages(db) } = {}) {
  return {
    msg,
    // code + params are written in your interface language; message is for text already written.
    add({ kind, code, params, message: text, applicationId = null, takeoverId = null, silent = false }) {
      const message = code ? msg(code, params) : String(text ?? '');
      const id = randomUUID();
      db.prepare('INSERT INTO inbox (id, kind, application_id, takeover_id, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, kind, applicationId, takeoverId, String(message).slice(0, 2000), now());
      if (!silent) notify('jobPilot', String(message).slice(0, 200), { id, kind, applicationId, takeoverId });
      return id;
    },
    list({ open = true } = {}) {
      const sql = open ? 'SELECT * FROM inbox WHERE answered_at IS NULL ORDER BY created_at DESC LIMIT 200' : 'SELECT * FROM inbox ORDER BY created_at DESC LIMIT 200';
      return db.prepare(sql).all().map((r) => ({ id: r.id, kind: r.kind, applicationId: r.application_id, takeoverId: r.takeover_id ?? null, message: r.message, answer: r.answer, createdAt: r.created_at, answeredAt: r.answered_at }));
    },
    answer(id, answer = '') {
      const info = db.prepare('UPDATE inbox SET answer = ?, answered_at = ? WHERE id = ? AND answered_at IS NULL').run(String(answer).slice(0, 4000), now(), id);
      return info.changes > 0;
    },
    // Close the Inbox item of a finished take-control session.
    closeTakeover(takeoverId, answer) {
      db.prepare('UPDATE inbox SET answer = ?, answered_at = ? WHERE takeover_id = ? AND answered_at IS NULL').run(String(answer), now(), takeoverId);
    },
    // Close the open notes about one application (ready / review failed / limit / failed) when it moves on.
    closeForApplication(applicationId) {
      db.prepare("UPDATE inbox SET answer = 'settled', answered_at = ? WHERE application_id = ? AND answered_at IS NULL AND kind IN ('ready', 'review_failed', 'limit', 'failed')").run(now(), applicationId);
    },
    count: () => Number(db.prepare('SELECT COUNT(*) AS n FROM inbox WHERE answered_at IS NULL').get().n),
  };
}

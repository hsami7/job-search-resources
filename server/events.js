// Append-only, hash-chained history. Every change to facts, jobs, applications,
// sites and providers lands here so a rewritten history shows up in verify().
import { createHash } from 'node:crypto';
import { now } from './db.js';

const hashOf = (prev, type, entityId, at, payload) =>
  createHash('sha256').update(`${prev}|${type}|${entityId}|${at}|${payload}`).digest('hex');

export function logEvent(db, type, entityId = '', payload = {}) {
  const at = now();
  const json = JSON.stringify(payload);
  const prev = db.prepare('SELECT hash FROM events ORDER BY seq DESC LIMIT 1').get()?.hash ?? '';
  db.prepare('INSERT INTO events (type, entity_id, payload, created_at, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?)')
    .run(type, String(entityId), json, at, prev, hashOf(prev, type, String(entityId), at, json));
}

export function verifyEvents(db) {
  let prev = '';
  let count = 0;
  for (const row of db.prepare('SELECT * FROM events ORDER BY seq').iterate()) {
    if (row.prev_hash !== prev || row.hash !== hashOf(prev, row.type, row.entity_id, row.created_at, row.payload)) {
      return { ok: false, count, brokenAt: row.seq };
    }
    prev = row.hash;
    count += 1;
  }
  return { ok: true, count };
}

export function listEvents(db, { entityId, limit = 50 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const rows = entityId
    ? db.prepare('SELECT * FROM events WHERE entity_id = ? ORDER BY seq DESC LIMIT ?').all(entityId, capped)
    : db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT ?').all(capped);
  return rows.map((row) => ({ seq: row.seq, type: row.type, entityId: row.entity_id, at: row.created_at, payload: JSON.parse(row.payload) }));
}

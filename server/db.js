// SQLite bootstrap: one file, WAL, ordered migrations recorded in user_version.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE facts (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE resumes (
    sha256 TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    content_type TEXT NOT NULL,
    path TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    stored_at TEXT NOT NULL
  );

  CREATE TABLE templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('resume', 'letter')),
    format TEXT NOT NULL CHECK (format IN ('html', 'latex')),
    body TEXT NOT NULL,
    builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE sites (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 0,
    auto_send INTEGER NOT NULL DEFAULT 0,
    needs_login INTEGER NOT NULL DEFAULT 0,
    rate_ms INTEGER NOT NULL DEFAULT 3000,
    max_results INTEGER NOT NULL DEFAULT 50,
    region TEXT NOT NULL DEFAULT 'world',
    note TEXT NOT NULL DEFAULT '',
    builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('openai', 'anthropic')),
    base_url TEXT NOT NULL,
    key_enc TEXT NOT NULL DEFAULT '',
    models TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );

  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    dedupe_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    company TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'job',
    contract TEXT NOT NULL DEFAULT '',
    salary TEXT NOT NULL DEFAULT '',
    remote TEXT NOT NULL DEFAULT '',
    skills TEXT NOT NULL DEFAULT '[]',
    description TEXT NOT NULL DEFAULT '',
    apply_url TEXT NOT NULL DEFAULT '',
    apply_email TEXT NOT NULL DEFAULT '',
    deadline TEXT,
    language TEXT NOT NULL DEFAULT '',
    score INTEGER NOT NULL DEFAULT 0,
    score_parts TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'new',
    notes TEXT NOT NULL DEFAULT '',
    follow_up_at TEXT,
    enriched INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX jobs_state_score ON jobs(state, score DESC);

  CREATE TABLE job_sources (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    site_id TEXT NOT NULL,
    url TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (job_id, url)
  );

  CREATE TABLE searches (
    id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'job',
    status TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '{}',
    started_at TEXT NOT NULL,
    finished_at TEXT
  );

  CREATE TABLE applications (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    round INTEGER NOT NULL DEFAULT 0,
    draft TEXT NOT NULL DEFAULT '{}',
    review TEXT NOT NULL DEFAULT '{}',
    pdf_path TEXT,
    error TEXT NOT NULL DEFAULT '',
    sent_via TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX applications_status ON applications(status);

  CREATE TABLE agent_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL,
    application_id TEXT,
    provider_id TEXT,
    model TEXT,
    round INTEGER,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    result TEXT NOT NULL DEFAULT '',
    output TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX agent_runs_day ON agent_runs(created_at);

  CREATE TABLE inbox (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    application_id TEXT,
    message TEXT NOT NULL,
    answer TEXT,
    created_at TEXT NOT NULL,
    answered_at TEXT
  );

  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    entity_id TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  `,
  // 2: Inbox items can point at a "take control" browser session.
  `ALTER TABLE inbox ADD COLUMN takeover_id TEXT;`,
  // 3: mail tracking. Sent applications remember their Gmail thread; every mail
  // that matches an application is stored once and classified.
  `ALTER TABLE applications ADD COLUMN thread_id TEXT;
   ALTER TABLE applications ADD COLUMN message_id TEXT;
   CREATE TABLE mail_messages (
     id TEXT PRIMARY KEY,
     thread_id TEXT NOT NULL DEFAULT '',
     application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
     sender TEXT NOT NULL DEFAULT '',
     subject TEXT NOT NULL DEFAULT '',
     snippet TEXT NOT NULL DEFAULT '',
     received_at TEXT NOT NULL,
     class TEXT NOT NULL DEFAULT 'other'
   );
   CREATE INDEX mail_messages_app ON mail_messages(application_id);`,
  // 4: which CV template an application used, for the funnel by CV variant.
  `ALTER TABLE applications ADD COLUMN template_id TEXT;`,
  // 5: subscription (command-line) providers. SQLite cannot drop a CHECK, so the table is rebuilt; saveProvider validates the format.
  `CREATE TABLE providers_new (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, format TEXT NOT NULL, base_url TEXT NOT NULL,
     key_enc TEXT NOT NULL DEFAULT '', models TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
   );
   INSERT INTO providers_new SELECT id, name, format, base_url, key_enc, models, created_at FROM providers;
   DROP TABLE providers;
   ALTER TABLE providers_new RENAME TO providers;`,
  `ALTER TABLE applications ADD COLUMN maybe_sent INTEGER NOT NULL DEFAULT 0;`,
];

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  const current = Number(db.prepare('PRAGMA user_version').get().user_version ?? 0);
  MIGRATIONS.forEach((sql, index) => {
    const version = index + 1;
    if (version <= current) return;
    transaction(db, () => {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version}`);
    });
  });
  return db;
}

export function transaction(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export const now = () => new Date().toISOString();

export function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

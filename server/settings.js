// Key/value settings with defaults. Nothing time- or limit-related is hardcoded
// elsewhere: the scheduler, agents and sender read it from here.
import { parseJson } from './db.js';

export const DEFAULTS = Object.freeze({
  language: 'en',
  schedule: { enabled: false, time: '', queries: [] },
  lastDailyRun: '',
  dailyAttempts: { date: '', count: 0 },
  // Spend is in dollars. null = no limit (only on purpose; unattended writing refuses to start without a spend cap). autoWrite: start the Writer for every match >= minScore after a search.
  limits: { dailySpend: 2, dailyApplications: 10, maxRounds: 5, minScore: 60, autoWrite: true, maxAutoStart: 10, dailyCliCalls: 60 },
  agents: {
    scout: { providerId: '', model: '' },
    writer: { providerId: '', model: '' },
    reviewer: { providerId: '', model: '' },
  },
  letter: { language: 'auto', tone: 'formal' },
  templates: { resume: 'default-resume-html', letter: 'default-letter-html' },
  // Push a note for every new posting scoring at least this much (0 = off).
  alerts: { minScore: 0 },
  // Companies and keywords you never want: such postings score 0 and are never written automatically.
  blacklist: { companies: [], keywords: [] },
  weights: { skills: 45, title: 25, location: 15, contract: 10, salary: 5 },
  // provider: 'smtp' (below) or 'composio' (Gmail through the composio CLI; also reads replies).
  mail: { provider: 'composio', syncMinutes: 15, lastSync: '' },
  smtp: { host: '', port: 587, secure: false, user: '', passEnc: '', from: '' },
  savedPasswords: { enabled: false, items: {} },
  // Optional link to a full remote desktop (e.g. noVNC), shown on the take-control screen.
  desktopUrl: '',
  // Web Push: VAPID keys (private one encrypted) and your devices.
  push: { publicKey: '', privateEnc: '', subscriptions: [] },
});

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  const fallback = structuredClone(DEFAULTS[key]);
  if (!row) return fallback;
  const value = parseJson(row.value, fallback);
  // Merge objects so a new default field appears for old saved settings.
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback) && value && typeof value === 'object') {
    return { ...fallback, ...value };
  }
  return value;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
  return value;
}

export function allSettings(db) {
  return Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, getSetting(db, key)]));
}

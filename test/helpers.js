// Tests run offline with example hostnames; the private-address guard has its own tests.
process.env.JOBPILOT_ALLOW_PRIVATE = '1';

// Shared test setup: in-memory database, a fake AI vendor speaking the
// OpenAI wire format, fake PDF rendering and a fake mail transport.
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../server/db.js';
import { createSecrets } from '../server/secrets.js';
import { createAi, saveProvider } from '../server/ai.js';
import { createInbox } from '../server/inbox.js';
import { createTakeover } from '../server/takeover.js';
import { createPipeline } from '../server/agents/pipeline.js';
import { saveFacts } from '../server/facts.js';
import { setSetting } from '../server/settings.js';
import { seedSites } from '../server/sites/index.js';
import { seedTemplates } from '../server/templates.js';

export const FACTS = {
  contact: { name: 'Sami Test', email: 'sami@example.com', phone: '+212600000000', city: 'Casablanca', country: 'Morocco' },
  headline: 'Junior Node.js developer',
  summary: 'Builds web apps with Node.js.',
  targetTitles: ['Node.js Developer', 'Backend Developer'],
  skills: [{ name: 'Node.js', level: 5 }, { name: 'JavaScript', level: 5 }, { name: 'SQL', level: 3 }],
  experience: [{ title: 'Web Developer Intern', company: 'Acme', location: 'Rabat', start: '2025-02', end: '2025-07', bullets: ['Built a REST API used by 3 teams.'] }],
  education: [{ degree: 'Licence Informatique', school: 'Université Hassan II', start: '2022', end: '2025', details: '' }],
  projects: [{ name: 'jobPilot', description: 'Job search helper', tech: ['Node.js', 'SQLite'], link: '' }],
  certificates: [],
  languages: [{ name: 'French', level: 'fluent' }, { name: 'English', level: 'good' }],
  locations: ['Casablanca'],
  remote: 'either',
  contractTypes: ['full-time'],
  kinds: ['job', 'internship'],
  reviewed: true,
};

export const GOOD_DRAFT = {
  language: 'en',
  resume: {
    headline: 'Junior Node.js developer', summary: 'Node.js developer who builds REST APIs.',
    skills: ['Node.js', 'JavaScript'],
    experience: [{ title: 'Web Developer Intern', company: 'Acme', location: 'Rabat', start: '2025-02', end: '2025-07', bullets: ['Built a REST API used by 3 teams.'] }],
    education: [{ degree: 'Licence Informatique', school: 'Université Hassan II', start: '2022', end: '2025', details: '' }],
    projects: [], certificates: [], languages: [{ name: 'French', level: 'fluent' }],
  },
  letter: { subject: 'Application: Node.js Developer', body: Array(40).fill('I build reliable Node.js services and I would like to join your team.').join(' ').slice(0, 1800) },
  changes: '',
};

const reply = (content, usage = { prompt_tokens: 1000, completion_tokens: 500 }) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), { status: 200, headers: { 'content-type': 'application/json' } });

// script: { writer: [drafts...], reviewer: [verdicts...], scout: [objects...] } consumed in order (last one repeats).
export function fakeVendor(script = {}) {
  const calls = [];
  const take = (key) => {
    const list = script[key] ?? [];
    const item = list.length > 1 ? list.shift() : list[0];
    return typeof item === 'function' ? item() : item;
  };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const system = body.messages[0].content;
    const user = body.messages[1].content;
    const agent = /You write a resume/.test(system) ? 'writer' : /You review a job application/.test(system) ? 'reviewer'
      : /search result pages/.test(system) ? 'listings' : /extract structured data/.test(system) ? 'enrich' : /convert a resume/.test(system) ? 'parse' : /You translate a resume/.test(system) ? 'translate' : 'other';
    calls.push({ agent, system, user, url });
    const value = take(agent) ?? (agent === 'translate' ? JSON.parse(user) : agent === 'enrich' ? { description: '', skills: [] } : { ok: true });
    return reply(JSON.stringify(value));
  };
  return { fetchImpl, calls };
}

export function setup({ vendor = fakeVendor(), facts = FACTS, limits = {}, composio, liveFetch } = {}) {
  const db = openDb(':memory:');
  seedSites(db);
  seedTemplates(db);
  const secrets = createSecrets(Buffer.alloc(32, 7));
  const { id } = saveProvider(db, secrets, { name: 'Fake', format: 'openai', baseUrl: 'http://fake.local/v1', apiKey: 'sk-test', models: [{ id: 'm1', inPrice: 1, outPrice: 2 }] });
  setSetting(db, 'agents', { scout: { providerId: id, model: 'm1' }, writer: { providerId: id, model: 'm1' }, reviewer: { providerId: id, model: 'm1' } });
  setSetting(db, 'limits', { dailySpend: null, dailyApplications: null, maxRounds: 5, minScore: 60, autoWrite: true, ...limits });
  setSetting(db, 'mail', { provider: 'smtp', syncMinutes: 15, lastSync: '' }); // tests use the fake SMTP unless they say otherwise
  if (facts) saveFacts(db, { facts, version: 0 });
  const ai = createAi({ db, secrets, fetchImpl: vendor.fetchImpl });
  const notes = [];
  const inbox = createInbox(db, { notify: (title, body) => notes.push(body) });
  const sent = [];
  const mailer = () => ({ sendMail: async (mail) => { sent.push(mail); return { messageId: 'x' }; } });
  const pages = [];
  const browser = {
    newPage: async () => { const p = fakePage(); pages.push(p); return p; },
    withPage: async () => { throw new Error('no browser in tests'); },
    openLogin: async () => { const p = fakePage(); pages.push(p); return p; },
    close: async () => {}, isOpen: () => false, headed: false,
  };
  const takeover = createTakeover({ inbox });
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'jobpilot-test-'));
  const pipeline = createPipeline({ db, ai, secrets, browser, inbox, takeover, outDir, render: async () => Buffer.from('%PDF-1.4 fake'), mailer, composio, liveFetch: liveFetch ?? (async () => new Response('<p>Node.js developer wanted</p>', { status: 200 })) });
  return { db, secrets, ai, inbox, pipeline, takeover, vendor, sent, notes, browser, pages, outDir, providerId: id };
}

export const passVerdict = { scores: { truth: 9, fit: 8, keywords: 8, language: 9, format: 8 }, problems: [], summary: 'good' };
export const failVerdict = { scores: { truth: 9, fit: 5, keywords: 6, language: 9, format: 8 }, problems: [{ area: 'fit', issue: 'Does not mention REST APIs', fix: 'Lead with the REST API bullet' }], summary: 'weak fit' };

// A stand-in for a Playwright page with a CDP session that records commands.
export function fakePage(url = 'https://jobs.example/apply/1') {
  const handlers = {};
  const cdpHandlers = {};
  const sent = [];
  const page = {
    sent, closed: false, current: url,
    url: () => page.current,
    on: (event, fn) => { (handlers[event] ??= []).push(fn); },
    emit: (event, arg) => (handlers[event] ?? []).forEach((fn) => fn(arg)),
    goto: async (u) => { page.current = u; return { status: () => 200 }; },
    goBack: async () => {}, reload: async () => {}, setViewportSize: async (v) => { page.viewport = v; },
    waitForTimeout: async () => {},
    $$eval: async () => [],
    close: async () => { page.closed = true; page.emit('close'); },
    context: () => ({
      newCDPSession: async () => ({
        send: async (method, params) => { sent.push({ method, params }); },
        on: (event, fn) => { (cdpHandlers[event] ??= []).push(fn); },
        off: () => {}, detach: async () => {},
      }),
    }),
    frame: (data = 'AAAA', width = 1280, height = 900) => (cdpHandlers['Page.screencastFrame'] ?? []).forEach((fn) => fn({ data, sessionId: 1, metadata: { deviceWidth: width, deviceHeight: height } })),
  };
  return page;
}

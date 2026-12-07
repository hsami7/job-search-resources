// jobPilot web app: hash router, one function per screen, DOM built with h().
// No innerHTML anywhere: every value from the server or the web goes in as text.
import { t, setLanguage, getLanguage } from './i18n.js';
import { CODES, countryName } from './countries.js';
import { studio } from './studio.js';
import { coach } from './coach.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
let state = { inbox: 0, applications: {}, ai: {}, factsReviewed: false };
let settingsCache = null;

// What you typed last time, kept in this browser (signing out clears it).
const recall = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`jp.${key}`)) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => { try { localStorage.setItem(`jp.${key}`, JSON.stringify(value)); } catch { /* storage blocked: nothing is remembered */ } };

// --- helpers ------------------------------------------------------------------
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'value') node.value = value;
    else if (key === 'checked') node.checked = Boolean(value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const options = { method, headers: { ...headers } };
  if (raw) options.body = raw;
  else if (body !== undefined) { options.body = JSON.stringify(body); options.headers['content-type'] = 'application/json'; }
  try {
    const res = await fetch(path, options);
    const offline = res.headers.get('x-offline') === '1' || navigator.onLine === false;
    $('offline').hidden = !offline;
    $('offline').textContent = t('offline');
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, body: data };
  } catch {
    $('offline').hidden = false;
    $('offline').textContent = t('offline');
    return { status: 0, ok: false, body: { error: 'offline' } };
  }
}

function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), Math.min(8000, 2600 + String(message).length * 40)); // long errors stay readable
}

const errorText = (res) => {
  const code = res.body?.error;
  if (code && t(`err_${code}`) !== `err_${code}`) return t(`err_${code}`);
  return res.body?.message || code || `${t('error')} ${res.status}`;
};
const lines = (text) => String(text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
const field = (labelKey, input, hint) => h('label', {}, t(labelKey), hint ? h('span', { class: 'muted small', text: ` (${hint})` }) : null, input);
const textInput = (value, attrs = {}) => h('input', { value: value ?? '', ...attrs });
const check = (labelKey, checked, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange }), t(labelKey));
const select = (value, options, attrs = {}) => h('select', attrs, options.map(([v, label]) => h('option', { value: v, selected: v === value ? true : undefined, text: label })));
const scoreClass = (score) => (score >= 70 ? 'score high' : score < 40 ? 'score low' : 'score');
const when = (iso) => (iso ? new Date(iso).toLocaleString({ fr: 'fr-FR', ar: 'ar-MA' }[getLanguage()] ?? 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const statusPill = (status) => h('span', { class: `pill ${{ queued: 'accent', sent: 'good', needs_you: 'warn', paused: 'warn', failed: 'bad', form_open: 'warn' }[status] ?? ''}`, text: t(`st_${status}`) });

function render(...nodes) {
  view.replaceChildren(...nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false));
  view.focus({ preventScroll: true });
  const title = view.querySelector('h1')?.textContent;
  document.title = title ? `${title} · jobPilot` : 'jobPilot';
}

// --- navigation ---------------------------------------------------------------
// 24x24 stroke paths, drawn in the current text colour.
const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zm5 12l5 5',
  jobs: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16', queue: 'M21 4L3 11l7 3 3 7zM10 14l5-5',
  inbox: 'M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5', stats: 'M5 20v-8M12 20V5M19 20v-5',
  coach: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
  studio: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5',
  profile: 'M12 4a4 4 0 100 8 4 4 0 000-8zM4 21c1-4 4-6 8-6s7 2 8 6', sites: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  accounts: 'M8 11a4 4 0 100 8 4 4 0 000-8zm3 1l9-9m-3 3l3 3', ai: 'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z',
  settings: 'M4 7h10m4 0h2M4 17h2m4 0h10M16 5v4M8 15v4', more: 'M5 12h.01M12 12h.01M19 12h.01',
};
function icon(name) {
  const make = (tag, attrs) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const svg = make('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
  svg.append(make('path', { d: ICONS[name] }));
  return svg;
}
const NAV = [
  ['home'], ['search', 'desktop-only'], ['jobs'], ['queue'], ['inbox'], ['stats', 'desktop-only'],
  ['studio', 'desktop-only'], ['coach', 'desktop-only'], ['profile', 'desktop-only'], ['sites', 'desktop-only'], ['accounts', 'desktop-only'], ['ai', 'desktop-only'], ['settings', 'desktop-only'], ['more', 'mobile-only'],
];
// Everything the phone bar has no room for; the More screen lists exactly these.
const IN_MORE = NAV.filter(([, cls]) => cls === 'desktop-only').map(([key]) => key);
const navLabel = (key) => (t(`nav_${key}`) === `nav_${key}` ? t(key) : t(`nav_${key}`));

function renderNav(active) {
  $('nav').replaceChildren(...NAV.map(([key, cls]) => {
    const count = key === 'inbox' ? state.inbox : key === 'queue' ? (state.applications.queued ?? 0) + (state.applications.needs_you ?? 0) : 0;
    const current = active === key || (key === 'more' && IN_MORE.includes(active));
    return h('a', { href: `#/${key}`, class: cls, 'aria-current': current ? 'page' : undefined },
      h('span', { class: 'nav-label' }, icon(key), navLabel(key)), count ? h('span', { class: 'badge', text: count }) : null);
  }));
}

const SCREENS = { coach: () => coach({ h, t, api, render, toast, errorText }), studio: () => studio({ h, t, api, render, toast, errorText }), stats, clip, home, search, jobs, job: jobDetail, queue, app: applicationDetail, inbox, profile, sites, accounts, ai, settings, more, control };

// Screens with unsaved edits register here; leaving asks first.
let unsaved = null;
let lastHash = location.hash;
window.addEventListener('beforeunload', (e) => { if (unsaved?.()) { e.preventDefault(); e.returnValue = ''; } });

async function route() {
  if (unsaved?.() && !confirm(t('unsavedLeave'))) {
    history.replaceState(null, '', lastHash);
    return;
  }
  unsaved = null;
  lastHash = location.hash;
  const [, name = 'home', id] = location.hash.split('/');
  const screen = SCREENS[name] ?? home;
  const navKey = { job: 'jobs', app: 'queue', control: 'inbox' }[name] ?? name;
  stopControl();
  renderNav(navKey);
  render(h('p', { class: 'muted', text: t('loading') }));
  window.scrollTo(0, 0);
  await screen(id ? decodeURIComponent(id) : undefined);
}

async function refreshState() {
  const res = await api('/api/state');
  if (res.ok) {
    state = res.body;
    const [, name = 'home'] = location.hash.split('/');
    renderNav({ job: 'jobs', app: 'queue' }[name] ?? name);
  }
}

// --- home ---------------------------------------------------------------------
async function home() {
  await refreshState();
  const s = state;
  const setup = [];
  if (!s.factsReviewed) setup.push(h('li', {}, h('a', { href: '#/profile', text: t('setupFacts') })));
  if (!s.ai?.writer || !s.ai?.reviewer || !s.ai?.scout) setup.push(h('li', {}, h('a', { href: '#/ai', text: t('setupAi') })));
  const sitesRes = await api('/api/sites');
  if (sitesRes.ok && !sitesRes.body.sites.some((x) => x.enabled)) setup.push(h('li', {}, h('a', { href: '#/sites', text: t('setupSites') })));
  const inboxRes = await api('/api/inbox');
  const controlRes = await api('/api/takeovers');
  const controls = controlRes.ok ? controlRes.body.sessions : [];
  const followRes = s.followUpsDue ? await api('/api/followups') : null;
  const followUps = followRes?.ok ? followRes.body.jobs : [];
  const waiting = (s.applications?.queued ?? 0) + (s.applications?.needs_you ?? 0) + (s.applications?.form_open ?? 0);
  const quick = textInput(recall('search', {}).q, { placeholder: t('query'), 'aria-label': t('query'), enterkeyhint: 'search' });
  const quickForm = h('form', { class: 'panel row', role: 'search', onsubmit: async (e) => {
    e.preventDefault();
    if (!quick.value.trim()) return;
    const r = await api('/api/search', { method: 'POST', body: { query: quick.value, countries: recall('search', {}).cc ?? [], kind: 'any' } });
    toast(r.ok ? (r.body.status === 'queued' ? t('searchQueued') : t('searchStarted')) : errorText(r));
    if (r.ok) keep('search', { ...recall('search', {}), q: quick.value });
  } }, h('div', { class: 'grow' }, quick), h('button', { type: 'submit' }, t('start')), h('a', { href: '#/search', class: 'small' }, `${t('moreOptions')} · ${countryLabel(recall('search', {}).cc ?? [])}`));
  render(
    h('h1', { text: t('todayTitle') }),
    quickForm,
    controls.length ? h('div', { class: 'panel notice' }, h('h2', { text: t('waitingForYou') }),
      controls.map((c) => h('div', { class: 'list-row' }, h('span', { text: `${c.title}: ${c.reason}` }), h('a', { href: `#/control/${c.id}`, class: 'button small' }, t('takeControl'))))) : null,
    setup.length ? h('div', { class: 'panel' }, h('h2', { text: t('setupTitle') }), h('ol', {}, setup)) : null,
    (s.warnings ?? []).map((w) => h('div', { class: 'notice small' }, `${t('err_price_missing')} (${t(w.agent)}: ${w.model}) `, h('a', { href: '#/ai', text: t('ai') }))),
    followUps.length ? h('div', { class: 'panel' }, h('h2', { text: `${t('followUps')} (${followUps.length})` }),
      followUps.map((j) => h('div', { class: 'list-row' }, h('a', { href: `#/job/${j.id}`, text: `${j.title} · ${j.company}` }), h('span', { class: 'small muted', text: when(j.followUpAt) })))) : null,
    h('div', { class: 'grid' },
      statCard(t('waiting'), waiting, '#/queue'),
      statCard(t('inbox'), s.inbox ?? 0, '#/inbox'),
      statCard(t('jobsTotal'), s.jobs ?? 0, '#/jobs'),
      statCard(t('sentToday'), `${s.sentToday ?? 0}${s.limits?.dailyApplications != null ? ` / ${s.limits.dailyApplications}` : ''}`),
      statCard(t('spent'), `$${Number(s.spentToday ?? 0).toFixed(3)}${s.limits?.dailySpend != null ? ` / $${s.limits.dailySpend}` : ''}`, '#/ai')),
    s.runningSearches?.length ? h('div', { class: 'panel' }, h('h2', { text: t('running') }),
      s.runningSearches.map((r) => h('div', { class: 'small', text: `${r.query} · ${r.site}` }))) : null,
    s.applications?.paused ? h('div', { class: 'panel row between' }, h('span', { text: `${t('st_paused')}: ${s.applications.paused}` }),
      h('button', { class: 'small', onclick: async () => { const r = await api('/api/pipeline/resume', { method: 'POST', body: {} }); toast(r.ok ? `${r.body.resumed}` : errorText(r)); home(); } }, t('resumePaused'))) : null,
    h('div', { class: 'panel' }, h('h2', {}, h('a', { href: '#/inbox', text: t('inbox') })),
      inboxRes.ok && inboxRes.body.items.length ? inboxRes.body.items.slice(0, 6).map(inboxRow) : h('p', { class: 'muted', text: t('none') })),
  );
}

const statCard = (label, value, href) => h(href ? 'a' : 'div', { class: 'panel stat-card', href },
  h('div', { class: 'muted small', text: label }), h('div', { class: 'stat', text: value }));

// --- search -------------------------------------------------------------------
const countryLabel = (codes) => (codes.length ? codes.map((c) => countryName(c, getLanguage())).join(', ') : t('allWorld'));

// "All the world" or up to 20 countries. Morocco and France first, the rest by name.
function countryPicker(saved) {
  const chosen = new Set(saved.filter((c) => CODES.includes(c)));
  const summary = h('p', { class: 'small muted', role: 'status' });
  const all = h('input', { type: 'checkbox', checked: !chosen.size });
  const rest = CODES.filter((c) => c !== 'MA' && c !== 'FR').sort((a, b) => countryName(a, getLanguage()).localeCompare(countryName(b, getLanguage()), getLanguage()));
  const rows = ['MA', 'FR', ...rest].map((code) => {
    const box = h('input', { type: 'checkbox', checked: chosen.has(code), onchange: () => {
      if (box.checked && chosen.size >= 20) { box.checked = false; return; }
      if (box.checked) chosen.add(code); else chosen.delete(code);
      update();
    } });
    return { box, name: countryName(code, getLanguage()), row: h('label', { class: 'check' }, box, countryName(code, getLanguage())) };
  });
  function update() { all.checked = !chosen.size; summary.textContent = countryLabel([...chosen]); }
  all.addEventListener('change', () => { chosen.clear(); rows.forEach((r) => { r.box.checked = false; }); update(); });
  const find = textInput('', { type: 'search', placeholder: t('findCountry'), 'aria-label': t('findCountry'),
    onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); },
    oninput: () => rows.forEach((r) => { r.row.hidden = !r.name.toLocaleLowerCase().includes(find.value.trim().toLocaleLowerCase()); }) });
  update();
  return { codes: () => [...chosen], node: h('fieldset', { class: 'countries' }, h('legend', { text: t('countriesLabel') }),
    h('label', { class: 'check' }, all, t('allWorld')), summary, find, h('div', { class: 'country-list' }, rows.map((r) => r.row))) };
}
async function search() {
  const sitesRes = await api('/api/sites');
  const enabled = sitesRes.ok ? sitesRes.body.sites.filter((s) => s.enabled) : [];
  const last = recall('search', {});
  const q = textInput(last.q, { required: true, placeholder: 'Node.js developer, cybersecurity intern…' });
  const loc = textInput(last.loc, { placeholder: 'Casablanca, Remote…' });
  const kind = select(last.kind ?? 'any', [['any', t('kindAny')], ['job', t('kindJob')], ['internship', t('kindInternship')]]);
  const where = countryPicker(last.cc ?? []);
  const picks = enabled.map((s) => ({ site: s, box: h('input', { type: 'checkbox', checked: !last.off?.includes(s.id) }) }));
  const form = h('form', { class: 'panel', onsubmit: async (event) => {
    event.preventDefault();
    const siteIds = picks.filter((p) => p.box.checked).map((p) => p.site.id);
    keep('search', { q: q.value, cc: where.codes(), loc: loc.value, kind: kind.value, off: picks.filter((p) => !p.box.checked).map((p) => p.site.id) });
    const res = await api('/api/search', { method: 'POST', body: { query: q.value, location: loc.value, countries: where.codes(), kind: kind.value, siteIds } });
    toast(res.ok ? (res.body.status === 'queued' ? t('searchQueued') : t('searchStarted')) : errorText(res));
    if (res.ok) setTimeout(search, 1500);
  } },
  h('div', { class: 'fields' }, field('query', q), field('location', loc), field('kind', kind)),
  where.node,
  h('h3', { text: `${t('enabledSites')} (${enabled.length})` }),
  enabled.length ? h('div', { class: 'row' }, picks.map((p) => h('label', { class: 'check' }, p.box, p.site.name)))
    : h('p', {}, h('a', { href: '#/sites', text: t('setupSites') })),
  h('div', { class: 'row' }, h('button', { type: 'submit', disabled: enabled.length ? undefined : true }, t('start'))));
  const recent = await api('/api/searches');
  render(
    h('h1', { text: t('searchTitle') }), form,
    h('div', { class: 'panel' }, h('h2', { text: t('recent') }),
      recent.ok && (recent.body.running.length || recent.body.searches.length) ? [
        recent.body.running.map((r) => h('div', { class: 'list-row' }, h('span', { text: `${r.query} · ${r.site}` }), h('span', { class: 'pill warn', text: t('running') }))),
        recent.body.searches.map((s) => h('details', { class: 'list-row' },
          h('summary', { text: `${s.query}${s.location ? ` · ${s.location}` : ''} — ${s.summary.found ?? 0} / ${s.summary.created ?? 0} new · ${when(s.startedAt)}` }),
          h('table', {}, (s.summary.sites ?? []).map((x) => h('tr', {}, h('td', { text: x.name }), h('td', { text: `${x.found}` }),
            h('td', {}, h('span', { class: `pill ${x.status === 'ok' ? 'good' : x.status === 'needs_you' ? 'warn' : 'bad'}`, text: x.status })),
            h('td', { class: 'small muted' }, x.error, x.takeoverId ? [' ', h('a', { href: `#/control/${x.takeoverId}`, text: t('takeControl') })] : null)))))),
      ] : h('p', { class: 'muted', text: t('none') })));
}

// --- jobs ---------------------------------------------------------------------
const JOB_STATES = ['new', 'saved', 'applied', 'replied', 'interview', 'offer', 'rejected', 'ghosted'];
const jobFilters = { state: '', kind: '', minScore: '', q: '', sort: 'score', ...recall('filters', {}) };
let jobsShown = 100;
let jobView = recall('view', 'list');

async function jobs() {
  const params = new URLSearchParams(Object.entries(jobFilters).filter(([, v]) => v !== ''));
  params.set('limit', String(jobsShown));
  const res = await api(`/api/jobs?${params}`);
  const onFilter = (key) => (event) => { jobFilters[key] = event.target.value; keep('filters', jobFilters); jobsShown = 100; jobs(); };
  const filters = h('div', { class: 'panel fields' },
    field('state', select(jobFilters.state, [['', t('allStates')], ...JOB_STATES.map((s) => [s, t(`state_${s}`)])], { onchange: onFilter('state') })),
    field('kind', select(jobFilters.kind, [['', t('kindAny')], ['job', t('kindJob')], ['internship', t('kindInternship')]], { onchange: onFilter('kind') })),
    field('minScore', textInput(jobFilters.minScore, { type: 'number', min: 0, max: 100, onchange: onFilter('minScore') })),
    field('search', textInput(jobFilters.q, { onchange: onFilter('q') })),
    field('sort', select(jobFilters.sort, ['score', 'newest', 'company', 'deadline'].map((k) => [k, t(`sort_${k}`)]), { onchange: onFilter('sort') })));
  render(
    h('div', { class: 'row between' }, h('h1', { text: `${t('jobs')} (${res.body?.total ?? 0})` }), h('div', { class: 'row' },
      h('button', { class: 'ghost small', onclick: () => { jobView = jobView === 'list' ? 'board' : 'list'; keep('view', jobView); jobs(); } }, jobView === 'list' ? t('boardView') : t('listView')), h('button', { class: 'ghost small', onclick: addJobForm }, t('addJob')))),
    h('div', { id: 'add-job' }),
    filters,
    res.ok && res.body.jobs.length ? (jobView === 'board' ? board(res.body.jobs) : res.body.jobs.map(jobCard)) : h('p', { class: 'muted', text: t('none') }),
    res.ok && res.body.total > res.body.jobs.length
      ? h('button', { class: 'ghost', onclick: () => { jobsShown = Math.min(jobsShown + 100, 500); jobs(); } }, `${t('loadMore')} (${res.body.jobs.length}/${res.body.total})`) : null);
}

// Kanban: one column per state. Drag a card, or use its select (keyboard and touch).
function board(list) {
  const move = async (id, state) => {
    const r = await api(`/api/jobs/${id}`, { method: 'PATCH', body: { state } });
    if (!r.ok) toast(errorText(r));
    jobs();
  };
  return h('div', { class: 'board' }, JOB_STATES.map((state) => {
    const mine = list.filter((j) => j.state === state);
    const col = h('div', { class: 'column', 'data-state': state,
      ondragover: (e) => { e.preventDefault(); col.classList.add('over'); }, ondragleave: () => col.classList.remove('over'),
      ondrop: (e) => {
        e.preventDefault(); col.classList.remove('over');
        const id = e.dataTransfer.getData('text/plain');
        if (id) move(id, state);
      } },
    h('h3', { text: `${t(`state_${state}`)} (${mine.length})` }),
    mine.map((j) => h('div', { class: 'card small', draggable: 'true', ondragstart: (e) => e.dataTransfer.setData('text/plain', j.id) },
      h('a', { class: 'title', href: `#/job/${j.id}`, text: j.title }), h('div', { class: 'muted', text: j.company || '' }),
      h('div', { class: 'row between' }, h('span', { class: scoreClass(j.score), text: j.score }),
        select(j.state, JOB_STATES.map((x) => [x, t(`state_${x}`)]), { 'aria-label': `${t('state')}: ${j.title}`, onchange: (e) => move(j.id, e.target.value) })))));
    return col;
  }));
}

function jobCard(job) {
  return h('div', { class: 'card' }, h('div', { class: 'row between' },
    h('div', {}, h('a', { class: 'title', href: `#/job/${job.id}`, text: job.title }),
      h('div', { class: 'muted small', text: [job.company, job.location, job.kind === 'internship' ? t('kindInternship') : '', job.deadline ? `${t('deadline')} ${job.deadline}` : ''].filter(Boolean).join(' · ') })),
    h('div', { class: 'row' }, h('span', { class: 'pill', text: t(`state_${job.state}`) }), h('span', { class: scoreClass(job.score), text: job.score }))));
}

function addJobForm() {
  const holder = $('add-job');
  const f = { title: textInput(''), company: textInput(''), location: textInput(''), url: textInput('', { type: 'url' }), applyEmail: textInput('', { type: 'email' }), description: h('textarea', {}) };
  const link = textInput('', { type: 'url', placeholder: 'https://…', 'aria-label': t('importLink') });
  const importForm = h('form', { class: 'panel row', onsubmit: async (event) => {
    event.preventDefault();
    if (!link.value.trim()) return;
    const res = await api('/api/jobs/import', { method: 'POST', body: { url: link.value.trim() } });
    if (res.ok) location.hash = `#/job/${res.body.job.id}`; else toast(res.body?.message || errorText(res));
  } }, h('div', { class: 'grow' }, link), h('button', { type: 'submit' }, t('importLink')));
  holder.replaceChildren(importForm, h('form', { class: 'panel', onsubmit: async (event) => {
    event.preventDefault();
    const job = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    const res = await api('/api/jobs', { method: 'POST', body: { job } });
    if (res.ok) location.hash = `#/job/${res.body.job.id}`; else toast(errorText(res));
  } }, h('div', { class: 'fields' }, field('title', f.title), field('company', f.company), field('location', f.location), field('link', f.url), field('email', f.applyEmail)),
  field('description', f.description), h('button', { type: 'submit' }, t('save'))));
}

async function jobDetail(id) {
  const res = await api(`/api/jobs/${encodeURIComponent(id)}`);
  if (!res.ok) return render(h('p', { text: errorText(res) }));
  const { job, applicationId, gap } = res.body;
  const notes = h('textarea', { value: job.notes });
  const stateSel = select(job.state, JOB_STATES.map((s) => [s, t(`state_${s}`)]), { onchange: async (e) => { const r = await api(`/api/jobs/${id}`, { method: 'PATCH', body: { state: e.target.value } }); toast(r.ok ? t('saved') : errorText(r)); } });
  const coachOut = h('div');
  const coach = (label, path, body, show) => h('button', { class: 'ghost small', onclick: async (e) => {
    e.target.disabled = true; e.target.textContent = t('loading');
    const r = await api(`/api/jobs/${id}/${path}`, { method: 'POST', body });
    e.target.disabled = false; e.target.textContent = label;
    if (!r.ok) return toast(errorText(r));
    coachOut.replaceChildren(show(r.body));
  } }, label);
  const showDraft = (r) => h('div', { class: 'panel' }, h('h2', { text: r.draft.subject }), h('textarea', { rows: 8, value: r.draft.body }),
    r.warnings.length ? h('ul', { class: 'notice small' }, r.warnings.map((w) => h('li', { text: `${w.issue} → ${w.fix}` }))) : null);
  const showPrep = (r) => h('div', { class: 'panel' }, h('h2', { text: t('prepTitle') }), r.brief ? h('p', { class: 'muted', text: r.brief }) : null,
    r.questions.map((q) => h('details', {}, h('summary', { text: q.question }), h('p', { class: 'small muted', text: q.why }), h('p', { text: q.answer }), q.gap ? h('p', { class: 'notice small', text: q.gap }) : null)),
    r.askThem.length ? h('div', {}, h('h3', { text: t('askThem') }), h('ul', {}, r.askThem.map((x) => h('li', { text: x })))) : null,
    r.warnings.length ? h('ul', { class: 'notice small' }, r.warnings.map((w) => h('li', { text: `${w.issue} → ${w.fix}` }))) : null);
  render(
    h('h1', { text: job.title }),
    h('div', { class: 'panel' },
      h('div', { class: 'row between' }, h('div', { class: 'muted', text: [job.company, job.location, job.contract, job.salary, job.remote].filter(Boolean).join(' · ') }), h('span', { class: scoreClass(job.score), text: job.score })),
      h('div', { class: 'row' },
        applicationId ? h('a', { href: `#/app/${applicationId}`, class: 'button small' }, t('queue'))
          : h('button', { class: 'small', onclick: async () => { const r = await api(`/api/jobs/${id}/apply`, { method: 'POST', body: {} }); if (r.ok) location.hash = `#/app/${r.body.application.id}`; else toast(errorText(r)); } }, t('applyWithAgents')),
        job.applyUrl ? h('a', { href: job.applyUrl, target: '_blank', rel: 'noopener noreferrer', class: 'button ghost small' }, t('openPosting')) : null,
        h('span', { class: 'small muted', text: `${t('applyBy')}: ${job.applyEmail || (job.applyUrl ? new URL(job.applyUrl).host : '—')}` })),
      h('div', { class: 'fields' }, field('state', stateSel)),
      field('notes', notes), h('button', { class: 'ghost small', onclick: async () => { const r = await api(`/api/jobs/${id}`, { method: 'PATCH', body: { notes: notes.value } }); toast(r.ok ? t('saved') : errorText(r)); } }, t('save'))),
    h('div', { class: 'panel' }, h('div', { class: 'row' }, coach(t('followUpDraft'), 'followup', { kind: 'followup' }, showDraft), coach(t('thanksDraft'), 'followup', { kind: 'thanks' }, showDraft), coach(t('prepSheet'), 'prep', {}, showPrep)), coachOut),
    h('div', { class: 'panel' }, h('h2', { text: t('aiFit') }), h('p', { class: 'small muted', text: t('aiFitHelp') }), h('div', { id: 'ai-fit' }),
      h('button', { class: 'ghost small', onclick: async (e) => {
        e.target.disabled = true;
        const r = await api(`/api/jobs/${id}/fit`, { method: 'POST', body: {} });
        e.target.disabled = false;
        if (!r.ok) { toast(errorText(r)); return; }
        $('ai-fit').replaceChildren(...[h('p', {}, h('strong', { text: `${r.body.fit}/100 ` }), r.body.verdict),
          r.body.strengths.length ? h('ul', {}, r.body.strengths.map((x) => h('li', { text: `+ ${x}` }))) : null, r.body.gaps.length ? h('ul', {}, r.body.gaps.map((x) => h('li', { text: `− ${x}` }))) : null].filter(Boolean));
      } }, t('askAiFit'))),
    gap && (gap.have.length || gap.missing.length) ? h('div', { class: 'panel' }, h('h2', { text: t('skillGap') }),
      gap.have.length ? h('p', {}, h('strong', { text: `${t('youHave')}: ` }), gap.have.join(', ')) : null,
      gap.missing.length ? h('p', {}, h('strong', { text: `${t('youLack')}: ` }), gap.missing.join(', ')) : null,
      gap.missing.length ? h('p', { class: 'small muted', text: t('skillGapHelp') }) : null) : null,
    h('div', { class: 'panel' }, h('h2', { text: t('why') }),
      h('table', {}, job.scoreParts.map((p) => h('tr', {}, h('td', { text: p.part }), h('td', { text: `${p.points}/${p.max}` }), h('td', { class: 'muted', text: p.why }))))),
    job.sources?.length ? h('div', { class: 'panel' }, h('h2', { text: t('foundOn') }), job.sources.map((s) => h('div', { class: 'small' }, `${s.siteId}: `, h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.url })))) : null,
    h('div', { class: 'panel' }, h('h2', { text: t('description') }), h('pre', { class: 'text', text: job.description || '—' })),
    h('button', { class: 'danger small', onclick: async () => { if (!confirm(t('confirmDelete'))) return; await api(`/api/jobs/${id}`, { method: 'DELETE' }); location.hash = '#/jobs'; } }, t('delete')));
}

// Gmail through Composio: shows whether it is connected and makes a fresh sign-in link on demand.
function gmailConnect() {
  const status = h('p', { class: 'muted', text: t('gmailChecking') });
  const link = h('p', {});
  const check = async () => {
    status.textContent = t('gmailChecking');
    const r = await api('/api/mail/connection');
    const on = r.ok && r.body.connected;
    status.textContent = on ? `${t('gmailOn')}${r.body.email ? `: ${r.body.email}` : ''}` : t('gmailOff');
    status.className = on ? 'pill good' : 'notice';
    if (on) link.replaceChildren();
    return on;
  };
  const connect = h('button', { onclick: async () => {
    connect.disabled = true;
    const tab = window.open('', '_blank'); // opened now so the browser does not block it
    const r = await api('/api/mail/connect', { method: 'POST', body: {} });
    connect.disabled = false;
    if (!r.ok) { tab?.close(); toast(r.body?.detail || errorText(r)); return; }
    if (tab) { tab.opener = null; tab.location = r.body.url; }
    link.replaceChildren(h('a', { href: r.body.url, target: '_blank', rel: 'noopener noreferrer', text: t('gmailOpenLink') }), h('span', { class: 'small muted', text: ` ${t('gmailLinkHelp')}` }));
  } }, t('gmailConnect'));
  check();
  return h('div', {}, status, h('div', { class: 'row' }, connect, h('button', { class: 'ghost', onclick: check }, t('gmailRecheck'))), link);
}

// --- stats ----------------------------------------------------------------------
async function stats() {
  const res = await api('/api/stats');
  if (!res.ok) { render(h('h1', { text: t('stats') }), h('p', { class: 'notice', text: errorText(res) })); return; }
  const { total, bySite, byTemplate } = res.body;
  const rows = (list) => list.length ? h('table', {}, h('tr', {}, ['', t('state_applied'), t('state_replied'), t('state_interview'), t('state_offer'), t('replyRate')].map((x) => h('th', { text: x }))),
    list.map((r) => h('tr', {}, h('td', { text: r.key }), h('td', { text: r.applied }), h('td', { text: r.replied }), h('td', { text: r.interview }), h('td', { text: r.offer }), h('td', { text: `${r.replyRate}%` })))) : h('p', { class: 'muted', text: t('none') });
  render(h('h1', { text: t('stats') }),
    h('div', { class: 'panel' }, h('h2', { text: t('funnel') }), rows([{ key: t('allSites'), ...total }])),
    h('div', { class: 'panel' }, h('h2', { text: t('bySite') }), rows(bySite)),
    h('div', { class: 'panel' }, h('h2', { text: t('byCv') }), rows(byTemplate)));
}

// --- clipper: the bookmarklet lands here with the page you were reading ------------------
// It runs in your own browser and brings the text along, so the server never has to open the page.
const MANUAL_SITE = /(^|\.)(linkedin\.com|indeed\.(com|fr|ma)|myworkdayjobs\.com|myworkdaysite\.com)$/;
const manualSite = (url) => { try { return MANUAL_SITE.test(new URL(url).hostname); } catch { return false; } };
const clipperCode = (origin) => `javascript:(()=>{const s=String(getSelection());const d={u:location.href,t:(document.querySelector('h1')?.innerText||document.title).trim().slice(0,200),d:(s.length>80?s:(document.querySelector('main')||document.body).innerText).slice(0,15000)};open('${origin}/#/clip/'+encodeURIComponent(JSON.stringify(d)))})()`;

async function clip(data) {
  let page = null;
  try { page = JSON.parse(data); } catch { /* an old bookmark sends only the address */ }
  const url = page?.u ?? data ?? '';
  const f = page && { title: textInput(page.t), company: textInput(''), location: textInput(''), description: h('textarea', { rows: 12, value: page.d }) };
  // Any page can link here, so nothing is imported until you press the button.
  const save = async () => {
    const r = page
      ? await api('/api/jobs', { method: 'POST', body: { job: { url, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])) } } })
      : await api('/api/jobs/import', { method: 'POST', body: { url } });
    if (r.ok) location.hash = `#/job/${r.body.job.id}`; else toast(r.body?.message || errorText(r));
  };
  render(h('h1', { text: t('importLink') }), h('p', { class: 'url', text: url }),
    f ? h('div', { class: 'panel' }, h('div', { class: 'fields' }, field('title', f.title), field('company', f.company), field('location', f.location)), field('description', f.description)) : null,
    h('div', { class: 'row' }, h('button', { onclick: save }, t('importLink')), h('a', { href: '#/jobs', class: 'button ghost' }, t('cancel'))));
}

// --- applications -------------------------------------------------------------
const APP_TABS = ['queued', 'needs_you', 'form_open', 'writing', 'paused', 'sent', 'failed', 'rejected'];
let appTab = 'queued';

let appTabChosen = false;
async function queue() {
  await refreshState();
  if (!appTabChosen && !(state.applications?.[appTab] > 0)) appTab = APP_TABS.find((s) => state.applications?.[s] > 0) ?? appTab;
  const res = await api(`/api/applications?status=${appTab}`);
  render(
    h('h1', { text: t('queue') }),
    h('div', { class: 'tabs' }, APP_TABS.map((s) => h('button', { 'aria-pressed': String(s === appTab), onclick: () => { appTab = s; appTabChosen = true; queue(); } },
      `${t(`st_${s}`)} ${state.applications?.[s] ?? 0}`))),
    res.ok && res.body.applications.length ? res.body.applications.map((a) => h('div', { class: 'card' }, h('div', { class: 'row between' },
      h('div', {}, h('a', { class: 'title', href: `#/app/${a.id}`, text: a.jobTitle }), h('div', { class: 'muted small', text: `${a.jobCompany} · ${t('round')} ${a.round} · ${when(a.updatedAt)}` }),
        a.error ? h('div', { class: 'small', text: a.error }) : null),
      h('div', { class: 'row' }, statusPill(a.status), h('span', { class: scoreClass(a.score), text: a.score })))))
      : h('p', { class: 'muted', text: t('none') }));
}

async function applicationDetail(id) {
  const res = await api(`/api/applications/${encodeURIComponent(id)}`);
  if (!res.ok) return render(h('p', { text: errorText(res) }));
  const { application: app, job, runs, recipient } = res.body;
  const draft = structuredClone(app.draft ?? {});
  const last = app.review?.last;
  const cost = runs.reduce((sum, r) => sum + (r.cost ?? 0), 0);
  const controlRes = await api('/api/takeovers');
  const control = controlRes.ok ? controlRes.body.sessions.find((c) => c.applicationId === id) : null;
  const mailRes = await api(`/api/applications/${encodeURIComponent(id)}/mail`);
  const mails = mailRes.ok ? mailRes.body.messages : [];
  const editable = !['sent', 'writing', 'sending'].includes(app.status);
  // While the agents work, refresh this screen until the status changes.
  if (['writing', 'sending'].includes(app.status)) {
    const here = location.hash;
    setTimeout(() => { if (location.hash === here && !unsaved?.()) applicationDetail(id); }, 3000);
  }
  const canApprove = app.pdfPath && (['queued', 'failed'].includes(app.status) || (app.status === 'needs_you' && app.review?.edited));
  const act = (action) => async (e) => {
    if (action === 'approve' && recipient && !recipient.trusted && !confirm(`${t('recipientCheck')}: ${recipient.reason}. ${t('sendAnyway')}`)) return;
    e.target.disabled = true;
    let r = await api(`/api/applications/${id}/${action}`, { method: 'POST', body: {} });
    if (r.body.error === 'maybe_sent' && confirm(t('err_maybe_sent'))) r = await api(`/api/applications/${id}/${action}`, { method: 'POST', body: { force: true } });
    e.target.disabled = false;
    if (r.ok && r.body.takeoverId) { location.hash = `#/control/${r.body.takeoverId}`; return; }
    toast(r.ok ? t(`done_${action}`) : errorText(r));
    applicationDetail(id);
  };

  // Editable copy of the draft: letter and resume.
  const lock = editable ? undefined : true;
  const subject = textInput(draft.letter?.subject ?? '', { disabled: lock });
  const body = h('textarea', { value: draft.letter?.body ?? '', rows: 14, disabled: lock });
  const r = draft.resume ?? {};
  const headline = textInput(r.headline ?? '', { disabled: lock });
  const summary = h('textarea', { value: r.summary ?? '', disabled: lock });
  const skills = textInput((r.skills ?? []).join(', '), { disabled: lock });
  const bullets = (r.experience ?? []).map((e) => h('textarea', { value: (e.bullets ?? []).join('\n'), disabled: lock }));
  const snapshot = () => JSON.stringify([subject.value, body.value, headline.value, summary.value, skills.value, bullets.map((b) => b.value)]);
  const original = snapshot();
  unsaved = () => snapshot() !== original;
  const saveEdits = async (e) => {
    e.target.disabled = true;
    const resume = { ...r, headline: headline.value, summary: summary.value, skills: skills.value.split(',').map((x) => x.trim()).filter(Boolean),
      experience: (r.experience ?? []).map((ex, i) => ({ ...ex, bullets: lines(bullets[i].value) })) };
    const out = await api(`/api/applications/${id}/draft`, { method: 'PUT', body: { draft: { letter: { subject: subject.value, body: body.value }, resume } } });
    e.target.disabled = false;
    if (!out.ok) return toast(errorText(out)); // your text stays on screen
    unsaved = null;
    toast(out.body.warnings?.length ? t('savedWithWarnings') : t('saved'));
    applicationDetail(id);
  };

  render(
    h('h1', { text: job.title }),
    h('div', { class: 'panel' },
      h('div', { class: 'row between' }, h('span', { class: 'muted', text: [job.company, job.location].filter(Boolean).join(' · ') }), statusPill(app.status)),
      h('div', { class: 'small' }, `${t('applyBy')}: `,
        recipient ? h('b', { text: recipient.email }) : job.applyUrl ? h('a', { href: job.applyUrl, target: '_blank', rel: 'noopener noreferrer', text: new URL(job.applyUrl).host }) : '—', ' ',
        recipient ? h('span', { class: `pill ${recipient.trusted ? 'good' : 'warn'}`, text: recipient.trusted ? t('recipientOk') : t('recipientCheck') }) : null),
      recipient && !recipient.trusted ? h('div', { class: 'notice small', text: recipient.reason }) : null,
      app.error ? h('div', { class: 'notice', text: app.error }) : null,
      app.status === 'needs_you' && !app.review?.edited ? h('div', { class: 'notice small', text: t('needsYouHelp') }) : null,
      h('div', { class: 'row' },
        canApprove && !recipient && manualSite(job.applyUrl) ? h('a', { class: 'button', href: job.applyUrl, target: '_blank', rel: 'noopener noreferrer' }, t('openPosting')) :
        canApprove ? h('button', { onclick: act('approve') }, recipient ? t('approve') : t('approveForm')) : null,
        control ? h('a', { href: `#/control/${control.id}`, class: 'button' }, t('takeControl')) : null,
        ['form_open', 'failed'].includes(app.status) || (app.status === 'queued' && !recipient && manualSite(job.applyUrl)) ? h('button', { class: 'ghost', onclick: act('sent') }, t('markSent')) : null,
        !['sent', 'writing', 'sending'].includes(app.status) ? h('button', { class: 'ghost', onclick: act('retry') }, t('retry')) : null,
        !['sent', 'rejected'].includes(app.status) ? h('button', { class: 'danger', onclick: act('reject') }, t('reject')) : null),
      h('div', { class: 'row small' },
        app.pdfPath ? h('a', { href: `/api/applications/${id}/resume.pdf`, target: '_blank', rel: 'noopener' }, `${t('resumePdf')} ${app.draft?.language === 'fr' ? 'FR' : 'EN'}`) : null,
        app.pdfPath ? h('a', { href: `/api/applications/${id}/resume-alt.pdf`, target: '_blank', rel: 'noopener' }, `${t('resumePdf')} ${app.draft?.language === 'fr' ? 'EN' : 'FR'}`) : null,
        app.pdfPath ? h('a', { href: `/api/applications/${id}/letter.pdf`, target: '_blank', rel: 'noopener' }, t('letterPdf')) : null,
        h('a', { href: `#/job/${job.id}`, text: t('jobs') }),
        h('span', { class: 'muted', text: `${t('round')} ${app.round} · ${t('cost')} $${cost.toFixed(4)}` }))),
    mails.length ? h('div', { class: 'panel' }, h('h2', { text: t('mailMessages') }),
      mails.map((m) => h('div', { class: 'small' }, h('span', { class: `pill ${m.class === 'rejected' ? 'bad' : m.class === 'interview' || m.class === 'offer' ? 'good' : ''}`, text: m.class }), ` ${m.receivedAt.slice(0, 10)} · ${m.sender} · `, h('b', { text: m.subject }), h('div', { class: 'muted', text: m.snippet })))) : null,
    (app.review?.editWarnings ?? []).length ? h('div', { class: 'panel notice' }, h('h2', { text: t('editWarnings') }),
      h('ul', {}, app.review.editWarnings.map((p) => h('li', { class: 'small', text: `${p.issue} → ${p.fix}` })))) : null,
    last ? h('div', { class: 'panel' }, h('h2', { text: `${t('review')}: ${last.pass ? '✓' : '✗'}` }),
      h('div', { class: 'row' }, Object.entries(last.scores ?? {}).map(([k, v]) => h('span', { class: `pill ${v >= 7 ? 'good' : 'bad'}`, text: `${k} ${v}/10` }))),
      last.summary ? h('p', { class: 'small', text: last.summary }) : null,
      (last.problems ?? []).length ? h('ul', {}, last.problems.map((p) => h('li', { class: 'small', text: `[${p.area}] ${p.issue} → ${p.fix}` }))) : null) : null,
    draft.letter ? h('div', { class: 'panel' }, h('h2', { text: t('letter') }), field('subject', subject), field('letter', body)) : null,
    draft.resume ? h('div', { class: 'panel' }, h('h2', { text: t('resumeText') }), field('headline', headline), field('summary', summary), field('skills', skills),
      (r.experience ?? []).map((e, i) => field('bullets', bullets[i], `${e.title}, ${e.company}`))) : null,
    draft.letter && editable ? h('div', { class: 'panel row between' }, h('span', { class: 'small muted', text: t('editHelp') }), h('button', { onclick: saveEdits }, t('saveEdits'))) : null,
    (app.review?.rounds ?? []).length ? h('div', { class: 'panel' }, h('h2', { text: t('history') }),
      app.review.rounds.map((round) => h('details', {}, h('summary', { text: `${t('round')} ${round.round}: ${round.pass ? '✓' : '✗'} ${Object.entries(round.scores).map(([k, v]) => `${k} ${v}`).join(' · ')}` }),
        round.changes ? h('p', { class: 'small muted', text: round.changes }) : null,
        h('ul', {}, (round.problems ?? []).map((p) => h('li', { class: 'small', text: `[${p.area}] ${p.issue} → ${p.fix}` })))))) : null,
  );
}

// --- inbox --------------------------------------------------------------------
function inboxRow(item) {
  return h('div', { class: 'list-row' },
    h('div', {}, h('div', { text: item.message }), h('div', { class: 'small muted' }, when(item.createdAt), item.applicationId ? [' · ', h('a', { href: `#/app/${item.applicationId}`, text: t('queue') })] : null)),
    item.takeoverId && !item.answeredAt ? h('a', { href: `#/control/${item.takeoverId}`, class: 'button small' }, t('takeControl')) :
    item.answeredAt ? h('span', { class: 'pill good', text: t('done') }) : h('button', { class: 'ghost small', onclick: async (e) => {
      await api(`/api/inbox/${item.id}/answer`, { method: 'POST', body: { answer: 'done' } });
      e.target.closest('.list-row').remove();
      refreshState();
    } }, t('done')));
}

let inboxAll = false;
async function inbox() {
  const res = await api(`/api/inbox${inboxAll ? '?all=1' : ''}`);
  render(h('div', { class: 'row between' }, h('h1', { text: t('inbox') }), check('showAll', inboxAll, (e) => { inboxAll = e.target.checked; inbox(); })),
    h('div', { class: 'panel' }, res.ok && res.body.items.length ? res.body.items.map(inboxRow) : h('p', { class: 'muted', text: t('none') })));
}

// --- profile (career facts) ---------------------------------------------------
async function profile() {
  const [factsRes, resumeRes] = await Promise.all([api('/api/facts'), api('/api/resume')]);
  if (!factsRes.ok) return render(h('p', { text: errorText(factsRes) }));
  let { facts, version } = factsRes.body;
  let savedJson = JSON.stringify(facts);
  unsaved = () => JSON.stringify(facts) !== savedJson;
  const holder = h('div');

  const upload = h('input', { type: 'file', accept: '.pdf,.docx', onchange: async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const r = await api('/api/resume', { method: 'POST', raw: file, headers: { 'x-filename': encodeURIComponent(file.name), 'content-type': 'application/octet-stream' } });
    toast(!r.ok ? errorText(r) : r.body.resume.chars ? `${r.body.resume.filename} · ${r.body.resume.chars} chars` : t('resumeNoText'));
  } });
  const pasted = h('textarea', { placeholder: t('pasteResume'), rows: 4 });
  const aiReady = (await api('/api/state')).body?.ai?.scout;
  const fill = h('button', { class: 'ghost', title: aiReady ? undefined : t('err_ai_not_configured'), onclick: async () => {
    fill.disabled = true;
    fill.textContent = t('loading');
    const r = await api('/api/facts/parse', { method: 'POST', body: { text: pasted.value } });
    fill.disabled = false;
    fill.textContent = t('readWithAi');
    if (!r.ok) return toast(errorText(r));
    facts = r.body.facts;
    draw();
    toast(t('aiFilled'));
  } }, t('readWithAi'));

  function list(key, blank, fields) {
    return h('div', { class: 'panel' }, h('div', { class: 'row between' }, h('h2', { text: t(key) }),
      h('button', { class: 'ghost small', onclick: () => { facts[key].push(structuredClone(blank)); draw(); } }, t('add'))),
    facts[key].map((item, index) => h('div', { class: 'sub' }, h('div', { class: 'fields' }, fields.map(([name, kind]) => {
      if (kind === 'lines') return field(name === 'bullets' ? 'bullets' : name, h('textarea', { value: (item[name] ?? []).join('\n'), oninput: (e) => { item[name] = lines(e.target.value); } }));
      if (kind === 'csv') return field(name, textInput((item[name] ?? []).join(', '), { oninput: (e) => { item[name] = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); } }));
      if (kind === 'level') return field('level', textInput(item[name], { type: 'number', min: 1, max: 5, oninput: (e) => { item[name] = Number(e.target.value); } }));
      if (kind === 'long') return field(name, h('textarea', { value: item[name] ?? '', oninput: (e) => { item[name] = e.target.value; } }));
      return field(name === 'start' ? 'start_' : name === 'end' ? 'end_' : name, textInput(item[name], { oninput: (e) => { item[name] = e.target.value; } }));
    })), h('button', { class: 'danger small', onclick: () => { facts[key].splice(index, 1); draw(); } }, t('remove')))));
  }

  function draw() {
    const c = facts.contact;
    const bind = (obj, key) => ({ value: obj[key] ?? '', oninput: (e) => { obj[key] = e.target.value; } });
    holder.replaceChildren(
      h('div', { class: 'panel' }, h('h2', { text: t('contact') }), h('div', { class: 'fields' },
        ['name', 'email', 'phone', 'city', 'country', 'linkedin', 'github', 'website'].map((k) => field(k, textInput('', bind(c, k)))))),
      h('div', { class: 'panel' }, field('headline', textInput('', bind(facts, 'headline'))), field('summary', h('textarea', bind(facts, 'summary'))),
        field('targetTitles', h('textarea', { value: facts.targetTitles.join('\n'), oninput: (e) => { facts.targetTitles = lines(e.target.value); } }))),
      list('skills', { name: '', level: 3 }, [['name'], ['level', 'level']]),
      list('experience', { title: '', company: '', location: '', start: '', end: '', bullets: [] }, [['title'], ['company'], ['location'], ['start'], ['end'], ['bullets', 'lines']]),
      list('education', { degree: '', school: '', start: '', end: '', details: '' }, [['degree'], ['school'], ['start'], ['end'], ['details', 'long']]),
      list('projects', { name: '', description: '', tech: [], link: '' }, [['name'], ['description', 'long'], ['tech', 'csv'], ['link']]),
      list('certificates', { name: '', issuer: '', year: '' }, [['name'], ['issuer'], ['year']]),
      list('languages', { name: '', level: '' }, [['name'], ['level']]),
      h('div', { class: 'panel' }, h('h2', { text: t('lookingFor') }), h('div', { class: 'fields' },
        field('locations', h('textarea', { value: facts.locations.join('\n'), oninput: (e) => { facts.locations = lines(e.target.value); } })),
        field('contractTypes', h('textarea', { value: facts.contractTypes.join('\n'), oninput: (e) => { facts.contractTypes = lines(e.target.value); } })),
        field('remote', select(facts.remote, [['either', t('remoteEither')], ['yes', t('remoteYes')], ['no', t('remoteNo')]], { onchange: (e) => { facts.remote = e.target.value; } })),
        field('seniority', select(facts.seniority || '', [['', t('lvl_none')], ...['intern', 'junior', 'mid', 'senior', 'lead'].map((l) => [l, t(`lvl_${l}`)])], { onchange: (e) => { facts.seniority = e.target.value; } })),
        field('minSalary', textInput('', bind(facts, 'minSalary')))),
      h('div', { class: 'row' }, ['job', 'internship'].map((k) => check(k === 'job' ? 'kindJob' : 'kindInternship', facts.kinds.includes(k), (e) => {
        facts.kinds = e.target.checked ? [...new Set([...facts.kinds, k])] : facts.kinds.filter((x) => x !== k);
      })))),
      h('div', { class: 'panel' }, h('h2', { text: t('answers') }), h('div', { class: 'fields' },
        ['workPermit', 'noticePeriod', 'availability'].map((k) => field(k, textInput('', bind(facts.answers, k))))),
      field('other', h('textarea', bind(facts.answers, 'other')))),
      h('div', { class: 'panel' }, h('div', { class: 'row between' }, h('h2', { text: t('savedAnswers') }),
        h('button', { class: 'ghost small', onclick: () => { facts.answers.bank.push({ question: '', answer: '' }); draw(); } }, t('add'))),
      h('p', { class: 'small muted', text: t('savedAnswersHelp') }),
      facts.answers.bank.map((item, index) => h('div', { class: 'sub' }, h('div', { class: 'fields' },
        field('question', textInput(item.question, { oninput: (e) => { item.question = e.target.value; } })),
        field('answer', textInput(item.answer, { oninput: (e) => { item.answer = e.target.value; } }))),
      h('button', { class: 'danger small', onclick: () => { facts.answers.bank.splice(index, 1); draw(); } }, t('remove'))))),
      h('div', { class: 'panel row between' }, check('reviewed', facts.reviewed, (e) => { facts.reviewed = e.target.checked; }),
        h('button', { onclick: async () => {
          let r = await api('/api/facts', { method: 'PUT', body: { facts, version } });
          // Saved elsewhere meanwhile: keep your edits and let you choose to overwrite.
          if (r.status === 409) {
            if (!confirm(t('conflictOverwrite'))) return;
            r = await api('/api/facts', { method: 'PUT', body: { facts, version: r.body.current.version } });
          }
          if (!r.ok) return toast(errorText(r));
          ({ facts, version } = r.body);
          savedJson = JSON.stringify(facts);
          toast(t('saved'));
          refreshState();
        } }, t('save'))));
  }

  draw();
  const resume = resumeRes.body?.resume;
  render(h('h1', { text: t('factsTitle') }), h('p', { class: 'muted', text: t('factsHelp') }),
    h('div', { class: 'panel' }, field('uploadResume', upload),
      resume ? h('p', { class: 'small' }, h('a', { href: '/api/resume/file', target: '_blank', rel: 'noopener', text: resume.filename }), ` · ${resume.chars} chars · ${when(resume.storedAt)}`) : null,
      pasted, h('div', { class: 'row' }, fill, aiReady ? null : h('span', { class: 'small muted' }, t('err_ai_not_configured'), ' ', h('a', { href: '#/ai', text: t('ai') })))),
    holder);
}

// --- sites --------------------------------------------------------------------
async function sites() {
  const res = await api('/api/sites');
  if (!res.ok) return render(h('p', { text: errorText(res) }));
  const editor = h('div');
  const toggle = (site, key) => async (e) => {
    const r = await api('/api/sites', { method: 'POST', body: { site: { ...site, [key]: e.target.checked } } });
    if (!r.ok) { toast(errorText(r)); e.target.checked = !e.target.checked; } else Object.assign(site, r.body.site);
  };
  const group = (region) => h('div', { class: 'panel' }, h('h2', { text: t(region) }),
    res.body.sites.filter((s) => s.region === region).map((s) => h('div', { class: 'list-row' },
      h('div', {}, h('div', { class: 'title', text: s.name }), h('div', { class: 'small muted', text: [s.kind, s.needsLogin ? t('needsLogin') : '', s.note].filter(Boolean).join(' · ') })),
      h('div', { class: 'row' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.enabled, onchange: (e) => {
          if (e.target.checked && s.needsLogin && !confirm(t('tosWarning'))) { e.target.checked = false; return; }
          toggle(s, 'enabled')(e);
        } }), t('enabled')),
        h('label', { class: 'check', title: t('autoSendHelp') }, h('input', { type: 'checkbox', checked: s.autoSend, onchange: toggle(s, 'autoSend') }), t('autoSend')),
        s.kind === 'custom' ? h('button', { class: 'ghost small', onclick: async (e) => {
          e.target.disabled = true;
          const r = await api(`/api/sites/${s.id}/login`, { method: 'POST', body: {} });
          e.target.disabled = false;
          if (r.ok) location.hash = `#/control/${r.body.takeoverId}`; else toast(errorText(r));
        } }, s.needsLogin ? t('login') : t('openInBrowser')) : null,
        h('button', { class: 'ghost small', onclick: () => editSite(editor, s) }, t('edit'))))));
  render(h('div', { class: 'row between' }, h('h1', { text: t('sites') }), h('button', { class: 'small', onclick: () => editSite(editor, { kind: 'custom', region: 'world', config: { mode: 'fetch', selectors: {} }, rateMs: 4000, maxResults: 50 }) }, t('addSite'))),
    h('p', { class: 'muted', text: t('sitesHelp') }), h('p', { class: 'notice small', text: t('autoSendHelp') }), editor, group('morocco'), group('world'));
}

function editSite(holder, site) {
  const cfg = structuredClone(site.config ?? {});
  cfg.selectors = cfg.selectors ?? {};
  const f = {
    name: textInput(site.name ?? ''),
    kind: select(site.kind ?? 'custom', ['custom', 'remotive', 'arbeitnow', 'remoteok', 'greenhouse', 'lever', 'ashby'].map((k) => [k, k])),
    searchUrl: textInput(cfg.searchUrl ?? '', { placeholder: 'https://example.com/jobs?q={query}&l={location}' }),
    loginUrl: textInput(cfg.loginUrl ?? ''),
    mode: select(cfg.mode ?? 'fetch', [['fetch', t('modeFetch')], ['browser', t('modeBrowser')]]),
    companies: textInput(Array.isArray(cfg.companies) ? cfg.companies.join(', ') : String(cfg.companies ?? '')),
    needsLogin: h('input', { type: 'checkbox', checked: site.needsLogin }),
    rateMs: textInput(site.rateMs ?? 4000, { type: 'number', min: 1000 }),
    maxResults: textInput(site.maxResults ?? 50, { type: 'number', min: 1, max: 200 }),
    region: select(site.region ?? 'world', [['world', t('world')], ['morocco', t('morocco')]]),
    note: textInput(site.note ?? ''),
  };
  const sel = Object.fromEntries(['item', 'title', 'link', 'company', 'location'].map((k) => [k, textInput(cfg.selectors[k] ?? '', { placeholder: k === 'item' ? 'li.job-card' : '' })]));
  const collect = () => ({
    id: site.id, name: f.name.value, kind: f.kind.value, enabled: site.enabled, autoSend: site.autoSend, needsLogin: f.needsLogin.checked,
    rateMs: Number(f.rateMs.value), maxResults: Number(f.maxResults.value), region: f.region.value, note: f.note.value,
    config: { searchUrl: f.searchUrl.value.trim(), loginUrl: f.loginUrl.value.trim() || undefined, mode: f.mode.value,
      companies: f.companies.value, selectors: Object.fromEntries(Object.entries(sel).map(([k, el]) => [k, el.value])) },
  });
  const testQuery = textInput('developer', { 'aria-label': t('testQuery') });
  const results = h('div');
  holder.replaceChildren(h('div', { class: 'panel' },
    h('h2', { text: site.id ? site.name : t('addSite') }),
    h('div', { class: 'fields' }, field('name', f.name), field('siteKind', f.kind), field('region', f.region), field('rate', f.rateMs), field('maxResults', f.maxResults)),
    field('searchUrl', f.searchUrl), h('div', { class: 'fields' }, field('mode', f.mode), field('loginUrl', f.loginUrl), field('companies', f.companies)),
    h('label', { class: 'check' }, f.needsLogin, t('needsLogin')),
    h('details', {}, h('summary', { text: t('selectors') }), h('div', { class: 'fields' }, Object.entries(sel).map(([k, el]) => h('label', {}, k, el)))),
    field('note', f.note),
    h('div', { class: 'row' }, h('span', {}, t('testQuery')), testQuery,
      h('button', { class: 'ghost', onclick: async (e) => {
        e.target.disabled = true;
        const r = await api('/api/sites/test', { method: 'POST', body: { site: collect(), query: testQuery.value } });
        e.target.disabled = false;
        results.replaceChildren(r.body.error ? h('div', { class: 'notice', text: r.body.error })
          : h('div', {}, h('div', { class: 'small', text: `${t('testResults')}: ${r.body.postings.length}` }),
            r.body.postings.map((p) => h('div', { class: 'small' }, h('b', { text: p.title }), ` · ${p.company ?? ''} · ${p.location ?? ''} `, p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: '↗' }) : null))));
      } }, t('test'))),
    results,
    h('div', { class: 'row' },
      h('button', { onclick: async () => { const r = await api('/api/sites', { method: 'POST', body: { site: collect() } }); if (r.ok) { toast(t('saved')); sites(); } else toast(errorText(r)); } }, t('save')),
      h('button', { class: 'ghost', onclick: () => holder.replaceChildren() }, t('cancel')),
      site.id ? h('button', { class: 'danger', onclick: async () => { if (!confirm(t('confirmDelete'))) return; await api(`/api/sites/${site.id}`, { method: 'DELETE' }); sites(); } }, t('delete')) : null)));
  holder.scrollIntoView({ behavior: 'smooth' });
}

// --- AI -----------------------------------------------------------------------
async function ai() {
  const [res, setRes, usage] = await Promise.all([api('/api/providers'), api('/api/settings'), api('/api/usage')]);
  if (!res.ok || !setRes.ok) return render(h('p', { text: errorText(res) }));
  const { providers, presets } = res.body;
  const agents = setRes.body.settings.agents;
  const editor = h('div');
  const modelOptions = (providerId) => (providers.find((p) => p.id === providerId)?.models ?? []).map((m) => [m.id, m.id]);
  const agentRow = (name) => {
    const prov = select(agents[name].providerId, [['', '—'], ...providers.map((p) => [p.id, p.name])]);
    const model = select(agents[name].model, [['', '—'], ...modelOptions(agents[name].providerId)]);
    prov.addEventListener('change', () => { model.replaceChildren(...[['', '—'], ...modelOptions(prov.value)].map(([v, l]) => h('option', { value: v, text: l }))); });
    // Effort (how long the model thinks) applies to subscription providers only.
    const effort = select(agents[name].effort ?? '', [['', t('effortDefault')], ...['low', 'medium', 'high', 'xhigh', 'max'].map((x) => [x, x])]);
    const gate = () => { effort.disabled = !providers.find((p) => p.id === prov.value)?.format.endsWith('-cli'); };
    prov.addEventListener('change', gate); gate();
    return { name, prov, model, effort, node: h('div', { class: 'fields' }, field(name, prov), field('model', model), field('effort', effort)) };
  };
  const rows = ['scout', 'writer', 'reviewer'].map(agentRow);
  render(
    h('h1', { text: t('ai') }), h('p', { class: 'notice small', text: t('subscriptionNote') }),
    h('div', { class: 'panel' }, h('div', { class: 'row between' }, h('h2', { text: t('providers') }),
      h('button', { class: 'small', onclick: () => editProvider(editor, { format: 'openai', models: [] }, presets, ai) }, t('addProvider'))),
    providers.length ? providers.map((p) => h('div', { class: 'list-row' },
      h('div', {}, h('div', { class: 'title', text: p.name }), h('div', { class: 'small muted', text: `${p.format} · ${p.baseUrl} · ${p.key || 'no key'} · ${p.models.map((m) => m.id).join(', ')}` })),
      h('div', { class: 'row' },
        h('button', { class: 'ghost small', onclick: async (e) => {
          e.target.disabled = true;
          const r = await api(`/api/providers/${p.id}/test`, { method: 'POST', body: { model: p.models[0]?.id ?? '' } });
          e.target.disabled = false;
          toast(r.body.ok ? `${t('testOk')}: ${r.body.reply}` : r.body.error);
        } }, t('test')),
        h('button', { class: 'ghost small', onclick: () => editProvider(editor, p, presets, ai) }, t('edit')),
        h('button', { class: 'danger small', onclick: async () => { if (!confirm(t('confirmDelete'))) return; await api(`/api/providers/${p.id}`, { method: 'DELETE' }); ai(); } }, t('delete')))))
      : h('p', { class: 'muted', text: t('none') })),
    editor,
    h('div', { class: 'panel' }, h('h2', { text: t('agentModels') }), rows.map((r) => r.node),
      h('button', { onclick: async () => {
        const body = Object.fromEntries(rows.map((r) => [r.name, { providerId: r.prov.value, model: r.model.value, effort: r.effort.disabled ? '' : r.effort.value }]));
        const r = await api('/api/settings', { method: 'PUT', body: { settings: { agents: body } } });
        toast(r.ok ? t('saved') : errorText(r));
        refreshState();
      } }, t('save'))),
    h('div', { class: 'panel' }, h('h2', { text: `${t('usage')}: $${Number(usage.body?.spentToday ?? 0).toFixed(4)}` }),
      h('table', {}, (usage.body?.runs ?? []).slice(0, 30).map((r) => h('tr', {}, h('td', { text: when(r.at) }), h('td', { text: r.agent }), h('td', { text: r.model ?? '' }),
        h('td', { text: `${r.tokensIn}/${r.tokensOut}` }), h('td', { text: `$${Number(r.cost).toFixed(4)}` }), h('td', { class: 'small', text: r.result }))))));
}

function editProvider(holder, p, presets, reload) {
  const f = {
    name: textInput(p.name ?? ''), format: select(p.format ?? 'openai', [['openai', 'OpenAI-compatible'], ['anthropic', 'Anthropic'], ['claude-cli', 'Claude subscription'], ['codex-cli', 'ChatGPT subscription'], ['gemini-cli', 'Gemini subscription']]),
    baseUrl: textInput(p.baseUrl ?? '', { placeholder: 'https://api.openai.com/v1' }), apiKey: textInput('', { type: 'password', placeholder: p.id ? t('keyKept') : '', autocomplete: 'off' }),
  };
  const models = (p.models ?? []).map((m) => ({ ...m }));
  const modelsBox = h('div');
  const drawModels = () => modelsBox.replaceChildren(...models.map((m, i) => h('div', { class: 'fields sub' },
    field('modelId', textInput(m.id, { oninput: (e) => { m.id = e.target.value; } })),
    field('inPrice', textInput(m.inPrice, { type: 'number', step: 'any', min: 0, oninput: (e) => { m.inPrice = Number(e.target.value); } })),
    field('outPrice', textInput(m.outPrice, { type: 'number', step: 'any', min: 0, oninput: (e) => { m.outPrice = Number(e.target.value); } })),
    h('button', { class: 'danger small', onclick: () => { models.splice(i, 1); drawModels(); } }, t('remove')))));
  drawModels();
  const preset = select('', [['', '—'], ...presets.map((x, i) => [String(i), x.name])], { onchange: (e) => {
    const x = presets[Number(e.target.value)];
    if (!x) return;
    f.name.value = x.name; f.format.value = x.format; f.baseUrl.value = x.baseUrl;
    if (x.models) { models.length = 0; models.push(...x.models.map((m) => ({ id: m.id, inPrice: 0, outPrice: 0 }))); drawModels(); }
  } });
  holder.replaceChildren(h('div', { class: 'panel' }, h('h2', { text: p.id ? p.name : t('addProvider') }),
    p.id ? null : field('preset', preset),
    h('div', { class: 'fields' }, field('name', f.name), field('format', f.format), field('baseUrl', f.baseUrl), field('apiKey', f.apiKey)),
    h('div', { class: 'row between' }, h('h3', { text: t('models') }), h('button', { class: 'ghost small', onclick: () => { models.push({ id: '', inPrice: 0, outPrice: 0 }); drawModels(); } }, t('add'))),
    modelsBox,
    h('div', { class: 'row' },
      h('button', { onclick: async () => {
        const r = await api('/api/providers', { method: 'POST', body: { provider: { id: p.id, name: f.name.value, format: f.format.value, baseUrl: f.baseUrl.value, apiKey: f.apiKey.value, models } } });
        if (r.ok) { toast(t('saved')); reload(); } else toast(errorText(r));
      } }, t('save')),
      h('button', { class: 'ghost', onclick: () => holder.replaceChildren() }, t('cancel')))));
}

// Saved secrets stay on the server; empty password fields keep the saved value.
async function accounts() {
  const [settingsRes, sitesRes] = await Promise.all([api('/api/settings'), api('/api/sites')]);
  if (!settingsRes.ok || !sitesRes.ok) return render(h('p', { text: errorText(!settingsRes.ok ? settingsRes : sitesRes) }));
  const saved = settingsRes.body.settings.savedPasswords;
  const enabled = h('input', { type: 'checkbox', checked: saved.enabled });
  const dirty = new Set();
  unsaved = () => dirty.size > 0;
  async function save(items, button) {
    button.disabled = true;
    const res = await api('/api/settings', { method: 'PUT', body: { settings: { savedPasswords: { enabled: enabled.checked, items } } } });
    button.disabled = false;
    toast(res.ok ? t('saved') : errorText(res));
    return res.ok;
  }
  const cards = sitesRes.body.sites.map((site) => {
    const item = saved.items[site.id];
    let hasPassword = Boolean(item?.hasPassword);
    const user = textInput(item?.username, { autocomplete: 'off', maxlength: 200 });
    const pass = textInput('', { type: 'password', autocomplete: 'new-password', maxlength: 4096, placeholder: item?.hasPassword ? t('passwordKept') : '' });
    const status = h('p', { class: 'muted small', text: item?.hasPassword ? t('accountSaved') : t('accountEmpty') });
    const form = h('form', { class: 'panel', oninput: () => dirty.add(site.id), onsubmit: async (e) => {
      e.preventDefault();
      if (await save({ [site.id]: { username: user.value, password: pass.value } }, submit)) {
        hasPassword = hasPassword || Boolean(pass.value);
        pass.value = ''; pass.placeholder = hasPassword ? t('passwordKept') : ''; dirty.delete(site.id); status.textContent = t(hasPassword ? 'accountSaved' : 'accountEmpty');
      }
    } }, h('h2', { text: site.name }), status, h('div', { class: 'fields' }, field('accountUser', user), field('password', pass)));
    const submit = h('button', { type: 'submit', text: t('save') });
    form.append(h('div', { class: 'row' }, submit,
      h('button', { type: 'button', class: 'ghost', onclick: async (e) => {
        if (!confirm(t('confirmDelete'))) return;
        if (await save({ [site.id]: null }, e.currentTarget)) {
          hasPassword = false; user.value = ''; pass.value = ''; pass.placeholder = ''; dirty.delete(site.id); status.textContent = t('accountEmpty');
        }
      } }, t('remove')),
      h('button', { type: 'button', class: 'ghost', onclick: async () => {
        if (dirty.has(site.id)) return toast(t('accountSaveFirst'));
        const res = await api(`/api/sites/${site.id}/login`, { method: 'POST', body: {} });
        if (res.ok) location.hash = `#/control/${res.body.takeoverId}`;
        else toast(errorText(res));
      } }, t('login'))));
    return form;
  });
  enabled.addEventListener('change', () => dirty.add('enabled'));
  render(h('h1', { text: t('accounts') }),
    h('p', { class: 'muted', text: t('accountsHelp') }),
    h('div', { class: 'panel' }, h('label', { class: 'check' }, enabled, t('accountsAutofill')),
      h('button', { onclick: async (e) => { if (await save({}, e.currentTarget)) dirty.delete('enabled'); } }, t('save'))),
    h('div', { class: 'panel' }, h('a', { href: '#/ai', text: t('accountAi') }), ' · ', h('a', { href: '#/settings', text: t('smtp') }), ' · ', h('a', { href: '#/sites', text: t('addSite') })),
    cards.length ? cards : h('p', { text: t('none') }));
}

// --- settings -----------------------------------------------------------------
async function settings() {
  const [res, tplRes, sitesRes] = await Promise.all([api('/api/settings'), api('/api/templates'), api('/api/sites')]);
  if (!res.ok) return render(h('p', { text: errorText(res) }));
  const s = res.body.settings;
  settingsCache = s;
  const templates = tplRes.body?.templates ?? [];
  const save = async (patch) => {
    const r = await api('/api/settings', { method: 'PUT', body: { settings: patch } });
    toast(r.ok ? t('saved') : errorText(r));
    if (r.ok && patch.language) { setLanguage(patch.language); route(); }
    return r.ok;
  };

  // daily run
  const schedEnabled = h('input', { type: 'checkbox', checked: s.schedule.enabled });
  const time = textInput(s.schedule.time, { type: 'time' });
  const queries = s.schedule.queries.map((q) => ({ ...q }));
  const qBox = h('div');
  const drawQueries = () => qBox.replaceChildren(...queries.map((q, i) => h('div', { class: 'fields sub' },
    field('query', textInput(q.query, { oninput: (e) => { q.query = e.target.value; } })),
    field('location', textInput(q.location, { oninput: (e) => { q.location = e.target.value; } })),
    field('kind', select(q.kind, [['any', t('kindAny')], ['job', t('kindJob')], ['internship', t('kindInternship')]], { onchange: (e) => { q.kind = e.target.value; } })),
    h('button', { class: 'danger small', onclick: () => { queries.splice(i, 1); drawQueries(); } }, t('remove')))));
  drawQueries();

  // limits
  const l = s.limits;
  const alertMin = textInput(String(s.alerts?.minScore ?? 0), { type: 'number', min: 0, max: 100 });
  const blCompanies = h('textarea', { value: (s.blacklist?.companies ?? []).join('\n') });
  const blKeywords = h('textarea', { value: (s.blacklist?.keywords ?? []).join('\n') });
  const lf = {
    dailySpend: textInput(l.dailySpend ?? '', { type: 'number', step: 'any', min: 0 }),
    dailyApplications: textInput(l.dailyApplications ?? '', { type: 'number', min: 0 }),
    maxRounds: textInput(l.maxRounds, { type: 'number', min: 1, max: 20 }),
    dailyCliCalls: textInput(l.dailyCliCalls ?? '', { type: 'number', min: 0 }),
    minScore: textInput(l.minScore, { type: 'number', min: 0, max: 100 }),
    autoWrite: h('input', { type: 'checkbox', checked: l.autoWrite }),
  };

  // letter + templates
  const letterLang = select(s.letter.language, [['auto', t('auto')], ['en', 'English'], ['fr', 'Français']]);
  const tone = select(s.letter.tone, ['formal', 'friendly', 'enthusiastic', 'concise'].map((x) => [x, x]));
  const resumeTpl = select(s.templates.resume, templates.filter((x) => x.kind === 'resume').map((x) => [x.id, `${x.name} (${x.format})`]));
  const letterTpl = select(s.templates.letter, templates.filter((x) => x.kind === 'letter').map((x) => [x.id, `${x.name} (${x.format})`]));
  const tplKind = select('resume', [['resume', t('resumeTemplate')], ['letter', t('letterTemplate')]]);
  const tplName = textInput('', { placeholder: 'My Overleaf CV' });
  const tplFile = h('input', { type: 'file', accept: '.html,.htm,.tex' });

  // weights
  const wf = Object.fromEntries(Object.entries(s.weights).map(([k, v]) => [k, textInput(v, { type: 'number', min: 0, max: 100 })]));

  // mail tracking
  const mailMode = select(s.mail?.provider ?? 'smtp', [['smtp', t('mailSmtp')], ['composio', t('mailComposio')]]);
  const mailEvery = textInput(s.mail?.syncMinutes ?? 15, { type: 'number', min: 5, max: 1440 });
  const mailNote = h('div', { class: 'small muted', text: s.mail?.lastSync ? `${t('mailLast')}: ${s.mail.lastSync.slice(0, 16).replace('T', ' ')}` : '' });

  // smtp
  const sm = s.smtp;
  const sf = { host: textInput(sm.host, { placeholder: 'smtp.gmail.com' }), port: textInput(sm.port, { type: 'number' }), secure: h('input', { type: 'checkbox', checked: sm.secure }),
    user: textInput(sm.user), password: textInput('', { type: 'password', autocomplete: 'off', placeholder: sm.hasPassword ? t('passwordKept') : '' }), from: textInput(sm.from) };


  render(
    h('h1', { text: t('settings') }),
    h('div', { class: 'panel' }, field('language', select(getLanguage(), [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']], { onchange: (e) => save({ language: e.target.value }) }))),
    h('div', { class: 'panel' }, h('h2', { text: t('schedule') }), h('label', { class: 'check' }, schedEnabled, t('scheduleEnabled')), field('time', time),
      h('div', { class: 'row between' }, h('h3', { text: t('queries') }), h('button', { class: 'ghost small', onclick: () => { queries.push({ query: '', location: '', kind: 'any' }); drawQueries(); } }, t('add'))),
      qBox, h('button', { onclick: () => save({ schedule: { enabled: schedEnabled.checked, time: time.value, queries } }) }, t('save'))),
    h('div', { class: 'panel' }, h('h2', { text: t('blacklist') }), h('p', { class: 'small muted', text: t('blacklistHelp') }),
      field('blCompanies', blCompanies), field('blKeywords', blKeywords),
      h('div', { class: 'row' }, h('button', { onclick: () => save({ blacklist: { companies: lines(blCompanies.value), keywords: lines(blKeywords.value) } }) }, t('save')),
        h('a', { href: '/api/calendar.ics', download: 'jobpilot.ics', class: 'button ghost' }, t('calendarExport')))),
    h('div', { class: 'panel' }, h('h2', { text: t('alertsTitle') }), h('p', { class: 'small muted', text: t('alertsHelp') }),
      field('alertMin', alertMin), h('button', { onclick: () => save({ alerts: { minScore: alertMin.value } }) }, t('save')),
      h('h3', { text: t('clipper') }), h('p', { class: 'small muted', text: t('clipperHelp') }),
      h('a', { class: 'button ghost', href: clipperCode(location.origin), onclick: (e) => e.preventDefault(), text: t('clipperName') })),
    h('div', { class: 'panel' }, h('h2', { text: t('limits') }), h('div', { class: 'fields' },
      field('dailySpend', lf.dailySpend), field('dailyApplications', lf.dailyApplications), field('maxRounds', lf.maxRounds), field('minScore', lf.minScore), field('dailyCliCalls', lf.dailyCliCalls)),
    h('label', { class: 'check' }, lf.autoWrite, t('autoWrite')),
    h('button', { onclick: () => save({ limits: { dailySpend: lf.dailySpend.value, dailyApplications: lf.dailyApplications.value, maxRounds: lf.maxRounds.value, minScore: lf.minScore.value, autoWrite: lf.autoWrite.checked, dailyCliCalls: lf.dailyCliCalls.value } }) }, t('save'))),
    h('div', { class: 'panel' }, h('h2', { text: t('letterDefaults') }), h('div', { class: 'fields' }, field('letterLanguage', letterLang), field('tone', tone)),
      h('button', { onclick: () => save({ letter: { language: letterLang.value, tone: tone.value } }) }, t('save'))),
    h('div', { class: 'panel' }, h('h2', { text: t('templates') }), h('div', { class: 'fields' }, field('resumeTemplate', resumeTpl), field('letterTemplate', letterTpl)),
      h('button', { onclick: () => save({ templates: { resume: resumeTpl.value, letter: letterTpl.value } }) }, t('save')),
      h('h3', { text: t('uploadTemplate') }), h('div', { class: 'fields' }, field('kind', tplKind), field('name', tplName), field('uploadTemplate', tplFile)),
      h('p', { class: 'small muted', text: 'Placeholders: {{contact.name}}, {{headline}}, {{summary}}, {{#experience}}{{title}} {{company}} {{start}} {{end}} {{#bullets}}{{.}}{{/bullets}}{{/experience}}, {{skillsLine}}, {{#paragraphs}}{{.}}{{/paragraphs}}. LaTeX needs tectonic on the PC.' }),
      h('button', { class: 'ghost', onclick: async () => {
        const file = tplFile.files[0];
        if (!file) return;
        const body = await file.text();
        const format = /\.tex$/i.test(file.name) ? 'latex' : 'html';
        const r = await api('/api/templates', { method: 'POST', body: { template: { name: tplName.value || file.name, kind: tplKind.value, format, body } } });
        toast(r.ok ? t('saved') : errorText(r));
        if (r.ok) settings();
      } }, t('add'))),
    h('div', { class: 'panel' }, h('h2', { text: t('weights') }), h('div', { class: 'fields' }, Object.entries(wf).map(([k, el]) => h('label', {}, k, el))),
      h('button', { onclick: () => save({ weights: Object.fromEntries(Object.entries(wf).map(([k, el]) => [k, Number(el.value)])) }) }, t('save'))),
    h('div', { class: 'panel' }, h('h2', { text: t('mailTitle') }), gmailConnect(), h('div', { class: 'fields' }, field('mailProvider', mailMode), field('mailSyncMinutes', mailEvery)), mailNote,
      h('div', { class: 'row' },
        h('button', { onclick: () => save({ mail: { provider: mailMode.value, syncMinutes: mailEvery.value } }) }, t('save')),
        h('button', { class: 'ghost', onclick: async () => {
          const r = await api('/api/mail/sync', { method: 'POST' });
          mailNote.textContent = r.ok ? (r.body.skipped ? t('mailSmtp') : `${t('mailSynced')}: ${r.body.fetched} / ${r.body.stored} / ${r.body.moved}`) : (r.body?.detail || errorText(r));
        } }, t('mailSyncNow')))),
    h('div', { class: 'panel' }, h('h2', { text: t('smtp') }), h('div', { class: 'fields' }, field('host', sf.host), field('port', sf.port), field('user', sf.user), field('password', sf.password), field('from', sf.from)),
      h('label', { class: 'check' }, sf.secure, t('secure')),
      h('button', { onclick: () => save({ smtp: { host: sf.host.value, port: sf.port.value, secure: sf.secure.checked, user: sf.user.value, password: sf.password.value, from: sf.from.value } }) }, t('save'))),
    h('div', { class: 'panel' }, h('a', { href: '#/accounts', text: t('accounts') })),
    phonePanel(s),
    (() => {
      const link = textInput(s.desktopUrl, { type: 'url', placeholder: 'https://my-pc.tailnet.ts.net:6080/vnc.html' });
      return h('div', { class: 'panel' }, h('h2', { text: t('fullDesktop') }), h('p', { class: 'small muted', text: t('desktopUrlHelp') }),
        field('desktopUrl', link), h('button', { onclick: () => save({ desktopUrl: link.value }) }, t('save')));
    })(),
  );
}

// --- take control -----------------------------------------------------------
// The page that needs you is streamed as images; your taps, scrolls and typing
// go back to that same browser tab on the PC.
let controlStream = null;
function stopControl() {
  if (controlStream) { controlStream.close(); controlStream = null; }
}

async function control(id) {
  const res = await api(`/api/takeovers/${encodeURIComponent(id)}`);
  if (!res.ok) return render(h('h1', { text: t('takeControl') }), h('p', { class: 'muted', text: t('sessionEnded') }), h('a', { href: '#/inbox', text: t('inbox') }));
  let session = res.body.session;
  const desktopUrl = res.body.desktopUrl;
  let size = session.viewport ?? { width: 1280, height: 900 };
  // One request at a time, in order: a release must never overtake its press.
  let queue = Promise.resolve();
  const send = (ev) => (queue = queue.then(() => api(`/api/takeovers/${id}/input`, { method: 'POST', body: ev })));
  const screen = h('img', { class: 'screen', alt: t('connecting'), tabindex: '0', draggable: 'false' });
  const status = h('div', { class: 'small muted', text: t('connecting') });
  const urlLine = h('div', { class: 'small url', text: session.url });

  const point = (e) => {
    const box = screen.getBoundingClientRect();
    return { x: Math.round(((e.clientX - box.left) / box.width) * size.width), y: Math.round(((e.clientY - box.top) / box.height) * size.height) };
  };
  let pressed = false;
  let lastMove = 0;
  screen.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const at = point(e); // before focusing: focus can scroll and shift the image
    pressed = true;
    screen.setPointerCapture(e.pointerId);
    screen.focus({ preventScroll: true });
    send({ type: 'down', ...at });
  });
  screen.addEventListener('pointermove', (e) => {
    if (!pressed || Date.now() - lastMove < 60) return;
    lastMove = Date.now();
    send({ type: 'move', pressed: true, ...point(e) });
  });
  screen.addEventListener('pointerup', (e) => { if (!pressed) return; pressed = false; send({ type: 'up', ...point(e) }); });
  screen.addEventListener('wheel', (e) => { e.preventDefault(); send({ type: 'wheel', ...point(e), dx: e.deltaX, dy: e.deltaY }); }, { passive: false });
  const SPECIAL = ['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
  screen.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey) return;
    if (SPECIAL.includes(e.key)) { e.preventDefault(); send({ type: 'key', key: e.key }); }
    else if (e.key.length === 1) { e.preventDefault(); send({ type: 'text', text: e.key }); }
  });

  // Phone keyboard: a real text field whose input is forwarded as you type.
  const typer = h('input', { class: 'typer', placeholder: t('typeHere'), 'aria-label': t('typeHere'), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  typer.addEventListener('input', (e) => {
    if (e.inputType === 'deleteContentBackward') send({ type: 'key', key: 'Backspace' });
    else if (e.data) send({ type: 'text', text: e.data });
    else if (typer.value) send({ type: 'text', text: typer.value });
    typer.value = '';
  });
  typer.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); send({ type: 'key', key: e.key }); } });

  const finish = (result) => async () => {
    if (result === 'cancel' && !confirm(t('cancelConfirm'))) return;
    const r = await api(`/api/takeovers/${id}/finish`, { method: 'POST', body: { result } });
    toast(r.ok ? t('saved') : errorText(r));
    stopControl();
    location.hash = '#/inbox';
  };
  const label = { done: 'doneContinue', submitted: 'iSubmitted', cancel: 'cancelTask' };
  render(
    h('h1', { text: `${t('takeControl')}: ${session.title}` }),
    h('p', { class: 'notice small', text: session.reason }),
    h('div', { class: 'control-bar row' },
      h('button', { class: 'ghost small', 'aria-label': t('ctlBack'), title: t('ctlBack'), onclick: () => send({ type: 'back' }) }, '←'),
      h('button', { class: 'ghost small', 'aria-label': t('ctlReload'), title: t('ctlReload'), onclick: () => send({ type: 'reload' }) }, '⟳'),
      h('button', { class: 'ghost small', 'aria-label': t('ctlScrollUp'), title: t('ctlScrollUp'), onclick: () => send({ type: 'wheel', x: size.width / 2, y: size.height / 2, dx: 0, dy: -500 }) }, '▲'),
      h('button', { class: 'ghost small', 'aria-label': t('ctlScrollDown'), title: t('ctlScrollDown'), onclick: () => send({ type: 'wheel', x: size.width / 2, y: size.height / 2, dx: 0, dy: 500 }) }, '▼'),
      h('button', { class: 'ghost small', 'aria-label': t('ctlEnter'), title: t('ctlEnter'), onclick: () => send({ type: 'key', key: 'Enter' }) }, '↵'),
      h('button', { class: 'ghost small', 'aria-label': t('ctlBackspace'), title: t('ctlBackspace'), onclick: () => send({ type: 'key', key: 'Backspace' }) }, '⌫'),
      desktopUrl ? h('a', { href: desktopUrl, target: '_blank', rel: 'noopener noreferrer', class: 'small' }, t('fullDesktop')) : null),
    urlLine,
    h('div', { class: 'screen-wrap' }, screen),
    typer,
    status,
    h('div', { class: 'row' }, session.actions.map((a) => h('button', { class: a === 'cancel' ? 'danger' : undefined, onclick: finish(a) }, t(label[a] ?? a)))),
    h('p', { class: 'small muted', text: t('takeControlHelp') }),
  );

  // Phones get a phone-sized page so it is readable without zooming.
  if (window.innerWidth < 700) send({ type: 'viewport', width: 412, height: 860 });

  stopControl();
  controlStream = new EventSource(`/api/takeovers/${id}/stream`);
  controlStream.addEventListener('frame', (e) => {
    const f = JSON.parse(e.data);
    size = { width: f.width, height: f.height };
    screen.src = `data:image/jpeg;base64,${f.data}`;
    screen.alt = `${t('takeControl')}: ${session.title} — ${f.url}`;
    urlLine.textContent = f.url;
    status.textContent = '';
  });
  controlStream.addEventListener('info', (e) => { session = JSON.parse(e.data); urlLine.textContent = session.url; });
  controlStream.addEventListener('end', (e) => {
    status.textContent = `${t('sessionEnded')} (${JSON.parse(e.data).result})`;
    stopControl();
  });
  controlStream.addEventListener('error', (e) => {
    if (e.data) status.textContent = JSON.parse(e.data).message;
    else if (controlStream?.readyState === EventSource.CLOSED) status.textContent = t('sessionEnded');
  });
}

// --- this device: phone link, notifications, sign out -------------------------
function phonePanel(s) {
  const box = h('div', { class: 'panel' }, h('h2', { text: t('phone') }), h('p', { class: 'small', text: t('phoneHelp') }));
  const link = h('div', { class: 'small' });
  box.append(link);
  api('/api/access').then((r) => {
    if (!r.ok || !r.body.hosts?.length) return;
    const url = `${r.body.publicUrl || `https://${r.body.hosts[0]}:<port>`}/?token=${r.body.token}`;
    link.replaceChildren(h('p', { class: 'small', text: t('phoneLinkHelp') }), h('code', { class: 'url', text: url }));
  });
  const status = h('span', { class: 'small muted', text: `${t('pushDevices')}: ${s.pushDevices ?? 0}` });
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  box.append(h('h3', { text: t('notifications') }),
    supported ? h('div', { class: 'row' },
      h('button', { onclick: async () => {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') return toast(t('pushDenied'));
        const key = await api('/api/push/key');
        let sub;
        try {
          const reg = await navigator.serviceWorker.ready;
          sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key.body.publicKey) });
        } catch (error) {
          return toast(`${t('pushFailed')} (${error.message})`);
        }
        const r = await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
        toast(r.ok ? t('pushOn') : errorText(r));
        if (r.ok) status.textContent = `${t('pushDevices')}: ${r.body.devices}`;
      } }, t('pushEnable')),
      h('button', { class: 'ghost', onclick: async () => { const r = await api('/api/push/test', { method: 'POST', body: {} }); toast(r.ok ? `${t('pushSent')}: ${r.body.delivered}/${r.body.devices}` : errorText(r)); } }, t('pushTest')),
      status)
      : h('p', { class: 'small muted', text: t('pushUnsupported') }),
    h('h3', { text: t('signOutTitle') }),
    h('p', { class: 'small muted', text: t('signOutHelp') }),
    h('button', { class: 'danger', onclick: async () => {
      if (!confirm(t('signOutConfirm'))) return;
      const reg = await navigator.serviceWorker?.ready?.catch?.(() => null);
      const sub = await reg?.pushManager?.getSubscription?.().catch(() => null);
      if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); await sub.unsubscribe().catch(() => {}); }
      await api('/api/logout', { method: 'POST', body: {} });
      if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
      location.href = '/';
    } }, t('signOut')));
  return box;
}

function base64UrlToBytes(text) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function more() {
  render(h('h1', { text: t('more') }), h('div', { class: 'panel' }, IN_MORE.map((k) => h('a', { href: `#/${k}`, class: 'menu-row' }, icon(k), navLabel(k)))));
}

// --- boot ---------------------------------------------------------------------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  $('install').hidden = false;
  $('install').textContent = t('install');
});
$('install').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('install').hidden = true;
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('hashchange', route);

(async () => {
  const res = await api('/api/settings');
  setLanguage(res.ok ? res.body.settings.language : 'en');
  if (!location.hash) location.hash = '#/home';
  else route();
  setInterval(refreshState, 15_000);
})();

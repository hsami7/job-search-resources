// The resume coach on its own page: a conversation, and a checklist of what your profile still lacks.
const CHECKS = [
  ['contact', (f) => f.contact.email && f.contact.phone], ['links', (f) => f.contact.linkedin || f.contact.github || f.contact.website],
  ['targets', (f) => f.targetTitles.length], ['summary', (f) => f.headline && f.summary],
  ['experience', (f) => f.experience.some((e) => e.bullets.length)], ['numbers', (f) => f.experience.some((e) => e.bullets.some((b) => /\d/.test(b)))],
  ['projects', (f) => f.projects.length], ['education', (f) => f.education.length],
  ['skills', (f) => f.skills.length >= 5], ['languages', (f) => f.languages.length],
];

export async function coach({ h, t, api, render, toast, errorText }) {
  const [factsRes, chatRes] = await Promise.all([api('/api/facts'), api('/api/studio/chat')]);
  if (!factsRes.ok || !chatRes.ok) return render(h('p', { text: errorText(factsRes.ok ? chatRes : factsRes) }));
  let facts = factsRes.body.facts;
  const messages = chatRes.body.messages;

  const log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite', 'aria-label': t('coachTitle') });
  const toEnd = () => { log.scrollTop = log.scrollHeight; };
  const input = h('textarea', { rows: 1, placeholder: t('typeAnswer'), 'aria-label': t('typeAnswer'), enterkeyhint: 'send' });
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; };
  const ask = (text) => { input.value = text; grow(); input.focus(); };

  // --- checklist ---
  const meter = h('progress', { max: CHECKS.length, 'aria-label': t('profileStrength') });
  const count = h('b');
  const items = h('ul', { class: 'checklist' });
  const side = h('details', { class: 'panel coach-side', open: matchMedia('(min-width: 900px)').matches },
    h('summary', {}, `${t('profileStrength')} `, count), meter, items, h('a', { href: '#/studio', class: 'small', text: t('seeResume') }));
  function strength() {
    const done = CHECKS.filter(([, ok]) => ok(facts));
    meter.value = done.length;
    count.textContent = `${done.length}/${CHECKS.length}`;
    items.replaceChildren(...CHECKS.map(([key, ok]) => h('li', {}, ok(facts)
      ? h('span', { class: 'done', text: `✓ ${t(`chk_${key}`)}` })
      : h('button', { type: 'button', class: 'ghost small', onclick: () => ask(`${t('askMeAbout')} ${t(`chk_${key}`).toLocaleLowerCase()}`) }, t(`chk_${key}`)))));
  }

  // --- messages ---
  const proposal = (m, index) => {
    const action = m.added ? h('span', { class: 'pill good', text: t('addedToProfile') }) : h('button', { class: 'small', onclick: async (e) => {
      e.target.disabled = true;
      const r = await api('/api/studio/apply', { method: 'POST', body: { index } });
      if (!r.ok) { e.target.disabled = false; return toast(errorText(r)); }
      facts = r.body.facts;
      e.target.replaceWith(h('span', { class: 'pill good', text: t('addedToProfile') }));
      strength();
    } }, t('addToProfile'));
    return h('div', { class: 'proposal' }, h('b', { class: 'small', text: t('proposal') }), h('pre', { class: 'text small', dir: 'auto', text: describe(m.add) }),
      m.unknown?.length ? h('p', { class: 'notice small', text: `${t('checkNumbers')}: ${m.unknown.join(', ')}` }) : null, action);
  };
  const bubble = (m, index) => h('div', { class: `bubble ${m.role}` }, h('span', { class: 'sr-only', text: m.role === 'you' ? t('you') : t('coachTitle') }),
    h('div', { dir: 'auto', text: m.text }), m.add ? proposal(m, index) : null);
  const hello = h('div', { class: 'bubble coach' }, t('coachHello'));
  const starters = messages.length ? null : h('div', { class: 'starters' }, ['starterJob', 'starterRecent', 'starterBullets'].map((k) => h('button', { type: 'button', class: 'ghost small', onclick: () => ask(t(k)) }, t(k))));
  log.append(hello, ...messages.map(bubble), ...(starters ? [starters] : []));

  // --- composer ---
  const send = h('button', { type: 'submit' }, t('send'));
  const problem = h('p', { class: 'notice small', role: 'alert', hidden: true });
  const form = h('form', { class: 'composer', onsubmit: async (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (!message || send.disabled) return;
    send.disabled = true;
    problem.hidden = true;
    starters?.remove();
    const mine = h('div', { class: 'bubble you', dir: 'auto', text: message });
    const seconds = h('span');
    const typing = h('div', { class: 'bubble coach typing', role: 'status' }, h('span', { text: t('thinking') }), ' ', seconds);
    let waited = 0;
    const timer = setInterval(() => { waited += 1; seconds.textContent = `${waited}s`; }, 1000);
    log.append(mine, typing);
    input.value = ''; grow(); toEnd();
    const r = await api('/api/studio/chat', { method: 'POST', body: { message } });
    clearInterval(timer);
    typing.remove();
    send.disabled = false;
    if (!r.ok) {
      mine.remove();
      if (!input.value) { input.value = message; grow(); } // nothing you typed is lost
      problem.textContent = errorText(r);
      problem.hidden = false;
      return;
    }
    const answer = bubble(r.body.messages.at(-1), r.body.messages.length - 1);
    log.append(answer);
    log.scrollTop = answer.offsetTop - log.offsetTop - 60; // start of the answer, not its end
  } }, input, send);
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); } });

  strength();
  render(
    h('div', { class: 'row between coach-head' }, h('h1', { text: t('coachTitle') }),
      h('button', { class: 'ghost small', onclick: async () => { if (!confirm(t('confirmDelete'))) return; await api('/api/studio/chat', { method: 'DELETE' }); coach({ h, t, api, render, toast, errorText }); } }, t('newChat'))),
    h('div', { class: 'coach-page' }, side,
      h('section', { class: 'panel chat-box' }, log, problem, form, h('p', { class: 'small muted', text: t('coachHelp') }))));
  toEnd();
}

// A proposal in plain lines, so you can read exactly what would be added.
function describe(add) {
  const out = [];
  const walk = (value, label) => {
    if (Array.isArray(value)) value.forEach((v) => walk(v, label));
    else if (value && typeof value === 'object') {
      const line = Object.entries(value).filter(([k, v]) => k !== 'level' && k !== 'bullets' && v && String(v).length).map(([, v]) => (Array.isArray(v) ? v.join(', ') : v)).join(' · ');
      if (line) out.push(`${label}: ${line}`);
      for (const b of value.bullets ?? []) out.push(`  • ${b}`);
    } else if (value) out.push(`${label}: ${value}`);
  };
  for (const [k, v] of Object.entries(add)) walk(v, k);
  return out.join('\n');
}

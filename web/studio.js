// Resume studio screen: score, AI review and the template library.
export async function studio({ h, t, api, render, toast, errorText }) {
  const [factsRes, resumeRes, tplRes, setRes] = await Promise.all(['/api/facts', '/api/resume', '/api/templates', '/api/settings'].map((p) => api(p)));
  if (!factsRes.ok) return render(h('p', { text: errorText(factsRes) }));
  const reload = () => studio({ h, t, api, render, toast, errorText });
  const file = resumeRes.body.resume;
  const busy = async (button, work) => {
    const label = button.textContent;
    button.disabled = true; button.textContent = t('loading');
    try { await work(); } finally { button.disabled = false; button.textContent = label; }
  };

  // --- score ---
  const upload = h('input', { type: 'file', accept: '.pdf,.docx', onchange: async (e) => {
    const picked = e.target.files[0];
    if (!picked) return;
    const r = await api('/api/resume', { method: 'POST', raw: picked, headers: { 'x-filename': encodeURIComponent(picked.name), 'content-type': 'application/octet-stream' } });
    if (!r.ok) return toast(errorText(r));
    if (!r.body.resume.chars) return toast(t('resumeNoText'));
    reload();
  } });
  const jobText = h('textarea', { rows: 3, placeholder: t('pasteJob'), 'aria-label': t('pasteJob') });
  const hasProfile = Boolean(factsRes.body.facts.contact.name || factsRes.body.facts.experience.length || factsRes.body.facts.education.length);
  const source = h('select', { 'aria-label': t('scoreWhat'), onchange: () => scoreButton.click() },
    hasProfile ? h('option', { value: 'profile', text: t('scoreProfile') }) : null,
    file ? h('option', { value: 'file', text: `${t('scoreFile')}: ${file.filename}` }) : null);
  const scoreOut = h('div', { role: 'status' });
  const reviewOut = h('div', { role: 'status' });
  const ask = () => ({ source: source.value, job: jobText.value });
  const showScore = (r) => scoreOut.replaceChildren(...[
    h('p', {}, h('span', { class: `score ${r.score >= 70 ? 'high' : r.score < 40 ? 'low' : ''}`, text: r.score }), ' / 100'),
    r.score >= 90 ? null : source.value === 'profile' ? fixBox() : h('p', { class: 'small muted', text: t('fixProfileOnly') }),
    h('table', {}, r.parts.map((p) => h('tr', {}, h('td', { text: t(`ats_${p.id}`) }), h('td', { text: `${p.points}/${p.max}` }), h('td', { class: 'muted small', text: p.points < p.max ? t(`fix_${p.id}`) : '✓' })))),
    r.keywords ? h('p', { class: 'small' }, h('b', { text: `${t('kwFound')}: ` }), r.keywords.found.join(', ') || '—') : null,
    r.keywords ? h('p', { class: 'small' }, h('b', { text: `${t('kwMissing')}: ` }), r.keywords.missing.join(', ') || '—') : null].filter(Boolean));
  function fixBox() {
    const out = h('div', {});
    const button = h('button', { onclick: () => busy(button, async () => {
      const r = await api('/api/studio/fix', { method: 'POST', body: { job: jobText.value } });
      if (!r.ok) return toast(errorText(r));
      if (!r.body.changes.length) return out.replaceChildren(h('p', { text: t('fixNothing') }));
      const save = h('button', { onclick: () => busy(save, async () => {
        const done = await api('/api/studio/fix/apply', { method: 'POST', body: {} });
        if (!done.ok) return toast(errorText(done));
        toast(t('saved')); reload();
      }) }, t('fixSave'));
      out.replaceChildren(h('p', {}, h('b', { text: `${r.body.before} → ${r.body.after} / 100` })),
        h('ul', {}, r.body.changes.map((c) => h('li', {}, c.where ? h('b', { text: c.where }) : null, h('div', { class: 'muted small' }, h('s', { text: c.old })), h('div', { text: c.new })))),
        save);
    }) }, t('fixButton'));
    return h('div', {}, button, h('p', { class: 'small muted', text: t('fixHelp') }), out);
  }
  const scoreButton = h('button', { onclick: () => busy(scoreButton, async () => {
    const r = await api('/api/studio/score', { method: 'POST', body: ask() });
    if (r.ok) showScore(r.body); else toast(errorText(r));
  }) }, t('atsButton'));
  const reviewButton = h('button', { class: 'ghost', onclick: () => busy(reviewButton, async () => {
    const r = await api('/api/studio/review', { method: 'POST', body: ask() });
    if (!r.ok) return toast(errorText(r));
    reviewOut.replaceChildren(h('h3', { text: `${r.body.rating}/10 · ${r.body.verdict}` }),
      h('ul', {}, r.body.strengths.map((s) => h('li', { text: `+ ${s}` }))),
      h('ul', {}, r.body.problems.map((p) => h('li', {}, p.issue, h('div', { class: 'muted small', text: p.fix })))));
  }) }, t('aiReview'));
  const fill = h('button', { class: 'ghost', onclick: () => busy(fill, async () => {
    const r = await api('/api/studio/import', { method: 'POST', body: {} });
    if (r.ok) { toast(t('saved')); reload(); } else toast(errorText(r));
  }) }, t('fillProfile'));

  // --- templates ---
  const templates = (tplRes.body.templates ?? []).filter((x) => x.kind === 'resume');
  let selected = setRes.body.settings?.templates?.resume ?? 'default-resume-html';
  const frame = h('iframe', { class: 'preview', title: t('preview'), sandbox: 'allow-same-origin' });
  const links = ['en', 'fr'].map((lang) => ({ lang, a: h('a', { class: 'button' }, `${t('downloadPdf')} ${lang.toUpperCase()}`) }));
  const download = hasProfile ? h('span', { class: 'row' }, links.map((l) => l.a)) : h('span', { class: 'notice small', text: t('err_profile_empty') });
  const previewLang = h('select', { onchange: () => show(selected) }, [['', t('asWritten')], ['en', 'English'], ['fr', 'Français']].map(([v, label]) => h('option', { value: v, text: label })));
  const cards = h('div', { class: 'row' }, templates.map((x) => h('button', { class: 'ghost small', 'data-id': x.id, onclick: () => show(x.id) }, x.name)));
  function show(id) {
    selected = id;
    frame.src = `/api/studio/preview?template=${encodeURIComponent(id)}&lang=${previewLang.value}`;
    for (const l of links) l.a.href = `/api/studio/resume.pdf?template=${encodeURIComponent(id)}&lang=${l.lang}`;
    for (const b of cards.children) b.setAttribute('aria-pressed', String(b.dataset.id === id));
  }
  const inUse = h('p', { class: 'small muted', role: 'status' });
  const showInUse = () => { inUse.textContent = `${t('inUse')}: ${templates.find((x) => x.id === setRes.body.settings.templates.resume)?.name ?? ''}. ${t('inUseHelp')}`; };
  showInUse();
  const use = h('button', { class: 'ghost', onclick: async () => {
    const current = setRes.body.settings.templates;
    const r = await api('/api/settings', { method: 'PUT', body: { settings: { templates: { ...current, resume: selected } } } });
    if (!r.ok) return toast(errorText(r));
    setRes.body.settings = r.body.settings;
    showInUse();
    toast(t('saved'));
  } }, t('useForApplications'));

  render(h('h1', { text: t('studio') }),
    h('div', { class: 'panel' }, h('h2', { text: t('atsTitle') }), h('label', {}, t('uploadResume'), upload),
      h('label', {}, t('scoreWhat'), source), jobText, h('div', { class: 'row' }, scoreButton, reviewButton, file ? fill : null), scoreOut, reviewOut),
    h('div', { class: 'panel row between' }, h('span', { text: t('coachPitch') }), h('a', { href: '#/coach', class: 'button' }, t('openCoach'))),
    h('div', { class: 'panel' }, h('h2', { text: t('templateLibrary') }), cards, h('label', {}, t('previewLang'), previewLang), frame, h('div', { class: 'row' }, download, use), inUse));
  show(templates.some((x) => x.id === selected) ? selected : templates[0]?.id);
  if (source.value) scoreButton.click(); // the rules run on the server, no AI cost
}

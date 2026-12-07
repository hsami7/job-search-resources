// Resume and letter templates. One tiny syntax for HTML and LaTeX:
//   {{path}}            value, escaped for the template format
//   {{#list}}..{{/list}} repeat for each item ({{.}} is the item itself);
//                       for a non-list value, render once if it is truthy
//   {{^list}}..{{/list}} render when empty or missing
//   {{#list.length}}..{{/list.length}} render once when the list is not empty
// LaTeX files compile with `tectonic` on this PC (Overleaf has no public compile API).
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { now } from './db.js';
import { logEvent } from './events.js';
import { htmlToPdf } from './browser.js';

const run = promisify(execFile);

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const escapeLatex = (s) => String(s ?? '').replace(/[\\{}$&#^_%~]/g, (c) => ({
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', $: '\\$', '&': '\\&', '#': '\\#', '^': '\\textasciicircum{}', _: '\\_', '%': '\\%', '~': '\\textasciitilde{}',
})[c]);

function lookup(scopes, key) {
  if (key === '.') return scopes[0];
  for (const scope of scopes) {
    let value = scope;
    let found = true;
    for (const part of key.split('.')) {
      if (value != null && typeof value === 'object' && part in value) value = value[part];
      else { found = false; break; }
    }
    if (found) return value;
  }
  return undefined;
}

export function render(template, data, format = 'html') {
  const escape = format === 'latex' ? escapeLatex : escapeHtml;
  const walk = (tpl, scopes) => tpl.replace(/\{\{([#^])\s*([\w.]+)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}|\{\{\s*([\w.]+)\s*\}\}/g,
    (match, mark, sectionKey, inner, valueKey) => {
      if (valueKey) {
        const v = lookup(scopes, valueKey);
        return v == null || typeof v === 'object' ? '' : escape(v);
      }
      const v = lookup(scopes, sectionKey);
      const empty = v == null || v === false || v === '' || v === 0 || (Array.isArray(v) && v.length === 0);
      if (mark === '^') return empty ? walk(inner, scopes) : '';
      if (empty) return '';
      if (Array.isArray(v)) return v.map((item) => walk(inner, [item, ...scopes])).join('');
      return walk(inner, typeof v === 'object' ? [v, ...scopes] : scopes);
    });
  return walk(String(template), [data]);
}

const LABELS = {
  en: { summary: 'Profile', experience: 'Experience', education: 'Education', projects: 'Projects', skills: 'Skills', certificates: 'Certificates', languages: 'Languages', present: 'present' },
  fr: { summary: 'Profil', experience: 'Expérience', education: 'Formation', projects: 'Projets', skills: 'Compétences', certificates: 'Certifications', languages: 'Langues', present: "aujourd'hui" },
};

const RESUME_HTML = `<!doctype html><html lang="{{lang}}"><head><meta charset="utf-8"><title>{{contact.name}}</title>
<style>
body{font-family:Helvetica,Arial,sans-serif;font-size:10.5pt;color:#111;line-height:1.35;margin:0}
h1{font-size:20pt;margin:0}.headline{font-size:11.5pt;color:#333;margin:2px 0 6px}
.contact{font-size:9.5pt;color:#333}.contact span+span:before{content:" · "}
h2{font-size:11pt;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #999;margin:14px 0 6px;padding-bottom:2px}
.row{display:flex;justify-content:space-between;gap:12px}.row b{font-weight:600}.muted{color:#444}
ul{margin:3px 0 8px 16px;padding:0}li{margin:1px 0}.item{margin-bottom:6px}
</style></head><body>
<h1>{{contact.name}}</h1>{{#headline}}<div class="headline">{{headline}}</div>{{/headline}}
<div class="contact">{{#contact.email}}<span>{{contact.email}}</span>{{/contact.email}}{{#contact.phone}}<span>{{contact.phone}}</span>{{/contact.phone}}{{#contact.city}}<span>{{contact.city}}{{#contact.country}}, {{contact.country}}{{/contact.country}}</span>{{/contact.city}}{{#contact.linkedin}}<span>{{contact.linkedin}}</span>{{/contact.linkedin}}{{#contact.github}}<span>{{contact.github}}</span>{{/contact.github}}{{#contact.website}}<span>{{contact.website}}</span>{{/contact.website}}</div>
{{#summary}}<h2>{{labels.summary}}</h2><p>{{summary}}</p>{{/summary}}
{{#experience.length}}<h2>{{labels.experience}}</h2>{{/experience.length}}{{#experience}}<div class="item"><div class="row"><span><b>{{title}}</b>, {{company}}{{#location}} · {{location}}{{/location}}</span><span class="muted">{{start}} – {{end}}{{^end}}{{labels.present}}{{/end}}</span></div>{{#bullets.length}}<ul>{{/bullets.length}}{{#bullets}}<li>{{.}}</li>{{/bullets}}{{#bullets.length}}</ul>{{/bullets.length}}</div>{{/experience}}
{{#projects.length}}<h2>{{labels.projects}}</h2>{{/projects.length}}{{#projects}}<div class="item"><b>{{name}}</b>{{#techLine}} <span class="muted">({{techLine}})</span>{{/techLine}}<div>{{description}}</div></div>{{/projects}}
{{#education.length}}<h2>{{labels.education}}</h2>{{/education.length}}{{#education}}<div class="item"><div class="row"><span><b>{{degree}}</b>, {{school}}</span><span class="muted">{{start}} – {{end}}</span></div>{{#details}}<div>{{details}}</div>{{/details}}</div>{{/education}}
{{#skills.length}}<h2>{{labels.skills}}</h2><p>{{skillsLine}}</p>{{/skills.length}}
{{#certificates.length}}<h2>{{labels.certificates}}</h2>{{/certificates.length}}{{#certificates}}<div>{{name}}{{#issuer}}, {{issuer}}{{/issuer}}{{#year}} ({{year}}){{/year}}</div>{{/certificates}}
{{#languages.length}}<h2>{{labels.languages}}</h2><p>{{languagesLine}}</p>{{/languages.length}}
</body></html>`;

const LETTER_HTML = `<!doctype html><html lang="{{lang}}"><head><meta charset="utf-8"><title>{{letter.subject}}</title>
<style>body{font-family:Helvetica,Arial,sans-serif;font-size:11pt;line-height:1.5;color:#111;margin:0}.from{margin-bottom:18px}.subject{font-weight:600;margin:18px 0}p{margin:0 0 10px}</style>
</head><body><div class="from"><b>{{contact.name}}</b><br>{{contact.email}}{{#contact.phone}} · {{contact.phone}}{{/contact.phone}}</div>
<div>{{date}}</div><div class="subject">{{letter.subject}}</div>{{#paragraphs}}<p>{{.}}</p>{{/paragraphs}}</body></html>`;

// The library: one layout, different type and colour. All are one column with real text, which is what an ATS reads reliably.
const styled = (id, name, css) => ({ id, name, kind: 'resume', format: 'html', body: RESUME_HTML.replace('</style>', `${css}\n</style>`) });
const LIBRARY = [
  styled('classic-resume-html', 'Classic serif', 'body{font-family:Georgia,"Times New Roman",serif}h1{text-align:center}.headline,.contact{text-align:center}h2{border-bottom:1.5px solid #111}'),
  styled('modern-resume-html', 'Modern blue', 'h1{color:#1d4ed8;font-size:23pt}h2{color:#1d4ed8;border-bottom:2px solid #1d4ed8}'),
  styled('compact-resume-html', 'Compact (fits more on a page)', 'body{font-size:9.5pt;line-height:1.25}h1{font-size:17pt}h2{margin:9px 0 4px;font-size:10pt}.item{margin-bottom:3px}p{margin:3px 0}'),
  styled('minimal-resume-html', 'Minimal', 'h1{font-weight:300;font-size:25pt}h2{border:0;color:#666;letter-spacing:.18em;font-weight:500;font-size:9.5pt}'),
  styled('executive-resume-html', 'Executive', 'body{font-family:Cambria,"Liberation Serif",serif;font-size:11pt}h1{border-top:5px solid #14532d;padding-top:8px;color:#14532d}h2{color:#14532d;border-bottom:1px solid #14532d}'),
  styled('tech-resume-html', 'Technical', 'h1,h2{font-family:"DejaVu Sans Mono",Consolas,monospace}h1{font-size:18pt}h2{border:0;border-left:4px solid #0f766e;padding-left:7px;color:#0f766e}'),
];

export const BUILTIN_TEMPLATES = Object.freeze([
  ...LIBRARY,
  { id: 'default-resume-html', name: 'Default resume (one column, ATS friendly)', kind: 'resume', format: 'html', body: RESUME_HTML },
  { id: 'default-letter-html', name: 'Default cover letter', kind: 'letter', format: 'html', body: LETTER_HTML },
]);

export function seedTemplates(db) {
  const insert = db.prepare(`INSERT INTO templates (id, name, kind, format, body, builtin, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT (id) DO UPDATE SET body = excluded.body, name = excluded.name`);
  for (const t of BUILTIN_TEMPLATES) insert.run(t.id, t.name, t.kind, t.format, t.body, now());
}

export function listTemplates(db) {
  return db.prepare('SELECT id, name, kind, format, builtin, created_at AS createdAt FROM templates ORDER BY builtin DESC, name').all()
    .map((t) => ({ ...t, builtin: Boolean(t.builtin) }));
}

export function getTemplate(db, id) {
  return db.prepare('SELECT * FROM templates WHERE id = ?').get(id) ?? null;
}

export function saveTemplate(db, { id, name, kind, format, body }) {
  if (!['resume', 'letter'].includes(kind)) return { error: 'invalid_kind' };
  if (!['html', 'latex'].includes(format)) return { error: 'invalid_format' };
  if (!body || String(body).length > 500_000) return { error: 'invalid_body' };
  const existing = id ? getTemplate(db, id) : null;
  if (existing?.builtin) return { error: 'builtin_is_read_only' };
  const tid = id || randomUUID();
  db.prepare(`INSERT INTO templates (id, name, kind, format, body, builtin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, format = excluded.format, body = excluded.body`)
    .run(tid, String(name ?? '').slice(0, 120) || 'My template', kind, format, String(body), now());
  logEvent(db, 'template.saved', tid, { kind, format });
  return { id: tid };
}

export function deleteTemplate(db, id) {
  const t = getTemplate(db, id);
  if (!t) return { error: 'not_found' };
  if (t.builtin) return { error: 'builtin_is_read_only' };
  db.prepare('DELETE FROM templates WHERE id = ?').run(id);
  return { ok: true };
}

// Data a template sees. Contact always comes from your facts, never the AI.
export function documentData({ facts, draft, language }) {
  const lang = language === 'fr' ? 'fr' : 'en';
  const resume = draft.resume ?? {};
  const letterBody = String(draft.letter?.body ?? '');
  return {
    lang,
    labels: LABELS[lang],
    contact: facts.contact,
    headline: resume.headline ?? facts.headline,
    summary: resume.summary ?? '',
    experience: resume.experience ?? [],
    education: resume.education ?? [],
    projects: (resume.projects ?? []).map((p) => ({ ...p, techLine: (p.tech ?? []).join(', ') })),
    skills: resume.skills ?? [],
    skillsLine: (resume.skills ?? []).join(' · '),
    certificates: resume.certificates ?? [],
    languages: resume.languages ?? [],
    languagesLine: (resume.languages ?? []).map((l) => (l.level ? `${l.name} (${l.level})` : l.name)).join(' · '),
    letter: { subject: draft.letter?.subject ?? '', body: letterBody },
    paragraphs: letterBody.split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean),
    date: new Date().toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
  };
}

export async function renderPdf(template, data) {
  const source = render(template.body, data, template.format);
  if (template.format === 'html') return htmlToPdf(source);
  return compileLatex(source);
}

export async function compileLatex(source) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jobpilot-tex-'));
  try {
    writeFileSync(path.join(dir, 'doc.tex'), source);
    try {
      await run('tectonic', ['-X', 'compile', '--untrusted', '--outdir', dir, path.join(dir, 'doc.tex')], { timeout: 180_000 });
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('LaTeX templates need tectonic installed on this PC (https://tectonic-typesetting.github.io)');
      throw new Error(`LaTeX compile failed: ${String(error.stderr ?? error.message).slice(-600)}`);
    }
    return readFileSync(path.join(dir, 'doc.pdf'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

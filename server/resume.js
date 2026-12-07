// Resume upload: content-addressed storage, signature checks, text extraction
// (PDF via pdfjs-dist, DOCX via a minimal zip reader). The original filename is
// metadata only and never becomes a path.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
import { now } from './db.js';
import { logEvent } from './events.js';

export const MAX_RESUME_BYTES = 8 * 1024 * 1024;
const TYPES = {
  '.pdf': { type: 'application/pdf', magic: Buffer.from('%PDF-') },
  '.docx': { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: Buffer.from([0x50, 0x4b, 0x03, 0x04]) },
};

export function cleanFilename(raw) {
  const base = String(raw ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"]/g, '').trim();
  return base.slice(-120) || 'resume.pdf';
}

export function inspectResume(buffer, filename) {
  if (!buffer?.length) return { ok: false, error: 'empty_file' };
  if (buffer.length > MAX_RESUME_BYTES) return { ok: false, error: 'file_too_large' };
  const ext = path.extname(filename).toLowerCase();
  const spec = TYPES[ext];
  if (!spec) return { ok: false, error: 'only_pdf_or_docx' };
  if (!buffer.subarray(0, spec.magic.length).equals(spec.magic)) return { ok: false, error: 'content_does_not_match_extension' };
  return { ok: true, ext, contentType: spec.type };
}

export async function storeResume(db, { buffer, filename, artifactsDir }) {
  const name = cleanFilename(filename);
  const checked = inspectResume(buffer, name);
  if (!checked.ok) return { status: 'invalid', error: checked.error };
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  mkdirSync(artifactsDir, { recursive: true });
  const file = path.join(path.resolve(artifactsDir), `${sha256}${checked.ext}`);
  if (!existsSync(file)) writeFileSync(file, buffer);
  let text = '';
  try {
    text = checked.ext === '.pdf' ? await pdfText(buffer) : docxText(buffer);
    // A scanned PDF has no text layer: read it with OCR when the machine has it.
    if (checked.ext === '.pdf' && text.replace(/\s/g, '').length < 20) {
      const scanned = await ocrText(file).catch((error) => { logEvent(db, 'resume.ocr_failed', sha256, { error: String(error?.message ?? error).slice(0, 200) }); return ''; });
      if (scanned) { text = scanned; logEvent(db, 'resume.ocr', sha256, { chars: scanned.length }); }
    }
  } catch (error) {
    text = '';
    logEvent(db, 'resume.text_failed', sha256, { error: String(error?.message ?? error).slice(0, 200) });
  }
  db.prepare(`INSERT INTO resumes (sha256, filename, bytes, content_type, path, text, stored_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (sha256) DO UPDATE SET text = excluded.text, filename = excluded.filename, stored_at = excluded.stored_at`)
    .run(sha256, name, buffer.length, checked.contentType, file, text, now());
  logEvent(db, 'resume.stored', sha256, { filename: name, bytes: buffer.length, chars: text.length });
  return { status: 'ok', resume: { sha256, filename: name, bytes: buffer.length, chars: text.length }, text };
}

export function latestResume(db) {
  return db.prepare('SELECT sha256, filename, bytes, content_type, path, text, stored_at FROM resumes ORDER BY stored_at DESC LIMIT 1').get() ?? null;
}

// pdfjs lists right-to-left glyph runs in visual order, each glyph as an Arabic
// presentation form. Reverse each run, fold the forms back to ordinary letters
// and use the gaps between glyphs to find the word breaks.
export function lineText(raw) {
  // A blank item between two right-to-left items belongs to the same run (it is the space between two words).
  const items = raw.map((it, k) => (!it.str.trim() && raw[k - 1]?.dir === 'rtl' && raw.slice(k + 1).find((n) => n.str.trim())?.dir === 'rtl' ? { ...it, dir: 'rtl' } : it));
  let out = '';
  for (let i = 0; i < items.length;) {
    if (items[i].dir !== 'rtl') { out += `${items[i].str} `; i += 1; continue; }
    let j = i;
    while (j < items.length && items[j].dir === 'rtl') j += 1;
    const run = items.slice(i, j).reverse();
    let word = '';
    run.forEach((item, k) => {
      const next = run[k + 1];
      word += item.str.normalize('NFKC');
      // reversed order: the next item lies to the left of this one
      if (next && item.transform[4] - (next.transform[4] + next.width) > Math.max(1.2, (item.height || 10) * 0.12)) word += ' ';
    });
    out += `${word} `;
    i = j;
  }
  return out.replace(/\s+/g, ' ').trim();
}

// OCR is optional. JOBPILOT_OCR names a program that takes the PDF path and prints its text;
// otherwise `pdftoppm` + `tesseract` are used when both are installed (languages: JOBPILOT_OCR_LANG, default fra+eng).
export async function ocrText(file, env = process.env) {
  const opts = { timeout: 180_000, maxBuffer: 20 * 1024 * 1024 };
  if (env.JOBPILOT_OCR) return (await run(env.JOBPILOT_OCR, [file], opts)).stdout.trim();
  const have = async (cmd) => run(cmd, ['--version'], { timeout: 10_000 }).then(() => true, (e) => e.code !== 'ENOENT');
  if (!(await have('tesseract')) || !(await have('pdftoppm'))) return '';
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jobpilot-ocr-'));
  try {
    await run('pdftoppm', ['-r', '200', '-png', '-l', '4', file, path.join(dir, 'p')], opts);
    const parts = [];
    for (const png of readdirSync(dir).filter((f) => f.endsWith('.png')).sort()) {
      parts.push((await run('tesseract', [path.join(dir, png), 'stdout', '-l', env.JOBPILOT_OCR_LANG || 'fra+eng'], opts)
        .catch(() => run('tesseract', [path.join(dir, png), 'stdout'], opts))).stdout.trim());
    }
    return parts.join('\n\n').trim();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function pdfText(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const content = await (await doc.getPage(i)).getTextContent();
    const lines = [];
    let row = [];
    const flush = () => { if (row.length) lines.push(lineText(row)); row = []; };
    for (const item of content.items) {
      if (item.str !== undefined && (item.str || row.length)) row.push(item);
      if (item.hasEOL) flush();
    }
    flush();
    pages.push(lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));
  }
  await task.destroy();
  return pages.join('\n\n');
}

// DOCX is a zip; read word/document.xml from the central directory.
export function docxText(buffer) {
  const xml = zipEntry(buffer, 'word/document.xml');
  if (!xml) return '';
  return xml.toString('utf8')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

function zipEntry(buffer, wanted) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (name === wanted) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 });
      return null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

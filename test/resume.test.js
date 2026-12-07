import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, chmodSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfText, lineText, storeResume } from '../server/resume.js';
import { setup } from './helpers.js';

const fixture = (n) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', n));

test('pdf: a two-column CV keeps both columns whole; an Arabic name comes out as real Arabic in word order', async () => {
  const text = await pdfText(fixture('cv_two_col.pdf'));
  for (const need of ['Youssef El Idrissi', 'يوسف الإدريسي', 'youssef.elidrissi.test@example.com', '+212 6 61 00 12 34', "Diplôme d'ingénieur en génie informatique", 'ENSA Marrakech', 'Atlas Soft', 'Maghreb Data', 'AWS Cloud Practitioner']) assert.ok(text.includes(need), `missing ${need}`);
});

test('pdf: right-to-left glyph runs are reversed, folded to letters and split into words by their gaps', () => {
  const g = (str, x, w = 5) => ({ str, dir: 'rtl', transform: [1, 0, 0, 1, x, 0], width: w, height: 10 });
  // visual left-to-right: "ي" "و" (word 2 on the left)  gap  "س" "ا" (word 1 on the right)
  assert.equal(lineText([g('ﻭ', 0), g('ﻳ', 5), g('ﺍ', 20), g('ﺳ', 25)]), 'سا يو');
});

test('ocr: a scanned PDF with no text layer is read through the OCR command when one is set', async () => {
  const ctx = setup(); const dir = mkdtempSync(path.join(os.tmpdir(), 'jp-ocr-'));
  const script = path.join(dir, 'ocr.sh'); writeFileSync(script, '#!/bin/sh\necho "Youssef El Idrissi - Développeur Node.js - Casablanca"\n'); chmodSync(script, 0o755);
  process.env.JOBPILOT_OCR = script;
  try {
    const r = await storeResume(ctx.db, { buffer: fixture('cv_scanned.pdf'), filename: 'scan.pdf', artifactsDir: dir });
    assert.ok(r.text.includes('Développeur Node.js')); assert.ok(r.resume.chars > 20);
  } finally { delete process.env.JOBPILOT_OCR; }
  const none = await storeResume(setup().db, { buffer: fixture('cv_scanned.pdf'), filename: 'scan.pdf', artifactsDir: dir });
  assert.equal(none.resume.chars, 0, 'no OCR available: stays empty, and the app says so');
});

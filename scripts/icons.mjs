// Renders web/icons/icon.svg to the PNG sizes the PWA manifest needs.
// Run once after changing the SVG: node scripts/icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { browserPath } from '../server/browser.js';

const svg = readFileSync(new URL('../web/icons/icon.svg', import.meta.url), 'utf8');
const browser = await chromium.launch({ executablePath: browserPath(), headless: true });
const page = await browser.newPage();
for (const [name, size, pad] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['icon-maskable-512.png', 512, 0.12]]) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * (1 - pad * 2));
  await page.setContent(`<body style="margin:0;background:#0f172a;display:grid;place-items:center;width:${size}px;height:${size}px">
    <img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${inner}" height="${inner}"></body>`);
  writeFileSync(new URL(`../web/icons/${name}`, import.meta.url), await page.screenshot({ omitBackground: false }));
}
await browser.close();
console.log('icons written');

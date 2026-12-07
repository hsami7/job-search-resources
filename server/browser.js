// One browser profile under data/browser-profile (never your own Chrome
// profile), shared by login, logged-in searches and form filling, so sessions
// you create survive restarts. PDF rendering uses a throwaway headless browser
// with JavaScript off and no network.
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { lookup } from 'node:dns/promises';
import { isPrivateHostLiteral, isPrivateIp } from './sites/web.js';

// Inside a container Chrome cannot make its own sandbox; JOBPILOT_NO_SANDBOX=1 (set by the Docker image) turns it off.
const containerArgs = () => (process.env.JOBPILOT_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []);

const CANDIDATES = ['/usr/bin/brave-browser', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];

export function browserPath(env = process.env) {
  if (env.JOBPILOT_BROWSER) return env.JOBPILOT_BROWSER;
  return CANDIDATES.find((p) => existsSync(p)) ?? null;
}

// One mode for the whole run: a real window when a display exists (DISPLAY set,
// or macOS/Windows), otherwise headless. Either way you can watch and drive any
// page through "Take control" in the app, so no display is ever required.
export function wantsWindow(env = process.env, platform = process.platform) {
  if (env.JOBPILOT_HEADLESS === '1') return false;
  return platform !== 'linux' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function createBrowser({ profileDir, headed = wantsWindow() }) {
  let context = null;
  let launching = null;

  // A single launch promise covers concurrent callers: the profile folder can
  // only be opened by one browser at a time.
  function getContext() {
    if (context) return Promise.resolve(context);
    if (launching) return launching;
    const executablePath = browserPath();
    if (!executablePath) return Promise.reject(new Error('no Chrome, Chromium or Brave found; set JOBPILOT_BROWSER'));
    mkdirSync(profileDir, { recursive: true });
    launching = chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: !headed,
      viewport: { width: 1280, height: 900 },
      args: ['--no-first-run', '--no-default-browser-check', ...containerArgs()],
    }).then(async (ctx) => {
      // Pages opened from job postings may not reach this machine, the LAN or the tailnet.
      await ctx.route('**/*', async (route) => ((await blockedInBrowser(route.request().url())) ? route.abort('blockedbyclient') : route.continue()));
      context = ctx;
      ctx.on('close', () => { if (context === ctx) context = null; });
      return ctx;
    }).finally(() => { launching = null; });
    return launching;
  }

  async function newPage() {
    return (await getContext()).newPage();
  }

  async function withPage(fn) {
    const page = await newPage();
    try {
      return await fn(page);
    } finally {
      await page.close().catch(() => {});
    }
  }

  // A page at a site's login form. With a saved password (optional setting)
  // the fields are filled, but only when the page is still on the expected
  // site after redirects; you press sign-in and handle 2FA yourself.
  async function openLogin(url, credentials = null) {
    const page = await newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    if (credentials?.password && sameSite(page.url(), url)) {
      await page.waitForTimeout(1500);
      const password = page.locator('input[type="password"]:visible').first();
      if (await password.count()) {
        const user = page.locator('input[type="email"]:visible, input[autocomplete="username"]:visible, input[name*="user" i]:visible, input[name*="email" i]:visible, input[name*="login" i]:visible').first();
        if (credentials.username && await user.count()) await user.fill(credentials.username).catch(() => {});
        await password.fill(credentials.password).catch(() => {});
      }
    }
    return page;
  }

  async function close() {
    const ctx = context;
    context = null;
    if (ctx) await ctx.close().catch(() => {});
  }

  return { newPage, withPage, openLogin, close, headed, isOpen: () => Boolean(context) };
}

// Every page, frame and request a page makes: literal private IPs and local
// names at once, other hostnames by one cached DNS lookup (5 minutes).
const hostVerdicts = new Map();
export async function blockedInBrowser(raw) {
  if (process.env.JOBPILOT_ALLOW_PRIVATE === '1') return false;
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (!/^(https?|wss?):$/.test(url.protocol)) return false;
  if (isPrivateHostLiteral(raw)) return true;
  const host = url.hostname;
  const cached = hostVerdicts.get(host);
  if (cached && cached.until > Date.now()) return cached.blocked;
  const addresses = await lookup(host, { all: true }).catch(() => []);
  const blocked = addresses.some((a) => isPrivateIp(a.address));
  hostVerdicts.set(host, { blocked, until: Date.now() + 5 * 60_000 });
  if (hostVerdicts.size > 2000) hostVerdicts.clear();
  return blocked;
}

function sameSite(a, b) {
  try {
    const host = (u) => new URL(u).hostname.split('.').slice(-2).join('.');
    return host(a) === host(b);
  } catch { return false; }
}

export async function htmlToPdf(html, { format = 'A4' } = {}) {
  const executablePath = browserPath();
  if (!executablePath) throw new Error('no Chrome, Chromium or Brave found for PDF output; set JOBPILOT_BROWSER');
  const browser = await chromium.launch({ executablePath, headless: true, args: containerArgs() });
  try {
    const page = await browser.newPage({ javaScriptEnabled: false, offline: true });
    // The template is ours and the content is escaped; still, no network.
    await page.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    await page.setContent(html, { waitUntil: 'load' });
    return await page.pdf({ format, printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '14mm', right: '14mm' } });
  } finally {
    await browser.close().catch(() => {});
  }
}

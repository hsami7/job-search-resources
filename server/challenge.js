// Verification-wall detection, ported from v1 (spike/lib/freeze.js). Deliberately broad
// and fails safe: anything that looks like a human check hands the page to you, because a
// false alarm costs one click in "Take control" and a missed one costs the account.
const URL_PATTERNS = [/captcha/i, /\/challenge\b/i, /checkpoint/i, /\/verify\b/i, /verification/i, /\/otp\b/i, /two-?factor/i, /\/2fa\b/i, /security[-_]?check/i, /account[-_]?lock/i, /unusual[-_]?activity/i];
const TITLE_PATTERNS = [/just a moment/i, /attention required/i, /security check/i, /verify you are human/i, /are you a robot/i, /unusual activity/i, /two-factor/i, /verification code/i, /confirm your identity/i, /access denied/i];
const TEXT_PATTERNS = [/verify you are human/i, /enter the (verification|security) code/i, /we sent (a|an) (code|otp|link)/i, /complete the security check/i, /unusual activity/i, /your account (has been|is) (locked|temporarily locked)/i];

// Pure: url + title + DOM signals + the start of the page text -> a verdict.
export function classifyChallenge({ url = '', title = '', signals = [], text = '' }) {
  const all = [...signals];
  for (const re of TEXT_PATTERNS) if (re.test(String(text).slice(0, 4000))) all.push(`text:${re.source.slice(0, 30)}`);
  const hits = [];
  if (URL_PATTERNS.some((re) => re.test(url))) hits.push('url');
  if (TITLE_PATTERNS.some((re) => re.test(title))) hits.push('title');
  if (all.length) hits.push('dom');
  if (!hits.length) return { challenge: false, url, title };
  const type = all.includes('otp-field') || all.some((s) => s.startsWith('text:') && /code|otp/i.test(s)) ? 'otp'
    : all.includes('captcha-widget') ? 'captcha' : all.includes('cloudflare-block') ? 'cloudflare' : 'security-challenge';
  return { challenge: true, type, url, title, hits, signals: all };
}

// The same check on a live page.
export async function detectChallenge(page) {
  const url = page.url();
  const title = await page.title().catch(() => '');
  const dom = await page.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    const signals = [];
    if (q('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]')) signals.push('captcha-widget');
    if (q('#challenge-form, #cf-wrapper, .cf-browser-verification, #cf-please-wait')) signals.push('cloudflare-block');
    if (q('input[name*="otp" i], input[id*="otp" i], input[autocomplete="one-time-code"]')) signals.push('otp-field');
    if (q('form[action*="challenge" i], form[action*="verify" i]')) signals.push('challenge-form');
    return { signals, text: document.body?.innerText?.slice(0, 4000) ?? '' };
  }).catch(() => ({ signals: [], text: '' }));
  return classifyChallenge({ url, title, ...dom });
}

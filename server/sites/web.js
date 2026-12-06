import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
// Fetching pages politely: timeouts, size caps, robots.txt, block detection,
// and HTML to readable text with links kept.

export class SiteBlocked extends Error {
  constructor(message) { super(message); this.name = 'SiteBlocked'; }
}

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 jobPilot/2';
const MAX_BYTES = 5 * 1024 * 1024;
const BLOCK_TEXT = new RegExp([
  'captcha', 'are you a robot', 'not a bot', 'verify you are human', 'verifying you are human', 'security verification',
  'checking if the site connection is secure', 'checking your browser', 'access denied', 'unusual traffic', 'too many requests',
  'just a moment\\.\\.\\.', 'cf-chl', 'incapsula', 'request unsuccessful', 'trafic inhabituel', 'v[ée]rification requise',
  "vous n'[êe]tes pas un robot", 'acc[èe]s refus[ée]',
  // Login walls: the listings are hidden until you sign in.
  'sign in to (view|see|continue)', 'log in to (view|see|continue)', 'join (now )?to see', 'connectez-vous pour',
].join('|'), 'i');

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- no private addresses -----------------------------------------------------
// Links come from job postings, so the server must not be steered into its own
// API, the LAN, the tailnet or the cloud metadata service.
export class PrivateAddress extends Error {
  constructor(message) { super(message); this.name = 'PrivateAddress'; }
}

// IPv6 forms that embed an IPv4 address (::ffff:7f00:1, ::ffff:127.0.0.1, 64:ff9b::7f00:1,
// 2002:7f00:1::) are unwrapped to dotted IPv4 and judged as IPv4. Anything else
// that is a transition range with no business in a job link is refused outright.
function embeddedV4(v6) {
  const groups = (text) => {
    const [head, tail = null] = text.split('::');
    const side = (t) => (t === '' ? [] : t.split(':'));
    const h = side(head);
    const t = tail === null ? [] : side(tail);
    if (tail === null) return h.length === 8 ? h : null;
    const fill = 8 - h.length - t.length;
    return fill < 0 ? null : [...h, ...Array(fill).fill('0'), ...t];
  };
  let text = v6;
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[2].split('.').map(Number);
    text = `${dotted[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const g = groups(text);
  if (!g) return null;
  const w = g.map((x) => parseInt(x || '0', 16));
  if (w.some((x) => Number.isNaN(x))) return null;
  const v4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (n) => w.slice(0, n).every((x) => x === 0);
  if (zeros(5) && (w[5] === 0xffff || w[5] === 0)) return v4(w[6], w[7]); // ::ffff:a.b.c.d and ::a.b.c.d
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return v4(w[6], w[7]); // NAT64
  if (w[0] === 0x2002) return v4(w[1], w[2]); // 6to4
  return null;
}

export function isPrivateIp(ip) {
  const v = String(ip).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const kind = isIP(v);
  if (kind === 4) {
    const [a, b] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224 || (a === 198 && (b === 18 || b === 19));
  }
  if (kind === 6) {
    if (v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff')) return true;
    const inner = embeddedV4(v);
    if (inner) return isPrivateIp(inner);
    return /^(64:ff9b|2002|2001:0?:|2001:db8)/.test(v); // transition/doc ranges that did not unwrap
  }
  return false;
}

const allowPrivate = () => process.env.JOBPILOT_ALLOW_PRIVATE === '1';

export async function assertPublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new PrivateAddress('invalid link'); }
  if (!/^https?:$/.test(url.protocol)) throw new PrivateAddress(`${url.protocol} links are not allowed`);
  if (allowPrivate()) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.ts.net')) {
    throw new PrivateAddress(`${host} is a private address`);
  }
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) throw new Error(`${host} could not be resolved`);
  if (addresses.some((a) => isPrivateIp(a.address))) throw new PrivateAddress(`${host} points to a private address`);
  return url;
}

// Cheap check for browser requests (no DNS): literal private IPs and local names.
export function isPrivateHostLiteral(raw) {
  if (allowPrivate()) return false;
  try {
    const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.ts.net') || isPrivateIp(host);
  } catch { return false; }
}

export async function fetchText(url, { fetchImpl = fetch, accept = 'text/html,application/json;q=0.9,*/*;q=0.8', timeoutMs = 30_000, checkAddress = fetchImpl === fetch } = {}) {
  // Redirects are followed by hand so every hop is checked for private addresses.
  let target = url;
  let res;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; ; hop += 1) {
    if (checkAddress) await assertPublicUrl(target);
    res = await fetchImpl(target, { headers: { 'user-agent': UA, accept, 'accept-language': 'en,fr;q=0.9' }, signal, redirect: 'manual' });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) break;
    if (hop >= 5) throw new Error(`${new URL(url).host} redirects too many times`);
    target = new URL(next, target).href;
  }
  url = target;
  if (res.status === 403 || res.status === 429 || res.status === 503) throw new SiteBlocked(`${new URL(url).host} answered ${res.status}`);
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel(); break; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchJson(url, options) {
  const text = await fetchText(url, { ...options, accept: 'application/json' });
  try { return JSON.parse(text); } catch { throw new Error(`${new URL(url).host} did not return JSON`); }
}

export function checkBlocked(text, host) {
  // Only the start of the page: a posting may mention "captcha" in its body.
  if (BLOCK_TEXT.test(String(text).slice(0, 4000))) throw new SiteBlocked(`${host} shows a CAPTCHA or block page`);
}

// robots.txt: only the "User-agent: *" group, Disallow prefixes, Allow overrides.
const robotsCache = new Map();
export async function robotsAllows(url, { fetchImpl = fetch } = {}) {
  const target = new URL(url);
  let rules = robotsCache.get(target.origin);
  if (!rules) {
    rules = { allow: [], disallow: [] };
    try {
      const text = await fetchText(`${target.origin}/robots.txt`, { fetchImpl, accept: 'text/plain', timeoutMs: 10_000 });
      let applies = false;
      for (const raw of text.split('\n')) {
        const line = raw.replace(/#.*/, '').trim();
        const [field, ...rest] = line.split(':');
        const value = rest.join(':').trim();
        const key = field.toLowerCase();
        if (key === 'user-agent') applies = value === '*';
        else if (applies && key === 'disallow' && value) rules.disallow.push(value);
        else if (applies && key === 'allow' && value) rules.allow.push(value);
      }
    } catch { /* no robots.txt: allowed */ }
    robotsCache.set(target.origin, rules);
  }
  const pathQuery = target.pathname + target.search;
  const matches = (rule) => {
    const re = new RegExp('^' + rule.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$'));
    return re.test(pathQuery);
  };
  const longest = (list) => Math.max(-1, ...list.filter(matches).map((r) => r.length));
  return longest(rules.allow) >= longest(rules.disallow);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', ocirc: 'ô' };
export const decodeEntities = (s) => String(s)
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);

// Readable text for the AI. Links become "text [url]" so listings keep their target.
export function htmlToText(html, baseUrl) {
  return decodeEntities(String(html)
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
      let abs = href;
      try { abs = new URL(decodeEntities(href), baseUrl).href; } catch { /* keep */ }
      const label = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return /^https?:/.test(abs) && label ? ` ${label} [${abs}] ` : ` ${label} `;
    })
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/article|\/section)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export const fillTemplateUrl = (template, { query = '', location = '' }) =>
  String(template).replaceAll('{query}', encodeURIComponent(query)).replaceAll('{location}', encodeURIComponent(location));

// Keep postings that are about the query: half the query words in the title,
// or every word somewhere in the posting.
export function matchesQuery(posting, query) {
  const qw = String(query).toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  if (!qw.length) return true;
  const title = String(posting.title ?? '').toLowerCase();
  const all = `${title} ${(posting.skills ?? []).join(' ')} ${String(posting.description ?? '').slice(0, 3000)}`.toLowerCase();
  const inTitle = qw.filter((w) => title.includes(w)).length;
  return inTitle / qw.length >= 0.5 || qw.every((w) => all.includes(w));
}

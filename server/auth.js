// Access control. Loopback (the PC itself) needs nothing. Any other Host must be
// on JOBPILOT_ALLOWED_HOSTS (e.g. the Tailscale name) and carry a session:
// the first visit with ?token=<access token> creates a random session id
// cookie, so the long-lived token itself is never the cookie.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const COOKIE = 'jp_sid';
// Long sessions that renew while you use the app, so a device you use stays signed in.
const SESSION_DAYS = 180;
const RENEW_BELOW_DAYS = 150;

export const hostOf = (raw) => {
  const h = String(raw ?? '').toLowerCase();
  return h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0];
};
export const isLoopback = (raw) => LOOPBACK.has(hostOf(raw));

function equal(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function loadAccess({ env = process.env, dataDir }) {
  const hosts = new Set(String(env.JOBPILOT_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (!hosts.size) return null;
  const file = path.join(dataDir, 'access-token');
  let token = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  const fresh = !token;
  if (fresh) {
    token = randomBytes(32).toString('base64url');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, token + '\n', { mode: 0o600 });
  }
  // Optional: the address your phone uses (e.g. https://pc.tailnet.ts.net:10446), shown on the PC.
  const publicUrl = /^https:\/\//.test(String(env.JOBPILOT_PUBLIC_URL ?? '')) ? env.JOBPILOT_PUBLIC_URL.replace(/\/+$/, '') : '';
  return { hosts, token, publicUrl, fresh };
}

const cookieOf = (req) => String(req.headers.cookie ?? '').split(';').map((p) => p.trim().split('=')).find(([k]) => k === COOKIE)?.[1];

// "The PC itself" means: the TCP connection comes from loopback AND no proxy
// put headers on it. The Host header alone is client-controlled: through
// Tailscale Serve a peer can send "Host: 127.0.0.1", but Serve always adds
// X-Forwarded-For / Tailscale-* headers, so such a request is treated as remote.
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'tailscale-user-login', 'tailscale-user-name'];
const LOOPBACK_ADDR = /^(127\.|::1$|::ffff:127\.)/;
export const isLocalRequest = (req) =>
  LOOPBACK_ADDR.test(String(req.socket?.remoteAddress ?? '')) && isLoopback(req.headers.host) && !PROXY_HEADERS.some((h) => req.headers[h] !== undefined);

// Returns null to continue, or { status, error } / { redirect, cookie }.
// The install file and icons hold nothing private, and browsers often fetch
// them without cookies; they must load for the app to be installable.
const PUBLIC_PATHS = /^\/(manifest\.webmanifest|icons\/[\w.-]+\.(png|svg))$/;

export function checkAccess(db, req, url, access) {
  if (isLocalRequest(req)) return null;
  if (req.method === 'GET' && PUBLIC_PATHS.test(url.pathname) && access?.hosts.has(hostOf(req.headers.host))) return null;
  if (!access || !access.hosts.has(hostOf(req.headers.host))) return { status: 403, error: 'bad_host' };
  const sid = cookieOf(req);
  if (sid) {
    const row = db.prepare('SELECT expires_at FROM sessions WHERE id = ?').get(sid);
    if (row && row.expires_at > new Date().toISOString()) {
      // Renew quietly once a session is a month old: active devices never expire.
      if (row.expires_at < new Date(Date.now() + RENEW_BELOW_DAYS * 86_400_000).toISOString()) {
        db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString(), sid);
        return { renew: sessionCookie(sid) };
      }
      return null;
    }
  }
  const auth = String(req.headers.authorization ?? '');
  if (auth.startsWith('Bearer ') && equal(auth.slice(7), access.token)) return null;
  const given = url.searchParams.get('token');
  if (given) {
    const cookie = signIn(db, access, given);
    if (cookie) {
      url.searchParams.delete('token');
      return { redirect: url.pathname + url.search, cookie };
    }
  }
  return { status: 401, error: 'unauthorized' };
}

// A correct token becomes a new random session id (the cookie); null otherwise.
export function signIn(db, access, token) {
  if (!access || !equal(String(token ?? ''), access.token)) return null;
  const id = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  db.prepare('INSERT INTO sessions (id, created_at, expires_at) VALUES (?, ?, ?)').run(id, new Date().toISOString(), expires);
  return sessionCookie(id);
}

// Lax, not Strict: the cookie must come along when you open the app from a
// notification, a chat link or the home screen. Writes are still protected by
// the same-origin check, and the cookie never reaches scripts (HttpOnly).
const sessionCookie = (id) => `${COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}`;

// Sign out this device: forget its session and expire the cookie.
export function logout(db, req) {
  const sid = cookieOf(req);
  if (sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// Browsers always send Origin on cross-site writes; it must match the Host.
export function requireSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let host;
  try { host = new URL(origin).host; } catch { throw Object.assign(new Error('bad_origin'), { status: 403 }); }
  if (host !== req.headers.host) throw Object.assign(new Error('cross_origin'), { status: 403 });
}

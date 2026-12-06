// Tailnet access. Off unless JOBPILOT_ALLOWED_HOSTS is set. When on, requests
// whose Host is a non-loopback name must be on the allowlist and carry the
// access token (cookie or Authorization: Bearer). Loopback is unchanged.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const SESSION_COOKIE = 'jp_session';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function hostName(rawHost) {
  const raw = String(rawHost ?? '').toLowerCase();
  if (!raw) return '';
  // Strip the port; keep IPv6 brackets intact.
  return raw.startsWith('[') ? raw.slice(0, raw.indexOf(']') + 1) : raw.split(':')[0];
}

export function isLoopbackHost(rawHost) {
  return LOOPBACK_HOSTS.has(hostName(rawHost));
}

// Returns null when remote access is disabled.
export function loadRemoteConfig({ env = process.env, dataDir }) {
  const allowed = String(env.JOBPILOT_ALLOWED_HOSTS ?? '')
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (allowed.length === 0) return null;
  const tokenFile = path.join(dataDir, 'access-token');
  let token = null;
  if (existsSync(tokenFile)) token = readFileSync(tokenFile, 'utf8').trim();
  if (!token) {
    token = randomBytes(32).toString('base64url');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  }
  return { hosts: new Set(allowed), token, tokenFile };
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookieValue(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

// Decide what to do with a non-loopback request.
// { ok: true } | { ok: true, setCookie, redirect } | { ok: false, status, error }
export function checkRemote(req, url, remote) {
  if (!remote.hosts.has(hostName(req.headers.host))) {
    return { ok: false, status: 403, error: 'bad_host' };
  }
  const auth = String(req.headers.authorization ?? '');
  if (auth.startsWith('Bearer ') && safeEqual(auth.slice(7), remote.token)) return { ok: true };
  const cookie = cookieValue(req, SESSION_COOKIE);
  if (cookie && safeEqual(cookie, remote.token)) return { ok: true };
  // First visit: ?token= sets the session cookie and redirects without it.
  const given = url.searchParams.get('token');
  if (given && safeEqual(given, remote.token)) {
    url.searchParams.delete('token');
    return {
      ok: true,
      setCookie: `${SESSION_COOKIE}=${remote.token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000`,
      redirect: url.pathname + (url.search || ''),
    };
  }
  return { ok: false, status: 401, error: 'unauthorized' };
}

// Web Push to your phone, without a library: VAPID (RFC 8292) signs who is
// sending, aes128gcm (RFC 8291) encrypts the message for that one device.
// Messages go only to the browser vendors' push services.
import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { getSetting, setSetting } from './settings.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

// Only real push services, so a stored "subscription" cannot point the server elsewhere.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^push\.services\.mozilla\.com$/];

export function isPushEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch { return false; }
}

// RFC 8291 section 3.4. `local` and `salt` can be fixed for the RFC test vector.
export function encryptPayload(plaintext, { p256dh, auth }, { local, salt } = {}) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const ecdh = createECDH('prime256v1');
  if (local) ecdh.setPrivateKey(unb64u(local));
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const saltBuf = salt ? unb64u(salt) : randomBytes(16);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(saltBuf, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  saltBuf.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

export function vapidHeader(endpoint, keys, { subject = 'mailto:jobpilot@example.invalid', now = Date.now() } = {}) {
  const aud = new URL(endpoint).origin;
  const jwtHeader = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const key = createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const signature = sign('sha256', Buffer.from(`${jwtHeader}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${jwtHeader}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

export function createPush({ db, secrets, fetchImpl = fetch, log = () => {} }) {
  function keys() {
    let stored = getSetting(db, 'push');
    if (!stored?.publicKey || !stored?.privateEnc) {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = privateKey.export({ format: 'jwk' });
      const pub = publicKey.export({ format: 'jwk' });
      const raw = Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)]);
      stored = { publicKey: b64u(raw), privateEnc: secrets.seal(JSON.stringify(jwk)), subscriptions: stored?.subscriptions ?? [] };
      setSetting(db, 'push', stored);
    }
    return { publicKey: stored.publicKey, privateJwk: JSON.parse(secrets.open(stored.privateEnc)), stored };
  }

  function subscribe(sub) {
    if (!isPushEndpoint(sub?.endpoint)) return { error: 'unsupported_push_service' };
    if (!sub?.keys?.p256dh || !sub?.keys?.auth) return { error: 'invalid_subscription' };
    const { stored } = keys();
    const list = (stored.subscriptions ?? []).filter((s) => s.endpoint !== sub.endpoint);
    list.push({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, at: new Date().toISOString() });
    setSetting(db, 'push', { ...stored, subscriptions: list.slice(-10) });
    return { ok: true, devices: list.length };
  }

  function unsubscribe(endpoint) {
    const { stored } = keys();
    setSetting(db, 'push', { ...stored, subscriptions: (stored.subscriptions ?? []).filter((s) => s.endpoint !== endpoint) });
    return { ok: true };
  }

  async function send(message) {
    const k = keys();
    const subs = k.stored.subscriptions ?? [];
    const body = JSON.stringify({ title: 'jobPilot', ...message });
    let delivered = 0;
    for (const sub of subs) {
      try {
        const res = await fetchImpl(sub.endpoint, {
          method: 'POST',
          headers: { authorization: vapidHeader(sub.endpoint, k), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high' },
          body: encryptPayload(body, sub.keys),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 404 || res.status === 410) unsubscribe(sub.endpoint);
        else if (res.ok) delivered += 1;
        else log({ level: 'warn', msg: 'push rejected', status: res.status });
      } catch (error) {
        log({ level: 'warn', msg: 'push failed', error: String(error?.message ?? error) });
      }
    }
    return { delivered, devices: subs.length };
  }

  return { publicKey: () => keys().publicKey, subscribe, unsubscribe, send, devices: () => (getSetting(db, 'push')?.subscriptions ?? []).length };
}

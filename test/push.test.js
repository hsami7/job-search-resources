import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { openDb } from '../server/db.js';
import { createSecrets } from '../server/secrets.js';
import { createPush, encryptPayload, isPushEndpoint, vapidHeader } from '../server/push.js';

const b64u = (b) => Buffer.from(b).toString('base64url');
const hmac = (k, d) => createHmac('sha256', k).update(d).digest();

// What the phone's browser does with the message (RFC 8291 section 3).
function decrypt(message, uaPrivate, authSecret) {
  const salt = message.subarray(0, 16);
  const idlen = message[20];
  const asPublic = message.subarray(21, 21 + idlen);
  const body = message.subarray(21 + idlen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const uaPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(asPublic);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(body.subarray(body.length - 16));
  const plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return plain.subarray(0, -1).toString();
}

test('push: matches the RFC 8291 example message byte for byte', () => {
  const out = encryptPayload('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { local: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', salt: 'DGv6ra1nlYgDCS1FRnbzlw' });
  assert.equal(b64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('push: a phone can decrypt what we send', () => {
  const phone = createECDH('prime256v1');
  phone.generateKeys();
  const auth = randomBytes(16);
  const msg = encryptPayload('{"body":"A page is waiting for you"}', { p256dh: b64u(phone.getPublicKey()), auth: b64u(auth) });
  assert.equal(decrypt(msg, phone.getPrivateKey(), auth), '{"body":"A page is waiting for you"}');
});

test('push: the VAPID token is a valid ES256 signature for the push service origin', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
  const header = vapidHeader('https://fcm.googleapis.com/fcm/send/abc', { privateJwk: privateKey.export({ format: 'jwk' }), publicKey: b64u(raw) });
  const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  const [h, c, sig] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://fcm.googleapis.com');
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: createPublicKey({ key: pub, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(k, b64u(raw));
});

test('push: only real push services are accepted; a gone device is removed', async () => {
  assert.equal(isPushEndpoint('https://fcm.googleapis.com/fcm/send/x'), true);
  assert.equal(isPushEndpoint('https://web.push.apple.com/abc'), true);
  assert.equal(isPushEndpoint('http://127.0.0.1:4320/api/facts'), false);
  assert.equal(isPushEndpoint('https://evil.example/push'), false);
  const db = openDb(':memory:');
  const calls = [];
  const push = createPush({ db, secrets: createSecrets(Buffer.alloc(32, 3)), fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response('', { status: 410 }); } });
  const phone = createECDH('prime256v1');
  phone.generateKeys();
  assert.equal(push.subscribe({ endpoint: 'https://evil.example/x', keys: { p256dh: 'a', auth: 'b' } }).error, 'unsupported_push_service');
  push.subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: b64u(phone.getPublicKey()), auth: b64u(randomBytes(16)) } });
  assert.equal(push.devices(), 1);
  await push.send({ body: 'hi' });
  assert.equal(calls[0].init.headers['content-encoding'], 'aes128gcm');
  assert.match(calls[0].init.headers.authorization, /^vapid t=/);
  assert.equal(push.devices(), 0, '410 Gone removes the device');
});

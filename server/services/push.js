'use strict';
/* Web Push (RFC 8030) with message encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292), using only node:crypto.
   Delivers to Android (Chrome/FCM endpoint) and iOS 16.4+ (installed web app, Apple endpoint) even when the app is closed. */
const crypto = require('crypto'), https = require('https'), fs = require('fs'), path = require('path');
const b64u = b => Buffer.from(b).toString('base64url'), ub64 = s => Buffer.from(s, 'base64url');

function hkdf(salt, ikm, info, len) { return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len)); }
/** Encrypt a payload for a subscription. Optional fixed keys/salt are for the RFC 8291 test vector only. */
function encrypt(payload, sub, fixed) {
  fixed = fixed || {};
  const uaPublic = ub64(sub.keys.p256dh), authSecret = ub64(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (fixed.asPrivate) ecdh.setPrivateKey(ub64(fixed.asPrivate)); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(), shared = ecdh.computeSecret(uaPublic);
  const salt = fixed.salt ? ub64(fixed.salt) : crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, shared, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}
let vapid = null;
function keys(dataDir) {
  if (vapid) return vapid;
  if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) return vapid = { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE, subject: process.env.VAPID_SUBJECT || 'mailto:it@elieandsons.com' };
  const f = path.join(dataDir, 'vapid.json');
  if (fs.existsSync(f)) return vapid = JSON.parse(fs.readFileSync(f, 'utf8'));
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  vapid = { publicKey: b64u(e.getPublicKey()), privateKey: b64u(e.getPrivateKey()), subject: process.env.VAPID_SUBJECT || 'mailto:it@elieandsons.com' };
  fs.writeFileSync(f, JSON.stringify(vapid), { mode: 0o600 }); return vapid;
}
function vapidHeader(endpoint, k) {
  const aud = new URL(endpoint).origin, h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })), p = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: k.subject }));
  const pub = ub64(k.publicKey);
  const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: k.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + h + '.' + p + '.' + b64u(sig) + ', k=' + k.publicKey;
}
/** Send one push message. Resolves {status, detail}; never throws. */
function send(sub, payloadObj, dataDir) {
  return new Promise(resolve => {
    try {
      const k = keys(dataDir), body = encrypt(JSON.stringify(payloadObj), sub), u = new URL(sub.endpoint);
      const req = https.request({ method: 'POST', hostname: u.hostname, path: u.pathname + u.search, port: u.port || 443, timeout: 10000,
        headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, TTL: '86400', Urgency: payloadObj.prio === 'High' ? 'high' : 'normal', Authorization: vapidHeader(sub.endpoint, k) } }, res => {
        res.resume(); resolve({ status: res.statusCode >= 200 && res.statusCode < 300 ? 'Delivered to push service' : 'Rejected by push service', detail: 'HTTP ' + res.statusCode, gone: res.statusCode === 404 || res.statusCode === 410 });
      });
      req.on('error', e => resolve({ status: 'Failed', detail: e.message })); req.on('timeout', () => { req.destroy(); resolve({ status: 'Failed', detail: 'timeout' }); });
      req.end(body);
    } catch (e) { resolve({ status: 'Failed', detail: e.message }); }
  });
}
module.exports = { encrypt, keys, send, vapidHeader };

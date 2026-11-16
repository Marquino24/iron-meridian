/**
 * web-push.js — Send a browser push notification (step 14), with WebCrypto
 * only, so it runs in the tick Edge Function (Deno), Node and browsers.
 *
 *   encrypt(sub, payload)   RFC 8291 message encryption (aes128gcm, RFC 8188)
 *   vapidHeader(endpoint, keys, subject)   RFC 8292 VAPID: "vapid t=<JWT>, k=<key>"
 *   sendPush(sub, payload, keys, subject)   POST to the browser's push service
 *   generateVapidKeys()     a P-256 key pair: { publicKey (base64url, 65 bytes), privateKey (base64url d) }
 *
 * sub is a browser PushSubscription as stored in public.push_subscriptions:
 * { endpoint, p256dh, auth } (keys base64url). The private VAPID key is a
 * function secret (VAPID_PRIVATE_KEY), never in the repo or the database.
 */

const te = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export function b64u(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}
/** A P-256 key from its raw public point (and private scalar d). */
function jwk(publicRaw, d) {
  return { kty: 'EC', crv: 'P-256', x: b64u(publicRaw.slice(1, 33)), y: b64u(publicRaw.slice(33, 65)), ...(d ? { d } : {}), ext: true };
}

/**
 * RFC 8291: encrypt `payload` (string or bytes) for one subscription. → body bytes.
 * `test` = { salt, asPrivate, asPublic } fixes the random parts (the RFC's test vector).
 */
export async function encrypt(sub, payload, test = null) {
  const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  const ua = await subtle.importKey('jwk', jwk(uaPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  let asKey, asPublic;
  if (test) {
    asPublic = unb64u(test.asPublic);
    asKey = await subtle.importKey('jwk', jwk(asPublic, test.asPrivate), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  } else {
    const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asKey = pair.privateKey;
    asPublic = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  }
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: ua }, asKey, 256));
  // Combine the shared secret with the subscription's auth secret.
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = (await hmac(prkKey, cat(te.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))).slice(0, 32);
  const salt = test ? unb64u(test.salt) : globalThis.crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, te.encode('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16);
  const nonce = (await hmac(prk, te.encode('Content-Encoding: nonce\0\x01'))).slice(0, 12);
  const data = typeof payload === 'string' ? te.encode(payload) : payload;
  const plain = cat(data, new Uint8Array([2])); // one record, the last: delimiter 2, no padding
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  // Header: salt, record size (4096), key id = the sender's public key.
  const header = cat(salt, new Uint8Array([0, 0, 0x10, 0, asPublic.length]), asPublic);
  return cat(header, cipher);
}

/** RFC 8292: the Authorization header for this endpoint, valid 12 hours. */
export async function vapidHeader(endpoint, keys, subject, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const pub = unb64u(keys.publicKey);
  const key = await subtle.importKey('jwk', jwk(pub, keys.privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = (o) => b64u(te.encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned)));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.publicKey}`;
}

/**
 * Send one notification. → { ok, status, gone } (gone: the browser unsubscribed,
 * so the stored subscription should be deleted). `fetchFn` for tests.
 */
export async function sendPush(sub, payload, keys, subject, { ttl = 24 * 3600, urgency = 'normal', fetchFn = fetch } = {}) {
  const body = await encrypt(sub, typeof payload === 'string' ? payload : JSON.stringify(payload));
  const res = await fetchFn(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(sub.endpoint, keys, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: urgency,
    },
    body,
  });
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}

/** A new VAPID key pair (tools/mp-deploy.mjs). */
export async function generateVapidKeys() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const { d } = await subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: b64u(pub), privateKey: d };
}

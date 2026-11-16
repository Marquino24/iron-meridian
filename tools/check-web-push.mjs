// Web Push (step 14): js/web-push.js against the standards.
//   • RFC 8291 Appendix A: the exact encrypted message of the RFC's test vector
//   • a fresh message decrypted the way a browser does (RFC 8291 / RFC 8188)
//   • the VAPID header (RFC 8292): a JWT for the push service's origin, signed
//     with the VAPID key, valid 12 hours
//   • sendPush: the request a push service expects; 404/410 mark the device gone
//   node tools/check-web-push.mjs
import { encrypt, vapidHeader, sendPush, generateVapidKeys, b64u, unb64u } from '../js/web-push.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const subtle = globalThis.crypto.subtle;
const te = new TextEncoder(), td = new TextDecoder();

// --- RFC 8291, Appendix A -----------------------------------------------------------
const rfc = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};
const body = await encrypt({ p256dh: rfc.uaPublic, auth: rfc.auth }, rfc.plaintext, { salt: rfc.salt, asPrivate: rfc.asPrivate, asPublic: rfc.asPublic });
check(b64u(body) === rfc.body, 'RFC 8291 Appendix A: the encrypted message matches the RFC byte for byte');

// --- Decrypt like a browser --------------------------------------------------------------
async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((t, x) => t + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function decrypt(bytes, uaKeys, auth) {
  const salt = bytes.slice(0, 16), rs = new DataView(bytes.buffer, bytes.byteOffset + 16, 4).getUint32(0), idlen = bytes[20];
  const asPublic = bytes.slice(21, 21 + idlen), cipher = bytes.slice(21 + idlen);
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, uaKeys.privateKey, 256));
  const prkKey = await hmac(auth, ecdh);
  const ikm = (await hmac(prkKey, cat(te.encode('WebPush: info\0'), uaKeys.publicRaw, asPublic, new Uint8Array([1])))).slice(0, 32);
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, te.encode('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16);
  const nonce = (await hmac(prk, te.encode('Content-Encoding: nonce\0\x01'))).slice(0, 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  let end = plain.length - 1;
  while (end > 0 && plain[end] === 0) end--;
  return { rs, delimiter: plain[end], text: td.decode(plain.slice(0, end)) };
}
const ua = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const uaRaw = new Uint8Array(await subtle.exportKey('raw', ua.publicKey));
const authSecret = crypto.getRandomValues(new Uint8Array(16));
const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: b64u(uaRaw), auth: b64u(authSecret) };
const msg = JSON.stringify({ title: 'Two fronts', body: 'German Reich declared war on you · Lost 2 provinces to German Reich: Metz, Nancy', url: 'https://example.com/?game=1' });
const enc1 = await encrypt(sub, msg), enc2 = await encrypt(sub, msg);
const dec = await decrypt(enc1, { privateKey: ua.privateKey, publicRaw: uaRaw }, authSecret);
check(dec.text === msg && dec.delimiter === 2 && dec.rs === 4096, `a fresh message decrypts as a browser would (${enc1.length} bytes, record size ${dec.rs}, last-record delimiter)`);
check(b64u(enc1) !== b64u(enc2), 'two encryptions of the same message differ (fresh salt and key each time)');
let tampered = false;
try { const t = enc1.slice(); t[t.length - 1] ^= 1; await decrypt(t, { privateKey: ua.privateKey, publicRaw: uaRaw }, authSecret); } catch { tampered = true; }
check(tampered, 'a changed byte fails authentication');
let wrongAuth = false;
try { await decrypt(enc1, { privateKey: ua.privateKey, publicRaw: uaRaw }, crypto.getRandomValues(new Uint8Array(16))); } catch { wrongAuth = true; }
check(wrongAuth, 'the wrong auth secret can\'t decrypt it');

// --- VAPID ---------------------------------------------------------------------------------
const keys = await generateVapidKeys();
check(unb64u(keys.publicKey).length === 65 && unb64u(keys.publicKey)[0] === 4 && unb64u(keys.privateKey).length === 32, 'VAPID keys: 65-byte public point, 32-byte private scalar');
const now = Date.UTC(2026, 10, 14, 12);
const h = await vapidHeader(sub.endpoint, keys, 'https://marquino24.github.io/iron-meridian/', now);
const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h) ?? [];
check(!!jwt && k === keys.publicKey, 'header: "vapid t=<JWT>, k=<public key>"');
const [hd, cl, sg] = jwt.split('.');
const claims = JSON.parse(td.decode(unb64u(cl)));
check(JSON.parse(td.decode(unb64u(hd))).alg === 'ES256', 'JWT alg ES256');
check(claims.aud === 'https://fcm.googleapis.com' && claims.exp === now / 1000 + 12 * 3600 && /^https:/.test(claims.sub), `claims: aud ${claims.aud}, exp in 12 h, sub ${claims.sub}`);
const pubKey = await subtle.importKey('raw', unb64u(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
check(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, unb64u(sg), te.encode(`${hd}.${cl}`)), 'the JWT signature verifies with the public VAPID key');
const other = await generateVapidKeys();
const otherKey = await subtle.importKey('raw', unb64u(other.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
check(!(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, otherKey, unb64u(sg), te.encode(`${hd}.${cl}`))), 'and not with another key');

// --- sendPush ---------------------------------------------------------------------------------
const sent = [];
const fake = (status) => async (url, init) => { sent.push({ url, init }); return { status }; };
let r = await sendPush(sub, { title: 'T', body: 'B' }, keys, 'mailto:test@example.com', { fetchFn: fake(201), urgency: 'high' });
const req = sent[0];
check(r.ok && !r.gone && req.url === sub.endpoint && req.init.method === 'POST', 'sent: POST to the device\'s endpoint, 201 accepted');
check(req.init.headers['Content-Encoding'] === 'aes128gcm' && req.init.headers.TTL === '86400' && req.init.headers.Urgency === 'high' && /^vapid t=/.test(req.init.headers.Authorization), 'headers: aes128gcm, TTL a day, urgency, VAPID');
check(JSON.parse((await decrypt(req.init.body, { privateKey: ua.privateKey, publicRaw: uaRaw }, authSecret)).text).body === 'B', 'the device can read what was sent');
r = await sendPush(sub, 'x', keys, 'mailto:test@example.com', { fetchFn: fake(410) });
check(!r.ok && r.gone, '410 Gone: the device unsubscribed (delete it)');
r = await sendPush(sub, 'x', keys, 'mailto:test@example.com', { fetchFn: fake(429) });
check(!r.ok && !r.gone, '429: not gone, just not now');

console.log(failures ? `${failures} failure(s)` : 'all web push checks passed');
process.exit(failures ? 1 : 0);

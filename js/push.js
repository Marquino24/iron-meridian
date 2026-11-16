/**
 * push.js — Opt-in browser push notifications for multiplayer (step 14).
 *
 * The tick Edge Function sends a push (js/web-push.js) to players who aren't
 * online when something happens to them. This file asks the browser:
 *   pushState(net)  'unsupported' | 'ios-install' | 'no-server' | 'denied' | 'off' | 'on'
 *   enablePush(net) permission → service worker (sw.js) → subscription → saved on the server
 *   disablePush(net)
 * Android Chrome and desktop browsers work in a normal tab. iPhone and iPad
 * (iOS 16.4+) only allow push in a web app added to the Home Screen.
 */

const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;

async function registration() {
  return (await navigator.serviceWorker.getRegistration('./')) ?? navigator.serviceWorker.register('sw.js', { scope: './' });
}

export async function pushState(net) {
  if (!net || net.demo) return 'no-server';
  if (!supported()) return isIOS() && !standalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const key = await net.pushKey().catch(() => null);
  if (!key) return 'no-server';
  const reg = await navigator.serviceWorker.getRegistration('./');
  const sub = await reg?.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}

const b64ToBytes = (s) => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const bytesToB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function enablePush(net) {
  if (!supported()) throw new Error(isIOS() && !standalone() ? 'On iPhone and iPad: add Iron Meridian to your Home Screen first (Share → Add to Home Screen), then turn this on there.' : 'This browser can\'t show push notifications.');
  const key = await net.pushKey();
  if (!key) throw new Error('Push isn\'t set up on the server yet.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the browser\'s site settings.');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await net.savePush({ endpoint: sub.endpoint, p256dh: bytesToB64(sub.getKey('p256dh')), auth: bytesToB64(sub.getKey('auth')) });
  return { ok: true };
}

export async function disablePush(net) {
  const reg = await navigator.serviceWorker?.getRegistration('./');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await net.dropPush(sub.endpoint).catch(() => {});
  await sub.unsubscribe();
}

/** Short words for the settings row. */
export const PUSH_LABEL = {
  unsupported: 'Not available in this browser.',
  'ios-install': 'On iPhone/iPad: add to Home Screen first.',
  'no-server': 'Not available here.',
  denied: 'Blocked in the browser\'s site settings.',
  off: 'Off',
  on: 'On for this device',
};

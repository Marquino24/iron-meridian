/**
 * pwa.js — The installable app, page side (step 15).
 *
 *   registerApp({ onUpdate })  registers sw.js (the shell and era maps cached,
 *                              offline single-player, push). When a new
 *                              version has been downloaded, onUpdate(apply)
 *                              is called; apply() swaps to it and reloads.
 *   installHint(el)            the "Install the app" card in the menu: the
 *                              browser's install prompt (Android, desktop
 *                              Chromium) or, on iPhone/iPad Safari, how to
 *                              add it to the Home Screen.
 * Nothing happens inside an iframe (the claude.ai preview) or on file://.
 */

export const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || window.matchMedia?.('(display-mode: fullscreen)').matches || navigator.standalone === true;
export const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const framed = () => { try { return window.self !== window.top; } catch { return true; } };

/** On localhost (development) the app cache would serve stale files while editing: only with ?sw=on (remembered). */
function localOptIn() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return true;
  try {
    const q = new URLSearchParams(location.search).get('sw');
    if (q === 'on') localStorage.setItem('im:sw', 'on');
    if (q === 'off') localStorage.removeItem('im:sw');
    return localStorage.getItem('im:sw') === 'on';
  } catch { return false; }
}

export function canUseServiceWorker() {
  try {
    return 'serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:' && !framed() && !window.__IM_PREVIEW__ && localOptIn();
  } catch { return false; }
}

/** Register the service worker and watch for updates. → the registration, or null. */
export async function registerApp({ onUpdate } = {}) {
  if (!canUseServiceWorker()) return null;
  let reg;
  try {
    reg = await navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' });
  } catch (e) {
    console.warn('[app] service worker not registered:', e.message);
    return null;
  }
  let reloading = false;
  // The first install: maps and images this page fetched before the worker took over get cached too.
  const warm = () => {
    const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => /\/(data\/eras|assets)\//.test(u) && !/\/icons\//.test(u));
    if (urls.length) navigator.serviceWorker.controller?.postMessage({ type: 'warm', urls });
  };
  const firstInstall = !navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) location.reload();
    else if (firstInstall) warm();
  });
  const offer = (worker) => {
    // Only an update (there was already a version running), not the first install.
    if (!worker || !navigator.serviceWorker.controller) return;
    onUpdate?.(() => { reloading = true; worker.postMessage({ type: 'skip-waiting' }); });
  };
  if (reg.waiting) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
  });
  // Look for a new version now and then, and when the player comes back to the tab.
  const check = () => reg.update().catch(() => {});
  setInterval(check, 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  return reg;
}

const HINT_KEY = 'im:install-hint';

/**
 * The menu's install card. `el` holds a text line, an Install button and a close button.
 * → { kind } — 'prompt' (the browser can install), 'ios', 'installed' or 'none'.
 */
export function installHint(el, { notice } = {}) {
  const text = el.querySelector('[data-install-text]');
  const btn = el.querySelector('[data-install="go"]');
  let dismissed = false;
  try { dismissed = localStorage.getItem(HINT_KEY) === 'dismissed'; } catch { /* show it */ }
  const state = { kind: 'none', deferred: null };
  const show = (kind) => {
    state.kind = kind;
    el.hidden = dismissed || kind === 'none' || kind === 'installed';
    el.dataset.kind = kind;
    if (kind === 'prompt') {
      text.innerHTML = '<b>Install the app</b> for a full-screen game, faster loading and single-player offline.';
      btn.hidden = false;
    } else if (kind === 'ios') {
      text.innerHTML = '<b>Install the app:</b> tap <span class="ios-share"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 10V1.5M5 4.5l3-3 3 3M4.5 7H3v7.5h10V7h-1.5"/></svg>Share</span> then <b>Add to Home Screen</b>. On iPhone and iPad, multiplayer notifications only work in the installed app.';
      btn.hidden = true;
    }
  };
  if (framed() || window.__IM_PREVIEW__) return state; // the claude.ai preview: there's nothing to install
  if (standalone()) show('installed');
  else if (isIOS() && /Safari/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent)) show('ios');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // our own button instead of the browser's mini-bar
    state.deferred = e;
    if (!standalone()) show('prompt');
  });
  window.addEventListener('appinstalled', () => {
    state.deferred = null;
    show('installed');
    notice?.('Iron Meridian is installed. Open it from your home screen or app list.');
  });
  btn.addEventListener('click', async () => {
    const e = state.deferred;
    if (!e) return;
    state.deferred = null;
    e.prompt();
    const choice = await e.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted') show('installed');
  });
  el.querySelector('[data-install="close"]').addEventListener('click', () => {
    dismissed = true;
    el.hidden = true;
    try { localStorage.setItem(HINT_KEY, 'dismissed'); } catch { /* this session only */ }
  });
  return state;
}

// The service worker (sw.js, step 15) in a sandbox: which requests it answers,
// what it leaves alone (Supabase, Realtime, sign-in redirects), push, the
// update hand-over, and that its file list and version match the app.
//   node tools/check-sw.mjs
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generated } from './sw-version.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const src = readFileSync(join(root, 'sw.js'), 'utf8');
const SCOPE = 'https://marquino24.github.io/iron-meridian/';

// --- The routing (pure functions) ---
const pure = vm.createContext({ URL });
vm.runInContext(`${src}\nthis.out = { strategy, pageKey, SHELL, VERSION, DATA_VERSION };`, pure);
const { strategy, pageKey, SHELL } = pure.out;
const route = (url, more = {}) => strategy({ url, ...more }, SCOPE);
const cases = [
  [`${SCOPE}`, { mode: 'navigate' }, 'page', 'the game page: network first (cached copy offline)'],
  [`${SCOPE}?code=abc123&state=x`, { mode: 'navigate' }, 'page', 'the sign-in redirect (?code=…): network first, so it reaches the real page'],
  [`${SCOPE}#access_token=abc`, { mode: 'navigate' }, 'page', 'a magic-link redirect (#access_token): network first'],
  [`${SCOPE}js/main.js`, {}, 'shell', 'scripts: from the versioned app cache'],
  [`${SCOPE}styles.css`, {}, 'shell', 'styles: from the app cache'],
  [`${SCOPE}vendor/supabase-js-2.117.3.js`, {}, 'shell', 'the Supabase library: cached, so sign-in loads offline'],
  [`${SCOPE}data/eras/ww2.json`, {}, 'data', 'era maps: cached on first use'],
  [`${SCOPE}assets/flags-ww2.webp`, {}, 'data', 'images: cached on first use'],
  ['https://fonts.gstatic.com/s/rajdhani/v1/x.woff2', {}, 'fonts', 'Google Fonts: stale-while-revalidate'],
  ['https://kzdixrmlqcedgiqsrsdy.supabase.co/rest/v1/games?select=*', {}, null, 'Supabase REST: untouched'],
  ['https://kzdixrmlqcedgiqsrsdy.supabase.co/auth/v1/token?grant_type=pkce', { method: 'POST' }, null, 'Supabase Auth token exchange (POST): untouched'],
  ['https://kzdixrmlqcedgiqsrsdy.supabase.co/auth/v1/authorize?provider=google', { mode: 'navigate' }, null, 'leaving for the sign-in provider: untouched'],
  ['wss://kzdixrmlqcedgiqsrsdy.supabase.co/realtime/v1/websocket?apikey=x', {}, null, 'Realtime websocket: untouched'],
  ['https://kzdixrmlqcedgiqsrsdy.supabase.co/functions/v1/tick', { method: 'POST' }, null, 'Edge Functions: untouched'],
  [`${SCOPE}sw.js`, {}, null, 'sw.js itself: never cached (updates must be seen)'],
  [`${SCOPE}js/main.js`, { method: 'POST' }, null, 'non-GET requests: untouched'],
  ['https://marquino24.github.io/other-project/index.html', { mode: 'navigate' }, null, 'pages outside the app\'s folder: untouched'],
  [`${SCOPE}docs/MULTIPLAYER.md`, {}, null, 'files the app doesn\'t use: untouched'],
];
for (const [url, more, want, label] of cases) check(route(url, more) === want, `${label} → ${route(url, more)}`);
check(pageKey(`${SCOPE}index.html?source=app`, SCOPE) === SCOPE && pageKey(`${SCOPE}?code=1`, SCOPE) === SCOPE, 'index.html and ?query pages share one cached copy');
check(pageKey(`${SCOPE}privacy.html`, SCOPE) === `${SCOPE}privacy.html`, 'other pages keep their own');

// --- The file list and version ---
const missing = SHELL.filter((p) => !existsSync(join(root, p || 'index.html')));
check(!missing.length, `all ${SHELL.length} app-shell files exist${missing.length ? `: missing ${missing.join(', ')}` : ''}`);
check(SHELL.includes('js/main.js') && SHELL.includes('js/audio.js') && SHELL.includes('js/pwa.js') && SHELL.includes(''), 'the shell has the page and every script');
check(src.includes(generated()), 'sw.js VERSION and file list are current (else: node tools/sw-version.mjs)');

// --- Events in a fake worker ---
function worker({ active = null } = {}) {
  const handlers = {}, notes = [], log = { skipWaiting: 0, claim: 0, added: [] };
  const caches = {
    store: new Map(),
    async open(name) { if (!this.store.has(name)) this.store.set(name, new Map()); const m = this.store.get(name); return { addAll: async (reqs) => { for (const r of reqs) { log.added.push(r.url); m.set(r.url, 'x'); } }, match: async () => null, put: async () => {} }; },
    async keys() { return [...this.store.keys()]; },
    async delete(k) { return this.store.delete(k); },
    async match() { return null; },
  };
  caches.store.set('shell-old', new Map()); caches.store.set('data-old', new Map());
  const self = {
    registration: { scope: SCOPE, active, showNotification: async (t, o) => notes.push({ t, o }) },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => { log.skipWaiting++; },
    clients: { claim: async () => { log.claim++; }, matchAll: async () => [], openWindow: async () => {} },
  };
  const ctx = vm.createContext({ self, caches, URL, Request: class { constructor(u, o) { this.url = String(u); this.cache = o?.cache; } }, fetch: async () => ({ ok: true }), console });
  vm.runInContext(src, ctx);
  return { handlers, notes, log, caches };
}
const run = async (fn, ev) => { let p; await fn({ ...ev, waitUntil: (x) => { p = x; } }); await p; };

const w1 = worker();
await run(w1.handlers.install, {});
check(w1.log.added.length === SHELL.length && w1.log.added[0] === SCOPE, `install precaches the ${SHELL.length} shell files (the page under the folder URL)`);
check(w1.log.skipWaiting === 1, 'the first install takes over at once');
await run(w1.handlers.activate, {});
const left = [...w1.caches.store.keys()];
check(!left.includes('shell-old') && !left.includes('data-old') && left.some((k) => k.startsWith('shell-')), `activate deletes old versions' caches (left: ${left.join(', ')})`);
check(w1.log.claim === 1, 'and takes control of open pages');
const w2 = worker({ active: {} });
await run(w2.handlers.install, {});
check(w2.log.skipWaiting === 0, 'an update waits (the page asks the player: "Update available — Reload")');
w2.handlers.message({ data: { type: 'skip-waiting' } });
check(w2.log.skipWaiting === 1, 'and takes over when the player says Reload');

// Fetch: the worker answers its own files and leaves Supabase alone.
const answered = (url, method = 'GET', mode = 'cors') => { let r = false; w1.handlers.fetch({ request: { url, method, mode }, respondWith: () => { r = true; } }); return r; };
check(answered(`${SCOPE}js/main.js`) && answered(`${SCOPE}?code=1`, 'GET', 'navigate'), 'fetch: answers app files and pages');
check(!answered('https://kzdixrmlqcedgiqsrsdy.supabase.co/rest/v1/games') && !answered('https://kzdixrmlqcedgiqsrsdy.supabase.co/auth/v1/token', 'POST'), 'fetch: never answers Supabase (REST, Auth)');

// Push (step 14) still works.
await run(w1.handlers.push, { data: { json: () => ({ title: 'Two fronts', body: 'Germany declared war on you', url: `${SCOPE}?game=1`, tag: 'g1' }) } });
check(w1.notes.length === 1 && w1.notes[0].t === 'Two fronts' && w1.notes[0].o.body === 'Germany declared war on you' && w1.notes[0].o.tag === 'g1', 'push: shows the notification (title, body, tag)');
check(typeof w1.handlers.notificationclick === 'function', 'push: tapping it opens the game');

console.log(failures ? `${failures} failure(s)` : 'all service worker checks passed');
process.exit(failures ? 1 : 0);

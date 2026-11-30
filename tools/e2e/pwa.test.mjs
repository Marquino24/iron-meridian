// Browser test of step 15C: the installable app (manifest, sw.js, js/pwa.js, offline sign-in).
//   • manifest: name, colors, standalone, every icon at its size, maskable icons
//   • the service worker installs, controls the page, precaches the app; era maps cache on use
//   • offline: the app reloads and a single-player game starts; Multiplayer says "Offline"
//   • real sign-in offline: an account approved before gets in (single-player only); one never approved doesn't
//   • a new version: "Update available — Reload"; Reload saves the game, swaps the worker, old caches go
//   • the install hint: the browser's prompt (Chromium/Android) and the iPhone/iPad Share hint
// The test serves its own copy of the site (symlinks, a real sw.js) so it can publish an "update".
//   node tools/e2e/pwa.test.mjs [screenshot-dir] [--mobile] [--webkit]
import { chromium, webkit, devices } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromePath } from '../chrome-path.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const MOBILE = process.argv.includes('--mobile');
const WEBKIT = process.argv.includes('--webkit');
const WEBKIT_TAB = WEBKIT;
const PORT = 3100 + (MOBILE ? 1 : 0) + (WEBKIT ? 2 : 0);
const BASE = `http://localhost:${PORT}/`;
const mock = fs.readFileSync(new URL('./mock-supabase.js', import.meta.url), 'utf8');
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const tag = WEBKIT ? 'webkit' : MOBILE ? 'phone' : 'desktop';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tag}-${name}.png` }); };

// --- A private copy of the site ---
const site = fs.mkdtempSync(path.join(os.tmpdir(), 'im-pwa-'));
for (const e of fs.readdirSync(ROOT)) if (!['sw.js', 'node_modules', '.git', 'dist'].includes(e)) fs.symlinkSync(path.join(ROOT, e), path.join(site, e));
fs.copyFileSync(path.join(ROOT, 'sw.js'), path.join(site, 'sw.js'));
const server = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: site, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
const cleanup = () => { server.kill(); fs.rmSync(site, { recursive: true, force: true }); };

const engine = WEBKIT ? webkit : chromium;
const browser = await engine.launch(WEBKIT ? {} : { executablePath: chromePath() });
const errors = [];
const view = WEBKIT ? { ...devices['iPhone 13'] } : MOBILE
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 3 : 1, isMobile: true, hasTouch: true }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 };
if (SHOTS && WEBKIT) view.deviceScaleFactor = 3;
async function newPage(init) {
  const ctx = await browser.newContext({ ...view, serviceWorkers: 'allow' });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|Failed to load resource|net::ERR_INTERNET_DISCONNECTED|ERR_NAME|WebSocket/.test(m.text())) errors.push(m.text()); });
  return { ctx, page };
}
const tapper = (page) => (sel) => (MOBILE || WEBKIT ? page.tap(sel) : page.click(sel));
async function demoSignIn(page) {
  await page.waitForSelector('[data-action="demo"], #main-menu:not([hidden])', { timeout: 30000 });
  if (await page.locator('[data-action="demo"]').count()) await tapper(page)('[data-action="demo"]');
  await page.waitForSelector('#main-menu:not([hidden])', { timeout: 30000 });
}
async function startGame(page, nation = 'German') {
  const tap = tapper(page);
  await tap('[data-menu="single"]');
  await page.waitForSelector('#tutorial-offer:not([hidden]), #era-screen:not([hidden])');
  if (await page.locator('#tutorial-offer:not([hidden])').count()) await tap('[data-offer="skip"]');
  await tap('[data-era="ww2"]');
  await page.waitForSelector('#start-screen:not([hidden]) .nation-row', { timeout: 30000 });
  await page.fill('#nation-search', nation);
  await tap('.nation-row');
  await tap('#btn-deploy');
  await page.waitForFunction(() => document.body.classList.contains('in-game'), null, { timeout: 30000 });
}
const swVersion = (page) => page.evaluate(() => new Promise((res) => {
  const c = navigator.serviceWorker.controller;
  if (!c) return res(null);
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'version') res(e.data.version); }, { once: true });
  c.postMessage({ type: 'version' });
  setTimeout(() => res('no answer'), 3000);
}));

let current = null;
try {
  const { ctx, page } = await newPage();
  current = page;
  const tap = tapper(page);
  await page.goto(`${BASE}?era=ww2&sw=on`);
  await demoSignIn(page);

  // --- Manifest and icons ---
  const man = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]').href;
    const m = await (await fetch(href)).json();
    const sizes = await Promise.all(m.icons.map((i) => new Promise((res) => { const im = new Image(); im.onload = () => res({ ...i, w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res({ ...i, w: 0 }); im.src = new URL(i.src, href).href; })));
    const apple = document.querySelector('link[rel="apple-touch-icon"]').href;
    const splash = [...document.querySelectorAll('link[rel="apple-touch-startup-image"]')].map((l) => l.href);
    const ok = async (u) => (await fetch(u)).ok;
    return { m, sizes, apple: await ok(apple), splash: splash.length, splashOk: (await Promise.all(splash.map(ok))).every(Boolean), theme: document.querySelector('meta[name="theme-color"]').content };
  });
  check(man.m.name === 'Iron Meridian' && man.m.display === 'standalone' && man.m.start_url.startsWith('./') && man.m.scope === './', `manifest: "${man.m.name}", ${man.m.display}, start ${man.m.start_url}, scope ${man.m.scope}`);
  check(man.m.background_color === '#0d1117' && man.m.theme_color === man.theme, `splash and theme colors: ${man.m.background_color} / ${man.m.theme_color} (matches the page's theme-color)`);
  const bad = man.sizes.filter((i) => `${i.w}x${i.h}` !== i.sizes);
  check(!bad.length, `all ${man.sizes.length} icons load at their stated size${bad.length ? `: wrong ${bad.map((i) => i.src).join(', ')}` : ''}`);
  const any = man.sizes.filter((i) => i.purpose === 'any').map((i) => i.w), mask = man.sizes.filter((i) => i.purpose === 'maskable').map((i) => i.w);
  check([48, 72, 96, 144, 192, 512].every((s) => any.includes(s)) && mask.includes(192) && mask.includes(512), `icons: ${any.join(', ')} px, maskable ${mask.join(', ')} px`);
  check(man.apple && man.splash >= 8 && man.splashOk, `iOS: Home Screen icon and ${man.splash} launch screens load`);

  // --- Service worker ---
  const swOk = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'unsupported';
    await navigator.serviceWorker.ready;
    for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
    return navigator.serviceWorker.controller ? 'controls' : 'no controller';
  });
  check(swOk === 'controls', `the service worker installs and controls the page (${swOk})`);
  const v1 = await swVersion(page);
  const shell = await page.evaluate(async () => {
    const names = await caches.keys();
    const s = names.find((n) => n.startsWith('shell-'));
    return { names, count: s ? (await (await caches.open(s)).keys()).length : 0 };
  });
  check(shell.count >= 80, `the app shell is precached (${shell.count} files in ${shell.names.find((n) => n.startsWith('shell-'))}, worker ${v1})`);
  const pushReg = await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration('./'); return { active: !!r?.active, push: !!r?.pushManager }; });
  // Safari offers push only to a web app added to the Home Screen, so a WebKit tab has no pushManager.
  check(pushReg.active && (pushReg.push || WEBKIT_TAB), `push (step 14) uses the same registration: getRegistration('./') has an active worker${pushReg.push ? ' and pushManager' : ' (no pushManager in a Safari tab: only once installed)'}`);

  await startGame(page);
  const data = await page.evaluate(async () => {
    const d = (await caches.keys()).find((n) => n.startsWith('data-'));
    return d ? (await (await caches.open(d)).keys()).map((r) => new URL(r.url).pathname.replace(/^\//, '')) : [];
  });
  check(data.includes('data/eras/ww2.json'), `the WWII map was cached when played (${data.length} files: ${data.filter((p) => p.startsWith('data/')).join(', ')})`);

  // --- Offline ---
  // (Playwright's WebKit build errors on loading any page in offline mode, so WebKit skips this part.)
  if (WEBKIT) console.log('skip offline reload in WebKit: the test browser can\'t load pages offline (covered in Chromium, desktop and phone)');
  else {
    // Chromium: empty the browser's own HTTP cache first, so only the service worker can answer.
    { const cdp = await ctx.newCDPSession(page); await cdp.send('Network.clearBrowserCache'); }
    await ctx.setOffline(true);
    await page.reload();
    await demoSignIn(page);
    const mp = (await page.textContent('[data-menu="multi"]')).replace(/\s+/g, ' ').trim();
    check(await page.locator('[data-menu="multi"]').isDisabled() && /Offline/.test(mp), `offline: the app reloads; Multiplayer: "${mp}"`);
    await startGame(page, 'France');
    const offlineGame = await page.evaluate(() => ({ provinces: window.ironMeridian.state.provinces.length, me: window.ironMeridian.state.playerNation?.name }));
    check(offlineGame.provinces > 500 && /France/.test(offlineGame.me), `offline: a single-player game starts (${offlineGame.me}, ${offlineGame.provinces} provinces)`);
    await page.evaluate(() => window.ironMeridian.state.setSpeed(1));
    await page.waitForTimeout(1500);
    await ctx.setOffline(false);
  }

  // --- An update: a new sw.js is published while the game runs ---
  fs.writeFileSync(path.join(site, 'sw.js'), fs.readFileSync(path.join(site, 'sw.js'), 'utf8').replace(/const VERSION = '\w+';/, "const VERSION = 'test-update';"));
  await page.evaluate(() => navigator.serviceWorker.getRegistration('./').then((r) => r.update()));
  await page.waitForSelector('#update-banner:not([hidden])', { timeout: 30000 });
  const note = (await page.textContent('#update-banner')).replace(/\s+/g, ' ').trim();
  check(/Update available/.test(note) && /autosave/.test(note), `in a game: "${note}"`);
  await shot(page, 'update-prompt');
  await Promise.all([page.waitForEvent('load', { timeout: 30000 }), tap('#update-banner [data-update="reload"]')]);
  await demoSignIn(page);
  const v2 = await swVersion(page);
  check(v2 === 'test-update' && v1 !== v2, `Reload: the new version runs (${v1} → ${v2})`);
  const after = await page.evaluate(async () => (await caches.keys()));
  check(!after.includes(`shell-${v1}`) && after.includes('shell-test-update'), `old app cache deleted (${after.join(', ')})`);
  check(await page.locator('[data-menu="continue"]:not([hidden])').count() === 1, 'the game was saved first: Continue is on the menu');

  // --- Install hint: the browser's own prompt (Chromium, Android) ---
  if (!WEBKIT) {
    const hint = await page.evaluate(async () => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      e.prompt = () => { window.__prompted = true; };
      e.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
      window.dispatchEvent(e);
      await new Promise((r) => setTimeout(r, 50));
      const el = document.getElementById('install-hint');
      return { shown: !el.hidden, text: el.textContent.replace(/\s+/g, ' ').trim(), prevented: e.defaultPrevented };
    });
    check(hint.shown && /Install the app/.test(hint.text) && hint.prevented, `the menu offers "Install the app" when the browser can install ("${hint.text.slice(0, 70)}…")`);
    await page.locator('#install-hint').scrollIntoViewIfNeeded();
    await shot(page, 'install-hint');
    await tap('#install-hint [data-install="go"]');
    await page.waitForFunction(() => window.__prompted === true && document.getElementById('install-hint').hidden);
    check(true, 'Install opens the browser\'s install dialog; accepted, the hint goes away');
  }
  await ctx.close();

  // --- iPhone / iPad: the Share hint ---
  {
    const { ctx: c2, page: p2 } = await newPage();
    if (!WEBKIT) await c2.close();
    const ios = WEBKIT ? { ctx: c2, page: p2 } : await (async () => {
      const c = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: SHOTS ? 3 : 1 });
      return { ctx: c, page: await c.newPage() };
    })();
    await ios.page.goto(`${BASE}?era=ww2&sw=on`);
    await demoSignIn(ios.page);
    const t = (await ios.page.textContent('#install-hint')).replace(/\s+/g, ' ').trim();
    check(await ios.page.locator('#install-hint:not([hidden])').count() === 1 && /Share/.test(t) && /Add to Home Screen/.test(t) && /notifications only work in the installed app/.test(t), `iPhone: "${t.slice(0, 100)}…"`);
    await ios.page.locator('#install-hint').scrollIntoViewIfNeeded();
    await shot(ios.page, 'install-hint-ios');
    await ios.page.tap('#install-hint [data-install="close"]');
    await ios.page.reload();
    await demoSignIn(ios.page);
    check(await ios.page.locator('#install-hint:not([hidden])').count() === 0, 'closed, it stays closed');
    await ios.ctx.close();
    // Opened from the Home Screen (navigator.standalone on iOS): no hint at all.
    const inst = await browser.newContext({ ...devices['iPhone 13'] });
    await inst.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }));
    const ip = await inst.newPage();
    await ip.goto(`${BASE}?era=ww2&sw=on`);
    await demoSignIn(ip);
    check(await ip.locator('#install-hint:not([hidden])').count() === 0 && await ip.evaluate(() => window.ironMeridian.install.kind) === 'installed', 'opened as the installed app: no install hint');
    await inst.close();
  }

  // --- Real sign-in, offline (the fake Supabase with the network down) ---
  if (!WEBKIT) {
    const { ctx: c3, page: p3 } = await newPage(mock);
    await p3.goto(`${BASE}?era=ww2&sw=on`);
    await p3.waitForSelector('.provider-btn', { timeout: 30000 });
    await p3.evaluate(() => { window.__mockNextEmail = 'owner@example.com'; window.__mockNextName = 'The Owner'; });
    await p3.click('[data-provider="google"]');
    await p3.waitForSelector('#main-menu:not([hidden])', { timeout: 30000 });
    const remembered = await p3.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('im:access:')));
    check(remembered.length === 1, `signed in online: access remembered on this device (${remembered[0]})`);
    await p3.evaluate(() => localStorage.setItem('mock-network-down', '1'));
    await p3.reload();
    await p3.waitForSelector('#main-menu:not([hidden])', { timeout: 30000 });
    const acct = (await p3.textContent('#account')).replace(/\s+/g, ' ').trim();
    const mp3 = (await p3.textContent('[data-menu="multi"]')).replace(/\s+/g, ' ').trim();
    check(/\(offline\)/.test(acct) && await p3.locator('[data-menu="multi"]').isDisabled() && /Offline/.test(mp3), `no network, session still valid: in, single-player only ("${acct}"; Multiplayer: "${mp3}")`);
    await p3.evaluate(() => localStorage.setItem('mock-token-expired', '1'));
    await p3.reload();
    await p3.waitForSelector('#main-menu:not([hidden])', { timeout: 30000 });
    check(/\(offline\)/.test(await p3.textContent('#account')), 'no network and the token can\'t be refreshed: still in, from the account stored on this device');
    await p3.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('im:access:')) localStorage.removeItem(k); });
    await p3.reload();
    await p3.waitForSelector('#launcher .card-status, #launcher [role="alert"], #main-menu:not([hidden])', { timeout: 30000 });
    await p3.waitForTimeout(500);
    check(await p3.locator('#main-menu:not([hidden])').count() === 0 && /unavailable|Could not/.test(await p3.textContent('#launcher')), 'an account never approved on this device: not let in offline');
    await p3.evaluate(() => { localStorage.removeItem('mock-network-down'); localStorage.removeItem('mock-token-expired'); });
    await c3.close();
  }
} catch (e) {
  failures++;
  if (process.env.PWA_DEBUG && current) await current.screenshot({ path: process.env.PWA_DEBUG }).catch(() => {});
  console.log(`FAIL ${e.message.split('\n')[0]}\n     at ${(e.stack ?? '').split('\n').find((l) => l.includes('pwa.test')) ?? '?'}`);
} finally {
  await browser.close();
  cleanup();
}
check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
console.log(failures ? `${failures} failure(s)` : 'all installable-app checks passed');
process.exit(failures ? 1 : 0);

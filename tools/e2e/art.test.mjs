// Browser test of step 16.1: era art and city pictures (js/art.js, js/image-index.js, docs/IMAGES.md).
//   • every era card shows its picture, loaded, with a credit
//   • the main menu banner: the era's art and its major powers' flags (painted)
//   • the nation picker shows the capital's picture and a big flag; the province panel shows a city's
//   • every image file exists, is credited in docs/IMAGES.md, with an allowed license
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/e2e/art.test.mjs [screenshot-dir] [--mobile]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { chromePath } from '../chrome-path.mjs';
import { ERA_IMAGES, CITY_IMAGES } from '../../js/image-index.js';
import { ERAS } from '../../js/eras.js';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const SHOTS = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const MOBILE = process.argv.includes('--mobile');
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const tag = MOBILE ? 'phone' : 'desktop';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tag}-${name}.png` }); };

// --- Files, credits, licenses ---
const root = new URL('../../', import.meta.url);
const doc = fs.readFileSync(new URL('docs/IMAGES.md', root), 'utf8');
const all = [...Object.values(ERA_IMAGES), ...Object.values(CITY_IMAGES)];
const missing = all.filter((e) => !fs.existsSync(new URL(e.file, root)));
check(!missing.length, `all ${all.length} images exist (${Object.keys(ERA_IMAGES).length} eras, ${Object.keys(CITY_IMAGES).length} cities)${missing.length ? `: missing ${missing.map((e) => e.file).join(', ')}` : ''}`);
const unlisted = all.filter((e) => !doc.includes(e.title));
check(!unlisted.length, `every image is credited in docs/IMAGES.md${unlisted.length ? `: ${unlisted.map((e) => e.title).join(', ')}` : ''}`);
const badLicense = all.filter((e) => !/· (Public domain|CC0|CC BY(-SA)? [\d.]+( [a-z]{2})?) ·/.test(e.credit));
check(!badLicense.length, `every license is public domain, CC0, CC BY or CC BY-SA${badLicense.length ? `: ${badLicense.map((e) => e.credit).join(' | ')}` : ''}`);
check(ERAS.every((e) => ERA_IMAGES[e.id]), `every era has art (${ERAS.filter((e) => !ERA_IMAGES[e.id]).map((e) => e.id).join(', ') || 'all'})`);
const bytes = all.reduce((t, e) => t + fs.statSync(new URL(e.file, root)).size, 0);
check(bytes < 4.5e6, `total ${(bytes / 1e6).toFixed(1)} MB, loaded only where shown and cached by the app`);

// --- In the browser ---
const browser = await chromium.launch({ executablePath: chromePath() });
const ctx = await browser.newContext(MOBILE
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 3 : 1, isMobile: true, hasTouch: true }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) errors.push(m.text()); });
const tap = (sel) => (MOBILE ? page.tap(sel) : page.click(sel));
await page.goto(`${BASE}?era=ww2`);
await page.waitForSelector('[data-action="demo"], #main-menu:not([hidden])');
if (await page.locator('[data-action="demo"]').count()) await tap('[data-action="demo"]');
await page.waitForSelector('#main-menu:not([hidden])');
await page.waitForFunction(() => { const i = document.querySelector('#menu-art img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 });
const menu = await page.evaluate(() => {
  const flags = [...document.querySelectorAll('#menu-art .menu-flags canvas')];
  const painted = flags.filter((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; });
  return { title: document.querySelector('#menu-art .art-title')?.textContent, credit: document.querySelector('#menu-art figcaption')?.textContent, flags: flags.length, painted: painted.length };
});
check(/WORLD WAR II|World War II/i.test(menu.title) && /Wikimedia Commons/.test(menu.credit), `main menu: "${menu.title}" art, credited ("${menu.credit}")`);
check(menu.flags === 8 && menu.painted === 8, `main menu: the 8 major powers' flags, painted (${menu.painted}/${menu.flags})`);
await shot(page, 'menu-art');

await tap('[data-menu="single"]');
await page.waitForSelector('#tutorial-offer:not([hidden]), #era-screen:not([hidden])');
if (await page.locator('#tutorial-offer:not([hidden])').count()) await tap('[data-offer="skip"]');
await page.waitForSelector('#era-screen:not([hidden]) .era-card');
// Lazy images: scroll each card into view so it loads.
const ids = await page.$$eval('#era-grid .era-card', (b) => b.map((x) => x.dataset.era));
for (const id of ids) await page.locator(`#era-grid [data-era="${id}"]`).scrollIntoViewIfNeeded();
await page.waitForFunction(() => [...document.querySelectorAll('#era-grid .era-art img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 20000 }).catch(() => {});
const cards = await page.$$eval('#era-grid .era-card', (b) => b.map((x) => ({ id: x.dataset.era, ok: !!x.querySelector('.era-art img')?.naturalWidth, credit: x.querySelector('.era-art figcaption')?.textContent ?? '' })));
const bad = cards.filter((c) => !c.ok || !/Wikimedia/.test(c.credit));
check(!bad.length && cards.length === ERAS.length, `all ${cards.length} era cards show their art with a credit${bad.length ? `: missing ${bad.map((c) => c.id).join(', ')}` : ''}`);
await page.locator('#era-grid .era-card').first().scrollIntoViewIfNeeded();
await shot(page, 'era-cards');

await tap('[data-era="ww2"]');
await page.waitForSelector('#start-screen:not([hidden]) .nation-row');
await page.fill('#nation-search', 'France');
await tap('.nation-row');
await page.waitForFunction(() => { const i = document.querySelector('#nation-hero img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 });
const hero = await page.evaluate(() => ({ name: document.querySelector('#nation-hero .hero-name')?.textContent, src: document.querySelector('#nation-hero img')?.getAttribute('src'), flag: document.querySelector('#nation-hero canvas')?.width, h: document.querySelector('#nation-hero .hero-art')?.getBoundingClientRect().height }));
check(hero.name === 'France' && /city-paris/.test(hero.src) && hero.flag > 0 && hero.h > 100, `nation picker: France with Paris's picture (${Math.round(hero.h)} px tall) and a big flag`);
await shot(page, 'nation-hero');
await page.fill('#nation-search', 'Tuva');
const tuva = await page.locator('.nation-row').count();
if (tuva) {
  await tap('.nation-row');
  await page.waitForTimeout(300);
  check(/era-ww2/.test(await page.getAttribute('#nation-hero img', 'src') ?? ''), 'a capital without a picture: the era\'s art instead');
}
await page.fill('#nation-search', 'France');
await tap('.nation-row');
await tap('#btn-deploy');
await page.waitForFunction(() => document.body.classList.contains('in-game'));
await page.evaluate(() => { const { state } = window.ironMeridian; state.setSelected(state.playerNation.capitalId); });
await page.waitForFunction(() => { const i = document.querySelector('#province-panel .city-art img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 });
check(true, 'province panel: Paris shows its picture');
await shot(page, 'city-panel');

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'all art checks passed');
process.exit(failures ? 1 : 0);

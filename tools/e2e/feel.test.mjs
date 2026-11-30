// Browser test of step 15B: game feel (js/feel.js, renderer pulses, resource pop-ups, easing).
//   • a big battle of yours in view: screen shake + flash; small or off-screen ones: nothing
//   • a province you take or lose: a capture flash in its new owner's color
//   • "+N" pop-ups on the resource chips while the game runs
//   • army markers ease off from standing and into their last stop, full speed between
//   • reduce motion (Settings, or the system preference): no shake or flash, still pop-ups, short flights
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/e2e/feel.test.mjs [screenshot-dir] [--mobile]
import { chromium } from 'playwright-core';
import { chromePath } from '../chrome-path.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const SHOTS = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const MOBILE = process.argv.includes('--mobile');
const browser = await chromium.launch({ executablePath: chromePath() });
const errors = [];
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const tag = MOBILE ? 'phone' : 'desktop';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tag}-${name}.png` }); };
const ctx = await browser.newContext(MOBILE
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 3 : 1, isMobile: true, hasTouch: true }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) errors.push(m.text()); });
const IM = (fn, arg) => page.evaluate(fn, arg);
const tap = (sel) => (MOBILE ? page.tap(sel) : page.click(sel));

await page.goto(`${BASE}?era=ww2`);
await page.waitForSelector('[data-action="demo"], #main-menu:not([hidden])');
if (await page.locator('[data-action="demo"]').count()) await tap('[data-action="demo"]');
await page.waitForSelector('#main-menu:not([hidden])');
await tap('[data-menu="single"]');
await page.waitForSelector('#tutorial-offer:not([hidden]), #era-screen:not([hidden])');
if (await page.locator('#tutorial-offer:not([hidden])').count()) await tap('[data-offer="skip"]');
await tap('[data-era="ww2"]');
await page.waitForSelector('#start-screen:not([hidden]) .nation-row');
await page.fill('#nation-search', 'German');
await tap('.nation-row');
await tap('#btn-deploy');
await page.waitForFunction(() => document.body.classList.contains('in-game'));
await page.waitForTimeout(800);
// Look at the Polish border, war declared, the computer idle (the test makes the events).
const setup = await IM(() => {
  const { state, commands, camera, ai } = window.ironMeridian;
  ai.enabled = false;
  document.querySelector('#province-panel [data-action="close"]')?.click();
  const me = state.playerNationId;
  const pl = state.nations.find((n) => /Poland/.test(n.name)).id;
  commands.issue('war.declare', { target: pl });
  const border = state.provinces.find((p) => p.owner === pl && p.neighbors.some((q) => state.provinces[q].owner === me));
  camera.flyTo(border.center.x, border.center.y, camera.zoom, 0.01);
  return { me, pl, border: border.id };
});
await page.waitForTimeout(400);
await IM(() => window.ironMeridian.state.setSpeed(1));

// --- Battles: big and in view shakes; small doesn't; off-screen doesn't ---
const battle = (units, node) => IM(([units, node, s]) => {
  const { feel, state } = window.ironMeridian;
  const before = { ...feel.stats };
  feel.lastShake = 0;
  feel.battle({ node, sides: [{ nation: s.me, initial: { infantry: units / 2 } }, { nation: s.pl, initial: { infantry: units / 2 } }] });
  return { shakes: feel.stats.shakes - before.shakes, flashes: feel.stats.flashes - before.flashes, flashEls: document.querySelectorAll('.battle-flash').length };
}, [units, node, setup]);
const big = await battle(24, setup.border);
check(big.shakes === 1 && big.flashes === 1 && big.flashEls === 1, `a big battle (24 units) in view: shake ${big.shakes}, flash ${big.flashes}`);
await page.waitForTimeout(80);
await shot(page, 'battle-flash');
const small = await battle(6, setup.border);
check(small.shakes === 0 && small.flashes === 0, 'a small battle (6 units): no shake, no flash');
const far = await IM(() => { const { state } = window.ironMeridian; return state.provinces.find((p) => p.center.x > 0 && Math.abs(p.center.x - state.provinces[0].center.x) >= 0 && /Australia|Argentina|Brazil/.test(state.getNation(p.owner)?.name ?? ''))?.id; });
const off = await battle(30, far);
check(off.shakes === 0 && off.flashes === 0, 'a big battle off screen: nothing');
const again = await IM((s) => {
  const { feel } = window.ironMeridian;
  feel.lastShake = 0;
  const n = feel.stats.shakes, b = () => feel.battle({ node: s.border, sides: [{ nation: s.me, initial: { infantry: 12 } }, { nation: s.pl, initial: { infantry: 12 } }] });
  b(); b();
  return feel.stats.shakes - n;
}, setup);
check(again === 1, 'two big battles in a row: one shake (at most one every 2 s)');

// --- Capture flash ---
const cap = await IM((s) => {
  const { sim, state, renderer, feel } = window.ironMeridian;
  const n = feel.stats.pulses;
  sim.combat.capture(state.provinces[s.border], s.me);
  return { pulses: feel.stats.pulses - n, active: renderer.pulses.length, owner: state.provinces[s.border].owner === s.me };
}, setup);
check(cap.owner && cap.pulses === 1 && cap.active === 1, 'taking a province: a capture flash in your color');
await page.waitForTimeout(350);
await shot(page, 'capture-flash');
await page.waitForFunction(() => window.ironMeridian.renderer.pulses.length === 0, null, { timeout: 4000 });
check(true, 'the flash ends by itself (1.4 s)');
const foreign = await IM(() => {
  const { sim, state, feel } = window.ironMeridian;
  const n = feel.stats.pulses;
  const it = state.nations.find((x) => /Italy/.test(x.name)).id, fr = state.nations.find((x) => /France/.test(x.name)).id;
  sim.combat.capture(state.provinces.find((p) => p.owner === fr && !p.isCapital), it);
  return feel.stats.pulses - n;
});
check(foreign === 0, 'a capture between two other nations: no flash');

// --- Resource pop-ups ---
await IM(() => window.ironMeridian.state.setSpeed(4));
const pop = await page.waitForSelector('.res-pop', { timeout: 15000 }).then(() => true, () => false);
check(pop, 'resource chips pop "+N" while the game runs');
if (pop) check(/^\+[\d.,]+[kKM]?$/.test((await page.textContent('.res-pop')).trim()), `pop text: "${(await page.textContent('.res-pop')).trim()}"`);
await shot(page, 'resource-pop');
await IM(() => window.ironMeridian.state.setSpeed(0));

// --- Easing ---
const ease = await IM(() => {
  const { sim } = window.ironMeridian;
  const A = sim.armies, [a, b] = [0, 1].map((i) => [...A.pos.keys?.() ?? Object.keys(A.pos)][i]);
  const pa = A.pos[a], pb = A.pos[b];
  const at = (u, rest, last) => { const army = { id: -1, seg: { from: a, to: b, hours: 10, done: 10 * u, rest }, path: last ? [] : [b] }; const p = A.armyPos(army); return Math.hypot(p.x - pa.x, p.y - pa.y) / Math.hypot(pb.x - pa.x, pb.y - pa.y); };
  return { firstStart: at(0.2, true, false), middle: at(0.2, false, false), lastEnd: at(0.8, false, true), single: at(0.5, true, true), firstEnd: at(0.99, true, false) };
});
check(ease.firstStart < 0.12 && Math.abs(ease.middle - 0.2) < 0.01, `from standing the marker eases off (20% of the time → ${(ease.firstStart * 100).toFixed(0)}% of the way), mid-march hops stay linear`);
check(ease.lastEnd > 0.85 && Math.abs(ease.single - 0.5) < 0.01 && ease.firstEnd > 0.98, `it eases into its last stop (80% → ${(ease.lastEnd * 100).toFixed(0)}%) and arrives on time`);

// --- Reduce motion ---
await IM(() => window.ironMeridian.settings.set('reduceMotion', true));
const reduced = await battle(24, setup.border);
const r2 = await IM(() => ({ cls: document.body.classList.contains('reduce-motion'), scale: window.ironMeridian.camera.motionScale }));
check(r2.cls && r2.scale < 0.5 && reduced.shakes === 0 && reduced.flashes === 0, 'reduce motion (Settings): no shake or flash, shorter camera flights');
const rp = await IM((s) => { const { sim, state, renderer } = window.ironMeridian; const p = state.provinces.find((x) => x.owner === s.pl && x.neighbors.some((q) => state.provinces[q].owner === s.me)); sim.combat.capture(p, s.me); return renderer.pulses.at(-1)?.reduce === true; }, setup);
check(rp, 'reduce motion: the capture flash still shows, as a short fade without the spreading ring');
await IM(() => window.ironMeridian.settings.set('reduceMotion', false));
await page.emulateMedia({ reducedMotion: 'reduce' });
// The page hears about the change through a media-query event, a moment later.
await page.waitForFunction(() => document.body.classList.contains('reduce-motion'), null, { timeout: 3000 }).catch(() => {});
const os = await IM(() => ({ s: window.ironMeridian.settings.reduceMotion, cls: document.body.classList.contains('reduce-motion') }));
check(os.s && os.cls, 'the system\'s "reduce motion" preference applies without the setting');
await page.emulateMedia({ reducedMotion: 'no-preference' });

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'all game-feel checks passed');
process.exit(failures ? 1 : 0);

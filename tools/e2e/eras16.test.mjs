// Browser test of step 16.4: the six new eras load and play.
//   • each era card is on the era screen; picking it lists its nations
//   • a game starts as its first major power: the era's theme, its date (323 BC
//     shows "BC"), its unit names, and its research tree with signature techs
//   • the clock runs and no page errors
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/e2e/eras16.test.mjs [screenshot-dir] [--mobile]
import { chromium } from 'playwright-core';
import { chromePath } from '../chrome-path.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const SHOTS = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const MOBILE = process.argv.includes('--mobile');
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const tag = MOBILE ? 'phone' : 'desktop';

const ERAS = [
  { id: 'alexander', nation: 'Empire of Alexander', year: /323 BC/, unit: 'Phalanx' },
  { id: 'viking', nation: 'North Sea Empire', year: /1000/, unit: 'Huscarls' },
  { id: 'mongol', nation: 'Mongol Empire', year: /1279/, unit: 'Horse Archers' },
  { id: 'discovery', nation: 'Crown of Castile', year: /1492/, unit: 'Arquebusiers' },
  { id: 'napoleon', nation: 'French Republic', year: /1800/, unit: 'Line Infantry' },
  { id: 'empires', nation: 'German Empire', year: /1880/, unit: 'Riflemen' },
];

const browser = await chromium.launch({ executablePath: chromePath() });
for (const era of ERAS) {
  const ctx = await browser.newContext(MOBILE
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 3 : 1, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) errors.push(m.text()); });
  const tap = (sel) => (MOBILE ? page.tap(sel) : page.click(sel));
  await page.goto(BASE);
  await page.waitForSelector('[data-action="demo"], #main-menu:not([hidden])');
  if (await page.locator('[data-action="demo"]').count()) await tap('[data-action="demo"]');
  await page.waitForSelector('#main-menu:not([hidden])');
  await tap('[data-menu="single"]');
  await page.waitForSelector('#tutorial-offer:not([hidden]), #era-screen:not([hidden])');
  if (await page.locator('#tutorial-offer:not([hidden])').count()) await tap('[data-offer="skip"]');
  await page.waitForSelector('#era-screen:not([hidden]) .era-card');
  const card = page.locator(`#era-grid [data-era="${era.id}"]`);
  await card.scrollIntoViewIfNeeded();
  const cardText = await card.textContent();
  await tap(`#era-grid [data-era="${era.id}"]`);
  await page.waitForSelector('#start-screen:not([hidden]) .nation-row', { timeout: 30000 });
  await page.fill('#nation-search', era.nation);
  const rows = await page.locator('.nation-row').count();
  check(rows >= 1 && era.year.test(cardText), `${era.id}: era card "${cardText.replace(/\s+/g, ' ').trim().slice(0, 60)}…", ${era.nation} listed`);
  await tap('.nation-row');
  await tap('#btn-deploy');
  await page.waitForFunction(() => document.body.classList.contains('in-game'), null, { timeout: 30000 });
  await page.waitForTimeout(800);
  const info = await page.evaluate(() => {
    const { state, sim } = window.ironMeridian;
    const tree = sim.research.tree;
    return {
      theme: document.body.dataset.theme,
      player: state.playerNation.name,
      date: document.querySelector('#clock-date').textContent,
      units: sim.armies.roster.units.map((u) => u.name),
      techs: tree.length, signatures: tree.filter((t) => t.signature).map((t) => t.name),
      flagged: state.nations.filter((n) => n.realFlag).length,
      t0: state.clock.time,
    };
  });
  check(info.theme === era.id && info.player === era.nation, `${era.id}: playing ${info.player}, theme ${info.theme}`);
  check(era.year.test(info.date), `${era.id}: clock reads "${info.date}"`);
  check(info.units.includes(era.unit) && info.techs >= 25 && info.signatures.length >= 3, `${era.id}: units ${info.units.join(', ')}; ${info.techs} techs, signatures ${info.signatures.join(', ')}`);
  // Let the clock run a few game days at top speed.
  await page.evaluate((t0) => window.ironMeridian.state.setSpeed(4), info.t0);
  await page.waitForFunction((t0) => window.ironMeridian.state.clock.time > t0 + 36e5, info.t0, { timeout: 15000 }).catch(() => {});
  const t1 = await page.evaluate(() => window.ironMeridian.state.clock.time);
  check(t1 > info.t0, `${era.id}: the clock runs (${((t1 - info.t0) / 36e5).toFixed(0)} game hours)`);
  if (SHOTS) {
    await page.evaluate(() => { const { state } = window.ironMeridian; state.setSelected(state.playerNation.capitalId); });
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/${tag}-era-${era.id}.png` });
  }
  check(!errors.length, `${era.id}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'all new-era browser checks passed');
process.exit(failures ? 1 : 0);

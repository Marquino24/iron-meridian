// Frame rate on Low / Medium / High at phone and desktop sizes (step 15).
// A WWII game as Germany at war with Poland, running at speed 2 while the
// camera pans over the front: median fps, p95 frame time, and the renderer's
// own time per frame it draws (render() wrapped). Each setting runs twice and
// the better run counts (headless timing is noisy).
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/perf.mjs [label]        → prints a table; JSON to perf-<label>.json if given
// Headless Chromium draws with software rendering, so the numbers compare
// before/after on the same machine; they are not what a real phone shows.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { chromePath } from './chrome-path.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const LABEL = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const FRAMES = 240;
const browser = await chromium.launch({ executablePath: chromePath() });
const sizes = [
  { tag: 'phone', opts: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  { tag: 'desktop', opts: { viewport: { width: 1440, height: 900 } } },
];
const rows = [];
for (const { tag, opts } of sizes) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const IM = (fn, arg) => page.evaluate(fn, arg);
  await page.goto(`${BASE}?era=ww2`);
  await page.waitForSelector('[data-action="demo"], #main-menu:not([hidden])');
  if (await page.locator('[data-action="demo"]').count()) await page.click('[data-action="demo"]');
  await page.waitForSelector('#main-menu:not([hidden])');
  await page.click('[data-menu="single"]');
  await page.waitForSelector('#tutorial-offer:not([hidden]), #era-screen:not([hidden])');
  if (await page.locator('#tutorial-offer:not([hidden])').count()) await page.click('[data-offer="skip"]');
  await page.click('[data-era="ww2"]');
  await page.waitForSelector('#start-screen:not([hidden]) .nation-row');
  await page.fill('#nation-search', 'German');
  await page.click('.nation-row');
  await page.click('#btn-deploy');
  await page.waitForFunction(() => document.body.classList.contains('in-game'));
  await page.waitForTimeout(1000);
  // A war on the screen: Germany attacks Poland; the camera looks at the border.
  await IM(() => {
    const { state, commands } = window.ironMeridian;
    document.querySelector('#province-panel [data-action="close"]')?.click();
    const pl = state.nations.find((n) => /Poland/.test(n.name));
    commands.issue('war.declare', { target: pl.id });
    state.setSpeed(2);
  });
  // Before each run: back over Warsaw at a fixed zoom, so every run pans the same view.
  const center = () => IM(() => {
    const { state, camera } = window.ironMeridian;
    const pl = state.nations.find((n) => /Poland/.test(n.name));
    const c = state.provinces[pl.capitalId].center;
    camera.flyTo(c.x, c.y, camera.refZoom * 2, 0.01);
  });
  await page.waitForTimeout(1500);
  for (const q of ['low', 'medium', 'high']) {
    await IM((q) => window.ironMeridian.settings.set('quality', q), q);
    await page.waitForTimeout(800);
    const runs = [];
    for (let r = 0; r < 2; r++) {
      await center();
      await page.waitForTimeout(300);
      runs.push(await IM((frames) => new Promise((resolve) => {
        const { camera, renderer } = window.ironMeridian;
        const times = [], draw = [];
        // Time every frame the renderer actually draws (it skips frames when nothing changed).
        const orig = renderer.__render ?? renderer.render;
        renderer.__render = orig;
        renderer.render = function () { const t = performance.now(); const r = orig.call(this); if (r) draw.push(performance.now() - t); return r; };
        let last = performance.now(), dir = 1, n = 0;
        const step = (now) => {
          times.push(now - last); last = now;
          camera.panBy(dir * 3, 0);
          renderer.requestRender(); // as a drag does (input.update)
          // A computer nation's proposal pauses the game behind a popup: dismiss it, keep the game running.
          const pop = document.querySelector('#diplo-modal:not([hidden]) [data-diplo="decline"], #diplo-modal:not([hidden]) [data-diplo="ok"]');
          if (pop) pop.click();
          if (window.ironMeridian.state.clock.speed === 0) window.ironMeridian.state.setSpeed(2);
          if (++n % 60 === 0) dir = -dir;
          if (times.length < frames) requestAnimationFrame(step);
          else {
            const s = [...times].sort((a, b) => a - b);
            renderer.render = orig;
            const d = draw.length ? [...draw].sort((a, b) => a - b) : [0];
            resolve({ drawn: draw.length, fps: 1000 / s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)], draw: d.reduce((a, b) => a + b, 0) / d.length, drawMed: d[Math.floor(d.length / 2)], drawMax: d.at(-1) });
          }
        };
        requestAnimationFrame(step);
      }), FRAMES));
    }
    // The run that drew the most frames (the camera moved the whole time), then the smoother one.
    const best = runs.sort((a, b) => b.drawn - a.drawn || a.p95 - b.p95)[0];
    rows.push({ size: tag, quality: q, fps: Math.round(best.fps), p95: +best.p95.toFixed(1), drawn: best.drawn, draw: +best.draw.toFixed(2), drawMed: +best.drawMed.toFixed(2), drawMax: +best.drawMax.toFixed(1) });
    console.log(`${tag.padEnd(8)} ${q.padEnd(7)} median ${Math.round(best.fps)} fps · p95 frame ${best.p95.toFixed(1)} ms · ${best.drawn} frames drawn, median ${best.drawMed.toFixed(2)} ms, mean ${best.draw.toFixed(2)}, max ${best.drawMax.toFixed(1)}`);
  }
  await ctx.close();
}
await browser.close();
if (LABEL) fs.writeFileSync(`perf-${LABEL}.json`, JSON.stringify(rows, null, 2));

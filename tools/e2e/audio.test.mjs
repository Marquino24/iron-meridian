// Browser test of step 15A: sound effects and era music (js/audio.js).
//   • no AudioContext before the first tap or key (iOS / autoplay rules)
//   • every effect plays in each era family (ancient, industrial, modern)
//   • each era's music loop: right length, not silent, no clipping, a seamless loop point
//   • in a game: music starts, the player's orders and events play their sounds
//   • Settings: master / music / effects sliders and mute, remembered per user; M mutes
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/e2e/audio.test.mjs [screenshot-dir] [--mobile]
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
await page.waitForFunction(() => !!window.ironMeridian?.audio);
check(await IM(() => window.ironMeridian.audio.ctx === null), 'no AudioContext before the first tap or key press');
await page.waitForSelector('[data-action="demo"], #main-menu:not([hidden])');
if (await page.locator('[data-action="demo"]').count()) await tap('[data-action="demo"]');
await page.waitForSelector('#main-menu:not([hidden])');
await page.waitForFunction(() => window.ironMeridian.audio.unlocked, null, { timeout: 10000 });
check(true, 'the first tap starts audio (AudioContext running)');

// --- Every effect, every era family ---
const played = await IM(async () => {
  const { audio } = window.ironMeridian;
  const { SOUNDS } = await import('./js/audio.js');
  const out = {};
  for (const era of ['rome', 'ww2', 'modern']) {
    audio.era = era;
    out[era] = SOUNDS.filter((s) => { audio.last.clear(); return audio.play(s); }).length;
    await new Promise((r) => setTimeout(r, 300));
  }
  return { out, total: (await import('./js/audio.js')).SOUNDS.length };
});
check(Object.values(played.out).every((n) => n === played.total), `all ${played.total} effects play in ancient, industrial and modern timbres (${JSON.stringify(played.out)})`);
const throttled = await IM(() => { const a = window.ironMeridian.audio; a.last.clear(); return [a.play('battleStart'), a.play('battleStart')]; });
check(throttled[0] && !throttled[1], 'a second battle sound right after the first is skipped (no pile-up)');

// --- Music loops ---
const music = await IM(async () => {
  const { renderMusic } = await import('./js/audio.js');
  const rows = [];
  for (const era of ['rome', 'medieval', 'ww1', 'ww2', 'coldwar', 'modern', 'fictional']) {
    const t0 = performance.now();
    const b = await renderMusic(era);
    const ms = performance.now() - t0;
    const d = b.getChannelData(0), n = d.length, sr = b.sampleRate;
    let peak = 0, sq = 0;
    for (let i = 0; i < n; i++) { peak = Math.max(peak, Math.abs(d[i])); sq += d[i] * d[i]; }
    const rms = (a, z) => { let s = 0; for (let i = a; i < z; i++) s += d[i] * d[i]; return Math.sqrt(s / (z - a)); };
    // Seam: the jump from the last sample to the first, against the typical sample-to-sample step.
    let step = 0;
    for (let i = 1; i < n; i++) step += Math.abs(d[i] - d[i - 1]);
    step /= n - 1;
    rows.push({ era, seconds: n / sr, ms: Math.round(ms), peak: +peak.toFixed(3), rms: +Math.sqrt(sq / n).toFixed(4), seam: +(Math.abs(d[0] - d[n - 1]) / step).toFixed(2), head: rms(0, 2 * sr), end: rms(n - 2 * sr, n) });
  }
  return rows;
});
for (const m of music) {
  console.log(`     ${m.era.padEnd(9)} ${m.seconds}s loop, rendered in ${m.ms} ms, rms ${m.rms}, peak ${m.peak}, seam ${m.seam}× a normal step, start/end loudness ${(m.head / m.end).toFixed(2)}`);
}
check(music.every((m) => m.seconds === 48 && m.rms > 0.02 && m.peak <= 0.71), 'every era has a 48 s loop, audible and below clipping');
check(music.every((m) => m.seam < 8), `the loop point has no click (largest seam ${Math.max(...music.map((m) => m.seam))}× a normal sample step)`);
check(music.every((m) => m.head / m.end > 0.4 && m.head / m.end < 2.5), 'no loudness dip or jump at the loop point');
check(music.every((m) => m.ms < 5000), `rendering a loop takes under 5 s (slowest ${Math.max(...music.map((m) => m.ms))} ms), off the main thread`);

// --- Settings: sliders, mute, per user ---
await tap('[data-menu="settings"]');
await page.waitForSelector('#settings-screen:not([hidden]) #set-music');
check(await page.locator('#sound-setting input[type="range"]').count() === 3 && await page.locator('#set-muted').count() === 1, 'Settings: Master, Music and Effects sliders and Mute');
await page.locator('#set-music').fill('30');
await page.locator('#set-sfx').fill('65');
check(await page.textContent('#music-out') === '30%' && await page.textContent('#sfx-out') === '65%', 'sliders show their values');
const stored = await IM(() => { const s = window.ironMeridian.settings; return { user: s.user, rec: JSON.parse(localStorage.getItem(`im:prefs:${s.user}`) || 'null') }; });
check(!!stored.user && stored.rec?.musicVolume === 30 && stored.rec?.sfxVolume === 65, `saved for this account (im:prefs:${stored.user?.slice(0, 8)}…)`);
await page.locator('#sound-setting').scrollIntoViewIfNeeded();
await shot(page, 'settings-audio');
await tap('#set-muted');
check(await page.locator('#set-volume').isDisabled() && await page.textContent('#volume-out') === 'muted', 'Mute: sliders off, "muted"');
check(await IM(() => window.ironMeridian.audio.master.gain.value) < 0.01 || await page.waitForTimeout(400).then(() => IM(() => window.ironMeridian.audio.master.gain.value < 0.01)), 'muted: master gain at 0');
check(await IM(() => { const a = window.ironMeridian.audio; a.last.clear(); return a.play('click'); }) === false, 'muted: effects don\'t play');
await tap('#set-muted');
// Another account on this device starts from the device's values, not this user's.
const other = await IM(() => { const s = window.ironMeridian.settings, me = s.user; s.setUser('someone-else'); const v = s.values.musicVolume; s.setUser(me); return { other: v, back: s.values.musicVolume }; });
check(other.other === 40 && other.back === 30, `another user on this device gets their own volumes (${other.other}%), and back to ${other.back}%`);
await page.reload();
await page.waitForSelector('#main-menu:not([hidden])', { timeout: 30000 });
check(await IM(() => window.ironMeridian.settings.values.musicVolume) === 30, 'remembered after reload');

// --- In a game ---
await tap('[data-menu="single"]');
await page.waitForSelector('#tutorial-offer:not([hidden]), #era-screen:not([hidden])');
if (await page.locator('#tutorial-offer:not([hidden])').count()) await tap('[data-offer="skip"]');
await tap('[data-era="ww2"]');
await page.waitForSelector('#start-screen:not([hidden]) .nation-row');
await page.fill('#nation-search', 'German');
await tap('.nation-row');
await tap('#btn-deploy');
await page.waitForFunction(() => document.body.classList.contains('in-game'));
await page.waitForFunction(() => window.ironMeridian.audio.musicPlaying, null, { timeout: 15000 });
check(await IM(() => window.ironMeridian.audio.musicEra) === 'ww2', `WWII music plays in the game (rendered in ${await IM(() => window.ironMeridian.audio.renderMs.ww2)} ms)`);
const counts = await IM(async () => {
  const { state, sim, commands, audio } = window.ironMeridian;
  audio.last.clear();
  const before = { ...audio.counts };
  const a = [...sim.armies.list.values()].find((x) => x.nation === state.playerNationId && !x.garrison && x.kind === 'land' && !x.seg);
  const to = state.provinces.find((p) => p.owner === state.playerNationId && p.neighbors.includes(a.node));
  commands.issue('army.move', { army: a.id, to: to.id });
  commands.issue('unit.recruit', { province: state.playerNation.capitalId, type: 'infantry' });
  const pl = state.nations.find((n) => /Poland/.test(n.name));
  commands.issue('war.declare', { target: pl.id });
  await new Promise((r) => setTimeout(r, 200));
  const d = (k) => (audio.counts[k] ?? 0) - (before[k] ?? 0);
  return { move: d('move'), recruit: d('recruit'), war: d('war') };
});
check(counts.move === 1 && counts.recruit === 1 && counts.war === 1, `orders and events sound: move ${counts.move}, recruit ${counts.recruit}, war declared ${counts.war}`);
await page.keyboard.press('m');
check(await IM(() => window.ironMeridian.settings.values.muted) === true, 'M mutes in a game');
await page.waitForFunction(() => !window.ironMeridian.audio.musicPlaying, null, { timeout: 5000 });
check(true, 'muting stops the music');
await page.keyboard.press('m');
await page.waitForFunction(() => window.ironMeridian.audio.musicPlaying, null, { timeout: 10000 });
check(true, 'M again: sound and music back');
await IM(() => window.ironMeridian.settings.set('musicVolume', 0));
await page.waitForFunction(() => !window.ironMeridian.audio.musicPlaying, null, { timeout: 5000 });
check(true, 'music at 0%: the loop stops (effects keep playing)');
await IM(() => window.ironMeridian.settings.set('musicVolume', 40));

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'all audio checks passed');
process.exit(failures ? 1 : 0);

// Multiplayer alliance groups and friends (step 16), three accounts in tabs
// with the fake Supabase client (the real js/game-server.js runs as the server):
//   • lobby: create an alliance with a member limit, join a random open one,
//     "no room" when they're full, an invitation-only alliance
//   • friends: add by name, accept, the friend's games listed
//   • in game: members allied after the tick, the alliance can't be ended or
//     broken by war, the FRIEND tag, and a friend can still be attacked
// Bea plays on a phone-sized screen. Screenshots go to the directory given.
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/e2e/alliances16.test.mjs [screenshot-dir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { chromePath } from '../chrome-path.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000/';
const SHOTS = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const mock = fs.readFileSync(new URL('./mock-supabase.js', import.meta.url), 'utf8');
const browser = await chromium.launch({ executablePath: chromePath() });
const errors = [];
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const shot = async (page, name) => {
  if (!SHOTS) return;
  // AI proposals pop up at random: wave them off so the picture shows the screen under test.
  for (let i = 0; i < 4 && await page.locator('#diplo-modal:not([hidden])').count(); i++) {
    await page.click('#diplo-modal [data-diplo="decline"], #diplo-modal [data-diplo="ok"], #diplo-modal [data-diplo="reject"], #diplo-modal button').catch(() => {});
    await page.waitForTimeout(150);
  }
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
await ctx.addInitScript(`window.__mockSessionPerTab = true; window.__mockOwners = ['ada@example.com', 'bea@example.com', 'cyd@example.com']; window.__mockNotOwnerInGame = true; window.__mockTickCooldownMs = 1200;\n${mock}`);
async function player(email, name, viewport) {
  const page = await ctx.newPage();
  if (viewport) await page.setViewportSize(viewport);
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  await page.goto(BASE + '?era=ww2');
  await page.waitForSelector('.provider-btn');
  await page.evaluate(([e, n]) => { window.__mockNextEmail = e; window.__mockNextName = n; }, [email, name]);
  await page.click('[data-provider="google"]');
  await page.waitForSelector('#main-menu:not([hidden])', { timeout: 60000 });
  return page;
}
const A = await player('ada@example.com', 'Ada');
const B = await player('bea@example.com', 'Bea', { width: 390, height: 844 });
const C = await player('cyd@example.com', 'Cyd');
const server = await ctx.newPage();
await server.goto(BASE + '?era=ww2');
const db = () => server.evaluate(() => JSON.parse(localStorage.getItem('mock-supabase')));
const msg = (p) => p.locator('.lobby-msg').first().textContent({ timeout: 10000 }).catch(() => '');

// --- Lobby: a 3-player game; the alliances --------------------------------------------
await A.click('[data-menu="multi"]');
await A.click('[data-lobby="create"]');
await A.fill('.lobby-form [name="name"]', 'Three crowns');
await A.selectOption('.lobby-form [name="era"]', 'ww2');
await A.fill('.lobby-form [name="players"]', '3');
await A.click('.lobby-form [type="submit"]');
await A.waitForSelector('.lobby-nation');
async function join(p, name) {
  await p.fill('#lobby-filter', name);
  await p.click(`.lobby-nation:has-text("${name}") >> nth=0`);
  await p.click('[data-lobby="join"]');
  await p.waitForSelector('.lobby-seat');
}
await join(A, 'German Reich');
check(await A.locator('.lobby-alliances').count() === 1, 'the game page has an Alliances section once you have a seat');
check(/No alliances/.test(await A.textContent('.lobby-alliances')), 'no alliances yet');
await A.fill('.lobby-ally-form [name="name"]', 'Entente');
await A.fill('.lobby-ally-form [name="max"]', '2');
await A.click('.lobby-ally-form [type="submit"]');
await A.waitForSelector('.lobby-ally.mine');
check(/Entente/.test(await A.textContent('.lobby-ally.mine')) && /1\/2 · open/.test(await A.textContent('.lobby-ally.mine')), `Ada creates "Entente" for 2: ${(await A.textContent('.lobby-ally.mine .la-head')).replace(/\s+/g, ' ').trim()}`);
check(await A.locator('.lobby-ally-form').count() === 0 && await A.locator('[data-lobby="ally-leave"]').count() === 1, 'in an alliance: no create form, a Leave button');

await B.click('[data-menu="multi"]');
await B.click('.lobby-open:has-text("Three crowns")');
await join(B, 'France');
await B.click('[data-lobby="ally-random"]');
await B.waitForSelector('.lobby-ally.mine');
check(/Entente/.test(await B.textContent('.lobby-ally.mine')) && /2\/2/.test(await B.textContent('.lobby-ally.mine')), 'Bea presses "Join a random open alliance": Entente, now 2/2');
check(/next server tick/.test(await msg(B)), `Bea sees: "${(await msg(B)).trim()}"`);
await shot(B, 'phone-alliances-lobby');

await C.click('[data-menu="multi"]');
await C.click('.lobby-open:has-text("Three crowns")');
await join(C, 'Kingdom of Italy');
check(await C.locator('[data-ally-join]').count() === 0, 'Cyd sees no Join on the full Entente');
await C.click('[data-lobby="ally-random"]');
await C.waitForFunction(() => /No open alliance has room/.test(document.querySelector('.lobby-msg')?.textContent ?? ''), null, { timeout: 10000 });
check(true, `Cyd's random join: "${(await msg(C)).trim()}"`);
await C.fill('.lobby-ally-form [name="name"]', 'Axis');
await C.uncheck('.lobby-ally-form [name="open"]');
await C.click('.lobby-ally-form [type="submit"]');
await C.waitForSelector('.lobby-ally.mine');
check(/invitation only/.test(await C.textContent('.lobby-ally.mine')), 'Cyd creates the invitation-only "Axis"');
await shot(C, 'desktop-alliances-lobby');

// --- Friends ---------------------------------------------------------------------------
await A.click('[data-lobby="list"]');
await A.click('[data-lobby="friends"]');
await A.waitForSelector('.lobby-friend-form');
await A.fill('.lobby-friend-form [name="name"]', 'cyd');
await A.click('.lobby-friend-form [type="submit"]');
await A.waitForFunction(() => /request sent/.test(document.querySelector('.lobby-msg')?.textContent ?? ''), null, { timeout: 10000 });
check(/Sent/.test(await A.textContent('.lobby-friends')), 'Ada sends Cyd a friend request: listed under Sent');
await C.click('[data-lobby="list"]');
await C.click('[data-lobby="friends"]');
await C.waitForSelector('[data-friend-yes]');
check(/Ada/.test(await C.textContent('.lobby-friend-list')), 'Cyd sees the request from Ada');
await C.click('[data-friend-yes]');
await C.waitForSelector('[data-friend-drop]');
await A.click('[data-lobby="list"]');
await A.click('[data-lobby="friends"]');
await A.waitForSelector('[data-friend-game]');
check(/Three crowns/.test(await A.textContent('.lobby-friend-list')), 'Ada\'s friends: Cyd, in "Three crowns" (a button to open that game)');
await shot(A, 'desktop-friends');
await B.click('[data-lobby="list"]');
await B.click('[data-lobby="friends"]');
await B.fill('.lobby-friend-form [name="name"]', 'Nobody');
await B.click('.lobby-friend-form [type="submit"]');
await B.waitForFunction(() => /No player/.test(document.querySelector('.lobby-msg')?.textContent ?? ''), null, { timeout: 10000 });
check(true, `an unknown name: "${(await msg(B)).trim()}"`);
await shot(B, 'phone-friends');

// --- In game ---------------------------------------------------------------------------
const gameId = (await db()).games.at(-1).id;
check((await db()).games.at(-1).status === 'running', 'the 3-seat game started by itself when full');
async function enter(p) {
  await p.click('[data-lobby="list"]');
  await p.click('.lobby-open:has-text("Three crowns")');
  await p.click('[data-lobby="enter"]');
  await p.waitForFunction(() => document.body.classList.contains('mp') && window.ironMeridian.mpClient?.tick >= 1, null, { timeout: 60000 });
  await p.evaluate(() => { window.ironMeridian.mpClient.net.tickCooldownMs = 1400; });
}
await enter(A);
await enter(B);
const me = (p) => p.evaluate(() => window.ironMeridian.state.playerNationId);
const DE = await me(A), FR = await me(B);
const IT = (await db()).players.find((p) => p.game_id === gameId && p.user_id.includes('cyd')).nation_id;
async function tick() {
  await server.evaluate((g) => { const d = JSON.parse(localStorage.getItem('mock-supabase')); d.games.find((x) => x.id === g).ticked_at = new Date(Date.now() - 60000).toISOString(); localStorage.setItem('mock-supabase', JSON.stringify(d)); }, gameId);
  await server.evaluate((g) => window.__mockScheduleTick(g), gameId);
}
await tick();
await A.waitForFunction((fr) => window.ironMeridian.sim.diplomacy.has(window.ironMeridian.state.playerNationId, fr, 'alliance'), FR, { timeout: 30000 });
check(true, 'after the tick, Ada (Germany) and Bea (France) are allied');
check(await A.evaluate((it) => !window.ironMeridian.sim.diplomacy.has(window.ironMeridian.state.playerNationId, it, 'alliance'), IT), 'Ada and Cyd (friends, different alliances) are not allied');
await A.waitForFunction(() => window.ironMeridian.state.mpFriends?.size === 1, null, { timeout: 30000 }).catch(() => {});
await A.evaluate(() => window.ironMeridian.mpClient.refreshRoster());
const openDip = (p, n) => p.evaluate((x) => { const W = window.ironMeridian.windows; W.show('diplomacy'); const w = W.windows.get('diplomacy'); w.sel = x; w.confirmWar = false; W.refresh(w); }, n);
await openDip(A, FR);
await A.waitForSelector(`.dip-table tr[data-nation="${FR}"] .dip-group`);
check(/Entente/.test(await A.textContent(`.dip-table tr[data-nation="${FR}"]`)), 'diplomacy: France carries the "Entente" tag');
check(await A.locator('[data-war="ask"]').count() === 0 && /leave it in the lobby/.test(await A.textContent('.dip-detail, .win-body')), 'no war button on an alliance mate, with the reason');
check(await A.locator('[data-cancel="alliance"]').count() === 0, 'the group\'s alliance can\'t be cancelled in game');
check(await A.locator(`.dip-table tr[data-nation="${IT}"] .dip-friend`).count() === 1, 'Italy (Cyd) carries the FRIEND tag');
await openDip(A, IT);
check(await A.locator('[data-war="ask"]').count() === 1, 'a friend can still be attacked: the war button is there for Italy');
await shot(A, 'desktop-alliances-diplomacy');

// Bea (Ada's ally) declares war on Ada's friend Cyd: allowed.
await B.evaluate((it) => window.ironMeridian.commands.issue('war.declare', { target: it }), IT);
await B.waitForFunction(() => window.ironMeridian.mpClient.orders.some((o) => o.kind === 'war.declare' && o.status !== 'pending'), null, { timeout: 30000 }).catch(() => {});
for (let i = 0; i < 3 && !(await B.evaluate((it) => window.ironMeridian.sim.combat.atWar(window.ironMeridian.state.playerNationId, it), IT)); i++) { await tick(); await B.waitForTimeout(1500); }
check(await B.evaluate((it) => window.ironMeridian.sim.combat.atWar(window.ironMeridian.state.playerNationId, it), IT), 'Bea declares war on Italy, her ally\'s friend: they are at war');
// War on an alliance mate is refused by the server.
await B.evaluate((de) => window.ironMeridian.commands.issue('war.declare', { target: de }), DE);
const rejected = () => B.evaluate(() => window.ironMeridian.mpClient.orders.some((o) => o.kind === 'war.declare' && o.status === 'rejected'));
for (let i = 0; i < 6 && !(await rejected()); i++) { await tick(); await B.waitForTimeout(1500); await B.evaluate(() => window.ironMeridian.mpClient.refreshOrders?.()).catch(() => {}); }
const rej = await B.evaluate(() => window.ironMeridian.mpClient.orders.find((o) => o.kind === 'war.declare' && o.status === 'rejected')?.result ?? '');
check(/alliance group/.test(rej), `war on an alliance mate refused: "${rej}"`);
await openDip(B, DE);
await shot(B, 'phone-alliances-diplomacy');

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
await browser.close();
if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall alliance and friends browser checks passed');

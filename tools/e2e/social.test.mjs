// Multiplayer between people (step 14), two accounts in two tabs with the fake
// Supabase client (the real js/game-server.js runs as the "server"):
//   • chat: everyone, private, allies; unread badges; rate limit, length cap;
//     the creator's profanity filter and mute
//   • an alliance between the two players: proposal → notification → accept
//   • a war, then a human-to-human peace with land, from the peace window
//   • "while you were away": the summary first, popups after it, read once
// Bea plays on a phone-sized screen, Ada on a desktop. Screenshots go to the
// directory given as the first argument.
//   python3 -m http.server 3000   (in the project root), then:
//   node tools/e2e/social.test.mjs [screenshot-dir]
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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
await ctx.addInitScript(`window.__mockSessionPerTab = true; window.__mockOwners = ['ada@example.com', 'bea@example.com']; window.__mockNotOwnerInGame = true; window.__mockTickCooldownMs = 1200;\n${mock}`);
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
const server = await ctx.newPage();
await server.goto(BASE + '?era=ww2');

// --- Lobby: a 2-player game that starts by itself when Bea joins ------------------------
await A.click('[data-menu="multi"]');
await A.click('[data-lobby="create"]');
await A.fill('.lobby-form [name="name"]', 'Two capitals');
await A.selectOption('.lobby-form [name="era"]', 'ww2');
await A.fill('.lobby-form [name="players"]', '2');
check(await A.locator('.lobby-form [name="filter"]').isChecked() === false, 'create form: the profanity filter is off by default');
await A.selectOption('.lobby-form [name="proposals"]', '12');
await A.click('.lobby-form [type="submit"]');
await A.waitForSelector('.lobby-nation');
await A.fill('#lobby-filter', 'German Reich');
await A.click('.lobby-nation:has-text("German Reich")');
await A.click('[data-lobby="join"]');
await B.click('[data-menu="multi"]');
await B.click('.lobby-open:has-text("Two capitals")');
await B.fill('#lobby-filter', 'France');
await B.click('.lobby-nation:has-text("France") >> nth=0');
await B.click('[data-lobby="join"]');
const gameId = await server.evaluate(() => JSON.parse(localStorage.getItem('mock-supabase')).games.at(-1).id);
check(await server.evaluate(() => JSON.parse(localStorage.getItem('mock-supabase')).games.at(-1).proposal_hours) === 12, 'game created with proposals expiring after 12 h');

async function enter(p) {
  await p.click('[data-lobby="list"]').catch(() => {});
  await p.click('.lobby-open:has-text("Two capitals")');
  await p.click('[data-lobby="enter"]');
  await p.waitForFunction(() => document.body.classList.contains('mp') && window.ironMeridian.mpClient?.tick >= 1, null, { timeout: 60000 });
  await p.evaluate(() => { window.ironMeridian.mpClient.net.tickCooldownMs = 1400; });
}
await enter(A);
await enter(B);
const me = (p) => p.evaluate(() => window.ironMeridian.state.playerNationId);
const DE = await me(A), FR = await me(B);
check(DE !== FR, `Ada plays ${await A.evaluate(() => window.ironMeridian.state.playerNation.name)}, Bea plays ${await B.evaluate(() => window.ironMeridian.state.playerNation.name)}`);
const roster = await A.evaluate(() => [...window.ironMeridian.state.mpPlayers.values()].map((p) => `${p.name}${p.me ? ' (me)' : ''}${p.creator ? ' (creator)' : ''}`));
check(roster.length === 2 && roster.includes('Ada (me) (creator)') && roster.includes('Bea'), `roster: ${roster.join(', ')}`);

/** The schedule's tick, now (the clients' own on-demand ticks also run). */
async function tick(n = 1) {
  for (let i = 0; i < n; i++) {
    await server.evaluate((g) => { const d = JSON.parse(localStorage.getItem('mock-supabase')); d.games.find((x) => x.id === g).ticked_at = new Date(Date.now() - 60000).toISOString(); localStorage.setItem('mock-supabase', JSON.stringify(d)); }, gameId);
    await server.evaluate((g) => window.__mockScheduleTick(g), gameId);
  }
}
const issue = (p, kind, payload) => p.evaluate(([k, pl]) => window.ironMeridian.commands.issue(k, pl), [kind, payload]);
const waitApplied = (p, kind) => p.waitForFunction((k) => window.ironMeridian.mpClient.orders.some((o) => o.kind === k && (o.status === 'applied' || o.status === 'rejected')), kind, { timeout: 30000 });
const synced = (p, t) => p.waitForFunction((x) => window.ironMeridian.mpClient.tick >= x, t, { timeout: 30000 });
const serverTick = () => server.evaluate((g) => JSON.parse(localStorage.getItem('mock-supabase')).games.find((x) => x.id === g).tick, gameId);
/** Wait for a popup matching `re`, declining the computer nations' popups in the way. → its text */
async function popup(p, re, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const txt = await p.evaluate(() => { const el = document.getElementById('diplo-modal'); return el.hidden ? null : el.textContent; });
    if (txt && re.test(txt)) return txt;
    if (txt) await p.evaluate(() => document.querySelector('#diplo-modal [data-diplo="decline"], #diplo-modal [data-diplo="ok"]')?.click());
    await p.waitForTimeout(250);
  }
  throw new Error(`no popup matching ${re}`);
}
/** Clear the computer nations' popups. */
const clearPopups = (p) => p.evaluate(() => { let n = 0; while (!document.getElementById('diplo-modal').hidden && n++ < 20) document.querySelector('#diplo-modal [data-diplo="decline"], #diplo-modal [data-diplo="ok"]')?.click(); });
/** The Diplomacy window on a nation's page. */
async function openDip(p, nation) {
  await p.evaluate((n) => { const W = window.ironMeridian.windows; W.show('diplomacy'); const w = W.windows.get('diplomacy'); w.sel = n; w.confirmWar = false; W.refresh(w); }, nation);
  await p.waitForSelector('.dip-detail');
}
/** Press a game-bar button; a popup arriving at that moment is declined first. */
async function bar(p, what) {
  for (let i = 0; i < 5; i++) {
    await clearPopups(p);
    try { await p.click(`#mp-bar [data-mp="${what}"]`, { timeout: 3000 }); return; } catch { /* a popup got in the way: again */ }
  }
  throw new Error(`could not press ${what}`);
}
const closeAway = async (p) => { if (await p.locator('#away-modal:not([hidden])').count()) await p.click('#away-modal [data-away="close"]'); };
await closeAway(A); await closeAway(B);

// --- Chat ----------------------------------------------------------------------------------
await bar(A, 'chat');
await A.waitForSelector('#chat-panel:not([hidden]) textarea');
check(await A.locator('.chat-tab').count() === 3, `Ada's channels: ${(await A.locator('.chat-tab').allTextContents()).map((t) => t.trim()).join(' | ')} (Everyone, Bea, settings)`);
await A.fill('#chat-panel textarea', 'Hello from Berlin! Shall we talk?');
await A.press('#chat-panel textarea', 'Enter');
await A.waitForSelector('.chat-msg.mine:has-text("Hello from Berlin")');
await B.waitForFunction(() => /Chat\s*1/.test(document.querySelector('#mp-bar [data-mp="chat"]')?.textContent ?? ''), null, { timeout: 15000 });
check(true, 'Bea sees an unread badge (1) on her Chat button');
await bar(B, 'chat');
await B.waitForSelector('.chat-msg:has-text("Hello from Berlin")');
check(/Ada/.test(await B.textContent('.chat-msg:has-text("Hello from Berlin") .chat-meta')), 'Bea reads Ada\'s message, signed Ada');
check(!/\d/.test(await B.textContent('#mp-bar [data-mp="chat"]')), 'the badge clears once read');
// A private reply.
await B.click('.chat-tab:has-text("Ada")');
await B.fill('#chat-panel textarea', 'Only between us: I want peace on the Rhine.');
await B.click('#chat-panel [type="submit"]');
await B.waitForSelector('.chat-msg.mine:has-text("Only between us")', { timeout: 8000 }).catch(async (e) => { console.log('DEBUG', await B.evaluate(() => ({ html: document.querySelector('#chat-panel').innerText.slice(0, 600), chan: window.ironMeridian.mpClient.chat.channel, draft: window.ironMeridian.mpClient.chat.draft, err: window.ironMeridian.mpClient.chat.error }))); throw e; });
await A.waitForFunction(() => /Bea\s*1/.test(document.querySelector('.chat-tab[data-chan^="dm:"]')?.textContent ?? ''), null, { timeout: 15000 });
check(true, 'Ada gets it under the Bea tab (unread 1), not in Everyone');
check(await A.locator('.chat-list .chat-msg:has-text("Only between us")').count() === 0, 'Ada\'s Everyone channel doesn\'t show the private message');
await A.click('.chat-tab[data-chan^="dm:"]');
await A.waitForSelector('.chat-msg:has-text("Only between us")');
// Limits: length and rate.
await B.fill('#chat-panel textarea', 'x'.repeat(501));
check(/501\/500/.test(await B.textContent('.chat-count')), 'the counter shows 501/500');
await B.click('#chat-panel [type="submit"]');
check(/at most 500 characters/.test(await B.textContent('.chat-error')), `too long: "${(await B.textContent('.chat-error')).trim()}"`);
await B.click('.chat-tab[data-chan="global"]');
await B.waitForTimeout(10500); // a clean 10-second window (her private message counts too)
for (let i = 1; i <= 5; i++) {
  await B.fill('#chat-panel textarea', `spam ${i}`);
  await B.click('#chat-panel [type="submit"]');
  await B.waitForSelector(`.chat-msg.mine:has-text("spam ${i}")`);
}
await B.fill('#chat-panel textarea', 'spam 6');
await B.click('#chat-panel [type="submit"]');
await B.waitForSelector('.chat-error');
check(/at most 5 messages in 10 seconds/.test(await B.textContent('.chat-error')), `rate limit: "${(await B.textContent('.chat-error')).trim()}"`);
await shot(B, 'chat-phone');
// The creator: filter and mute.
await A.click('.chat-tab[data-chan="settings"]');
await A.check('[data-chat="filter"]');
await A.waitForFunction(() => window.ironMeridian.mpClient.game.chat_filter === true);
await A.click('[data-mute]');
await A.waitForSelector('[data-mute][data-on="0"]');
check(/muted/.test(await A.textContent('.chat-players')), 'Ada (the creator) mutes Bea');
await B.waitForTimeout(10500); // past the rate limit window
await B.evaluate(() => window.ironMeridian.mpClient.refreshRoster());
await B.click('.chat-tab[data-chan="global"]');
check(await B.locator('#chat-panel textarea[disabled]').count() === 1 && /muted you/.test(await B.textContent('#chat-panel')), 'Bea sees she is muted (the input is off)');
const mutedTry = await B.evaluate(async (g) => window.ironMeridian.mpClient.net.sendChat(g, 'global', 'let me speak').then(() => 'sent', (e) => e.message), gameId);
check(/muted/.test(mutedTry), `and the server refuses her message: "${mutedTry}"`);
await A.click('[data-mute][data-on="0"]');
await A.waitForSelector('[data-mute][data-on="1"]');
await B.evaluate(() => window.ironMeridian.mpClient.refreshRoster());
await B.click('.chat-tab[data-chan="global"]');
await B.fill('#chat-panel textarea', 'Unmuted. What the fuck, Ada?');
await B.click('#chat-panel [type="submit"]');
await A.click('.chat-tab[data-chan="global"]');
await A.waitForSelector('.chat-msg:has-text("Unmuted")');
check(/What the \*\*\*\*, Ada\?/.test(await A.textContent('.chat-msg:has-text("Unmuted")')), `filter on: "${(await A.textContent('.chat-msg:has-text("Unmuted") p')).trim()}"`);
await shot(A, 'chat-desktop');
await A.click('#chat-panel [data-chat="close"]');
await B.click('#chat-panel [data-chat="close"]');

// --- An alliance between the two players -------------------------------------------------------
await A.keyboard.press('d');
await A.waitForSelector('.dip-table tr[data-nation]');
await A.click(`.dip-table tr[data-nation="${FR}"]`);
await A.waitForSelector('.dip-detail');
check(await A.evaluate(() => window.ironMeridian.windows.isOpen('diplomacy')), 'the D key opens the Diplomacy window');
const detail = await A.textContent('.dip-detail');
check(/Player: Bea/.test(detail) && /they decide/.test(detail) && /Message Bea/.test(detail), 'Ada\'s Diplomacy window: France is played by Bea; proposals say "they decide"');
check(/Bea/.test(await A.textContent(`.dip-table tr[data-nation="${FR}"]`)), 'the nation list marks France with Bea\'s name');
await A.click('.dip-detail [data-propose="alliance"]');
await waitApplied(A, 'treaty.propose');
await tick();
await A.waitForSelector('.dip-pending .dip-pend.out', { timeout: 20000 });
check(/To .*France.*an alliance.*waiting · 1[12] h left/s.test(await A.textContent('.dip-pending .dip-pend.out')), `Ada's pending list: "${(await A.textContent('.dip-pending .dip-pend.out')).replace(/\s+/g, ' ').trim()}"`);
await clearPopups(A);
await shot(A, 'diplomacy-human-desktop');
const pop = await popup(B, /FROM A PLAYER/);
check(/PROPOSAL FROM A PLAYER/.test(pop) && /proposes an alliance/.test(pop) && /From Ada/.test(pop) && /Expires in 1[12] h/.test(pop), 'Bea\'s notification: "PROPOSAL FROM A PLAYER … From Ada … Expires in 12 h"');
check(!/opinion of you/.test(pop), 'no computer "opinion of you" on a person\'s proposal');
await shot(B, 'proposal-phone');
await B.click('#diplo-modal [data-diplo="accept"]');
await waitApplied(B, 'proposal.answer');
await tick();
await A.waitForFunction((fr) => window.ironMeridian.sim.diplomacy.has(window.ironMeridian.state.playerNationId, fr, 'alliance'), FR, { timeout: 30000 });
await B.waitForFunction((de) => window.ironMeridian.sim.diplomacy.has(window.ironMeridian.state.playerNationId, de, 'alliance'), DE, { timeout: 30000 });
check(true, 'Bea accepts: allied on both screens after the next tick');
check(await A.waitForFunction(() => !document.querySelector('.dip-pending .dip-pend.out'), null, { timeout: 15000 }).then(() => true, () => false), 'nothing of Ada\'s pending any more');
await A.keyboard.press('Escape');
// The allies channel appears; Bea writes there.
await clearPopups(A); await clearPopups(B);
await bar(B, 'chat');
await B.waitForSelector('.chat-tab[data-chan="allies"]');
await B.click('.chat-tab[data-chan="allies"]');
await B.fill('#chat-panel textarea', 'Allies now. Hold the Maginot line.');
await B.click('#chat-panel [type="submit"]');
await B.waitForSelector('.chat-msg.mine:has-text("Allies now")');
await bar(A, 'chat');
await A.click('.chat-tab[data-chan="allies"]');
await A.waitForSelector('.chat-msg:has-text("Allies now")');
check(true, 'the Allies channel: Bea writes, Ada reads');
await A.click('#chat-panel [data-chat="close"]');
await B.click('#chat-panel [data-chat="close"]');

// --- War, then peace with land between the two players --------------------------------------------
await issue(B, 'treaty.cancel', { nation: DE, type: 'alliance' });
await waitApplied(B, 'treaty.cancel');
await issue(A, 'war.declare', { target: FR });
await waitApplied(A, 'war.declare');
await tick();
check(/declared war on you/.test(await popup(B, /German Reich has declared war on you/)), 'Bea gets the war alert');
await B.click('#diplo-modal [data-diplo]');
// Weeks of fighting, in short: Germany takes three French border provinces (on the server).
const taken = await server.evaluate(async ([g, de, fr]) => {
  const [{ makeSim, buildMap, toB64, fromB64 }, { unpack, restore, snapshot, pack }, { loadEraData }] = await Promise.all([import('./js/game-server.js'), import('./js/save.js'), import('./js/eras.js')]);
  const d = JSON.parse(localStorage.getItem('mock-supabase'));
  const game = d.games.find((x) => x.id === g);
  const sim = makeSim(await buildMap(game, { mapData: loadEraData }));
  restore(sim, await unpack(fromB64(d.states[g].state)));
  const P = sim.state.provinces, out = [];
  while (out.length < 3) {
    const p = P.find((x) => x.owner === fr && x.homeOf === fr && !x.isCapital && x.neighbors.some((q) => P[q].owner === de));
    sim.sim.combat.capture(p, de);
    out.push(p.id);
  }
  d.states[g].state = toB64(await pack(snapshot(sim)));
  localStorage.setItem('mock-supabase', JSON.stringify(d));
  return out;
}, [gameId, DE, FR]);
await tick();
await A.waitForFunction((ids) => ids.filter((id) => window.ironMeridian.state.provinces[id].owner === window.ironMeridian.state.playerNationId).length >= 2, taken, { timeout: 30000 });
const held = await A.evaluate((ids) => ids.filter((id) => window.ironMeridian.state.provinces[id].owner === window.ironMeridian.state.playerNationId), taken);
check(held.length >= 2, `Germany holds ${held.length} French provinces (${await A.evaluate((ids) => ids.map((id) => window.ironMeridian.state.provinces[id].name).join(', '), held)})`);
// Ada opens the peace window from Diplomacy, picks two provinces.
await clearPopups(A);
await openDip(A, FR);
await A.click('.dip-detail [data-peace]');
await A.waitForSelector('#peace-window:not([hidden]) input[data-pid]');
for (const id of held.slice(0, 2)) await A.check(`#peace-window input[data-pid="${id}"]`);
const chanceText = await A.textContent('#peace-window .peace-chance');
check(/Bea decides/.test(chanceText), `the peace window: no odds against a person ("${chanceText.replace(/\s+/g, ' ').trim()}")`);
await A.click('#peace-window [data-peace="send"]');
await waitApplied(A, 'peace.propose');
await tick();
const terms = await popup(B, /PEACE TERMS FROM A PLAYER/);
check(/PEACE TERMS FROM A PLAYER/.test(terms) && /give up 2 provinces/.test(terms), 'Bea gets Ada\'s terms: give up 2 provinces');
await shot(B, 'peace-terms-phone');
await B.click('#diplo-modal [data-diplo="accept"]');
await waitApplied(B, 'peace.answer');
await tick();
await B.waitForFunction((de) => !window.ironMeridian.sim.combat.atWar(window.ironMeridian.state.playerNationId, de), DE, { timeout: 30000 });
const owners = await B.evaluate((ids) => ids.map((id) => window.ironMeridian.state.provinces[id].owner), taken);
check(held.slice(0, 2).every((id) => owners[taken.indexOf(id)] === DE), `peace: Germany keeps the 2 provinces it asked for`);
check(taken.filter((id) => !held.slice(0, 2).includes(id)).every((id) => owners[taken.indexOf(id)] === FR), 'the rest of the land taken in the war goes back to France');
await A.keyboard.press('Escape');

// --- While you were away -----------------------------------------------------------------------
// Bea leaves; Ada sends her a pact and a trade, then leaves too; the schedule ticks with nobody online.
await clearPopups(B); await clearPopups(A);
await bar(B, 'menu');
await issue(A, 'treaty.propose', { nation: FR, type: 'nap' });
await waitApplied(A, 'treaty.propose');
await issue(A, 'trade.offer', { nation: FR, give: { money: 200 }, take: { food: 50 } });
await A.waitForFunction(() => window.ironMeridian.mpClient.orders.filter((o) => o.kind === 'trade.offer').every((o) => o.status === 'applied'), null, { timeout: 30000 });
await clearPopups(A);
await bar(A, 'menu');
await A.waitForTimeout(2500);
await server.evaluate((g) => { const d = JSON.parse(localStorage.getItem('mock-supabase')); for (const p of d.players) if (p.game_id === g) p.last_seen = new Date(Date.now() - 3 * 3600e3).toISOString(); localStorage.setItem('mock-supabase', JSON.stringify(d)); }, gameId);
await tick(3);
await enter(B);
await B.waitForSelector('#away-modal:not([hidden])', { timeout: 20000 });
const away = await B.textContent('#away-modal');
check(/WHILE YOU WERE AWAY/.test(away) && /Proposals\s*2/.test(away), `Bea's return: "${(await B.textContent('#away-modal h2')).trim()}"`);
check(/Germany \(a player\) sent you a non-aggression pact/.test(away) && /a trade \(200 money for 50 food\)/.test(away), 'the summary lists Ada\'s pact and trade');
check(await B.locator('#diplo-modal:not([hidden])').count() === 0, 'proposal popups wait behind the summary');
await shot(B, 'away-phone');
await B.click('#away-modal [data-away="close"]');
const first = await popup(B, /PROPOSAL FROM A PLAYER/, 10000);
check(true, 'after Continue, the proposals pop up');
// Bea declines the pact and the trade, and declares war on Ada (breaking the truce), while Ada is away.
await B.click('#diplo-modal [data-diplo="decline"]');
await popup(B, /PROPOSAL FROM A PLAYER/, 10000).then(() => B.click('#diplo-modal [data-diplo="decline"]')).catch(() => {});
await waitApplied(B, 'proposal.answer');
await clearPopups(B);
await issue(B, 'war.declare', { target: DE });
await waitApplied(B, 'war.declare');
await clearPopups(B);
await bar(B, 'menu');
await A.waitForTimeout(2000);
await server.evaluate((g) => { const d = JSON.parse(localStorage.getItem('mock-supabase')); for (const p of d.players) if (p.game_id === g) p.last_seen = new Date(Date.now() - 5 * 3600e3).toISOString(); localStorage.setItem('mock-supabase', JSON.stringify(d)); }, gameId);
await tick(4);
console.log(`     Bea declined "${/(\w[^.]*proposes[^.]*|offers a trade)/.exec(first)?.[0] ?? '?'}" and the trade, declared war; server tick ${await serverTick()}`);
await enter(A);
await A.waitForSelector('#away-modal:not([hidden])', { timeout: 20000 });
const awayA = await A.textContent('#away-modal');
check(/France declared war on you/.test(awayA) && /France declined/.test(awayA), `Ada's return: "${(await A.textContent('#away-modal h2')).trim()}" (declined, war)`);
await shot(A, 'away-desktop');
await A.click('#away-modal [data-away="close"]');
// Read once: leave and come back, no summary.
await clearPopups(A);
await A.waitForTimeout(800);
await clearPopups(A);
await bar(A, 'menu');
await enter(A);
await A.waitForTimeout(2500);
check(await A.locator('#away-modal:not([hidden])').count() === 0, 'coming back again: no summary (already read, stored on the server)');

// The phone Diplomacy window with a human player.
await enter(B).catch(() => {});
await closeAway(B);
await clearPopups(B);
await openDip(B, DE);
await clearPopups(B);
await B.evaluate(() => document.querySelector('.dip-detail').scrollIntoView());
await shot(B, 'diplomacy-human-phone');

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'all player-social checks passed');
process.exit(failures ? 1 : 0);

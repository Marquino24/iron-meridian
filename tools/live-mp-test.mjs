// Live two-account multiplayer test against the real project (step 11B).
//   SUPABASE_ACCESS_TOKEN=sbp_… node tools/live-mp-test.mjs [--wait-minutes=6]
// Uses the Management API (the token) to:
//   • create two throwaway accounts (confirmed email + random password), approve
//     them as beta testers and, because multiplayer is owner-only, add them to
//     the owner list for the length of the test
// then drives the LIVE site (GitHub Pages) in two browser contexts signed in as
// them: lobby → create → join two nations → start → enter → orders from both
// (on-demand ticks through the deployed tick function) → leave → waits for the
// pg_cron schedule to tick the game with nobody online → comes back.
// Everything it created (accounts, owner entries, the game) is removed at the
// end, also when a step fails. Keys and passwords are never printed.
// Step 14 on the live site: chat (everyone + private, unread badge, stored with
// row-level security), an alliance proposed by Ada that Bea accepts from the
// notification, and Bea's "While you were away" summary after scheduled ticks.
// Bea plays on a phone-sized screen. Screenshots go to SHOTS_DIR if set.
import { chromium } from 'playwright-core';
import { randomBytes } from 'node:crypto';
import { chromePath } from './chrome-path.mjs';

const REF = 'kzdixrmlqcedgiqsrsdy';
const URL_BASE = `https://${REF}.supabase.co`;
const SITE = process.env.SITE_URL ?? 'https://marquino24.github.io/iron-meridian/';
const PUBLISHABLE = 'sb_publishable_zMloPRCzrr45_irjARhcRQ_6NtetEZE';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
if (!TOKEN) { console.error('Set SUPABASE_ACCESS_TOKEN.'); process.exit(1); }
const WAIT_MIN = Number(process.argv.find((a) => a.startsWith('--wait-minutes='))?.split('=')[1] ?? 6);
const SHOTS = process.env.SHOTS_DIR ?? null;
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const lit = (s) => `'${String(s).replaceAll("'", "''")}'`;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const PHONE = { width: 390, height: 844 };
const viewport = (p) => (p.phone ? PHONE : { width: 1280, height: 860 });

async function sql(query) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`SQL failed (${res.status}): ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const keys = await (await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
const SERVICE = keys.find((k) => k.name === 'service_role')?.api_key;
if (!SERVICE) throw new Error('no service_role key');
const admin = (path, init = {}) => fetch(`${URL_BASE}/auth/v1/admin/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });

const tag = randomBytes(3).toString('hex');
const people = [
  { name: 'Live Test Ada', email: `im-live-test-ada-${tag}@example.com`, nation: 'German Reich' },
  { name: 'Live Test Bea', email: `im-live-test-bea-${tag}@example.com`, nation: 'France', phone: true },
];
let browser = null, gameId = null;
try {
  // --- Accounts ---
  for (const p of people) {
    p.password = randomBytes(18).toString('base64url');
    const r = await admin('users', { method: 'POST', body: JSON.stringify({ email: p.email, password: p.password, email_confirm: true, user_metadata: { full_name: p.name } }) });
    const u = await r.json();
    if (!r.ok) throw new Error(`create user: ${JSON.stringify(u).slice(0, 200)}`);
    p.id = u.id;
    // Beta access the way the app asks for it, then approved; owners for the test.
    await sql(`select set_config('request.jwt.claims', json_build_object('sub', ${lit(p.id)}, 'role', 'authenticated')::text, false);
      insert into public.beta_users (user_id, provider) values (${lit(p.id)}, 'email');
      select set_config('request.jwt.claims', '', false);
      update public.beta_users set status = 'approved' where user_id = ${lit(p.id)};
      insert into private.owner_emails (email) values (${lit(p.email.toLowerCase())}) on conflict do nothing;`);
    const s = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: p.email, password: p.password }) });
    p.session = await s.json();
    if (!s.ok) throw new Error(`sign-in: ${p.session.error_description ?? s.status}`);
  }
  check(true, 'two test accounts created, approved, signed in (owner list for the test)');

  // --- Browsers on the live site ---
  browser = await chromium.launch({ executablePath: chromePath() });
  const errors = [];
  for (const p of people) {
    const ctx = await browser.newContext({ viewport: viewport(p), deviceScaleFactor: SHOTS ? 2 : 1 });
    await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`sb-${REF}-auth-token`, JSON.stringify(p.session)]);
    p.page = await ctx.newPage();
    p.page.on('pageerror', (e) => errors.push(`${p.name}: ${e.message}`));
    await p.page.goto(`${SITE}?era=ww2`);
    await p.page.waitForSelector('#main-menu:not([hidden])', { timeout: 90000 });
    check(!(await p.page.locator('[data-menu="multi"]').isDisabled()), `${p.name}: signed in on the live site, Multiplayer enabled`);
  }
  const [A, B] = people.map((p) => p.page);
  const issue = (p, kind, payload) => p.evaluate(([k, pl]) => window.ironMeridian.commands.issue(k, pl), [kind, payload]);
  const waitApplied = (p, kind) => p.waitForFunction((k) => window.ironMeridian.mpClient.orders.some((o) => o.kind === k && (o.status === 'applied' || o.status === 'rejected')), kind, { timeout: 120000 });
  const clearPopups = (p) => p.evaluate(() => { let n = 0; while (!document.getElementById('diplo-modal').hidden && n++ < 20) document.querySelector('#diplo-modal [data-diplo="decline"], #diplo-modal [data-diplo="ok"]')?.click(); });
  const closeAway = async (p) => { if (await p.locator('#away-modal:not([hidden])').count()) await p.click('#away-modal [data-away="close"]'); };
  async function bar(p, what) {
    for (let i = 0; i < 5; i++) {
      await clearPopups(p);
      try { await p.click(`#mp-bar [data-mp="${what}"]`, { timeout: 3000 }); return; } catch { /* a popup got in the way */ }
    }
    throw new Error(`could not press ${what}`);
  }
  async function popup(p, re, timeout = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const txt = await p.evaluate(() => { const el = document.getElementById('diplo-modal'); return el.hidden ? null : el.textContent; });
      if (txt && re.test(txt)) return txt;
      if (txt) await p.evaluate(() => document.querySelector('#diplo-modal [data-diplo="decline"], #diplo-modal [data-diplo="ok"]')?.click());
      await p.waitForTimeout(400);
    }
    throw new Error(`no popup matching ${re}`);
  }

  // Lobby: Ada creates, both join, Ada starts.
  await A.click('[data-menu="multi"]');
  await A.waitForSelector('[data-lobby="create"]');
  await A.click('[data-lobby="create"]');
  await A.fill('.lobby-form [name="name"]', `Live test ${tag}`);
  await A.selectOption('.lobby-form [name="era"]', 'ww2');
  await A.fill('.lobby-form [name="players"]', '3');
  await A.click('.lobby-form [type="submit"]');
  await A.waitForSelector('.lobby-nation', { timeout: 60000 });
  gameId = (await sql(`select id from public.games where name = ${lit(`Live test ${tag}`)}`))[0]?.id;
  check(!!gameId, 'game created in the live database');
  await A.fill('#lobby-filter', people[0].nation);
  await A.click(`.lobby-nation:has-text("${people[0].nation}")`);
  await A.click('[data-lobby="join"]');
  await A.waitForSelector('[data-lobby="start"]');
  await B.click('[data-menu="multi"]');
  await B.waitForSelector(`.lobby-open:has-text("Live test ${tag}")`, { timeout: 60000 });
  await B.click(`.lobby-open:has-text("Live test ${tag}")`);
  await B.waitForSelector('.lobby-nation');
  await B.fill('#lobby-filter', people[1].nation);
  await B.click(`.lobby-nation:has-text("${people[1].nation}") >> nth=0`);
  await B.click('[data-lobby="join"]');
  await B.waitForSelector('.lobby-seat');
  await A.click('[data-lobby="start"]');
  await A.waitForSelector('[data-lobby="enter"]');
  const t0 = Date.now();
  await A.click('[data-lobby="enter"]');
  await A.waitForFunction(() => window.ironMeridian.mpClient?.tick >= 1, null, { timeout: 120000 }).catch(async (e) => {
    const g = (await sql(`select status, tick, ticked_at, tick_lease_until, tick_requested_at, last_tick_ms from public.games where id = ${lit(gameId)}`))[0];
    const d = await A.evaluate(async (id) => { const c = window.ironMeridian.mpClient; const r = await c?.net?.requestTick(id).then((x) => JSON.stringify(x).slice(0, 600), (x) => `ERR ${x.message}`); return { has: !!c, tick: c?.tick, r, text: document.body.innerText.slice(0, 300) }; }, gameId);
    console.log('     DEBUG game', JSON.stringify(g), '\n     DEBUG client', JSON.stringify(d));
    throw e;
  });
  check(true, `Ada entered: the first server tick set up the world (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  await B.click('[data-lobby="list"]');
  await B.click(`.lobby-open:has-text("Live test ${tag}")`);
  await B.waitForSelector('[data-lobby="enter"]');
  await B.click('[data-lobby="enter"]');
  await B.waitForFunction(() => window.ironMeridian.mpClient?.tick >= 1, null, { timeout: 120000 });
  const nations = await Promise.all([A, B].map((p) => p.evaluate(() => window.ironMeridian.state.playerNation.name)));
  check(nations[0] === people[0].nation && nations[1] === people[1].nation, `Ada plays ${nations[0]}, Bea plays ${nations[1]}`);
  const fog = await B.evaluate(() => { const { state, sim } = window.ironMeridian; const all = [...sim.armies.list.values()]; return { mine: all.filter((a) => a.nation === state.playerNationId).length, other: all.filter((a) => a.nation !== state.playerNationId).length }; });
  check(fog.mine > 0 && fog.other < 120, `fog of war: Bea sees ${fog.mine} French armies and ${fog.other} foreign ones (of hundreds)`);

  // Orders from both, through the live tick function.
  const move = await A.evaluate(() => {
    const { state, sim, commands } = window.ironMeridian;
    const a = [...sim.armies.list.values()].find((x) => x.nation === state.playerNationId && !x.garrison && x.kind === 'land' && !x.seg);
    const to = state.provinces.find((p) => p.owner === state.playerNationId && p.neighbors.includes(a.node));
    commands.issue('army.move', { army: a.id, to: to.id });
    return { army: a.id, to: to.id };
  });
  await B.evaluate(async (m) => {
    const { state, commands, mpClient } = window.ironMeridian;
    commands.issue('unit.recruit', { province: state.playerNation.capitalId, type: 'infantry' });
    commands.issue('army.move', m); // someone else's army: her client refuses it at once
    // A modified client could send it anyway: straight to the server, which must reject it.
    await mpClient.net.send(mpClient.game.id, mpClient.nation, 'army.move', m);
    await mpClient.askTick();
  }, move);
  const settled = (p) => p.waitForFunction(() => window.ironMeridian.mpClient.orders.length && window.ironMeridian.mpClient.orders.every((o) => o.status === 'applied' || o.status === 'rejected'), null, { timeout: 120000 });
  await Promise.all([settled(A), settled(B)]);
  const list = (p) => p.evaluate(() => window.ironMeridian.mpClient.orders.map((o) => `${o.label}: ${o.status}${o.result ? ` (${o.result})` : ''}`));
  const la = await list(A), lb = await list(B);
  check(la.some((s) => /applied/.test(s)), `Ada's orders: ${la.join('; ')}`);
  check(lb.some((s) => /Recruit.*applied/.test(s)) && lb.some((s) => /rejected \(Not your army\.\)/.test(s)), `Bea's orders: ${lb.join('; ')}`);
  let cmds = [];
  for (let i = 0; i < 30; i++) {
    cmds = await sql(`select kind, status, result, tick from public.game_commands where game_id = ${lit(gameId)} order by id`);
    if (cmds.length >= 3 && cmds.every((c) => c.status !== 'pending')) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  const fmt = cmds.map((c) => `${c.kind} ${c.status}${c.result ? ` (${c.result})` : ''} @tick ${c.tick}`).join('; ');
  check(cmds.length === 3 && cmds.some((c) => c.kind === 'army.move' && c.status === 'rejected' && /Not your army/.test(c.result ?? '')), `in the database (Bea's move sent past her client, rejected by the server): ${fmt}`);

  // --- Step 14: chat ---
  const DE = await A.evaluate(() => window.ironMeridian.state.playerNationId);
  const FR = await B.evaluate(() => window.ironMeridian.state.playerNationId);
  for (const p of [A, B]) await closeAway(p);
  await bar(A, 'chat');
  await A.waitForSelector('#chat-panel:not([hidden]) textarea');
  await A.fill('#chat-panel textarea', 'Hello from Berlin! Shall we talk?');
  await A.press('#chat-panel textarea', 'Enter');
  await A.waitForSelector('.chat-msg.mine:has-text("Hello from Berlin")', { timeout: 20000 });
  const badge = await B.waitForFunction(() => /Chat\s*1/.test(document.querySelector('#mp-bar [data-mp="chat"]')?.textContent ?? ''), null, { timeout: 30000 }).then(() => true, () => false);
  check(badge, 'chat: Ada writes to everyone; Bea gets an unread badge (1) through Realtime');
  await bar(B, 'chat');
  await B.waitForSelector('.chat-msg:has-text("Hello from Berlin")', { timeout: 20000 });
  check(/Ada/.test(await B.textContent('.chat-msg:has-text("Hello from Berlin") .chat-meta')), 'Bea reads it, signed by Ada');
  await B.click('.chat-tab[data-chan^="dm:"]');
  await B.fill('#chat-panel textarea', 'Only between us: I want peace on the Rhine.');
  await B.click('#chat-panel [type="submit"]');
  await B.waitForSelector('.chat-msg.mine:has-text("Only between us")', { timeout: 20000 });
  const dmBadge = await A.waitForFunction(() => /\d/.test(document.querySelector('.chat-tab[data-chan^="dm:"]')?.textContent ?? ''), null, { timeout: 30000 }).then(() => true, () => false);
  check(dmBadge, 'Bea answers privately; Ada sees it under the Bea tab (unread)');
  check(await A.locator('.chat-list .chat-msg:has-text("Only between us")').count() === 0, 'the private message is not in Ada\'s Everyone channel');
  await shot(B, 'live-chat-phone');
  await A.click('.chat-tab[data-chan^="dm:"]');
  await A.waitForSelector('.chat-msg:has-text("Only between us")', { timeout: 20000 });
  await shot(A, 'live-chat-desktop');
  const rows = await sql(`select channel, recipients from public.game_chat where game_id = ${lit(gameId)} order by id`);
  check(rows.length === 2 && rows[0].channel === 'global' && rows[1].channel === 'dm' && JSON.stringify(rows[1].recipients) === JSON.stringify([FR, DE]), `in the database: ${rows.map((r) => `${r.channel}${r.recipients ? ` to [${r.recipients}]` : ''}`).join(', ')}`);
  for (const p of [A, B]) await p.click('#chat-panel [data-chat="close"]');

  // --- Step 14: an alliance between the two players ---
  await issue(A, 'treaty.propose', { nation: FR, type: 'alliance' });
  await waitApplied(A, 'treaty.propose');
  const pop = await popup(B, /FROM A PLAYER/, 90000);
  check(/proposes an alliance/.test(pop) && /From Live Test Ada/.test(pop) && /Expires in 2[34] h/.test(pop), `Bea's notification: "${pop.replace(/\s+/g, ' ').trim().slice(0, 140)}"`);
  await shot(B, 'live-proposal-phone');
  await B.click('#diplo-modal [data-diplo="accept"]');
  await waitApplied(B, 'proposal.answer');
  const allied = await A.waitForFunction((fr) => window.ironMeridian.sim.diplomacy.has(window.ironMeridian.state.playerNationId, fr, 'alliance'), FR, { timeout: 90000 }).then(() => true, () => false);
  const alliances = (await sql(`select alliances from public.games where id = ${lit(gameId)}`))[0]?.alliances ?? [];
  check(allied && alliances.some(([a, b]) => (a === DE && b === FR) || (a === FR && b === DE)), `Bea accepts: allied on Ada's screen and in games.alliances (${JSON.stringify(alliances)})`);

  // Nobody online: Bea leaves, Ada sends her a trade offer and leaves; the schedule ticks the game.
  await bar(B, 'menu');
  await B.context().close();
  await issue(A, 'trade.offer', { nation: FR, give: { money: 200 }, take: { food: 50 } });
  await waitApplied(A, 'trade.offer');
  await bar(A, 'menu');
  await A.context().close();
  const before = (await sql(`select tick, game_time, ticked_at from public.games where id = ${lit(gameId)}`))[0];
  console.log(`     waiting ${WAIT_MIN} minutes with nobody online (tick ${before.tick})…`);
  await new Promise((r) => setTimeout(r, WAIT_MIN * 60000));
  const after = (await sql(`select tick, game_time, ticked_at, last_tick_ms from public.games where id = ${lit(gameId)}`))[0];
  const days = (Number(after.game_time) - Number(before.game_time)) / 864e5;
  check(after.tick > before.tick, `the schedule ticked it with nobody online: tick ${before.tick} → ${after.tick}, ${days.toFixed(2)} game days, last tick ${after.last_tick_ms} ms`);
  const runs = await sql(`select status, return_message, start_time from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'iron-meridian-tick') order by start_time desc limit 5`);
  console.log('     cron runs:', runs.map((r) => `${r.start_time} ${r.status}`).join(' | '));
  // Search the whole response: step 14's fields (name, events, alerts) push "by" past the first 180 characters.
  const http = await sql(`select status_code, left(content::text, 180) as body, content::text like '%"by":"schedule"%' as scheduled, created from net._http_response order by created desc limit 8`);
  const ours = http.filter((h) => h.scheduled);
  check(ours.length >= 1 && ours.every((h) => h.status_code === 200), `pg_net → tick function: ${ours.length} scheduled tick response(s), e.g. ${ours[0]?.body ?? '-'}`);

  // Ada comes back to the newer world.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`sb-${REF}-auth-token`, JSON.stringify(people[0].session)]);
  const A2 = await ctx.newPage();
  await A2.goto(`${SITE}?era=ww2`);
  await A2.waitForSelector('#main-menu:not([hidden])', { timeout: 90000 });
  await A2.click('[data-menu="multi"]');
  await A2.click(`.lobby-open:has-text("Live test ${tag}")`);
  await A2.waitForSelector('[data-lobby="enter"]');
  await A2.click('[data-lobby="enter"]');
  await A2.waitForFunction((t) => window.ironMeridian.mpClient?.tick >= t, after.tick, { timeout: 120000 });
  check(true, `Ada back: she sees tick ${await A2.evaluate(() => window.ironMeridian.mpClient.tick)}`);

  // Bea comes back on her phone: "While you were away" first.
  const ctxB = await browser.newContext({ viewport: PHONE, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctxB.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`sb-${REF}-auth-token`, JSON.stringify(people[1].session)]);
  const B2 = await ctxB.newPage();
  B2.on('pageerror', (e) => errors.push(`Bea (back): ${e.message}`));
  await B2.goto(`${SITE}?era=ww2`);
  await B2.waitForSelector('#main-menu:not([hidden])', { timeout: 90000 });
  await B2.click('[data-menu="multi"]');
  await B2.click(`.lobby-open:has-text("Live test ${tag}")`);
  await B2.waitForSelector('[data-lobby="enter"]');
  await B2.click('[data-lobby="enter"]');
  await B2.waitForSelector('#away-modal:not([hidden])', { timeout: 120000 });
  const away = (await B2.textContent('#away-modal')).replace(/\s+/g, ' ');
  check(/WHILE YOU WERE AWAY/i.test(away) && /trade \(200 money for 50 food\)/.test(away), `Bea's return: "${(await B2.textContent('#away-modal h2')).trim()}", lists Ada's trade offer`);
  check(await B2.locator('#diplo-modal:not([hidden])').count() === 0, 'proposal popups wait behind the summary');
  await shot(B2, 'live-away-phone');
  await B2.click('#away-modal [data-away="close"]');
  const read = (await sql(`select read_events_to, (select max(id) from public.game_events e where e.game_id = p.game_id and e.nation_id = p.nation_id) as last from public.game_players p where game_id = ${lit(gameId)} and nation_id = ${FR}`))[0];
  check(Number(read.read_events_to) > 0 && Number(read.read_events_to) >= Number(read.last), `marked read on the server (read_events_to ${read.read_events_to}, newest event ${read.last})`);
  check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} catch (e) {
  failures++;
  console.log(`FAIL ${e.message.split('\n')[0]}\n     at ${(e.stack ?? '').split('\n').find((l) => l.includes('live-mp-test')) ?? '?'}`);
} finally {
  // Clean up everything the test created.
  await browser?.close().catch(() => {});
  if (gameId) await sql(`delete from public.games where id = ${lit(gameId)}`).catch((e) => console.log('cleanup game:', e.message));
  for (const p of people) {
    await sql(`delete from private.owner_emails where email = ${lit(p.email.toLowerCase())}`).catch(() => {});
    if (p.id) await admin(`users/${p.id}`, { method: 'DELETE' }).catch(() => {});
  }
  const left = await sql(`select (select count(*) from private.owner_emails where email like 'im-live-test-%') as owners, (select count(*) from auth.users where email like 'im-live-test-%') as users`).catch(() => null);
  console.log(`     cleanup: test owners left ${left?.[0]?.owners ?? '?'}, test accounts left ${left?.[0]?.users ?? '?'}`);
}
console.log(failures ? `${failures} failure(s)` : 'all live multiplayer checks passed');
process.exit(failures ? 1 : 0);

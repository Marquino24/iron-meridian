// Multiplayer between people (step 14), headless, on the real tick
// (js/game-server.js): two human nations on the WWII map.
//   • treaties, alliances, trade, calls to war and peace terms sent to the other
//     player wait for their answer (they aren't judged by the AI), show up in
//     both players' views (incoming and sent), and are applied by the next tick
//   • a peace with land between the two players
//   • proposals expire after the game's proposal_hours, and can be withdrawn
//   • the event log: war declared on you, attacked, battles, provinces lost,
//     proposals received and answered, game over; capped on busy ticks
//   node tools/check-mp-social.mjs
import { readFileSync } from 'node:fs';
import { tickGame, fromB64, toB64, makeSim, buildMap } from '../js/game-server.js';
import { LocalStore, memoryBacking } from '../js/mp-local-store.js';
import { unpack, decode, restore, snapshot, pack } from '../js/save.js';
import { summarize } from '../js/game-events.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const mapData = async (era) => JSON.parse(readFileSync(new URL(`../data/eras/${era}.json`, import.meta.url)));
const eraJson = await mapData('ww2');
const nation = (name) => eraJson.nations.findIndex((n) => n.name === name);
const DE = nation('German Reich'), FR = nation('France'), IT = nation('Kingdom of Italy');
const MIN = 60000, H = 3600e3;
let now = Date.UTC(2026, 10, 1, 12);
const iso = (t) => new Date(t).toISOString();

const store = new LocalStore(memoryBacking({
  games: [{ id: 'g1', name: 'Social', era: 'ww2', minutes_per_day: 4, max_players: 10, status: 'running', inactive_days: 7, proposal_hours: 12, tick: 0, ticked_at: null }],
  players: [
    { game_id: 'g1', user_id: 'ada', nation_id: DE, last_seen: iso(now), ai_controlled: false },
    { game_id: 'g1', user_id: 'bea', nation_id: FR, last_seen: iso(now), ai_controlled: false },
  ],
}), mapData);
const view = async (n) => decode((await unpack(fromB64(store.view('g1', n).state))).state);
const offersIn = (d, to) => new Map(d.offers.pending).get(to) ?? [];
const tick = async (mins = 5) => { now += mins * MIN; return tickGame(store, 'g1', { now }); };
const send = (user, n, kind, payload) => store.send('g1', user, n, kind, payload);
const cmd = (c) => store.db().commands.find((x) => x.id === c.id);
const events = (n, after = 0) => store.eventsOf('g1', n, after);
const lastEvent = () => store.db().events.at(-1)?.id ?? 0;

/** Change the server's saved state (a test shortcut for weeks of fighting). */
async function editState(fn) {
  const game = await store.game('g1');
  const g = makeSim(await buildMap(game, store));
  restore(g, await unpack(fromB64((await store.state('g1')).state)));
  g.state.humans = new Set([DE, FR]);
  fn(g);
  const d = store.db();
  d.states.g1.state = toB64(await pack(snapshot(g)));
  store.backing.save(d);
}

let r = await tickGame(store, 'g1', { now });
check(r.tick === 1, 'world set up');

// --- 1. A pact proposal waits for the other player ---------------------------------
let mark = lastEvent();
const nap = send('ada', DE, 'treaty.propose', { nation: FR, type: 'nap' });
r = await tick();
check(cmd(nap).status === 'applied', `Ada's pact proposal to Bea: ${cmd(nap).status} (sent, not judged by the AI)`);
let vFR = await view(FR), vDE = await view(DE);
const inFR = offersIn(vFR, FR).filter((o) => o.human);
check(inFR.length === 1 && inFR[0].p.type === 'nap' && inFR[0].from === DE, 'Bea\'s view: the pact proposal from Ada is waiting');
check(inFR[0].expires === now + 12 * H, `it expires after the game's 12 h (${new Date(inFR[0].expires).toISOString()})`);
check(offersIn(vDE, FR).some((o) => o.id === inFR[0].id), 'Ada\'s view: her sent proposal (to France) is listed too');
check(!new Map(vDE.offers.pending).get(IT), 'Ada sees no other nation\'s offers');
const evFR = events(FR, mark);
check(evFR.some((e) => e.kind === 'proposal' && /a player.*non-aggression pact/.test(e.text)), `Bea's event log: "${evFR.find((e) => e.kind === 'proposal')?.text}"`);
check(r.alerts.some((a) => a.nation === FR && /non-aggression/.test(a.text)), 'the tick reports an alert line for Bea (push)');

// Duplicate proposals are refused.
const dup = send('ada', DE, 'treaty.propose', { nation: FR, type: 'nap' });
await tick();
check(cmd(dup).status === 'rejected' && /already sent/.test(cmd(dup).result), `the same proposal twice: "${cmd(dup).result}"`);

// Bea accepts.
mark = lastEvent();
const yes = send('bea', FR, 'proposal.answer', { id: inFR[0].id, yes: true });
await tick();
vDE = await view(DE);
const pair = DE < FR ? `${DE}:${FR}` : `${FR}:${DE}`;
const has = (d, type) => [...(new Map(d.diplomacy.treaties).get(pair) ?? [])].includes(type);
const warOn = (d) => [...d.combat.wars].includes(pair);
check(cmd(yes).status === 'applied' && has(vDE, 'nap'), 'Bea accepts: the pact is in force on the next tick');
check(events(DE, mark).some((e) => e.kind === 'answer' && /France accepted a non-aggression pact/.test(e.text)), `Ada hears: "${events(DE, mark).find((e) => e.kind === 'answer')?.text}"`);
check(events(DE, mark).some((e) => e.kind === 'treaty'), 'and the treaty row');
check(offersIn(await view(FR), FR).filter((o) => o.human).length === 0, 'the answered proposal is gone');
// Answering it twice fails.
const again = send('bea', FR, 'proposal.answer', { id: inFR[0].id, yes: true });
await tick();
check(cmd(again).status === 'rejected' && /no longer open/.test(cmd(again).result), 'an offer can only be answered once');

// --- 2. Alliance, then declined trade, withdraw, expiry ---------------------------------
send('bea', FR, 'treaty.propose', { nation: DE, type: 'alliance' });
await tick();
const al = offersIn(await view(DE), DE).find((o) => o.human && o.p.type === 'alliance');
send('ada', DE, 'proposal.answer', { id: al.id, yes: true });
await tick();
vFR = await view(FR);
check(has(vFR, 'alliance') && !has(vFR, 'nap'), 'Bea proposes an alliance, Ada accepts: allied (the alliance replaces the pact)');
const allies = (await store.game('g1')).alliances;
check(allies.some(([a, b]) => [a, b].sort().join() === [DE, FR].sort().join()), `games.alliances lists the pair (chat's allies channel): ${JSON.stringify(allies.filter(([a, b]) => [a, b].includes(DE)))}`);

const stockFR = (d) => d.economy.stock[FR];
const fr0 = stockFR(await view(FR));
const tr = send('ada', DE, 'trade.offer', { nation: FR, give: { money: 300 }, take: { food: 100 } });
await tick();
check(cmd(tr).status === 'applied', 'Ada offers Bea a trade');
const trOffer = offersIn(await view(FR), FR).find((o) => o.human && o.p.kind === 'trade');
check(trOffer && trOffer.p.give.money === 300, 'Bea sees the trade (300 money for 100 food)');
mark = lastEvent();
send('bea', FR, 'proposal.answer', { id: trOffer.id, yes: false });
await tick();
check(events(DE, mark).some((e) => /France declined a trade \(300 money for 100 food\)/.test(e.text)), 'Bea declines; Ada is told');
const tr2 = send('ada', DE, 'trade.offer', { nation: FR, give: { money: 400 }, take: { food: 50 } });
await tick();
const tr2o = offersIn(await view(FR), FR).find((o) => o.human && o.p.kind === 'trade');
const tr2a = send('bea', FR, 'proposal.answer', { id: tr2o.id, yes: true });
await tick();
const fr1 = stockFR(await view(FR));
check(cmd(tr2).status === 'applied' && cmd(tr2a).status === 'applied', 'a second trade, accepted');
check(fr1.money - fr0.money > 300, `Bea's money rose by ${Math.round(fr1.money - fr0.money)} (400 from Ada plus income)`);

const wd = send('ada', DE, 'treaty.propose', { nation: FR, type: 'passage' });
await tick();
const wdo = offersIn(await view(DE), FR).find((o) => o.human && o.from === DE);
// passage is part of the alliance already
check(cmd(wd).status === 'rejected' && /Already in force/.test(cmd(wd).result), `passage inside an alliance: "${cmd(wd).result}"`);
void wdo;

// Withdraw: Ada asks Bea into a war she then calls off; first a war with Italy.
const war = send('ada', DE, 'war.declare', { target: IT });
await tick();
const join = send('ada', DE, 'war.ask-join', { nation: FR, target: IT });
await tick();
check(cmd(war).status === 'applied' && cmd(join).status === 'applied', 'Ada declares war on Italy and asks her ally Bea to join');
const jo = offersIn(await view(FR), FR).find((o) => o.human && o.p.kind === 'join');
check(jo?.p.target === IT, 'Bea has the call to arms against Italy');
mark = lastEvent();
const w = send('ada', DE, 'proposal.withdraw', { nation: FR, id: jo.id });
await tick();
check(cmd(w).status === 'applied' && !offersIn(await view(FR), FR).some((o) => o.id === jo.id), 'Ada withdraws it: gone from Bea\'s list');
check(events(FR, mark).some((e) => /withdrew/.test(e.text)), 'Bea is told it was withdrawn');
const nope = send('bea', FR, 'proposal.withdraw', { nation: DE, id: jo.id });
await tick();
check(cmd(nope).status === 'rejected', 'only the sender can withdraw');

// Expiry: a proposal nobody answers is dropped after 12 h of real time.
const ex = send('bea', FR, 'trade.gift', { nation: DE, give: { money: 10 } });
const ex2 = send('bea', FR, 'trade.offer', { nation: DE, give: { money: 100 }, take: { steel: 20 } });
await tick();
check(cmd(ex).status === 'applied', 'a gift between players needs no answer');
check(offersIn(await view(DE), DE).some((o) => o.human && o.p.kind === 'trade'), 'a trade waits for Ada');
mark = lastEvent();
await tick(11 * 60);
check(offersIn(await view(DE), DE).some((o) => o.human && o.p.kind === 'trade'), 'still waiting after 11 h');
await tick(65);
check(!offersIn(await view(DE), DE).some((o) => o.human && o.p.kind === 'trade'), 'expired after 12 h');
check(events(DE, mark).some((e) => e.kind === 'expired') && events(FR, mark).some((e) => e.kind === 'expired' && /No answer from/.test(e.text)), 'both are told it expired');
void ex2;

// --- 3. War between the two players, then peace with land --------------------------------
send('bea', FR, 'treaty.cancel', { nation: DE, type: 'alliance' });
await tick();
mark = lastEvent();
const w2 = send('ada', DE, 'war.declare', { target: FR });
await tick();
check(cmd(w2).status === 'applied' && warOn(await view(FR)), 'Ada declares war on Bea');
const warEv = events(FR, mark).find((e) => e.kind === 'war');
check(warEv && /German Reich declared war on you/.test(warEv.text), `Bea's log: "${warEv?.text}"`);
check(!events(DE, mark).some((e) => e.kind === 'war' && /declared war on you/.test(e.text)), 'Ada isn\'t told about her own declaration');

// Weeks of fighting, in short: Germany takes three French border provinces.
mark = lastEvent();
let taken = [];
await editState(({ state, sim }) => {
  const P = state.provinces;
  // Three French provinces, each next to German land (the border moves as they fall).
  while (taken.length < 3) {
    const p = P.find((x) => x.owner === FR && x.homeOf === FR && !x.isCapital && x.neighbors.some((q) => P[q].owner === DE));
    sim.combat.capture(p, DE);
    taken.push(p.id);
  }
});
// The capture happened outside a tick; record it the way the tick would, by a real tick with armies fighting.
const view0 = await view(FR);
check(taken.every((id) => view0.owners[id] === FR), 'the views still show the old border until the next tick');
r = await tick();
const vF = await view(FR);
// (The French army may win one back during that tick.)
const held = taken.filter((id) => vF.owners[id] === DE);
check(held.length >= 2, `Germany holds ${held.length} of the ${taken.length} French provinces it took`);
const ask = held.slice(0, 2), rest = taken.filter((id) => !ask.includes(id));

// Ada demands them; Bea first sees the terms.
const terms = send('ada', DE, 'peace.propose', { nation: FR, provinces: ask });
const bad = send('ada', DE, 'peace.propose', { nation: FR, provinces: [eraJson.nations[FR].capital] });
await tick();
check(cmd(terms).status === 'applied', 'Ada sends peace terms: keep 2 provinces');
check(cmd(bad).status === 'rejected' && /never the capital/.test(cmd(bad).result), `asking for Paris: "${cmd(bad).result}"`);
const po = offersIn(await view(FR), FR).find((o) => o.human && o.kind === 'peace');
check(po && po.provinces.length === 2 && po.from === DE, 'Bea has Ada\'s terms (2 provinces)');
check(events(FR).some((e) => e.kind === 'proposal' && /peace terms/.test(e.text)), 'and an event for them');
mark = lastEvent();
const acc = send('bea', FR, 'peace.answer', { id: po.id, yes: true });
r = await tick();
const after = await view(FR);
const atWar = warOn(after);
check(cmd(acc).status === 'applied' && !atWar, 'Bea accepts: the war is over');
check(ask.every((id) => after.owners[id] === DE) && rest.every((id) => after.owners[id] === FR), `Germany keeps the 2 provinces it asked for; the third goes back to France`);
check(events(DE, mark).some((e) => e.kind === 'answer' && /France accepted peace terms/.test(e.text)), 'Ada is told her terms were accepted');
check(events(FR, mark).some((e) => e.kind === 'peace') && events(DE, mark).some((e) => e.kind === 'peace'), 'both get a peace row');
check(events(FR, mark).some((e) => e.kind === 'gained' && /Took \d+ provinces? from Germany/.test(e.text)), `Bea's log: "${events(FR, mark).find((e) => e.kind === 'gained')?.text}"`);

// --- 4. Fighting: attacked, battles, land lost (with the computer) -------------------------
mark = lastEvent();
const w3 = send('bea', FR, 'war.declare', { target: IT });
await tick();
check(cmd(w3).status === 'applied', 'Bea goes to war with Italy (the computer)');
// A sure battle: a French field army is put next to an Italian army and ordered onto it.
let attack = null;
await editState(({ state, sim }) => {
  const A = sim.armies;
  const it = [...A.list.values()].find((a) => a.nation === IT && a.kind === 'land' && !a.seg && a.units.length && !A.isSea(a.node));
  const fr = [...A.list.values()].find((a) => a.nation === FR && a.kind === 'land' && !a.garrison && a.units.length);
  const next = A.neighbors(it.node, 'land').find((n) => !A.isSea(n) && ![...A.list.values()].some((x) => x.node === n && x.nation !== FR));
  Object.assign(fr, { node: next, seg: null, path: [], dest: null });
  A.changed();
  attack = { army: fr.id, to: it.node, place: state.getProvince(it.node)?.name };
});
const atk = send('bea', FR, 'army.move', attack);
// Run a game month: Italy and France fight along the Alps.
for (let i = 0; i < 24; i++) await tick();
check(cmd(atk).status === 'applied', `Bea's army attacks the Italians at ${attack.place}`);
const fe = events(FR, mark);
const kinds = [...new Set(fe.map((e) => e.kind))];
console.log(`     Bea's log over a month of war (${fe.length} rows): ${kinds.join(', ')}`);
for (const e of fe.slice(0, 8)) console.log(`       ${e.kind}: ${e.text}`);
check(fe.some((e) => e.kind === 'battle' || e.kind === 'attacked'), 'battles or attacks logged for Bea');
const perTick = new Map();
for (const e of fe) if (e.kind === 'battle') perTick.set(e.tick, (perTick.get(e.tick) ?? 0) + 1);
check([...perTick.values()].every((n) => n <= 7), `at most 6 battle rows (+1 "and N more") per tick (max ${Math.max(0, ...perTick.values())})`);
check(!store.db().events.some((e) => e.nation_id !== DE && e.nation_id !== FR), 'only the two players get rows (none for computer nations)');

// --- 5. Game over ------------------------------------------------------------------------
await editState(({ sim }) => { sim.victory.start({ mode: 'points', timeLimit: 0.0001, dominationPct: 40 }); });
mark = lastEvent();
r = await tick();
check(r.status === 'finished', `the game ends (${(await store.game('g1')).end_reason})`);
check(events(DE, mark).some((e) => e.kind === 'ended') && events(FR, mark).some((e) => e.kind === 'ended'), `both told: "${events(FR, mark).find((e) => e.kind === 'ended')?.text}"`);

// summarize() keeps a push short.
const s = summarize([{ nation: 1, kind: 'battle', text: 'Victory at A' }, { nation: 1, kind: 'war', text: 'X declared war on you' }, { nation: 1, kind: 'lost', text: 'Lost 2 provinces' }, { nation: 1, kind: 'gained', text: 'Took 1' }, { nation: 1, kind: 'treaty', text: 'T' }]).get(1);
check(s.text === 'X declared war on you · Lost 2 provinces · Victory at A · +2 more' && s.urgent, `push line, most important first: "${s.text}"`);

console.log(failures ? `${failures} failure(s)` : 'all player-diplomacy checks passed');
process.exit(failures ? 1 : 0);

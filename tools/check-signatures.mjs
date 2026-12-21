// Step 16 era signatures: each of the 18 new effects does what its text says.
// Runs on the Napoleonic map (France vs Prussia), granting effects by hand.
//   node tools/check-signatures.mjs
import { readFileSync } from 'node:fs';
import { GameState } from '../js/state.js';
import { buildWorldMap } from '../js/world.js';
import { getEra, ERAS } from '../js/eras.js';
import { Economy } from '../js/economy.js';
import { Armies } from '../js/armies.js';
import { Combat } from '../js/combat.js';
import { Buildings } from '../js/buildings.js';
import { Research } from '../js/research.js';
import { AI } from '../js/ai.js';
import { Diplomacy } from '../js/diplomacy.js';
import { Integration } from '../js/integration.js';
import { techTree, SIGNATURES } from '../js/tech.js';
import { resourceSet } from '../js/resources.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const near = (a, b) => Math.abs(a - b) < 1e-6;

const era = getEra('napoleon');
const state = new GameState();
const economy = new Economy(state);
const buildings = new Buildings(state, economy);
const armies = new Armies(state, economy);
armies.buildings = buildings;
const combat = new Combat(state, armies);
const research = new Research(state, economy);
research.armies = armies; research.buildings = buildings;
armies.research = research; buildings.research = research;
const sim = { economy, buildings, armies, combat, research };
sim.ai = new AI(state, sim);
sim.diplomacy = new Diplomacy(state, sim);
armies.diplomacy = sim.diplomacy;
sim.integration = new Integration(state, sim);
state.loadMap(buildWorldMap(JSON.parse(readFileSync(new URL('../data/eras/napoleon.json', import.meta.url))), era));
state.playerNationId = -1;
buildings.start(); economy.start(); armies.spawnInitial(-1); sim.ai.start(-1, 'normal');
state.setPhase('playing');

const id = (name) => state.nations.find((n) => n.name === name).id;
const FR = id('French Republic'), PR = id('Kingdom of Prussia');
let k = 0;
const give = (n, fx) => { const tid = `t${k++}`; research.byId[tid] = { id: tid, name: tid, tier: 1, req: [], effects: [fx] }; research.grant(n, tid); economy.totalsCache.clear(); };
const clear = (...ns) => { for (const n of ns) research.nations.delete(n); economy.totalsCache.clear(); };

// --- Every new effect is in exactly one new era's tree --------------------------------------
const NEW = {
  alexander: ['phalanx', 'companions', 'forcedMarch'], viking: ['raiding', 'longships', 'plunder'],
  mongol: ['horseArchers', 'yam', 'terror'], discovery: ['tercio', 'caravels', 'mercantile'],
  napoleon: ['corps', 'conscription', 'forage'], empires: ['maxim', 'ironclads', 'industry'],
};
for (const [eraId, keys] of Object.entries(NEW)) {
  const tree = techTree(eraId, resourceSet(eraId).keys);
  const has = keys.filter((key) => tree.some((t) => t.effects.some((e) => key in e)));
  const text = keys.every((key) => typeof SIGNATURES[key] === 'function' && SIGNATURES[key](10).length > 10);
  check(has.length === keys.length && text && ERAS.some((e) => e.id === eraId), `${eraId}: ${keys.join(', ')} in its tree, with descriptions`);
}

// --- Combat multipliers --------------------------------------------------------------------------
const roster = armies.roster;
const type = (role) => roster.byRole[role];
const fake = (nation, roles, prev = null) => ({ nation, prev, units: roles.map((r) => ({ type: type(r).key, hp: type(r).hp })) });
const side = (army, role) => ({ army, t: type(role) });
const land = { sea: false };
const atk = (a, role, targetRole, i = 0) => combat.signatureAttack(a, type(role), side(fake(PR, [targetRole]), targetRole), i, land);
const guard = (nation, role, targetRole) => combat.signatureGuard(type(role), side(fake(nation, [targetRole]), targetRole));
const sea = state.provinces.length; // first sea node id
check(armies.isSea(sea), 'first node after the provinces is a sea zone');

{
  const a = fake(FR, ['mob']);
  give(FR, { companions: 20 });
  check(near(atk(a, 'mob', 'inf', 0), 1.2) && near(atk(a, 'mob', 'inf', 1), 1) && near(atk(fake(FR, ['inf']), 'inf', 'inf', 0), 1), 'Companions (20): mobile units +20% attacking, not defending, not infantry');
  clear(FR);
  give(PR, { phalanx: 30 });
  check(near(guard(PR, 'mob', 'inf'), 0.7) && near(guard(PR, 'rng', 'inf'), 1), 'Phalanx (30): infantry take 30% less from mobile units only');
  clear(PR);
  give(PR, { tercio: 30 });
  check(near(guard(PR, 'mob', 'rng'), 0.7) && near(guard(PR, 'inf', 'rng'), 1), 'Tercio (30): ranged units take 30% less from mobile units only');
  clear(PR);
  give(PR, { ironclads: 30 });
  check(near(guard(PR, 'nav', 'nav'), 0.7) && near(guard(PR, 'inf', 'inf'), 1), 'Ironclads (30): ships take 30% less damage');
  clear(PR);
  give(FR, { raiding: 30 });
  const fromSea = fake(FR, ['inf'], sea), fromLand = fake(FR, ['inf'], 0);
  check(near(combat.signatureAttack(fromSea, type('inf'), side(fake(PR, ['inf']), 'inf'), 0, land), 1.3) && near(combat.signatureAttack(fromLand, type('inf'), side(fake(PR, ['inf']), 'inf'), 0, land), 1),
    'Raiding (30): +30% for armies landing from the sea, nothing overland');
  clear(FR);
  give(FR, { horseArchers: 25 });
  check(near(atk(a, 'mob', 'inf'), 1.25) && near(atk(a, 'mob', 'rng'), 1), 'Horse archers (25): mobile units +25% against infantry only');
  clear(FR);
  give(FR, { corps: 15 });
  check(near(atk(fake(FR, ['inf', 'mob', 'rng']), 'inf', 'inf'), 1.15) && near(atk(fake(FR, ['inf', 'mob']), 'inf', 'inf'), 1), 'Corps (15): +15% only with infantry, cavalry and artillery together');
  clear(FR);
  give(FR, { maxim: 25 });
  check(near(atk(fake(FR, ['inf']), 'inf', 'inf', 1), 1.25) && near(atk(fake(FR, ['inf']), 'inf', 'inf', 0), 1), 'Maxim guns (25): defending infantry +25%, attacking unchanged');
  clear(FR);
}

// --- Movement ------------------------------------------------------------------------------------
const fr = (p) => p.owner === FR;
const pair = (f) => { for (const p of state.provinces) for (const q of p.neighbors) if (f(p, state.provinces[q])) return [p.id, q]; return null; };
const army = armies.create(FR, 'land', state.getNation(FR).capitalId, armies.makeUnits({ inf: 2 }));
const hop = (a, b) => armies.hopHours(army, a, b);
{
  const plains = pair((p, q) => p.terrain === 'plains' && q.terrain === 'plains' && fr(p) && fr(q));
  const rough = pair((p, q) => p.terrain !== 'plains' && q.terrain !== 'plains' && fr(p) && fr(q));
  const p0 = hop(...plains), r0 = hop(...rough);
  give(FR, { forcedMarch: 30 });
  const p1 = hop(...plains), r1 = hop(...rough);
  clear(FR);
  check(near(p0 / p1, 1.3) && near(r0, r1), `Forced march (30): plains ${p0.toFixed(1)} → ${p1.toFixed(1)} h, rough ground unchanged`);
}
{
  const s0 = armies.speedOf(army, true);
  give(FR, { longships: 40 });
  const s1 = armies.speedOf(army, true), s2 = armies.speedOf(army, false);
  clear(FR);
  check(Math.abs(s1 / s0 - 1.4) < 0.02 && s2 === armies.speedOf(army, false), `Longships (40): embarked ${s0} → ${s1} km/h, on land unchanged`);
  const fleet = { nation: FR, kind: 'naval', units: armies.makeUnits({ nav: 1 }) };
  const f0 = armies.speedOf(fleet, true);
  give(FR, { caravels: 35 });
  const f1 = armies.speedOf(fleet, true);
  clear(FR);
  check(Math.abs(f1 / f0 - 1.35) < 0.02, `Caravels (35): fleet ${f0} → ${f1} km/h`);
}
{
  // Yam: faster only into land you hold but did not start with.
  const [a, b] = pair((p, q) => fr(p) && q.owner === PR);
  const home0 = pair((p, q) => fr(p) && fr(q) && q.homeOf === FR);
  state.setOwner(b, FR);
  const c0 = hop(a, b), h0 = hop(...home0);
  give(FR, { yam: 35 });
  const c1 = hop(a, b), h1 = hop(...home0);
  clear(FR);
  state.setOwner(b, PR);
  check(near(c0 / c1, 1.35) && near(h0, h1), `Yam (35): into conquered land ${c0.toFixed(1)} → ${c1.toFixed(1)} h, homeland unchanged`);
}

// --- Healing on enemy ground -----------------------------------------------------------------
{
  const p = state.provinces.find((x) => x.owner === PR && !x.isCity);
  armies.setNode(army, p.id);
  const heal = () => { for (const u of army.units) u.hp = armies.unitType(u).hp / 2; armies.heal(10); return army.units[0].hp - armies.unitType(army.units[0]).hp / 2; };
  const h0 = heal();
  give(FR, { forage: 50 });
  const h1 = heal();
  clear(FR);
  check(h0 === 0 && near(h1, 5), `Foraging (50): on Prussian land ${h0} → ${h1.toFixed(1)} HP in 10 h (home rate 10)`);
}

// --- Plunder -----------------------------------------------------------------------------------------
{
  combat.declareWar(FR, PR);
  const p = state.provinces.find((x) => x.owner === PR && !x.isCity);
  const before = economy.get(FR).money;
  give(FR, { plunder: 60 });
  combat.capture(p, FR);
  const got = economy.get(FR).money - before;
  clear(FR);
  check(near(got, 60), `Plunder (60): taking ${p.name} paid ${got} gold`);
}

// --- Economy -----------------------------------------------------------------------------------------
{
  const money = () => { economy.totalsCache.clear(); return economy.totals(FR).total; };
  const atWar = combat.enemiesOf(FR).length > 0;
  const m0 = money();
  give(FR, { conscription: 30 });
  const m1 = money();
  clear(FR);
  check(atWar && near(m1.manpower / m0.manpower, 1.3) && near(m1.money, m0.money), `Conscription (30) at war: manpower ${Math.round(m0.manpower)} → ${Math.round(m1.manpower)}/day`);
  give(FR, { mercantile: 15 });
  const w = money();
  clear(FR);
  check(near(w.money, m0.money), 'Trading companies (15): nothing while at war');
  // Industry: buildings' share grows by the percent.
  const city = state.provinces.find((p) => p.owner === FR && p.isCity && !p.isCapital);
  buildings.setLevel(city.id, 'farm', 2);
  economy.invalidate();
  const b0 = money();
  const built = economy.tally[FR].built.food;
  give(FR, { industry: 25 });
  const b1 = money();
  clear(FR);
  check(built > 0 && Math.abs(b1.food - b0.food - built * 0.25 * (economy.bonus ? economy.bonus(FR) : 1)) < 1e-6, `Industry (25): +${(b1.food - b0.food).toFixed(1)} food from ${built.toFixed(1)} built`);
}

// --- Terror: the enemy's exhaustion -------------------------------------------------------------
{
  const e0 = sim.ai.exhaustion(PR, FR);
  give(FR, { terror: 40 });
  const e1 = sim.ai.exhaustion(PR, FR), mine = sim.ai.exhaustion(FR, PR);
  clear(FR);
  check(e0 > 0 && near(e1 / e0, 1.4) && near(mine, sim.ai.exhaustion(FR, PR)), `Terror (40): Prussian exhaustion ${e0.toFixed(3)} → ${e1.toFixed(3)}`);
  combat.makePeace?.(FR, PR);
}
{
  economy.totalsCache.clear();
  const peace = combat.enemiesOf(FR).length === 0;
  if (peace) {
    const m0 = economy.totals(FR).total.money;
    give(FR, { mercantile: 15 });
    const m1 = economy.totals(FR).total.money;
    clear(FR);
    check(near(m1 / m0, 1.15), `Trading companies (15) at peace: money ${Math.round(m0)} → ${Math.round(m1)}/day`);
  } else check(true, 'Trading companies at peace: skipped (France still at war elsewhere)');
}

console.log(failures ? `\n${failures} signature check(s) FAILED` : '\nall step-16 signature checks passed');
process.exit(failures ? 1 : 0);

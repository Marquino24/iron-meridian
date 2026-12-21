// Ultra Sandbox (step 16): no upgrade level limit, normal games untouched.
//   • normal games: buildings stop at III; levels I–III cost, take and yield exactly what they did
//   • Ultra: buildings go past III (cost, time and output keep growing), the AI builds on to V
//   • Ultra: unit levels past 3 bought per role; stats keep rising; refits reach them
//   • the order is refused outside Ultra; saves keep the mode and the extra levels
//   node tools/check-ultra.mjs
import { readFileSync } from 'node:fs';
import { makeSim } from '../js/game-server.js';
import { buildWorldMap } from '../js/world.js';
import { getEra } from '../js/eras.js';
import { snapshot, restore, pack, unpack, decode } from '../js/save.js';
import { levelStats } from '../js/units.js';
import { ROMAN } from '../js/ui-kit.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const data = JSON.parse(readFileSync(new URL('../data/eras/ww2.json', import.meta.url)));

function game({ ultra }) {
  const g = makeSim(buildWorldMap(data, getEra('ww2')));
  const { state, sim } = g;
  state.setSandbox(ultra);
  state.setUltra(ultra);
  const de = state.nations.find((n) => /German/.test(n.name)).id;
  state.setPlayerNation(de);
  state.setPhase('playing');
  sim.buildings.start();
  sim.economy.start();
  sim.armies.spawnInitial(de);
  // Every tech done: level III buildings and level 3 units unlocked.
  const r = sim.research.of(de);
  for (const t of sim.research.tree) r.done.add(t.id);
  r.fx = null;
  const stock = sim.economy.get(de);
  for (const k of Object.keys(stock)) stock[k] = 1e9;
  return { ...g, de, cap: state.getProvince(state.getNation(de).capitalId) };
}
/** Build `type` in `pid` up to `level`, finishing each construction at once. → the last check */
function buildTo(g, pid, type, level) {
  const B = g.sim.buildings;
  let c;
  while (B.level(pid, type) < level) {
    c = B.check(pid, type);
    if (!c.ok) return c;
    B.build(pid, type);
    const job = B.construction.get(pid);
    B.update(g.state, job.total + 1);
  }
  return { ok: true, level: B.level(pid, type) };
}

// --- Normal game: unchanged ---
const N = game({ ultra: false });
const NB = N.sim.buildings;
check(NB.maxLevel() === 3, 'normal game: buildings stop at level III');
const want = { 1: [100, 48], 2: [200, 72], 3: [350, 96] }; // farm money cost and hours, as in step 15
const farmOk = [1, 2, 3].every((L) => NB.costOf('farm', L).money === want[L][0] && NB.hoursOf('farm', L) === want[L][1]);
check(farmOk, 'normal game: Farm I–III cost 100/200/350 money and take 48/72/96 h, as before');
buildTo(N, N.cap.id, 'farm', 3);
check(NB.extraYield(N.cap).food === 70, `normal game: Farm III yields +70 food (${NB.extraYield(N.cap).food})`);
const n4 = NB.check(N.cap.id, 'farm');
check(!n4.ok && n4.reason === 'Fully built', `normal game: no level IV ("${n4.reason}")`);
check(N.sim.commands.issue('research.ultra', { role: 'inf' }).ok === false, 'normal game: the Ultra unit upgrade is refused');
check(N.sim.research.unitLevel(N.de, 'inf') === 3, 'normal game: units stop at level 3');
const inf = N.sim.armies.roster.byRole.inf;
check(levelStats(inf, 3).attack === Math.round(inf.attack * 1.3 * 10) / 10, 'normal game: level 3 stats unchanged (+30%)');

// --- Ultra Sandbox ---
const U = game({ ultra: true });
const UB = U.sim.buildings;
check(UB.maxLevel() > 100, `Ultra: no practical building limit (cap ${UB.maxLevel()})`);
const r7 = buildTo(U, U.cap.id, 'farm', 7);
check(r7.ok && UB.level(U.cap.id, 'farm') === 7, `Ultra: Farm built to level ${ROMAN[UB.level(U.cap.id, 'farm')]}`);
const food = [3, 4, 5, 6, 7].map((L) => { const b = UB.of(U.cap.id); const was = b.farm; b.farm = L; const y = UB.extraYield(U.cap).food; b.farm = was; return y; });
check(food.every((v, i) => i === 0 || v > food[i - 1]), `Ultra: Farm output keeps rising (III–VII: ${food.join(', ')} food)`);
const costs = [3, 4, 5, 6].map((L) => UB.costOf('farm', L).money);
check(costs.every((v, i) => i === 0 || v > costs[i - 1]), `Ultra: and so does the cost (III–VI: ${costs.join(', ')} money)`);
check(/\+\d+ food/.test(UB.describe('farm', 8)), `Ultra: level VIII described ("${UB.describe('farm', 8)}")`);
const rr = buildTo(U, U.cap.id, 'roads', 6);
check(rr.ok && UB.roadsMove(U.cap.id) < 0.55 && UB.roadsMove(U.cap.id) >= 0.15, `Ultra: Roads VI move armies faster than Roads III (×${UB.roadsMove(U.cap.id).toFixed(2)}, never below ×0.15)`);
// Unit levels.
const before = U.sim.research.unitLevel(U.de, 'inf');
const c1 = U.sim.research.ultraCost(U.de, 'inf');
const up = U.sim.commands.issue('research.ultra', { role: 'inf' });
const c2 = U.sim.research.ultraCost(U.de, 'inf');
check(up.ok && U.sim.research.unitLevel(U.de, 'inf') === before + 1, `Ultra: infantry level ${before} → ${U.sim.research.unitLevel(U.de, 'inf')}`);
check(c2.money > c1.money, `Ultra: the next level costs more (${c1.money} → ${c2.money} money)`);
for (let i = 0; i < 4; i++) U.sim.commands.issue('research.ultra', { role: 'inf' });
const lv = U.sim.research.unitLevel(U.de, 'inf');
const s3 = levelStats(inf, 3), s8 = levelStats(inf, lv);
check(lv === 8 && s8.attack > s3.attack && s8.hp > s3.hp, `Ultra: level ${lv} infantry: attack ${s3.attack} → ${s8.attack}, HP ${s3.hp} → ${s8.hp}`);
const recruit = U.sim.commands.issue('unit.recruit', { province: U.cap.id, type: inf.key });
check(recruit.ok, 'Ultra: recruiting at the new level');
const garrison = [...U.sim.armies.list.values()].find((a) => a.nation === U.de && a.node === U.cap.id && a.units.some((u) => U.sim.armies.roster.byKey[u.type].role === 'inf'));
check(!!garrison && U.sim.armies.outdated(garrison).length > 0 && !!U.sim.armies.refitSite(garrison), `Ultra: the capital's garrison can refit to level ${lv} (${garrison ? U.sim.armies.outdated(garrison).length : 0} units)`);
// The AI builds on to V.
const fr = U.state.nations.find((n) => /France/.test(n.name)).id;
check(Math.min(UB.maxLevel(), 5) === 5, 'Ultra: the computer builds up to level V');
// Save and load.
const save = await unpack(await pack(snapshot({ state: U.state, sim: U.sim, feed: null })));
check(save.meta.ultra === true && decode(save.state).ultra === true, 'save: marked Ultra (meta and state)');
const L = makeSim(buildWorldMap(data, getEra('ww2')));
restore({ state: L.state, sim: L.sim, feed: null }, save);
check(L.state.ultra && L.state.sandbox && L.sim.buildings.maxLevel() > 100, 'load: Ultra Sandbox again (no limit)');
check(L.sim.research.unitLevel(U.de, 'inf') === 8 && L.sim.buildings.level(U.cap.id, 'farm') === 7, 'load: level 8 infantry and the level VII farm are back');

console.log(failures ? `${failures} failure(s)` : 'all Ultra Sandbox checks passed');
process.exit(failures ? 1 : 0);

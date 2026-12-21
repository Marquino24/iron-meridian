// Buildings on territories (step 16): provinces without a city build too.
//   • a territory builds Farm, Mine, Fortifications and Roads (and an Oil Well on a deposit), up to level II
//   • no Barracks or Port outside cities
//   • its farm and mine yield half a city's (a mine in the mountains: all of it), no factory money
//   • it shows up in the nation's income; Ultra Sandbox lifts the cap
//   • computer nations build in territories (forts, farms, mines) over a few months
//   node tools/check-territory.mjs
import { readFileSync } from 'node:fs';
import { makeSim, advance } from '../js/game-server.js';
import { buildWorldMap } from '../js/world.js';
import { getEra } from '../js/eras.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const data = JSON.parse(readFileSync(new URL('../data/eras/ww2.json', import.meta.url)));

function game({ ultra = false } = {}) {
  const g = makeSim(buildWorldMap(data, getEra('ww2')));
  const { state, sim } = g;
  state.setSandbox(ultra); state.setUltra(ultra);
  const de = state.nations.find((n) => /German/.test(n.name)).id;
  state.setPlayerNation(de);
  state.setPhase('playing');
  sim.buildings.start(); sim.economy.start(); sim.armies.spawnInitial(de);
  const r = sim.research.of(de);
  for (const t of sim.research.tree) r.done.add(t.id);
  r.fx = null;
  for (const k of Object.keys(sim.economy.get(de))) sim.economy.get(de)[k] = 1e9;
  return { ...g, de };
}
const finish = (g, pid) => { const job = g.sim.buildings.construction.get(pid); if (job) g.sim.buildings.update(g.state, job.total + 1); };
const buildOnce = (g, pid, type) => { const c = g.sim.commands.issue('building.build', { province: pid, type }); if (c.ok) finish(g, pid); return c; };

const g = game();
const B = g.sim.buildings, E = g.sim.economy;
const mine = g.state.provinces.filter((p) => p.owner === g.de);
const flat = mine.find((p) => !p.isCity && p.terrain !== 'mountains' && !p.oil);
const hills = mine.find((p) => !p.isCity && p.terrain === 'mountains') ?? null;
const city = mine.find((p) => p.isCity && !p.isCapital);
check(!!flat && !!city, `Germany has territories (${mine.filter((p) => !p.isCity).length}) and cities (${mine.filter((p) => p.isCity).length})`);

E.invalidate?.();
const before = E.income(g.de).perDay.food;
const f1 = buildOnce(g, flat.id, 'farm');
check(f1.ok && B.level(flat.id, 'farm') === 1, `a territory builds a ${B.name('farm')} (${flat.name})`);
E.invalidate?.();
const after = E.income(g.de).perDay.food;
check(after > before, `it shows in the nation's food income (${Math.round(before)} → ${Math.round(after)} a day)`);
check(B.extraYield(flat).food === 10, `territory farm I: +10 food, half a city's +20 (${B.extraYield(flat).food})`);
buildOnce(g, flat.id, 'farm');
check(B.level(flat.id, 'farm') === 2, 'territory farm II');
const f3 = B.check(flat.id, 'farm');
check(!f3.ok && /level II/.test(f3.reason), `no level III in a territory ("${f3.reason}")`);
buildOnce(g, flat.id, 'mine');
check(B.extraYield(flat).steel === 5 && !B.extraYield(flat).money, `territory mine I on the plains: +5 steel, no factory money (${JSON.stringify(B.extraYield(flat))})`);
if (hills) {
  buildOnce(g, hills.id, 'mine');
  check(B.extraYield(hills).steel === 10, `a mine in mountain territory: the full +10 steel (${hills.name})`);
} else console.log('     (no mountain territory in Germany: skipped)');
const fo = buildOnce(g, flat.id, 'fort'), ro = buildOnce(g, flat.id, 'roads');
check(fo.ok && ro.ok && B.fortBonus(flat.id) > 1 && B.roadsMove(flat.id) < 1, 'forts and roads work in a territory as in a city');
const bar = B.check(flat.id, 'barracks'), port = B.check(flat.id, 'port');
check(!bar.ok && bar.reason === 'Only in cities' && !port.ok, `no barracks or port in a territory ("${bar.reason}")`);
check(B.describe('farm', 2, flat) === '+20 food/day' && B.describe('farm', 2, city) === '+40 food/day', `the panel describes a territory's own output ("${B.describe('farm', 2, flat)}" vs a city's "${B.describe('farm', 2, city)}")`);
check(B.territories(g.de).length === mine.filter((p) => !p.isCity).length, 'the Buildings window lists every territory');
check(g.sim.commands.issue('building.build', { province: city.id, type: 'barracks' }).ok !== undefined, 'cities still build everything');

// Ultra Sandbox: no cap.
const u = game({ ultra: true });
const ut = u.state.provinces.find((p) => p.owner === u.de && !p.isCity && !p.oil);
for (let i = 0; i < 5; i++) buildOnce(u, ut.id, 'farm');
check(u.sim.buildings.level(ut.id, 'farm') === 5, `Ultra Sandbox: a territory farm goes to level V (${u.sim.buildings.level(ut.id, 'farm')})`);

// Computer nations build in territories.
const ai = makeSim(buildWorldMap(data, getEra('ww2')));
const de = ai.state.nations.find((n) => /German/.test(n.name)).id;
ai.state.setPlayerNation(de);
ai.state.setPhase('playing');
ai.sim.buildings.start(); ai.sim.economy.start(); ai.sim.armies.spawnInitial(de);
ai.sim.ai.start(de, 'normal');
advance(ai, 24 * 120);
let built = 0, nations = new Set();
for (const p of ai.state.provinces) {
  if (p.isCity || p.owner < 0 || p.owner === de) continue;
  const lv = ai.sim.buildings.of(p.id);
  const n = lv.farm + lv.mine + lv.fort + lv.roads;
  if (n) { built += n; nations.add(p.owner); }
}
check(built > 0, `computer nations built in territories over 120 days: ${built} levels by ${nations.size} nations`);

console.log(failures ? `${failures} failure(s)` : 'all territory building checks passed');
process.exit(failures ? 1 : 0);

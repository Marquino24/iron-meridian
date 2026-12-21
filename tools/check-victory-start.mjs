// No era starts already won: in every era the Victory Points target is above
// the largest nation's points on day one (step 16: Alexander's empire held 25
// of a 13-point target), and the game runs a day without ending.
//   node tools/check-victory-start.mjs
import { simulate } from './sim-ai.mjs';
import { ERAS } from '../js/eras.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
for (const era of ERAS) {
  const r = simulate(era, { months: 0.04, quiet: true });
  const v = r.victory ?? r.sim?.victory;
  const best = v.scores[0];
  const name = r.state.getNation(best.id).shortName;
  check(best.points < v.target && !v.over, `${era.id.padEnd(9)} target ${v.target}, largest start ${name} ${best.points} points`);
}
console.log(failures ? `\n${failures} victory check(s) FAILED` : '\nall victory start checks passed');
process.exit(failures ? 1 : 0);

// Multiplayer alliance groups and friends (step 16), headless.
//   • the local rules (js/mp-local-social.js, the demo lobby's copy of
//     docs/supabase-multiplayer-16.sql): member limit, open / closed with
//     invitations, join a random open alliance, one per game, leaving
//   • the real tick (js/game-server.js) makes members allied with each other,
//     refuses to break that alliance or declare war inside the group, keeps it
//     through a save, and ends exactly those alliances when someone leaves
//   • friends: request by name, accept, decline, remove, games listed, tagged
//     in a game, and being friends is not a treaty: a friend can be attacked
//   node tools/check-mp-alliances.mjs
import { readFileSync } from 'node:fs';
import { tickGame, fromB64 } from '../js/game-server.js';
import { LocalStore, memoryBacking } from '../js/mp-local-store.js';
import { unpack, decode } from '../js/save.js';
import * as Social from '../js/mp-local-social.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const refused = (fn, pattern, label) => {
  try { fn(); check(false, `${label}: should have been refused`); } catch (err) { check(pattern.test(err.message), `refused: ${label} ("${err.message}")`); }
};
const mapData = async (era) => JSON.parse(readFileSync(new URL(`../data/eras/${era}.json`, import.meta.url)));
const eraJson = await mapData('ww2');
const nation = (name) => eraJson.nations.findIndex((n) => n.name === name);
const DE = nation('German Reich'), FR = nation('France'), IT = nation('Kingdom of Italy'), UK = nation('United Kingdom');
const MIN = 60000;
let now = Date.UTC(2026, 11, 1, 12);
const iso = (t) => new Date(t).toISOString();

const backing = memoryBacking({
  games: [{ id: 'g1', name: 'Alliances', era: 'ww2', minutes_per_day: 4, max_players: 10, status: 'running', inactive_days: 7, proposal_hours: 12, tick: 0, ticked_at: null },
    { id: 'g2', name: 'Other game', era: 'napoleon', minutes_per_day: 4, max_players: 10, status: 'open', tick: 0 }],
  players: [
    { game_id: 'g1', user_id: 'ada', nation_id: DE, last_seen: iso(now), ai_controlled: false },
    { game_id: 'g1', user_id: 'bea', nation_id: FR, last_seen: iso(now), ai_controlled: false },
    { game_id: 'g1', user_id: 'cyd', nation_id: IT, last_seen: iso(now), ai_controlled: false },
    { game_id: 'g1', user_id: 'dov', nation_id: UK, last_seen: iso(now), ai_controlled: false },
    { game_id: 'g2', user_id: 'bea', nation_id: 3, last_seen: iso(now), ai_controlled: false },
  ],
  names: { ada: 'Ada', bea: 'Bea', cyd: 'Cyd', dov: 'Dov', eve: 'Eve' },
});
const store = new LocalStore(backing, mapData);
const edit = (fn) => { const d = store.db(); const r = fn(d); backing.save(d); return r; };
const view = async (n) => decode((await unpack(fromB64(store.view('g1', n).state))).state);
const tick = async (mins = 5) => { now += mins * MIN; return tickGame(store, 'g1', { now }); };
const send = (user, n, kind, payload) => store.send('g1', user, n, kind, payload);
const cmd = (c) => store.db().commands.find((x) => x.id === c.id);
const allied = (d, a, b) => new Map(d.diplomacy.treaties).get(a < b ? `${a}:${b}` : `${b}:${a}`)?.has?.('alliance') ?? false;

// --- 1. Rules ---------------------------------------------------------------------------
const ent = edit((d) => Social.createCoalition(d, 'g1', 'ada', ' Entente ', 99, true, 3));
check(store.db().coalitions[0].max_members === 3 && store.db().coalitions[0].name === 'Entente', 'Ada creates the open alliance "Entente": limit capped at the server\'s 3, name trimmed');
refused(() => edit((d) => Social.createCoalition(d, 'g1', 'ada', 'Second')), /already in an alliance/, 'a second alliance in the same game');
refused(() => edit((d) => Social.createCoalition(d, 'g1', 'bea', 'ENTENTE')), /already exists/, 'a duplicate name');
refused(() => edit((d) => Social.createCoalition(d, 'g1', 'eve', 'Outsiders')), /not a player/, 'someone outside the game');
check(edit((d) => Social.joinRandomCoalition(d, 'g1', 'bea')) === ent, 'Bea joins a random open alliance: Entente');
const axis = edit((d) => Social.createCoalition(d, 'g1', 'cyd', 'Axis', 2, false));
refused(() => edit((d) => Social.joinCoalition(d, axis, 'dov')), /invitation only/, 'Dov joining the closed Axis uninvited');
refused(() => edit((d) => Social.inviteToCoalition(d, axis, 'dov', UK)), /Only members/, 'a non-member inviting');
edit((d) => Social.inviteToCoalition(d, axis, 'cyd', UK));
check(Social.gameCoalitions(store.db(), 'g1', 'dov').find((c) => c.id === axis).invited, 'Dov sees his invitation to Axis');
edit((d) => Social.joinCoalition(d, axis, 'dov'));
let list = Social.gameCoalitions(store.db(), 'g1', 'ada');
check(list.length === 2 && list.find((c) => c.id === axis).nations.join() === [IT, UK].sort((a, b) => a - b).join(), 'game_coalitions: Entente (Ada, Bea) and Axis (Cyd, Dov)');
check(Social.gameCoalitions(store.db(), 'g1', 'eve').length === 0, 'someone outside the game sees no alliances');
refused(() => edit((d) => Social.joinRandomCoalition(d, 'g1', 'dov')), /already in an alliance/, 'Dov joining a second one');

// --- 2. The tick allies members ---------------------------------------------------------
let r = await tickGame(store, 'g1', { now });
check(r.tick === 1, 'world set up');
let v = await view(DE);
check(allied(v, DE, FR), 'after the tick: Germany (Ada) and France (Bea) are allied (Entente)');
check(allied(v, IT, UK), 'Italy (Cyd) and the UK (Dov) are allied (Axis)');
check(!allied(v, DE, IT), 'no alliance between the two groups');
check(new Map(v.diplomacy.coalitions).size === 2, 'the view carries both alliance groups');
const cancel = send('ada', DE, 'treaty.cancel', { nation: FR, type: 'alliance' });
const war = send('bea', FR, 'war.declare', { target: DE });
await tick();
check(cmd(cancel).status === 'rejected' && /alliance group/.test(cmd(cancel).result), `ending the group's alliance in game: "${cmd(cancel).result}"`);
check(cmd(war).status === 'rejected' && /alliance group/.test(cmd(war).result), `war on an alliance mate: "${cmd(war).result}"`);

// --- 3. Friends: no treaty, so an alliance mate can attack a friend -------------------------
check(edit((d) => Social.friendRequest(d, 'ada', 'cyd')) === 'requested', 'Ada asks Cyd to be friends (name in any case)');
refused(() => edit((d) => Social.friendRequest(d, 'ada', 'Cyd')), /Already/, 'asking twice');
refused(() => edit((d) => Social.friendRequest(d, 'ada', 'Ada')), /That is you/, 'asking yourself');
refused(() => edit((d) => Social.friendRequest(d, 'ada', 'Zed')), /No player/, 'an unknown name');
check(Social.myFriends(store.db(), 'cyd')[0].status === 'incoming', 'Cyd sees Ada\'s request');
edit((d) => Social.friendAnswer(d, 'cyd', 'ada', true));
check(Social.myFriends(store.db(), 'ada')[0].status === 'friend', 'Cyd accepts');
check(Social.gameFriends(store.db(), 'g1', 'ada').join() === String(IT), 'Ada\'s friend Cyd is tagged on Italy in this game');
check(edit((d) => Social.friendRequest(d, 'bea', 'cyd')) === 'requested' && (edit((d) => Social.friendRequest(d, 'cyd', 'bea')) === 'accepted'), 'asking back someone who asked you makes you friends');
const fb = Social.myFriends(store.db(), 'cyd').find((f) => f.user_id === 'bea');
check(fb.games.some((g) => g.id === 'g2' && g.nation_id === 3), 'Cyd sees the other game his friend Bea is in (to join her)');
edit((d) => Social.friendRequest(d, 'eve', 'dov'));
edit((d) => Social.friendAnswer(d, 'dov', 'eve', false));
check(Social.myFriends(store.db(), 'eve').length === 0, 'Dov declines Eve: the request is gone');
const beaWar = send('bea', FR, 'war.declare', { target: IT });
await tick();
check(cmd(beaWar).status === 'applied', `Bea (Entente) declares war on Italy, her ally Ada's friend: ${cmd(beaWar).status} (friendship is not a treaty)`);
v = await view(DE);
check(allied(v, DE, FR), 'Ada and Bea are still allied');
edit((d) => Social.unfriend(d, 'cyd', 'ada'));
check(Social.gameFriends(store.db(), 'g1', 'ada').length === 0, 'Cyd removes Ada: no friend tag any more');

// --- 4. Leaving ends exactly the group's alliances ----------------------------------------------
edit((d) => Social.leaveCoalition(d, 'g1', 'dov'));
await tick();
v = await view(UK);
check(!allied(v, IT, UK), 'Dov leaves Axis: Italy and the UK are no longer allied');
check(new Map(v.diplomacy.coalitions).size === 2 && Social.gameCoalitions(store.db(), 'g1', 'cyd').find((c) => c.id === axis).nations.join() === String(IT), 'Axis keeps Cyd alone (still listed)');
refused(() => edit((d) => Social.leaveCoalition(d, 'g1', 'dov')), /not in an alliance/, 'leaving twice');
edit((d) => Social.leaveCoalition(d, 'g1', 'cyd'));
check(!store.db().coalitions.some((c) => c.id === axis), 'the last member leaves: Axis is gone');
// Fill Entente to its limit of 3 with Cyd; then Dov finds no room.
edit((d) => Social.joinCoalition(d, ent, 'cyd'));
await tick();
v = await view(DE);
check(!allied(v, FR, IT) && allied(v, DE, IT), 'Cyd joins Entente while at war with Bea: allied with Ada, Bea and Cyd stay at war until peace');
refused(() => edit((d) => Social.joinCoalition(d, ent, 'dov')), /full \(3 members\)/, 'joining a full alliance');
refused(() => edit((d) => Social.joinRandomCoalition(d, 'g1', 'dov')), /No open alliance has room/, 'a random join with no room');
edit((d) => { d.players = d.players.filter((p) => !(p.game_id === 'g1' && p.user_id === 'ada')); Social.dropFromAlliances(d, 'g1', 'ada'); });
await tick();
v = await view(FR);
check(!allied(v, DE, IT), 'Ada leaves the game: she leaves Entente and its alliances end');
check(Social.gameCoalitions(store.db(), 'g1', 'bea')[0].nations.length === 2, 'Entente keeps Bea and Cyd');

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall alliance and friends checks passed');

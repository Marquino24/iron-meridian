/**
 * mp-local-social.js — Chat, roster, mute, events and push devices on a plain
 * JSON "database" (step 14): the demo lobby (js/lobby.js, localStorage) and the
 * browser tests' fake Supabase (tools/e2e/mock-supabase.js) use these. They
 * follow docs/supabase-multiplayer-14.sql, which is the real thing (and is
 * tested on Postgres by supabase/test/multiplayer-14.sql).
 *
 * db = { games, players, chat: [], events: [], pushSubs: [], names: { userId: displayName } }
 * Each function takes the db and the caller's user id, changes db in place and
 * returns a result or throws an Error with the same message as the SQL.
 */

import { clean, CHAT } from './chat-filter.js';

const seatOf = (db, g, me) => db.players.find((p) => p.game_id === g && p.user_id === me);
const prep = (db) => { db.chat ??= []; db.events ??= []; db.pushSubs ??= []; db.names ??= {}; return db; };

/** game_roster(g) */
export function roster(db, g, me, { owner = false } = {}) {
  prep(db);
  const game = db.games.find((x) => x.id === g);
  if (!game || (!seatOf(db, g, me) && !owner)) return [];
  return db.players.filter((p) => p.game_id === g).sort((a, b) => a.nation_id - b.nation_id).map((p) => ({
    nation_id: p.nation_id, name: db.names[p.user_id] || 'Player', me: p.user_id === me, creator: p.user_id === game.created_by,
    muted: !!p.chat_muted, ai_controlled: !!p.ai_controlled, last_seen: p.last_seen,
  }));
}

/** The messages `me` may read (the RLS policy), oldest first. */
export function readChat(db, g, me, { after = 0, limit = 100 } = {}) {
  prep(db);
  const seat = seatOf(db, g, me);
  if (!seat) return [];
  const rows = db.chat.filter((m) => m.game_id === g && m.id > after && (m.channel === 'global' || m.recipients?.includes(seat.nation_id)));
  return rows.slice(-limit);
}

/** send_chat(g, ch, msg, to_nation) */
export function sendChat(db, g, me, ch, msg, to = null, now = Date.now()) {
  prep(db);
  const game = db.games.find((x) => x.id === g);
  const seat = seatOf(db, g, me);
  if (!game || !seat) throw new Error('You are not a player in this game.');
  if (seat.chat_muted) throw new Error('You are muted in this game.');
  let txt = String(msg ?? '').trim();
  if (!txt) throw new Error('Write something first.');
  if (txt.length > CHAT.maxLength) throw new Error(`Messages are at most ${CHAT.maxLength} characters.`);
  const mine = db.chat.filter((m) => m.sender === me);
  if (mine.filter((m) => now - Date.parse(m.created_at) < 10000).length >= CHAT.per10s) throw new Error(`Slow down: at most ${CHAT.per10s} messages in 10 seconds.`);
  if (mine.filter((m) => now - Date.parse(m.created_at) < 60000).length >= CHAT.perMinute) throw new Error(`Slow down: at most ${CHAT.perMinute} messages a minute.`);
  let recipients = null;
  if (ch === 'dm') {
    if (to == null || to === seat.nation_id || !db.players.some((p) => p.game_id === g && p.nation_id === to)) throw new Error('They are not a player in this game.');
    recipients = [seat.nation_id, to];
  } else if (ch === 'allies') {
    const seated = new Set(db.players.filter((p) => p.game_id === g).map((p) => p.nation_id));
    const allies = (game.alliances ?? []).filter(([a, b]) => a === seat.nation_id || b === seat.nation_id).map(([a, b]) => (a === seat.nation_id ? b : a)).filter((n) => seated.has(n));
    if (!allies.length) throw new Error('You have no allies among the players.');
    recipients = [seat.nation_id, ...new Set(allies)].sort((a, b) => a - b);
  } else if (ch !== 'global') throw new Error('Unknown channel.');
  if (game.chat_filter) txt = clean(txt);
  const row = { id: (db.chat.at(-1)?.id ?? 0) + 1, game_id: g, channel: ch, sender: me, nation_id: seat.nation_id, recipients, body: txt, created_at: new Date(now).toISOString() };
  db.chat.push(row);
  // Keep the newest 500 per game (the SQL keeps 30 days).
  const of = db.chat.filter((m) => m.game_id === g);
  if (of.length > 500) { const drop = new Set(of.slice(0, of.length - 500)); db.chat = db.chat.filter((m) => !drop.has(m)); }
  return row;
}

/** mute_player(g, nation, mute): the creator or an owner. */
export function mute(db, g, me, nation, on, { owner = false } = {}) {
  const game = db.games.find((x) => x.id === g);
  if (!owner && game?.created_by !== me) throw new Error('Only the game\'s creator can mute players.');
  const p = db.players.find((x) => x.game_id === g && x.nation_id === nation);
  if (!p) throw new Error('No such player in this game.');
  p.chat_muted = !!on;
}

/** The caller's events after an id (RLS: their nation's only). */
export function readEvents(db, g, me, after = 0) {
  prep(db);
  const seat = seatOf(db, g, me);
  return seat ? db.events.filter((e) => e.game_id === g && e.nation_id === seat.nation_id && e.id > after) : [];
}

export function markRead(db, g, me, id) {
  const seat = seatOf(db, g, me);
  if (seat) seat.read_events_to = Math.max(seat.read_events_to ?? 0, id);
}

export function savePush(db, me, sub) {
  prep(db);
  db.pushSubs = db.pushSubs.filter((s) => s.endpoint !== sub.endpoint);
  db.pushSubs.push({ ...sub, user_id: me, created_at: new Date().toISOString() });
}
export function dropPush(db, me, endpoint) { prep(db); db.pushSubs = db.pushSubs.filter((s) => !(s.endpoint === endpoint && s.user_id === me)); }

// --- Alliance groups and friends (step 16, docs/supabase-multiplayer-16.sql) ---------------------
// db.coalitions [{ id, game_id, name, max_members, open, created_by, created_at }],
// db.coalitionMembers [{ coalition_id, game_id, user_id, nation_id }], db.coalitionInvites
// [{ coalition_id, user_id, invited_by }], db.friendships [{ requester, addressee, status, created_at }].

export const COALITION_MAX = 8;
const prepAlliance = (db) => { db.coalitions ??= []; db.coalitionMembers ??= []; db.coalitionInvites ??= []; db.friendships ??= []; db.names ??= {}; return db; };
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2)}`);

function allianceSeat(db, g, me) {
  const game = db.games.find((x) => x.id === g);
  if (!game) throw new Error('No such game.');
  if (game.status === 'finished') throw new Error('This game is over.');
  const seat = seatOf(db, g, me);
  if (!seat) throw new Error('You are not a player in this game.');
  return seat.nation_id;
}
const inOne = (db, g, me) => db.coalitionMembers.some((m) => m.game_id === g && m.user_id === me);
const already = () => new Error('You are already in an alliance in this game: leave it first.');
const membersOf = (db, c) => db.coalitionMembers.filter((m) => m.coalition_id === c);

/** create_coalition(g, name, max, open) → id */
export function createCoalition(db, g, me, name, max = null, open = true, cap = COALITION_MAX) {
  prepAlliance(db);
  const n = allianceSeat(db, g, me);
  if (inOne(db, g, me)) throw already();
  const nm = String(name ?? '').trim();
  if (nm.length < 1 || nm.length > 30) throw new Error('Give the alliance a name of 1 to 30 characters.');
  if (db.coalitions.some((c) => c.game_id === g && c.name.trim().toLowerCase() === nm.toLowerCase())) throw new Error('An alliance with that name already exists in this game.');
  const c = { id: newId(), game_id: g, name: nm, max_members: Math.max(2, Math.min(Number(max) || cap, cap)), open: open !== false, created_by: me, created_at: new Date().toISOString() };
  db.coalitions.push(c);
  db.coalitionMembers.push({ coalition_id: c.id, game_id: g, user_id: me, nation_id: n });
  return c.id;
}

export function joinCoalition(db, c, me) {
  prepAlliance(db);
  const co = db.coalitions.find((x) => x.id === c);
  if (!co) throw new Error('No such alliance.');
  const n = allianceSeat(db, co.game_id, me);
  if (inOne(db, co.game_id, me)) throw already();
  if (!co.open && !db.coalitionInvites.some((i) => i.coalition_id === c && i.user_id === me)) throw new Error('This alliance is invitation only.');
  if (membersOf(db, c).length >= co.max_members) throw new Error(`This alliance is full (${co.max_members} members).`);
  db.coalitionMembers.push({ coalition_id: c, game_id: co.game_id, user_id: me, nation_id: n });
  db.coalitionInvites = db.coalitionInvites.filter((i) => !(i.coalition_id === c && i.user_id === me));
}

export function joinRandomCoalition(db, g, me, rnd = Math.random) {
  prepAlliance(db);
  allianceSeat(db, g, me);
  if (inOne(db, g, me)) throw already();
  const open = db.coalitions.filter((c) => c.game_id === g && c.open && membersOf(db, c.id).length < c.max_members);
  if (!open.length) throw new Error('No open alliance has room in this game: create one.');
  const c = open[Math.floor(rnd() * open.length)].id;
  joinCoalition(db, c, me);
  return c;
}

export function leaveCoalition(db, g, me) {
  prepAlliance(db);
  const m = db.coalitionMembers.find((x) => x.game_id === g && x.user_id === me);
  if (!m) throw new Error('You are not in an alliance in this game.');
  db.coalitionMembers = db.coalitionMembers.filter((x) => x !== m);
  if (!membersOf(db, m.coalition_id).length) db.coalitions = db.coalitions.filter((c) => c.id !== m.coalition_id);
}

/** Leaving a game leaves its alliance (the SQL trigger on game_players). */
export function dropFromAlliances(db, g, user) {
  prepAlliance(db);
  const mine = new Set(db.coalitions.filter((c) => c.game_id === g).map((c) => c.id));
  db.coalitionMembers = db.coalitionMembers.filter((m) => !(m.game_id === g && m.user_id === user));
  db.coalitionInvites = db.coalitionInvites.filter((i) => !(mine.has(i.coalition_id) && i.user_id === user));
  db.coalitions = db.coalitions.filter((c) => c.game_id !== g || membersOf(db, c.id).length);
}

export function inviteToCoalition(db, c, me, nation) {
  prepAlliance(db);
  const co = db.coalitions.find((x) => x.id === c);
  if (!co) throw new Error('No such alliance.');
  allianceSeat(db, co.game_id, me);
  if (!membersOf(db, c).some((m) => m.user_id === me)) throw new Error('Only members can invite.');
  const target = db.players.find((p) => p.game_id === co.game_id && p.nation_id === nation);
  if (!target) throw new Error('They are not a player in this game.');
  if (membersOf(db, c).some((m) => m.user_id === target.user_id)) throw new Error('They are already in this alliance.');
  if (!db.coalitionInvites.some((i) => i.coalition_id === c && i.user_id === target.user_id)) db.coalitionInvites.push({ coalition_id: c, user_id: target.user_id, invited_by: me });
}

/** game_coalitions(g) */
export function gameCoalitions(db, g, me) {
  prepAlliance(db);
  if (!seatOf(db, g, me)) return [];
  return db.coalitions.filter((c) => c.game_id === g).map((c) => ({
    id: c.id, name: c.name, max_members: c.max_members, open: c.open,
    nations: membersOf(db, c.id).map((m) => m.nation_id).sort((a, b) => a - b),
    mine: membersOf(db, c.id).some((m) => m.user_id === me),
    invited: db.coalitionInvites.some((i) => i.coalition_id === c.id && i.user_id === me),
  }));
}

/** friend_request(name) → 'requested' | 'accepted' */
export function friendRequest(db, me, name) {
  prepAlliance(db);
  const want = String(name ?? '').trim().toLowerCase();
  const hits = Object.entries(db.names).filter(([, n]) => String(n).trim().toLowerCase() === want).map(([u]) => u);
  if (!hits.length) throw new Error('No player with that name.');
  if (hits.length > 1) throw new Error('Several players share that name: ask them to change theirs.');
  const other = hits[0];
  if (other === me) throw new Error('That is you.');
  const f = db.friendships;
  if (f.some((x) => (x.requester === me && x.addressee === other) || (x.requester === other && x.addressee === me && x.status === 'accepted'))) throw new Error('Already asked or already friends.');
  const theirs = f.find((x) => x.requester === other && x.addressee === me);
  if (theirs) { theirs.status = 'accepted'; return 'accepted'; }
  f.push({ requester: me, addressee: other, status: 'pending', created_at: new Date().toISOString() });
  return 'requested';
}

export function friendAnswer(db, me, other, accept) {
  prepAlliance(db);
  const r = db.friendships.find((x) => x.requester === other && x.addressee === me && x.status === 'pending');
  if (!r) throw new Error('No such friend request.');
  if (accept) r.status = 'accepted'; else db.friendships = db.friendships.filter((x) => x !== r);
}

export function unfriend(db, me, other) {
  prepAlliance(db);
  db.friendships = db.friendships.filter((x) => !((x.requester === me && x.addressee === other) || (x.requester === other && x.addressee === me)));
}

/** my_friends() */
export function myFriends(db, me) {
  prepAlliance(db);
  const order = { friend: 0, incoming: 1, outgoing: 2 };
  return db.friendships.filter((f) => f.requester === me || f.addressee === me).map((f) => {
    const other = f.requester === me ? f.addressee : f.requester;
    const status = f.status === 'accepted' ? 'friend' : f.requester === me ? 'outgoing' : 'incoming';
    const games = status !== 'friend' ? [] : db.players.filter((p) => p.user_id === other).map((p) => ({ p, g: db.games.find((x) => x.id === p.game_id) }))
      .filter(({ g }) => g && ['open', 'running', 'paused'].includes(g.status)).map(({ p, g }) => ({ id: g.id, name: g.name, era: g.era, status: g.status, nation_id: p.nation_id }));
    return { user_id: other, name: db.names[other] || 'Player', status, games };
  }).sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
}

/** game_friends(g) → nation ids your friends play in g */
export function gameFriends(db, g, me) {
  prepAlliance(db);
  if (!seatOf(db, g, me)) return [];
  const friends = new Set(db.friendships.filter((f) => f.status === 'accepted' && (f.requester === me || f.addressee === me)).map((f) => (f.requester === me ? f.addressee : f.requester)));
  return db.players.filter((p) => p.game_id === g && friends.has(p.user_id)).map((p) => p.nation_id).sort((a, b) => a - b);
}

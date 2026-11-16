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

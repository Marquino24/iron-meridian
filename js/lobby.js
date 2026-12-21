/**
 * lobby.js — Multiplayer data (steps 11A–11B): the lobby (create, list, join,
 * leave, start, pause) and, once in a game, its view, orders and ticks.
 * Two backends with the same methods:
 *   SupabaseLobby  the real tables (docs/supabase-multiplayer*.sql) through the
 *                  signed-in user's client (row-level security decides) and the
 *                  tick Edge Function (supabase/functions/tick)
 *   DemoLobby      this browser only (the claude.ai preview and localhost): the
 *                  game server (js/game-server.js) runs right here, its tables
 *                  in localStorage, so the whole flow can be tried
 */

import { tickGame } from './game-server.js';
import { LocalStore } from './mp-local-store.js';
import { loadEraData } from './eras.js';
import * as Social from './mp-local-social.js';

/** Speeds offered when creating a game: real minutes per game day. */
export const SPEEDS = [
  { minutes: 2, label: 'Fast · 1 game day per 2 min' },
  { minutes: 4, label: 'Standard · 1 day per 4 min' },
  { minutes: 10, label: 'Relaxed · 1 day per 10 min' },
  { minutes: 30, label: 'Slow · 1 day per 30 min' },
];
/** Days without signing in before a player's nation is handed to the computer. */
export const INACTIVE_DAYS = [1, 3, 7, 14];
/** How long a proposal between players waits for an answer (hours). */
export const PROPOSAL_HOURS = [6, 12, 24, 48, 72];

const notSetUp = (e) => /PGRST20[25]|schema cache|does not exist/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`);
function check({ data, error }) {
  if (error) {
    throw new Error(notSetUp(error)
      ? 'The multiplayer tables aren\'t set up yet. (Owner: run docs/supabase-multiplayer.sql and docs/supabase-multiplayer-11b.sql in the Supabase SQL editor.)'
      : error.message);
  }
  return data;
}

export class SupabaseLobby {
  constructor(auth) {
    this.auth = auth;
    this.tickCooldownMs = 21000; // tick_cooldown_seconds (20) in docs/supabase-multiplayer-11b.sql, plus a second
  }
  get db() { return this.auth.client; }
  get me() { return this.auth.user?.id; }

  /** Games to show: open, running and paused ones, and finished games I played. */
  async list() { return check(await this.db.rpc('open_games')) ?? []; }

  async create({ name, era, mapSeed, minutesPerDay, maxPlayers, inactiveDays = 7, chatFilter = false, proposalHours = 24 }) {
    const row = { name, era, map_seed: era === 'fictional' ? mapSeed : null, minutes_per_day: minutesPerDay, max_players: maxPlayers, inactive_days: inactiveDays };
    const r = await this.db.from('games').insert({ ...row, chat_filter: chatFilter, proposal_hours: proposalHours }).select().single();
    // Before docs/supabase-multiplayer-14.sql has run, those two columns don't exist yet: create the game without them.
    if (r.error && /chat_filter|proposal_hours|PGRST204/.test(`${r.error.code ?? ''} ${r.error.message ?? ''}`)) return check(await this.db.from('games').insert(row).select().single());
    return check(r);
  }

  async taken(gameId) { return check(await this.db.rpc('taken_nations', { g: gameId })) ?? []; }
  async seat(gameId) { return check(await this.db.from('game_players').select('*').eq('game_id', gameId).eq('user_id', this.me).maybeSingle()); }
  async join(gameId, nationId) { check(await this.db.from('game_players').insert({ game_id: gameId, user_id: this.me, nation_id: nationId })); }
  async leave(gameId) { check(await this.db.from('game_players').delete().eq('game_id', gameId).eq('user_id', this.me)); }

  /** Start (open → running), pause, resume, end: creator or owner. */
  async setStatus(gameId, status) {
    check(await this.db.from('games').update({ status }).eq('id', gameId));
    const g = await this.game(gameId);
    if (g?.status !== status) throw new Error('Only the game\'s creator can do that.');
    return g;
  }

  // --- In a game ---

  async game(gameId) {
    const g = check(await this.db.from('games').select('*').eq('id', gameId).maybeSingle());
    return g && { ...g, created_by_me: g.created_by === this.me };
  }
  /**
   * My nation's view (fog of war; row-level security returns only mine). Owners
   * may read every nation's view, so ask for this nation's by name.
   */
  async view(gameId, nation) {
    let q = this.db.from('game_views').select('tick, state, nation_id').eq('game_id', gameId);
    if (nation != null && nation >= 0) q = q.eq('nation_id', nation);
    return check(await q.maybeSingle());
  }
  async send(gameId, nation, kind, payload) {
    return check(await this.db.from('game_commands').insert({ game_id: gameId, nation_id: nation, kind, payload }).select('id').single());
  }
  async myCommands(gameId) {
    return check(await this.db.from('game_commands').select('id, kind, status, result').eq('game_id', gameId).eq('user_id', this.me).order('id', { ascending: false }).limit(30));
  }
  /** Ask for an on-demand tick (rate-limited per game by the server). */
  async requestTick(gameId) {
    const { data, error } = await this.db.functions.invoke('tick', { body: { game: gameId } });
    if (error) throw new Error(error.message);
    return data;
  }
  /** Realtime: new ticks, my orders' results and new chat messages (row-level security filters them). → unsubscribe */
  subscribe(gameId, cb) {
    const ch = this.db.channel(`mp-${gameId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'games', filter: `id=eq.${gameId}` }, () => cb('game'))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'game_commands', filter: `game_id=eq.${gameId}` }, () => cb('commands'))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'game_chat', filter: `game_id=eq.${gameId}` }, (e) => cb('chat', e.new))
      .subscribe();
    return () => this.db.removeChannel(ch);
  }
  async touch(gameId) { check(await this.db.from('game_players').update({ last_seen: new Date().toISOString() }).eq('game_id', gameId).eq('user_id', this.me)); }

  // --- Step 14: players, chat, events, push ---

  async roster(gameId) { return check(await this.db.rpc('game_roster', { g: gameId })) ?? []; }
  /** Messages addressed to me, oldest first (the newest 100, or those after an id). */
  async chat(gameId, after = 0) {
    const rows = check(await this.db.from('game_chat').select('id, channel, nation_id, recipients, body, created_at').eq('game_id', gameId).gt('id', after).order('id', { ascending: false }).limit(100)) ?? [];
    return rows.reverse();
  }
  async sendChat(gameId, channel, body, to = null) {
    const rows = check(await this.db.rpc('send_chat', { g: gameId, ch: channel, msg: body, to_nation: to }));
    return Array.isArray(rows) ? rows[0] : rows;
  }
  async mute(gameId, nation, on) { check(await this.db.rpc('mute_player', { g: gameId, nation, mute: on })); }
  /** Creator settings during the game: chat_filter, proposal_hours. */
  async setGame(gameId, cols) {
    check(await this.db.from('games').update(cols).eq('id', gameId));
    const g = await this.game(gameId);
    if (Object.entries(cols).some(([k, v]) => g?.[k] !== v)) throw new Error('Only the game\'s creator can change that.');
    return g;
  }
  async events(gameId, after = 0) {
    return check(await this.db.from('game_events').select('id, tick, kind, text, data, game_time, created_at').eq('game_id', gameId).gt('id', after).order('id').limit(200)) ?? [];
  }
  async markRead(gameId, id) { check(await this.db.from('game_players').update({ read_events_to: id }).eq('game_id', gameId).eq('user_id', this.me)); }
  async pushKey() { return check(await this.db.rpc('push_public_key')); }
  async savePush(sub) { check(await this.db.rpc('save_push', { ep: sub.endpoint, key: sub.p256dh, secret: sub.auth, agent: navigator.userAgent })); }
  async dropPush(endpoint) { check(await this.db.from('push_subscriptions').delete().eq('endpoint', endpoint)); }

  // --- Step 16: alliance groups and friends (docs/supabase-multiplayer-16.sql) ---
  async coalitions(gameId) { return check(await this.db.rpc('game_coalitions', { g: gameId })) ?? []; }
  async createCoalition(gameId, name, max, open) { return check(await this.db.rpc('create_coalition', { g: gameId, cname: name, max_members: max, is_open: open })); }
  async joinCoalition(id) { check(await this.db.rpc('join_coalition', { c: id })); }
  async joinRandomCoalition(gameId) { return check(await this.db.rpc('join_random_coalition', { g: gameId })); }
  async leaveCoalition(gameId) { check(await this.db.rpc('leave_coalition', { g: gameId })); }
  async inviteToCoalition(id, nation) { check(await this.db.rpc('invite_to_coalition', { c: id, nation })); }
  async friends() { return check(await this.db.rpc('my_friends')) ?? []; }
  async friendRequest(name) { return check(await this.db.rpc('friend_request', { fname: name })); }
  async friendAnswer(user, accept) { check(await this.db.rpc('friend_answer', { other: user, accept })); }
  async unfriend(user) { check(await this.db.rpc('unfriend', { other: user })); }
  async gameFriends(gameId) { return (check(await this.db.rpc('game_friends', { g: gameId })) ?? []).map((r) => r.nation_id ?? r); }
}

/**
 * Demo: everything in this browser. The schedule is a timer that ticks a
 * running game every minute while it's open (the real one ticks every few
 * minutes whether anyone is online or not).
 */
export class DemoLobby {
  constructor({ user = 'demo-owner', key = 'im:demo-mp', tickEveryMs = 60000 } = {}) {
    this.demo = true;
    this.me = user;
    this.key = key;
    this.tickEveryMs = tickEveryMs;
    this.tickCooldownMs = 5500;
    this.lastOnDemand = new Map();
    this.store = new LocalStore({ load: () => this.load(), save: (d) => this.save(d) }, (era) => loadEraData(era));
  }

  load() {
    try {
      const v = JSON.parse(localStorage.getItem(this.key));
      if (v?.games) return v;
    } catch { /* ignore */ }
    const t = Date.now();
    return {
      games: [
        { id: 'demo-g1', name: '[Sample] Europe 1939', era: 'ww2', map_seed: null, minutes_per_day: 4, max_players: 12, inactive_days: 7, status: 'open', created_by: 'demo-x1', created_at: new Date(t - 36e5 * 3).toISOString(), tick: 0 },
        { id: 'demo-g2', name: '[Sample] Fictional league', era: 'fictional', map_seed: 'LOBBY-7', minutes_per_day: 2, max_players: 6, inactive_days: 7, status: 'open', created_by: 'demo-x2', created_at: new Date(t - 36e5).toISOString(), tick: 0 },
      ],
      players: [
        { game_id: 'demo-g1', user_id: 'demo-x1', nation_id: 13, last_seen: new Date(t).toISOString(), ai_controlled: false },
        { game_id: 'demo-g1', user_id: 'demo-x2', nation_id: 4, last_seen: new Date(t).toISOString(), ai_controlled: false },
      ],
    };
  }

  save(v) {
    try { localStorage.setItem(this.key, JSON.stringify(v)); } catch (e) { throw new Error(`The demo can't store this game in the browser (${e.name}).`); }
  }

  db() { return this.store.db(); }
  game0(id) { return this.db().games.find((x) => x.id === id); }

  async list() {
    const d = this.db();
    return d.games.filter((g) => g.status !== 'finished' || d.players.some((p) => p.game_id === g.id && p.user_id === this.me)).map((g) => ({
      ...g, players: d.players.filter((p) => p.game_id === g.id).length,
      mine: d.players.some((p) => p.game_id === g.id && p.user_id === this.me), created_by_me: g.created_by === this.me,
    }));
  }

  async create({ name, era, mapSeed, minutesPerDay, maxPlayers, inactiveDays = 7, chatFilter = false, proposalHours = 24 }) {
    const d = this.db();
    if (d.games.filter((g) => g.created_by === this.me && g.status !== 'finished').length >= 2) throw new Error('You already run 2 active games (limit 2). Finish one first.');
    const g = { id: `demo-${Date.now().toString(36)}`, name: name.trim(), era, map_seed: era === 'fictional' ? mapSeed : null, minutes_per_day: minutesPerDay, max_players: maxPlayers, inactive_days: inactiveDays, chat_filter: chatFilter, proposal_hours: proposalHours, status: 'open', created_by: this.me, created_at: new Date().toISOString(), tick: 0 };
    d.games.unshift(g);
    this.save(d);
    return { ...g, created_by_me: true };
  }

  async taken(gameId) { return this.db().players.filter((p) => p.game_id === gameId).map((p) => p.nation_id).sort((a, b) => a - b); }
  async seat(gameId) { return this.db().players.find((p) => p.game_id === gameId && p.user_id === this.me) ?? null; }

  async join(gameId, nationId) {
    const d = this.db();
    const g = d.games.find((x) => x.id === gameId);
    const seats = d.players.filter((p) => p.game_id === gameId);
    if (!['open', 'running'].includes(g.status)) throw new Error('This game is not taking players');
    if (seats.some((p) => p.nation_id === nationId)) throw new Error('That nation is taken.');
    if (seats.length >= g.max_players) throw new Error('This game is full');
    d.players.push({ game_id: gameId, user_id: this.me, nation_id: nationId, last_seen: new Date().toISOString(), ai_controlled: false });
    if (g.status === 'open' && seats.length + 1 >= g.max_players) Object.assign(g, { status: 'running', started_at: new Date().toISOString(), ticked_at: null });
    this.save(d);
  }

  async leave(gameId) {
    const d = this.db();
    d.players = d.players.filter((p) => !(p.game_id === gameId && p.user_id === this.me));
    Social.dropFromAlliances(d, gameId, this.me);
    this.save(d);
  }

  async setStatus(gameId, status) {
    const d = this.db();
    const g = d.games.find((x) => x.id === gameId);
    if (g.created_by !== this.me) throw new Error('Only the game\'s creator can do that.');
    if (g.status === 'finished') throw new Error('This game has ended');
    if (status === 'running' && g.status === 'open') Object.assign(g, { started_at: new Date().toISOString(), ticked_at: null });
    if (status === 'running' && g.status === 'paused') g.ticked_at = new Date().toISOString();
    g.status = status;
    this.save(d);
    return this.game(gameId);
  }

  async game(gameId) { const g = this.game0(gameId); return g && { ...g, created_by_me: g.created_by === this.me }; }
  async view(gameId) {
    const seat = await this.seat(gameId);
    return seat ? this.store.view(gameId, seat.nation_id) : null;
  }
  async send(gameId, nation, kind, payload) {
    const recent = this.db().commands.filter((c) => c.user_id === this.me && Date.now() - Date.parse(c.created_at) < 60000).length;
    if (recent >= 20) throw new Error('Too many orders: at most 20 a minute. Wait a moment.');
    return this.store.send(gameId, this.me, nation, kind, payload);
  }
  async myCommands(gameId) { return this.store.commandsOf(gameId, this.me).slice(-30).reverse(); }

  /** The demo's "Edge Function": tick right here (5 s between on-demand ticks). */
  async requestTick(gameId, { onDemand = true } = {}) {
    const last = this.lastOnDemand.get(gameId) ?? 0;
    if (onDemand && Date.now() - last < 5000) return { skipped: 'ticked moments ago' };
    this.lastOnDemand.set(gameId, Date.now());
    return tickGame(this.store, gameId);
  }

  subscribe(gameId, cb) {
    this.chatCb = (row) => cb('chat', row);
    const timer = setInterval(async () => {
      const g = this.game0(gameId);
      if (g?.status !== 'running') return;
      if (g.ticked_at && Date.now() - Date.parse(g.ticked_at) < this.tickEveryMs) return;
      await this.requestTick(gameId, { onDemand: false });
      cb('game');
    }, 5000);
    return () => clearInterval(timer);
  }

  async touch(gameId) {
    const d = this.db();
    const p = d.players.find((x) => x.game_id === gameId && x.user_id === this.me);
    if (p) { p.last_seen = new Date().toISOString(); this.save(d); }
  }

  // --- Step 14 (js/mp-local-social.js, like the SQL) ---
  /** Change the db and save it. */
  edit(fn) { const d = this.db(); const r = fn(d); this.save(d); return r; }
  async roster(gameId) {
    const d = this.db();
    d.names ??= {};
    d.names[this.me] ??= 'You';
    d.names['demo-x1'] ??= 'Sample player 1';
    d.names['demo-x2'] ??= 'Sample player 2';
    return Social.roster(d, gameId, this.me, { owner: true });
  }
  async chat(gameId, after = 0) { return Social.readChat(this.db(), gameId, this.me, { after }); }
  async sendChat(gameId, channel, body, to = null) {
    const row = this.edit((d) => Social.sendChat(d, gameId, this.me, channel, body, to));
    setTimeout(() => this.chatCb?.(row), 0);
    return row;
  }
  async mute(gameId, nation, on) { this.edit((d) => Social.mute(d, gameId, this.me, nation, on, { owner: true })); }
  async setGame(gameId, cols) {
    this.edit((d) => { const g = d.games.find((x) => x.id === gameId); if (g.created_by !== this.me) throw new Error('Only the game\'s creator can change that.'); Object.assign(g, cols); });
    return this.game(gameId);
  }
  async events(gameId, after = 0) { return Social.readEvents(this.db(), gameId, this.me, after).slice(0, 200); }
  async markRead(gameId, id) { this.edit((d) => Social.markRead(d, gameId, this.me, id)); }
  // The demo can't receive push (no server to send it).
  async pushKey() { return null; }
  async savePush() { throw new Error('Push needs the real server.'); }
  async dropPush() {}

  // --- Step 16: alliance groups and friends (js/mp-local-social.js, like the SQL) ---
  demoNames(d) {
    d.names ??= {};
    d.names[this.me] ??= 'You';
    d.names['demo-x1'] ??= 'Sample player 1';
    d.names['demo-x2'] ??= 'Sample player 2';
    return d;
  }
  async coalitions(gameId) { return Social.gameCoalitions(this.db(), gameId, this.me); }
  async createCoalition(gameId, name, max, open) { return this.edit((d) => Social.createCoalition(d, gameId, this.me, name, max, open)); }
  async joinCoalition(id) { this.edit((d) => Social.joinCoalition(d, id, this.me)); }
  async joinRandomCoalition(gameId) { return this.edit((d) => Social.joinRandomCoalition(d, gameId, this.me)); }
  async leaveCoalition(gameId) { this.edit((d) => Social.leaveCoalition(d, gameId, this.me)); }
  async inviteToCoalition(id, nation) { this.edit((d) => Social.inviteToCoalition(d, id, this.me, nation)); }
  async friends() { return Social.myFriends(this.demoNames(this.db()), this.me); }
  async friendRequest(name) {
    return this.edit((d) => {
      const r = Social.friendRequest(this.demoNames(d), this.me, name);
      // Demo: the sample players say yes at once.
      if (r === 'requested' && /^demo-/.test(d.friendships.at(-1).addressee)) Social.friendAnswer(d, d.friendships.at(-1).addressee, this.me, true);
      return r;
    });
  }
  async friendAnswer(user, accept) { this.edit((d) => Social.friendAnswer(d, this.me, user, accept)); }
  async unfriend(user) { this.edit((d) => Social.unfriend(d, this.me, user)); }
  async gameFriends(gameId) { return Social.gameFriends(this.db(), gameId, this.me); }
}

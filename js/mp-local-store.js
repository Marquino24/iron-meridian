/**
 * mp-local-store.js — A game store for js/game-server.js kept in plain JSON
 * (step 11B): the local tests keep it in memory, the demo lobby in this
 * browser's localStorage. The real one is supabase/functions/tick/store.ts.
 *
 * db = { games: [], players: [], states: { id: { tick, state } }, views: { 'id:nation': { tick, state } }, commands: [],
 *        events: [{ id, game_id, nation_id, tick, kind, text, data, created_at }] }
 */
export class LocalStore {
  /** @param {{ load(): object, save(db: object): void }} backing  @param {(eraId: string) => Promise<object>} mapData */
  constructor(backing, mapData) {
    this.backing = backing;
    this.mapData = mapData;
  }

  db() {
    const d = this.backing.load() ?? {};
    d.games ??= []; d.players ??= []; d.states ??= {}; d.views ??= {}; d.commands ??= []; d.events ??= [];
    return d;
  }

  async game(id) { return this.db().games.find((g) => g.id === id) ?? null; }
  async players(id) { return this.db().players.filter((p) => p.game_id === id); }
  async state(id) { return this.db().states[id] ?? null; }
  /** Alliance members: [{ coalition_id, name, nation_id }] (step 16). */
  async coalitions(id) {
    const d = this.db();
    const groups = new Map((d.coalitions ?? []).filter((c) => c.game_id === id).map((c) => [c.id, c]));
    return (d.coalitionMembers ?? []).filter((m) => groups.has(m.coalition_id)).map((m) => ({ coalition_id: m.coalition_id, name: groups.get(m.coalition_id).name, nation_id: m.nation_id }));
  }
  async pending(id) { return this.db().commands.filter((c) => c.game_id === id && c.status === 'pending').sort((a, b) => a.id - b.id); }

  async save(id, { state, tick, views, game, commands, aiPlayers, events = [] }) {
    const d = this.db();
    d.states[id] = { tick, state };
    for (const v of views) d.views[`${id}:${v.nation}`] = { game_id: id, nation_id: v.nation, tick, state: v.state };
    Object.assign(d.games.find((g) => g.id === id), game);
    for (const r of commands) Object.assign(d.commands.find((c) => c.id === r.id), { status: r.status, result: r.result, tick });
    for (const u of aiPlayers) Object.assign(d.players.find((p) => p.game_id === id && p.user_id === u) ?? {}, { ai_controlled: true });
    let next = (d.events.at(-1)?.id ?? 0) + 1;
    const at = new Date().toISOString();
    for (const e of events) d.events.push({ id: next++, game_id: id, nation_id: e.nation, tick, kind: e.kind, text: e.text, data: e.data ?? {}, game_time: e.at, created_at: at });
    // Keep the newest 300 per player (the SQL keeps 30 days).
    const per = new Map();
    for (let i = d.events.length - 1; i >= 0; i--) {
      const e = d.events[i];
      if (e.game_id !== id) continue;
      const k = e.nation_id, c = (per.get(k) ?? 0) + 1;
      per.set(k, c);
      if (c > 300) d.events.splice(i, 1);
    }
    this.backing.save(d);
  }

  // --- What clients do (the real ones go through Supabase and its row-level security) ---

  view(id, nation) { return this.db().views[`${id}:${nation}`] ?? null; }

  send(id, userId, nation, kind, payload) {
    const d = this.db();
    const c = { id: (d.commands.at(-1)?.id ?? 0) + 1, game_id: id, user_id: userId, nation_id: nation, kind, payload, status: 'pending', created_at: new Date().toISOString() };
    d.commands.push(c);
    this.backing.save(d);
    return c;
  }

  /** Events for a player's nation after an id (newest last). */
  eventsOf(id, nation, after = 0) { return this.db().events.filter((e) => e.game_id === id && e.nation_id === nation && e.id > after); }

  commandsOf(id, userId) { return this.db().commands.filter((c) => c.game_id === id && c.user_id === userId); }
}

/** A backing kept in memory (tests). */
export const memoryBacking = (init = {}) => {
  let d = structuredClone(init);
  return { load: () => d, save: (x) => { d = x; } };
};

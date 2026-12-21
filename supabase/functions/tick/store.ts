// The game store for js/game-server.js on Supabase (service role: row-level
// security doesn't apply; the function does its own checks in index.ts).
// deno-lint-ignore-file no-explicit-any
import { ERAS } from './game/data/eras.js';
type Client = any;
// Unpacked map text per era, kept while this worker stays warm.
const mapText = new Map<string, string>();

const must = ({ data, error }: { data: any; error: any }) => {
  if (error) throw new Error(error.message ?? String(error));
  return data;
};

/** Devices to notify after a tick (public.push_targets: offline players, one push per 30 min). */
export async function pushTargets(db: Client, game: string, nations: number[]) {
  return must(await db.rpc('push_targets', { g: game, nations })) ?? [];
}
export async function dropDevice(db: Client, endpoint: string) {
  must(await db.from('push_subscriptions').delete().eq('endpoint', endpoint));
}

export class SupabaseStore {
  constructor(private db: Client) {}

  /** An era's map: gzip'd JSON bundled with the function (tools/build-functions.mjs). */
  async mapData(era: string) {
    if (!mapText.has(era)) {
      const b64 = (ERAS as Record<string, string>)[era];
      if (!b64) throw new Error(`no map data for era ${era}`);
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      mapText.set(era, await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
    }
    return JSON.parse(mapText.get(era)!);
  }

  async game(id: string) { return must(await this.db.from('games').select('*').eq('id', id).maybeSingle()); }
  async players(id: string) { return must(await this.db.from('game_players').select('*').eq('game_id', id)); }
  async state(id: string) { return must(await this.db.from('game_states').select('tick, state').eq('game_id', id).maybeSingle()); }
  /** Alliance members (docs/supabase-multiplayer-16.sql); none before that file has run. */
  async coalitions(id: string) {
    const r = await this.db.from('coalition_members').select('coalition_id, nation_id, coalitions(name)').eq('game_id', id);
    if (r.error) return [];
    return (r.data ?? []).map((m: any) => ({ coalition_id: m.coalition_id, name: m.coalitions?.name ?? 'Alliance', nation_id: m.nation_id }));
  }
  async pending(id: string) {
    return must(await this.db.from('game_commands').select('*').eq('game_id', id).eq('status', 'pending').order('id').limit(500));
  }

  async save(id: string, { state, tick, views, game, commands, aiPlayers, events = [] }: any) {
    must(await this.db.from('game_states').upsert({ game_id: id, tick, state, updated_at: new Date().toISOString() }));
    if (views.length) {
      must(await this.db.from('game_views').upsert(views.map((v: any) => ({ game_id: id, nation_id: v.nation, tick, state: v.state, updated_at: new Date().toISOString() }))));
    }
    const applied = commands.filter((c: any) => c.status === 'applied').map((c: any) => c.id);
    if (applied.length) must(await this.db.from('game_commands').update({ status: 'applied', tick }).in('id', applied));
    for (const c of commands.filter((x: any) => x.status === 'rejected')) {
      must(await this.db.from('game_commands').update({ status: 'rejected', tick, result: c.result }).eq('id', c.id));
    }
    if (aiPlayers.length) must(await this.db.from('game_players').update({ ai_controlled: true }).eq('game_id', id).in('user_id', aiPlayers));
    // What happened to each player (step 14), before the games row so a client
    // that hears about the tick finds them; old ones are pruned.
    if (events.length) {
      must(await this.db.from('game_events').insert(events.map((e: any) => ({ game_id: id, nation_id: e.nation, tick, kind: e.kind, text: e.text, data: e.data ?? {}, game_time: e.at }))));
      if (tick % 50 === 0) must(await this.db.rpc('prune_events', { g: id }));
    }
    // Last: the games row (its tick is what clients listen to).
    must(await this.db.from('games').update(game).eq('id', id));
  }
}

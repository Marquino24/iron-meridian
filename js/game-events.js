/**
 * game-events.js — What happened to each player during a server tick (step 14).
 *
 * The tick (js/game-server.js) listens to the simulation while it applies the
 * orders and advances the clock, and writes one short row per thing a player
 * would want to know when they come back (public.game_events):
 *
 *   war         a nation declared war on you (or your alliance pulled you in)
 *   attacked    a battle started on your land or against your army
 *   battle      a battle you fought ended: victory, defeat or stalemate
 *   lost        provinces you lost, per enemy (several in one tick → one row)
 *   gained      provinces you took, per former owner
 *   peace       a war of yours ended (with the terms)
 *   treaty      a treaty with you was signed or ended
 *   proposal    a proposal, trade, call to arms or peace offer is waiting for you
 *   answer      a player accepted, declined or withdrew a proposal
 *   expired     a proposal to or from you ran out of time
 *   ended       the game is over
 *
 * Only nations people play get rows. Busy ticks are capped per kind, with the
 * rest counted ("and 4 more battles"), so a 30-hour tick of a big war stays a
 * handful of rows. Each row: { nation, kind, text, data }.
 */

import { TREATIES } from './diplomacy.js';

const CAP = 6; // rows per kind per player per tick (attacked, battle); the rest are counted

export class EventLog {
  /** @param {import('./state.js').GameState} state @param {object} sim */
  constructor(state, sim, humans) {
    this.state = state;
    this.sim = sim;
    this.humans = humans;
    this.rows = [];
    this.lost = new Map();    // `${nation}>${by}` → [province ids]
    this.gained = new Map();  // `${nation}<${from}` → [province ids]
    this.counts = new Map();  // `${nation}:${kind}` → rows of that kind this tick
    this.extra = new Map();   // `${nation}:${kind}` → rows over the cap
    this.acting = -1;         // the nation whose order is being applied (its own acts aren't news to it)
    this.off = [];
    const on = (e, f) => this.off.push(state.events.on(e, f));
    on('war', (e) => this.onWar(e));
    on('province:owner', (e) => this.onOwner(e));
    on('battle:start', (b) => this.onBattleStart(b));
    on('battle:end', (b) => this.onBattleEnd(b));
    on('diplomacy', (e) => this.onTreaty(e));
    on('diplomacy:proposal', (p) => this.onAiProposal(p));
    on('peace:offer', (e) => this.add(e.to, 'proposal', `${this.name(e.from)} offers a white peace`, { from: e.from }));
    on('peace:demand', (e) => this.add(e.to, 'proposal', `${this.name(e.from)} demands peace: you give up ${e.provinces.length} province${e.provinces.length === 1 ? '' : 's'}`, { from: e.from }));
    on('mp:proposal', (e) => this.onPlayerProposal(e));
    on('mp:answered', (e) => this.onAnswered(e));
    on('mp:expired', (o) => this.onExpired(o));
  }

  dispose() { for (const f of this.off) f(); this.off = []; }

  name(n) { return this.state.getNation(n)?.shortName ?? 'Someone'; }
  place(pid) { const p = this.state.getProvince(pid); return p?.cityName ?? p?.name ?? '?'; }
  isHuman(n) { return n >= 0 && this.humans.has(n); }

  add(nation, kind, text, data = {}) {
    if (!this.isHuman(nation)) return;
    const k = `${nation}:${kind}`;
    if ((kind === 'attacked' || kind === 'battle') && (this.counts.get(k) ?? 0) >= CAP) { this.extra.set(k, (this.extra.get(k) ?? 0) + 1); return; }
    this.counts.set(k, (this.counts.get(k) ?? 0) + 1);
    this.rows.push({ nation, kind, text, data, at: this.state.clock.time });
  }

  onWar({ a, b, peace }) {
    const C = this.sim.combat;
    if (peace) {
      for (const [me, other] of [[a, b], [b, a]]) this.add(me, 'peace', `Peace with ${this.name(other)}`, { with: other });
      return;
    }
    if (!C.atWar(a, b)) return; // a nation was conquered and its wars dropped
    // b was attacked by a. a's own declaration isn't news to a, unless an alliance dragged it in.
    this.add(b, 'war', `${this.state.getNation(a)?.name ?? 'Someone'} declared war on you`, { from: a });
    if (a !== this.acting) {
      const link = this.sim.diplomacy?.links?.find((l) => l.joiner === a && l.enemy === b);
      if (link) this.add(a, 'war', `Your alliance with ${this.name(link.leader)} took you to war with ${this.name(b)}`, { from: b });
    }
  }

  onOwner({ provinceId, from, to }) {
    if (from === to) return;
    if (this.isHuman(from)) { const k = `${from}>${to}`; if (!this.lost.has(k)) this.lost.set(k, []); this.lost.get(k).push(provinceId); }
    if (this.isHuman(to)) { const k = `${to}<${from}`; if (!this.gained.has(k)) this.gained.set(k, []); this.gained.get(k).push(provinceId); }
  }

  onBattleStart(b) {
    const [att, def] = b.sides.map((s) => s.nation);
    const onMyLand = !b.sea && this.state.getProvince(b.node)?.owner === def;
    this.add(def, 'attacked', `${this.name(att)} attacked you at ${b.place}${onMyLand ? '' : ' (your army)'}`, { from: att, node: b.node, battle: b.id });
  }

  onBattleEnd(b) {
    const lost = (s) => Object.values(s.lost).reduce((x, y) => x + y, 0);
    b.sides.forEach((s, i) => {
      if (!this.isHuman(s.nation)) return;
      const o = b.sides[1 - i];
      const verdict = b.winner === i ? 'Victory' : b.winner < 0 ? 'Stalemate' : 'Defeat';
      this.add(s.nation, 'battle', `${verdict} at ${b.place} against ${this.name(o.nation)}: lost ${lost(s)}, killed ${lost(o)}`, { node: b.node, battle: b.id, won: b.winner === i, lost: b.winner === 1 - i });
    });
  }

  onTreaty({ a, b, type, signed, broken }) {
    if (broken || !type) return;
    const label = TREATIES[type]?.label.toLowerCase() ?? type;
    for (const [me, other] of [[a, b], [b, a]]) {
      if (me === this.acting && !signed) continue; // you ended it yourself
      this.add(me, 'treaty', signed ? `${type === 'alliance' ? 'Alliance' : TREATIES[type]?.label ?? type} with ${this.name(other)} signed` : `${this.name(other)} ended the ${label} with you`, { with: other, type, signed });
    }
  }

  onAiProposal(p) {
    const what = p.kind === 'treaty' ? `proposes ${p.type === 'alliance' ? 'an alliance' : `a ${TREATIES[p.type]?.label.toLowerCase()}`}`
      : p.kind === 'trade' ? 'offers a trade' : `asks you to join its war against ${this.name(p.target)}`;
    this.add(p.to, 'proposal', `${this.name(p.from)} ${what}`, { from: p.from });
  }

  onPlayerProposal({ from, to, what, id }) {
    this.add(to, 'proposal', `${this.name(from)} (a player) ${describeWhat(what, this, id, to)}`, { from, offer: id, player: true });
  }

  onAnswered({ offer, by, to, yes, ok, error, withdrawn }) {
    const what = describeOffer(offer, this);
    if (withdrawn) { this.add(by, 'answer', `${this.name(to)} withdrew their proposal: ${what}`, { from: to }); return; }
    if (by === this.acting) {
      // The person answering knows; tell the one who proposed.
      const text = yes ? (ok === false ? `${this.name(by)} accepted ${what}, but it failed: ${error}` : `${this.name(by)} accepted ${what}`) : `${this.name(by)} declined ${what}`;
      this.add(to, 'answer', text, { from: by, yes, ok: ok !== false });
    }
  }

  onExpired(o) {
    const what = describeOffer(o, this);
    this.add(o.to, 'expired', `${this.name(o.from)}'s proposal expired unanswered: ${what}`, { from: o.from });
    this.add(o.from, 'expired', `No answer from ${this.name(o.to)}; your proposal expired: ${what}`, { from: o.to });
  }

  /** The game ended: everyone hears. */
  ended(over) {
    const w = this.state.getNation(over.winner);
    for (const n of this.humans) this.add(n, 'ended', `The game is over${w ? `: ${w.name} wins` : ''}${n === over.winner ? ' (you!)' : ''}. ${over.reason ?? ''}`.trim(), { winner: over.winner });
  }

  /** Rows for this tick, provinces grouped, overflow counted. */
  finish() {
    const list = (ids) => {
      const names = ids.slice(0, 4).map((id) => this.place(id));
      return names.join(', ') + (ids.length > 4 ? ` and ${ids.length - 4} more` : '');
    };
    for (const [k, ids] of this.lost) {
      const [me, by] = k.split('>').map(Number);
      const cap = ids.some((id) => this.state.getNation(me)?.capitalId === id);
      this.rows.push({ nation: me, kind: 'lost', text: `Lost ${ids.length} province${ids.length === 1 ? '' : 's'} to ${this.name(by)}: ${list(ids)}${cap ? ' (your capital!)' : ''}`, data: { by, provinces: ids.slice(0, 20), node: ids[0], capital: cap }, at: this.state.clock.time });
    }
    for (const [k, ids] of this.gained) {
      const [me, from] = k.split('<').map(Number);
      this.rows.push({ nation: me, kind: 'gained', text: `Took ${ids.length} province${ids.length === 1 ? '' : 's'} from ${this.name(from)}: ${list(ids)}`, data: { from, provinces: ids.slice(0, 20), node: ids[0] }, at: this.state.clock.time });
    }
    for (const [k, n] of this.extra) {
      const [me, kind] = k.split(':');
      this.rows.push({ nation: Number(me), kind, text: `…and ${n} more ${kind === 'battle' ? 'battle' : 'attack'}${n === 1 ? '' : 's'}`, data: { more: n }, at: this.state.clock.time });
    }
    this.lost.clear(); this.gained.clear(); this.extra.clear();
    const out = this.rows;
    this.rows = [];
    return out;
  }
}

/** One line per player for a push notification: the most important things first. */
export function summarize(rows) {
  const by = new Map();
  for (const r of rows) { if (!by.has(r.nation)) by.set(r.nation, []); by.get(r.nation).push(r); }
  const order = ['ended', 'war', 'lost', 'proposal', 'answer', 'peace', 'attacked', 'battle', 'gained', 'treaty', 'expired'];
  const out = new Map();
  for (const [n, list] of by) {
    const sorted = [...list].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    const lines = sorted.slice(0, 3).map((r) => r.text);
    out.set(n, { count: list.length, text: lines.join(' · ') + (list.length > 3 ? ` · +${list.length - 3} more` : ''), urgent: sorted.some((r) => ['ended', 'war', 'lost', 'proposal', 'attacked'].includes(r.kind)) });
  }
  return out;
}

function describeWhat(what, log, id, to) {
  const o = log.sim.commands?.open(to).find((x) => x.id === id);
  return o ? `sent you ${describeOffer(o, log)}` : 'sent you a proposal';
}

/** "an alliance", "a trade (500 money for 200 steel)", "peace terms (you give up 2 provinces)"… */
export function describeOffer(o, log) {
  const sim = log.sim;
  const p = o.p ?? {};
  if (o.kind === 'peace') return o.provinces?.length ? `peace terms (${o.provinces.length} province${o.provinces.length === 1 ? '' : 's'} change hands)` : 'a white peace';
  if (p.kind === 'treaty') return p.type === 'alliance' ? 'an alliance' : `a ${TREATIES[p.type]?.label.toLowerCase() ?? p.type}`;
  if (p.kind === 'trade') { const D = sim.diplomacy; return `a trade (${D?.describe(p.give) ?? '?'} for ${D?.describe(p.take) ?? '?'})`; }
  if (p.kind === 'join') return `a call to war against ${log.name(p.target)}`;
  return 'a proposal';
}

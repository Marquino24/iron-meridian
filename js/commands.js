/**
 * commands.js — Player orders as small command records (step 11A).
 *
 * Every action a player takes (move an army, recruit, build, research,
 * diplomacy, peace) is a plain JSON record:
 *   { kind: 'army.move', nation: 4, payload: { army: 12, to: 803 } }
 * The UI never changes the game directly: it calls commands.issue(kind,
 * payload), which stamps the player's nation and passes the record to
 * apply(). apply() checks the record (the nation owns that army or city, the
 * payload has the right shape) and runs it on the simulation, returning what
 * the system returned ({ ok } / { error } and any extra result).
 *
 * Single-player applies records at once, in the browser. Multiplayer will send
 * the same records to the game authority (the game_commands table), which
 * calls the same apply() — so orders are checked the same way wherever the
 * simulation runs, and a client can't order another nation's armies.
 *
 * Pending offers made TO a nation (treaty, trade and join proposals, peace
 * offers and demands) are remembered here, so "accept" can only accept
 * something that was really offered.
 *
 * Between two people (multiplayer, step 14): a proposal, trade, call to war or
 * peace terms sent to a nation another person plays isn't judged by the AI.
 * It becomes an offer to that player ({ human: true, expires }), who accepts or
 * declines it with the same answer orders; the server applies the answer on
 * its next tick. Unanswered offers expire after ttlMs of real time (the game's
 * proposal_hours), and the sender may withdraw one.
 */

const int = (v) => Number.isInteger(v);
const str = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
const amounts = (o) => o && typeof o === 'object' && !Array.isArray(o) && Object.entries(o).length <= 6
  && Object.entries(o).every(([k, v]) => str(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0);
const intList = (v, max = 64) => Array.isArray(v) && v.length <= max && v.every(int);
const fail = (error) => ({ ok: false, error });
const done = (r = {}) => ({ ok: true, ...r });

/** Command kinds: payload check and handler. ctx = { state, sim, nation, commands }. */
export const KINDS = {
  // --- Armies -------------------------------------------------------------------------
  'army.move': {
    valid: (p) => int(p.army) && int(p.to),
    run: ({ sim, nation }, p) => {
      if (!ownArmy(sim, nation, p.army)) return fail('Not your army.');
      const r = sim.armies.order(p.army, p.to);
      return r.error ? { ok: false, ...r } : done(r);
    },
  },
  'army.stop': {
    valid: (p) => int(p.army),
    run: ({ sim, nation }, p) => (ownArmy(sim, nation, p.army) ? (sim.armies.stop(p.army), done()) : fail('Not your army.')),
  },
  'army.split': {
    valid: (p) => int(p.army) && intList(p.units, 200),
    run: ({ sim, nation }, p) => {
      if (!ownArmy(sim, nation, p.army)) return fail('Not your army.');
      const other = sim.armies.split(p.army, p.units);
      return other ? done({ army: other.id, name: other.name, units: other.units.length }) : fail('Cannot split this army now.');
    },
  },
  'army.split-half': {
    valid: (p) => int(p.army),
    run: ({ sim, nation }, p) => {
      if (!ownArmy(sim, nation, p.army)) return fail('Not your army.');
      const other = sim.armies.splitHalf(p.army);
      return other ? done({ army: other.id, name: other.name, units: other.units.length }) : fail('Cannot split this army now.');
    },
  },
  'army.merge': {
    valid: (p) => int(p.into) && int(p.from),
    run: ({ sim, nation }, p) => {
      if (!ownArmy(sim, nation, p.into) || !ownArmy(sim, nation, p.from)) return fail('Not your army.');
      return sim.armies.merge(p.into, p.from) ? done() : fail('These armies cannot merge now.');
    },
  },
  // --- Cities ---------------------------------------------------------------------------
  'unit.recruit': {
    valid: (p) => int(p.province) && str(p.type),
    run: ({ state, sim, nation }, p) => {
      if (state.provinces[p.province]?.owner !== nation) return fail('Not your city.');
      const r = sim.armies.recruit(p.province, p.type);
      return r.error ? { ok: false, ...r } : done(r);
    },
  },
  'unit.cancel': {
    valid: (p) => int(p.province) && int(p.index),
    run: ({ state, sim, nation }, p) => {
      if (state.provinces[p.province]?.owner !== nation) return fail('Not your city.');
      sim.armies.cancel(p.province, p.index);
      return done();
    },
  },
  'building.build': {
    valid: (p) => int(p.province) && str(p.type),
    run: ({ state, sim, nation }, p) => {
      if (state.provinces[p.province]?.owner !== nation) return fail('Not your city.');
      const r = sim.buildings.build(p.province, p.type);
      return r.error ? { ok: false, ...r } : done(r);
    },
  },
  'building.cancel': {
    valid: (p) => int(p.province),
    run: ({ state, sim, nation }, p) => {
      if (state.provinces[p.province]?.owner !== nation) return fail('Not your city.');
      sim.buildings.cancel(p.province);
      return done();
    },
  },
  // --- Research ---------------------------------------------------------------------------
  'research.start': { valid: (p) => str(p.tech), run: ({ sim, nation }, p) => result(sim.research.start(nation, p.tech)) },
  // Ultra Sandbox (step 16): buy one more level for a unit role.
  'research.ultra': { valid: (p) => ['inf', 'mob', 'rng', 'nav'].includes(p.role), run: ({ sim, nation }, p) => result(sim.research.buyUltra(nation, p.role)) },
  'research.queue': { valid: (p) => str(p.tech), run: ({ sim, nation }, p) => result(sim.research.enqueue(nation, p.tech)) },
  'research.dequeue': { valid: (p) => str(p.tech), run: ({ sim, nation }, p) => (sim.research.dequeue(nation, p.tech), done()) },
  'research.cancel': { valid: (p) => str(p.tech), run: ({ sim, nation }, p) => (sim.research.cancel(nation, p.tech), done()) },
  // --- Diplomacy ---------------------------------------------------------------------------
  'war.declare': {
    valid: (p) => int(p.target),
    run: ({ state, sim, nation }, p) => {
      if (p.target === nation || !state.getNation(p.target)) return fail('No such nation.');
      if (sim.diplomacy?.sameCoalition?.(nation, p.target)) return fail('They are in your alliance group: leave it first.');
      return (sim.diplomacy ?? sim.combat).declareWar(nation, p.target) ? done() : fail('You can\'t declare war on them right now.');
    },
  },
  'treaty.propose': {
    valid: (p) => int(p.nation) && str(p.type),
    run: (ctx, p) => {
      const { state, sim, nation } = ctx;
      const D = sim.diplomacy;
      if (human(state, nation, p.nation)) {
        if (!['nap', 'passage', 'alliance'].includes(p.type)) return fail('Unknown treaty.');
        if (sim.combat.atWar(nation, p.nation)) return fail('You are at war.');
        if (D.has(nation, p.nation, p.type) || (p.type !== 'alliance' && D.has(nation, p.nation, 'alliance'))) return fail('Already in force.');
        return toPlayer(ctx, p.nation, { kind: 'proposal', p: { kind: 'treaty', type: p.type, from: nation, to: p.nation } }, `treaty:${p.type}`);
      }
      const r = D.accepts(p.nation, nation, p.type);
      if (!r.ok) { D.remember(p.nation, nation, 'pestered', 'Keeps making proposals', -2, 60); return { ok: false, error: r.reason, refused: true }; }
      D.sign(nation, p.nation, p.type);
      return done();
    },
  },
  'treaty.cancel': {
    valid: (p) => int(p.nation) && str(p.type),
    run: ({ sim, nation }, p) => {
      if (p.type === 'alliance' && sim.diplomacy.sameCoalition?.(nation, p.nation)) return fail('You share an alliance group: leave it in the lobby to end this.');
      return (sim.diplomacy.cancel(nation, p.nation, p.type), done());
    },
  },
  'war.ask-join': {
    valid: (p) => int(p.nation) && int(p.target),
    run: (ctx, p) => {
      const { state, sim, nation } = ctx;
      if (human(state, nation, p.nation)) {
        const D = sim.diplomacy, C = sim.combat;
        if (!D.has(nation, p.nation, 'alliance')) return fail('Only allies can be asked.');
        if (!C.atWar(nation, p.target)) return fail('You are not at war with them.');
        if (C.atWar(p.nation, p.target)) return fail('Already fighting them.');
        return toPlayer(ctx, p.nation, { kind: 'proposal', p: { kind: 'join', target: p.target, from: nation, to: p.nation } }, 'join');
      }
      return result(sim.diplomacy.askToJoin(nation, p.nation, p.target));
    },
  },
  'trade.offer': {
    valid: (p) => int(p.nation) && amounts(p.give) && amounts(p.take),
    run: (ctx, p) => {
      const { state, sim, nation } = ctx;
      if (human(state, nation, p.nation)) {
        // Checked now (you have what you offer, no war); their side when they accept.
        const r = sim.diplomacy.judgeTrade(p.nation, nation, p.give, {}, { valueCheck: false });
        if (!r.ok) return fail(r.reason);
        if (!Object.values(p.take).some((v) => v > 0)) return fail('Ask for something, or send it as a gift.');
        return toPlayer(ctx, p.nation, { kind: 'proposal', p: { kind: 'trade', give: p.give, take: p.take, from: nation, to: p.nation } }, 'trade');
      }
      return result(sim.diplomacy.trade(nation, p.nation, p.give, p.take));
    },
  },
  'trade.gift': {
    valid: (p) => int(p.nation) && amounts(p.give),
    run: ({ sim, nation }, p) => result(sim.diplomacy.gift(nation, p.nation, p.give)),
  },
  // Answer a proposal (treaty, trade, join) a computer nation made to you.
  'proposal.answer': {
    valid: (p) => int(p.id) && typeof p.yes === 'boolean',
    run: ({ state, sim, nation, commands }, p) => {
      const offer = commands.take(nation, p.id, 'proposal');
      if (!offer) return fail('That offer is no longer open.');
      const r = result(sim.diplomacy.answer(offer.p, p.yes));
      if (offer.human) state.events.emit('mp:answered', { offer, by: nation, to: offer.from, yes: p.yes, ok: r.ok, error: r.error });
      return r;
    },
  },
  // --- Peace ---------------------------------------------------------------------------------
  // Your terms to a computer nation (the peace window): provinces you keep, none = white peace.
  'peace.propose': {
    valid: (p) => int(p.nation) && intList(p.provinces ?? [], 64),
    run: (ctx, p) => {
      const { state, sim, nation } = ctx;
      const pids = p.provinces ?? [];
      if (human(state, nation, p.nation)) {
        const C = sim.combat;
        if (!C.atWar(nation, p.nation)) return fail('You are not at war with them.');
        if (pids.length) { const v = C.validTerms(nation, p.nation, pids); if (!v.ok) return fail(v.reason); }
        return toPlayer(ctx, p.nation, { kind: 'peace', ...(pids.length ? { provinces: [...pids] } : {}) }, pids.length ? 'peace:terms' : 'peace:white');
      }
      return result(sim.ai.proposePeace(p.nation, nation, pids));
    },
  },
  // Take back a proposal you sent to another player.
  'proposal.withdraw': {
    valid: (p) => int(p.nation) && int(p.id),
    run: ({ state, nation, commands }, p) => {
      const o = commands.open(p.nation).find((x) => x.id === p.id);
      if (!o || o.from !== nation || !o.human) return fail('That proposal is no longer open.');
      commands.pending.get(p.nation).delete(p.id);
      state.events.emit('mp:answered', { offer: o, by: p.nation, to: nation, yes: false, withdrawn: true });
      return done();
    },
  },
  // Answer a peace offer or a land demand made to you.
  'peace.answer': {
    valid: (p) => int(p.id) && typeof p.yes === 'boolean',
    run: ({ state, sim, nation, commands }, p) => {
      const offer = commands.take(nation, p.id, 'peace');
      if (!offer) return fail('That offer is no longer open.');
      const name = state.getNation(offer.from).shortName;
      const told = (r) => { if (offer.human) state.events.emit('mp:answered', { offer, by: nation, to: offer.from, yes: p.yes, ok: r.ok, error: r.error }); return r; };
      if (!p.yes) {
        state.events.emit('feed', { kind: 'peace', tone: 'war', text: offer.provinces ? `You rejected ${name}'s peace terms` : `You declined ${name}'s peace offer` });
        return told(done());
      }
      if (!sim.combat.atWar(offer.from, nation)) return told(fail('That war is already over.'));
      // A person's terms are checked again now: the front may have moved since they were sent.
      if (offer.human && offer.provinces) { const v = sim.combat.validTerms(offer.from, nation, offer.provinces); if (!v.ok) return told(fail(`Those terms no longer hold: ${v.reason}`)); }
      const ok = offer.provinces ? sim.combat.makePeace(offer.from, nation, { cede: offer.from, keep: offer.provinces }) : sim.combat.makePeace(offer.from, nation);
      return told(ok ? done({ kept: offer.provinces?.length ?? 0 }) : fail('That is no longer possible.'));
    },
  },
};

/** Another person plays `n` (multiplayer): proposals to them wait for their answer. */
function human(state, nation, n) { return n !== nation && !!state.humans?.has(n); }

/** Send a proposal to a person: an offer kept until answered, withdrawn or expired. */
function toPlayer({ state, commands, nation }, to, item, what) {
  if (!state.getNation(to)) return fail('No such nation.');
  const mine = commands.open(to).filter((o) => o.from === nation && o.human);
  if (mine.length >= 5) return fail('They already have 5 proposals from you waiting. Wait for an answer.');
  if (mine.some((o) => JSON.stringify(o.p ?? o.provinces ?? null) === JSON.stringify(item.p ?? item.provinces ?? null) && o.kind === item.kind)) return fail('You already sent them that. Wait for an answer.');
  const expires = (state.realNow ?? Date.now()) + commands.ttlMs;
  const id = commands.offer(to, { ...item, from: nation, human: true, expires, what });
  state.events.emit('mp:proposal', { from: nation, to, id, kind: item.kind, what });
  return done({ sent: true, offer: id, expires });
}

function ownArmy(sim, nation, id) { return sim.armies.list.get(id)?.nation === nation; }
/** Systems answer { ok } / { error } / { ok: false, reason }: one shape. */
function result(r) {
  if (!r) return fail('Not possible.');
  if (r.error) return { ...r, ok: false };
  if (r.ok === false) return { ...r, error: r.error ?? r.reason ?? 'Not possible.' };
  return { ...r, ok: true };
}

export class Commands {
  constructor(state, sim) {
    this.state = state;
    this.sim = sim;
    this.log = [];        // the last records applied (newest last), for tests and the authority's report
    this.reset();
    state.events.on('map:loaded', () => this.reset());
    // Offers to a nation, kept until answered (or the war ends). The event's
    // payload gets the offer's id (offerId), which the answer refers to; so
    // this must be created before the popups that listen to the same events.
    state.events.on('diplomacy:proposal', (p) => { p.offerId = this.offer(p.to, { kind: 'proposal', from: p.from, p: { ...p } }); });
    state.events.on('peace:offer', (e) => { e.offerId = this.offer(e.to, { kind: 'peace', from: e.from }); });
    state.events.on('peace:demand', (e) => { e.offerId = this.offer(e.to, { kind: 'peace', from: e.from, provinces: [...e.provinces] }); });
    state.events.on('war', ({ a, b, peace }) => { if (peace) this.dropPeace(a, b); });
  }

  reset() {
    this.ttlMs ??= 24 * 3600e3; // how long a person's proposal waits for an answer (the game's proposal_hours)
    this.pending = new Map(); // nation → Map(id → offer)
    this.nextOffer = 1;
    this.log = [];
  }

  offer(to, item) {
    if (to == null || to < 0) return null;
    if (!this.pending.has(to)) this.pending.set(to, new Map());
    const id = this.nextOffer++;
    this.pending.get(to).set(id, { id, ...item });
    return id;
  }

  /** Offers open to a nation (newest last). */
  open(nation) { return [...(this.pending.get(nation)?.values() ?? [])]; }

  /** Proposals `nation` sent to other people that are still waiting. → [{ to, ...offer }] */
  sent(nation) {
    const out = [];
    for (const [to, m] of this.pending) for (const o of m.values()) if (o.from === nation && o.human) out.push({ to, ...o });
    return out;
  }

  /** Drop people's proposals that waited past their time (server tick). → the expired [{ to, ...offer }] */
  expire(now) {
    const gone = [];
    for (const [to, m] of this.pending) for (const [id, o] of m) if (o.human && o.expires <= now) { m.delete(id); gone.push({ to, ...o }); }
    for (const o of gone) this.state.events.emit('mp:expired', o);
    return gone;
  }

  /** Remove and return an open offer of that kind, or null. */
  take(nation, id, kind) {
    const m = this.pending.get(nation);
    const o = m?.get(id);
    if (!o || o.kind !== kind) return null;
    m.delete(id);
    return o;
  }

  dropPeace(a, b) {
    for (const [n, m] of [[a, b], [b, a]]) for (const [id, o] of this.pending.get(n) ?? []) if (o.kind === 'peace' && o.from === m) this.pending.get(n).delete(id);
  }

  /** The player's order: stamped with their nation and applied (single-player) or sent (multiplayer, later). */
  issue(kind, payload = {}) {
    const cmd = { kind, nation: this.state.playerNationId, payload };
    // Multiplayer (mp-client.js): the order goes to the game server; the result
    // may be { ok: true, pending: true } until the server has applied it.
    const out = this.state.multiplayer && this.transport ? this.transport(cmd) : this.apply(cmd);
    // The player's own orders (sounds, step 15); the AI and the server don't come through here.
    this.state.events.emit('order', { cmd, result: out });
    return out;
  }

  /** Apply a record here only (multiplayer prediction of an order also sent to the server). */
  applyLocal(cmd) { return this.apply(cmd); }

  /**
   * Check and run one command record. The same function serves single-player
   * and the multiplayer authority. → { ok, error?, ... }
   */
  apply(cmd) {
    const k = KINDS[cmd?.kind];
    const st = this.state;
    let out;
    if (!k) out = fail('Unknown order.');
    else if (!int(cmd.nation) || !st.getNation(cmd.nation) || !st.provinces.some((p) => p.owner === cmd.nation)) out = fail('No such nation.');
    else if (!cmd.payload || typeof cmd.payload !== 'object' || !k.valid(cmd.payload)) out = fail('Malformed order.');
    else {
      try { out = k.run({ state: st, sim: this.sim, nation: cmd.nation, commands: this }, cmd.payload); } catch (e) { out = fail(`Order failed: ${e.message}`); }
    }
    this.log.push({ kind: cmd?.kind, nation: cmd?.nation, payload: cmd?.payload, at: st.clock?.time, ok: out.ok, error: out.error });
    if (this.log.length > 200) this.log.shift();
    st.events.emit('command', { cmd, result: out });
    return out;
  }
}

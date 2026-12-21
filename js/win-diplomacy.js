/**
 * win-diplomacy.js — Diplomacy window (D): every nation you've met.
 *
 * Rows: flag, name, relation, their opinion of you (hover for the reasons),
 * military power next to yours. Sort by opinion, power, relation or name.
 * Picking a nation opens its page: opinion reasons, treaties to propose or
 * cancel, asking an ally into a war, trade and gifts (with a preview of their
 * answer), war and peace.
 *
 * Multiplayer (step 14): nations other people play are marked with the
 * player's name. Proposals to them aren't judged by the AI: they wait for the
 * player's answer, so the window says "they decide" and offers a private chat.
 * Pending proposals (made to you, and the ones you sent that are still
 * waiting, with the time left) are listed at the top, to accept, decline or
 * withdraw.
 */

import { esc, fmtNum } from './ui-kit.js';
import { drawFlag } from './flags.js';
import { TREATIES, RELATION_LABEL, RELATION_ORDER } from './diplomacy.js';
import { RESOURCES } from './resources.js';
import { describeOffer } from './game-events.js';

const FILTERS = [['all', 'All met'], ['allies', 'Allies'], ['war', 'At war'], ['neighbors', 'Neighbors']];
const SORTS = [['opinion', 'Opinion'], ['power', 'Power'], ['relation', 'Relation'], ['name', 'Name']];

export class DiplomacyWindow {
  constructor(state, sim, actions) {
    this.id = 'diplomacy';
    this.title = 'Diplomacy';
    this.key = 'd';
    this.state = state;
    this.sim = sim;
    this.actions = actions; // { notice, focusNation }
    this.filter = 'all';
    this.sort = 'opinion';
    this.dir = -1;
    this.sel = -1;
    this.confirmWar = false;
    this.trade = { give: 'money', giveAmt: 500, take: 'steel', takeAmt: 200 };
    this.joinTarget = -1;
    state.events.on('map:loaded', () => { this.sel = -1; });
  }

  get D() { return this.sim.diplomacy; }
  get me() { return this.state.playerNationId; }
  /** The player of nation `id` in a multiplayer game (another person), or null. */
  /** Step 16 tags: your multiplayer alliance group, and friends (no treaty). */
  tags(id) {
    const me = this.state.playerNationId;
    const group = this.sim.diplomacy.sameCoalition?.(me, id) ? this.sim.diplomacy.coalitionOf(me) : null;
    return (group ? ` <span class="dip-group" title="In your alliance ${esc(group.name)}">${esc(group.name)}</span>` : '')
      + (this.state.mpFriends?.has(id) ? ' <span class="dip-friend" title="Your friend plays this nation (not a treaty)">FRIEND</span>' : '');
  }
  player(id) { const p = this.state.mpPlayers?.get(id); return p && !p.me ? p : null; }

  /** Offers waiting: to me (any sender), and mine to other players. */
  pending() {
    const C = this.sim.commands, me = this.me, answered = this.state.mpAnswered ?? new Set();
    if (!this.state.multiplayer || !C) return { incoming: [], outgoing: [] };
    return {
      incoming: C.open(me).filter((o) => !answered.has(o.id)),
      outgoing: C.sent(me).filter((o) => !answered.has(o.id)),
    };
  }

  pendingHtml() {
    const { incoming, outgoing } = this.pending();
    if (!incoming.length && !outgoing.length) return '';
    const st = this.state;
    const log = { name: (n) => st.getNation(n)?.shortName ?? '?', sim: this.sim };
    const left = (o) => {
      if (!o.expires) return '';
      const ms = o.expires - Date.now();
      return ms <= 0 ? 'expiring' : ms >= 3600e3 ? `${Math.round(ms / 3600e3)} h left` : `${Math.max(1, Math.round(ms / 60000))} min left`;
    };
    const who = (n) => { const p = this.player(n); return `<canvas class="flag" data-flag="${n}" width="30" height="20"></canvas><b>${esc(st.getNation(n)?.shortName ?? '?')}</b>${p ? ` <small class="dip-player">${esc(p.name)}</small>` : ''}`; };
    const row = (o, dir) => `<li class="dip-pend ${dir}">
      <span class="dp-who">${dir === 'in' ? who(o.from) : `To ${who(o.to)}`}</span>
      <span class="dp-what">${esc(describeOffer(o, log))}${o.kind === 'peace' && o.provinces?.length ? `: ${esc(o.provinces.slice(0, 3).map((id) => st.provinces[id]?.cityName ?? st.provinces[id]?.name).join(', '))}${o.provinces.length > 3 ? '…' : ''}` : ''}</span>
      <span class="dp-time">${dir === 'out' ? 'waiting · ' : ''}${left(o)}</span>
      <span class="dp-btns">${dir === 'in'
        ? `<button type="button" class="btn small" data-answer="${o.id}" data-kind="${o.kind}" data-yes="1">Accept</button><button type="button" class="btn small ghost" data-answer="${o.id}" data-kind="${o.kind}" data-yes="0">Decline</button>`
        : `<button type="button" class="btn small ghost" data-withdraw="${o.id}" data-to="${o.to}">Withdraw</button>`}</span></li>`;
    return `<section class="dip-pending" aria-label="Pending proposals"><div class="section-title">PENDING PROPOSALS <small>${incoming.length} for you · ${outgoing.length} sent</small></div>
      <ul>${incoming.map((o) => row(o, 'in')).join('')}${outgoing.map((o) => row(o, 'out')).join('')}</ul></section>`;
  }

  rows() {
    const st = this.state, D = this.D, ai = this.sim.ai, me = this.me;
    const alive = new Set(st.provinces.map((p) => p.owner));
    let ids = [...D.met(me)].filter((id) => id !== me && alive.has(id));
    const neighbors = ai.neighborsOf(me);
    if (this.filter === 'allies') ids = ids.filter((id) => D.has(me, id, 'alliance'));
    if (this.filter === 'war') ids = ids.filter((id) => this.sim.combat.atWar(me, id));
    if (this.filter === 'neighbors') ids = ids.filter((id) => neighbors.has(id));
    const rows = ids.map((id) => ({ id, n: st.getNation(id), rel: D.relation(me, id), op: D.opinion(id, me), power: ai.powerOf(id) }));
    const key = { opinion: (r) => r.op.value, power: (r) => r.power, relation: (r) => RELATION_ORDER[r.rel], name: (r) => r.n.name }[this.sort];
    rows.sort((a, b) => {
      const p = key(a), q = key(b);
      return (typeof p === 'string' ? p.localeCompare(q) : p - q) * this.dir || a.id - b.id;
    });
    return rows;
  }

  signature() {
    const D = this.D;
    const day = Math.floor(this.state.clock.time / 864e5);
    const stock = this.sel >= 0 ? JSON.stringify(this.sim.economy.get(this.me)) : '';
    const { incoming, outgoing } = this.pending();
    const offers = [...incoming, ...outgoing].map((o) => `${o.id}:${Math.round(((o.expires ?? 0) - Date.now()) / 60000)}`).join(',');
    const players = [...(this.state.mpPlayers?.values() ?? [])].map((p) => `${p.nation_id}${p.name}`).join(',');
    const friends = [...(this.state.mpFriends ?? [])].join(',');
    return [this.filter, this.sort, this.dir, this.sel, this.me, D.version, day, this.sim.combat.wars.size, this.confirmWar, JSON.stringify(this.trade), this.joinTarget, stock, offers, players, friends, D.coalitions?.size ?? 0].join('|');
  }

  subtitle() {
    const D = this.D, me = this.me;
    const met = D.met(me).size;
    return `${met} nations met · ${D.allies(me).length} allies · ${this.sim.combat.enemiesOf(me).length} wars`;
  }

  render(body) {
    const rows = this.rows();
    const myPower = Math.max(1, this.sim.ai.powerOf(this.me));
    const opCell = (op) => {
      const v = op.value;
      const tip = op.reasons.map((r) => `${r.value > 0 ? '+' : ''}${r.value}  ${r.text}`).join('\n') || 'No strong feelings';
      return `<span class="op ${v >= 25 ? 'good' : v <= -25 ? 'bad' : 'mid'}" title="${esc(tip)}"><span class="op-bar"><i style="left:${v < 0 ? 50 + v / 2 : 50}%;width:${Math.abs(v) / 2}%"></i></span><b>${v > 0 ? '+' : ''}${v}</b></span>`;
    };
    body.innerHTML = `${this.pendingHtml()}
      <div class="win-controls">
        <div class="chips">${FILTERS.map(([k, l]) => `<button type="button" data-filter="${k}" class="${k === this.filter ? 'on' : ''}">${l}</button>`).join('')}</div>
        <label class="sort-select">Sort <select data-sort>${SORTS.map(([k, l]) => `<option value="${k}" ${k === this.sort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <div class="dip-layout ${this.sel >= 0 ? 'has-detail' : ''}">
        <div class="grid-wrap"><table class="win-table dip-table">
          <thead><tr><th class="c-name">Nation</th><th>Relation</th><th>Opinion of you</th><th>Power</th></tr></thead>
          <tbody>${rows.map((r) => `<tr data-nation="${r.id}" class="${r.id === this.sel ? 'sel' : ''}">
            <td class="c-name"><canvas class="flag" data-flag="${r.id}" width="30" height="20"></canvas>${esc(r.n.name)}${this.player(r.id) ? ` <span class="dip-player" title="Played by ${esc(this.player(r.id).name)}">${esc(this.player(r.id).name)}</span>` : ''}${this.tags(r.id)}</td>
            <td><span class="rel rel-${r.rel}">${RELATION_LABEL[r.rel]}</span></td>
            <td>${opCell(r.op)}</td>
            <td class="num">${(r.power / myPower).toFixed(r.power / myPower < 10 ? 1 : 0)}×</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nobody here yet.</td></tr>'}</tbody>
        </table></div>
        ${this.sel >= 0 ? this.detail() : '<p class="hint-line">Pick a nation to see why it feels the way it does, and to propose treaties, trade or war.</p>'}
      </div>`;
    for (const c of body.querySelectorAll('canvas[data-flag]')) {
      const n = this.state.getNation(Number(c.dataset.flag));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      c.width = 30 * dpr; c.height = 20 * dpr; c.style.width = '30px'; c.style.height = '20px';
      const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFlag(g, n.flag, 0, 0, 30, 20);
    }
  }

  detail() {
    const st = this.state, D = this.D, C = this.sim.combat, ai = this.sim.ai, E = this.sim.economy, me = this.me;
    const id = this.sel, n = st.getNation(id);
    if (!n) return '';
    const rel = D.relation(me, id);
    const op = D.opinion(id, me);
    const war = rel === 'war';
    const human = this.player(id);
    const treatyBtn = (type) => {
      if (D.has(me, id, type) && type === 'alliance' && D.sameCoalition?.(me, id)) return `<button type="button" class="btn small ghost" disabled title="Leave the alliance group in the lobby to end this">Alliance group</button>`;
      if (D.has(me, id, type)) return `<button type="button" class="btn small ghost" data-cancel="${type}">Cancel ${esc(TREATIES[type].short.toLowerCase())}</button>`;
      if (type !== 'alliance' && D.has(me, id, 'alliance')) return '';
      if (human) return `<button type="button" class="btn small" data-propose="${type}" ${war ? 'disabled' : ''} title="${esc(war ? 'At war.' : `${human.name} decides.`)}">Propose ${esc(TREATIES[type].short.toLowerCase())}<small>they decide</small></button>`;
      const r = war ? { ok: false, reason: 'At war.' } : D.accepts(id, me, type);
      return `<button type="button" class="btn small ${r.ok ? '' : 'ghost'}" data-propose="${type}" ${war ? 'disabled' : ''} title="${esc(r.ok ? 'They are likely to accept.' : r.reason)}">Propose ${esc(TREATIES[type].short.toLowerCase())}<small>${r.ok ? 'likely yes' : 'likely no'}</small></button>`;
    };
    const myWars = C.enemiesOf(me).filter((e) => e !== id && !C.atWar(id, e));
    if (!myWars.includes(this.joinTarget)) this.joinTarget = myWars[0] ?? -1;
    const keys = E.keys;
    const opt = (sel) => keys.map((k) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(E.set.labels[k])}</option>`).join('');
    const t = this.trade;
    const give = { [t.give]: t.giveAmt }, take = t.takeAmt > 0 ? { [t.take]: t.takeAmt } : {};
    const verdict = war ? { ok: false, reason: 'No trade with an enemy.' } : human ? (D.judgeTrade(id, me, give, {}, { valueCheck: false }).ok ? { ok: true, human: true } : D.judgeTrade(id, me, give, {}, { valueCheck: false })) : D.judgeTrade(id, me, give, take);
    const truce = C.truceUntil(me, id);
    const breaking = D.treatiesOf(me, id).length || truce != null;
    return `<aside class="dip-detail">
      <header><canvas class="flag big" data-flag="${id}" width="48" height="32"></canvas><div><h3>${esc(n.name)}</h3>
        <span class="rel rel-${rel}">${RELATION_LABEL[rel]}</span>${human ? ` <span class="dip-player">Player: ${esc(human.name)}</span>` : ai.personalityOf(id) ? ` <em>${esc(ai.personalityOf(id))}</em>` : ''}</div>
        <button type="button" class="link-btn" data-show="${id}">Show</button></header>
      ${human ? `<div class="dip-human"><p><b>${esc(human.name)}</b> plays ${esc(n.shortName)}. Proposals, trades and peace terms wait for their answer (up to ${esc(String(this.state.multiplayer?.proposalHours ?? 24))} h), and the server applies it on its next tick.</p>
        <button type="button" class="btn small" data-message="${id}">Message ${esc(human.name)}</button></div>`
      : `<div class="dip-op"><b class="${op.value >= 0 ? 'pos' : 'neg'}">${op.value > 0 ? '+' : ''}${op.value}</b> opinion of you
        <ul>${op.reasons.slice(0, 7).map((r) => `<li><span class="${r.value > 0 ? 'pos' : 'neg'}">${r.value > 0 ? '+' : ''}${r.value}</span>${esc(r.text)}</li>`).join('') || '<li class="dim">No strong feelings either way.</li>'}</ul></div>`}
      <div class="section-title">Treaties</div>
      <div class="btn-row wrap">${['nap', 'passage', 'alliance'].map(treatyBtn).join('')}</div>
      ${D.has(me, id, 'alliance') && myWars.length ? `<div class="dip-join"><span>Ask to join your war against</span>
        <select data-join>${myWars.map((e) => `<option value="${e}" ${e === this.joinTarget ? 'selected' : ''}>${esc(st.getNation(e).shortName)}</option>`).join('')}</select>
        <button type="button" class="btn small" data-ask>Ask</button></div>` : ''}
      <div class="section-title">Trade and gifts</div>
      <div class="dip-trade">
        <label>You give <input type="number" min="0" step="50" value="${t.giveAmt}" data-trade="giveAmt"><select data-trade="give">${opt(t.give)}</select></label>
        <label>You get <input type="number" min="0" step="50" value="${t.takeAmt}" data-trade="takeAmt"><select data-trade="take">${opt(t.take)}</select></label>
        <p class="dip-verdict ${verdict.ok ? 'pos' : 'neg'}">${verdict.ok ? (verdict.human ? (t.takeAmt > 0 ? `${esc(human.name)} decides.` : 'A gift: it arrives with the next server tick.') : t.takeAmt > 0 ? 'They would accept.' : 'A gift: they will like you more.') : esc(verdict.reason)}</p>
        <div class="btn-row"><button type="button" class="btn small" data-offer ${t.takeAmt > 0 && !war ? '' : 'disabled'}>Offer trade</button>
          <button type="button" class="btn small ghost" data-gift ${war ? 'disabled' : ''}>Send as a gift</button></div>
      </div>
      <div class="section-title">War and peace</div>
      <div class="btn-row wrap">${D.sameCoalition?.(me, id) && !war
        ? `<p class="hint-line">In your alliance ${esc(D.coalitionOf(me).name)}: leave it in the lobby before you can go to war with them.</p>`
        : war
        ? '<button type="button" class="btn small" data-peace>Negotiate peace</button>'
        : this.confirmWar
          ? `<p class="hint-line warn">${breaking ? `This breaks your ${truce != null && !D.treatiesOf(me, id).length ? 'truce' : 'treaty'}: every nation will think less of you.` : 'Their allies will join the war.'}</p>
             <button type="button" class="btn small danger" data-war="confirm">Declare war</button><button type="button" class="btn small ghost" data-war="cancel">Cancel</button>`
          : '<button type="button" class="btn small danger" data-war="ask">Declare war…</button>'}</div>
    </aside>`;
  }

  live(body) {
    const c = body.querySelector('.dip-detail canvas[data-flag]');
    if (c && !c.dataset.done) {
      c.dataset.done = '1';
      drawFlag(c.getContext('2d'), this.state.getNation(Number(c.dataset.flag)).flag, 0, 0, 48, 32);
    }
  }

  onClick(e) {
    const st = this.state, D = this.D, me = this.me, notice = this.actions.notice;
    const b = e.target.closest('button, tr[data-nation]');
    if (!b) return false;
    const d = b.dataset;
    if (b.matches('tr[data-nation]')) { this.sel = Number(d.nation) === this.sel ? -1 : Number(d.nation); this.confirmWar = false; return true; }
    if (d.filter) { this.filter = d.filter; return true; }
    if (d.answer) {
      const id = Number(d.answer), yes = d.yes === '1';
      this.sim.commands.issue(d.kind === 'peace' ? 'peace.answer' : 'proposal.answer', { id, yes });
      this.sim.commands.pending.get(me)?.delete(id);
      (st.mpAnswered ??= new Set()).add(id);
      notice(`Answer sent (${yes ? 'accepted' : 'declined'}): applied on the next server tick.`);
      return true;
    }
    if (d.withdraw) {
      this.sim.commands.issue('proposal.withdraw', { nation: Number(d.to), id: Number(d.withdraw) });
      (st.mpAnswered ??= new Set()).add(Number(d.withdraw));
      notice('Proposal withdrawn.');
      return true;
    }
    if (d.message) { this.actions.openChat?.(Number(d.message)); return false; }
    const id = this.sel, n = st.getNation(id);
    if (d.show) { this.actions.focusNation(Number(d.show)); return false; }
    const issue = (kind, payload) => this.sim.commands.issue(kind, payload);
    if (d.propose) {
      const r = issue('treaty.propose', { nation: id, type: d.propose });
      notice(r.pending ? (this.player(id) ? `Proposal sent to ${this.player(id).name} (${n.shortName}): they decide` : `Proposal sent to ${n.shortName}: the answer comes with the next server tick`) : r.ok ? `${n.shortName} accepts the ${TREATIES[d.propose].label.toLowerCase()}` : `${n.shortName} declines: ${r.error}`);
      return true;
    }
    if (d.cancel) { issue('treaty.cancel', { nation: id, type: d.cancel }); notice(`You ended the ${TREATIES[d.cancel].label.toLowerCase()} with ${n.shortName}`); return true; }
    if ('ask' in d) {
      const r = issue('war.ask-join', { nation: id, target: this.joinTarget });
      notice(r.pending ? `Request sent to ${n.shortName}` : r.ok ? `${n.shortName} joins your war against ${st.getNation(this.joinTarget).shortName}` : `${n.shortName} declines: ${r.error}`);
      return true;
    }
    if ('offer' in d || 'gift' in d) {
      const t = this.trade;
      const give = { [t.give]: t.giveAmt };
      const r = 'gift' in d ? issue('trade.gift', { nation: id, give }) : issue('trade.offer', { nation: id, give, take: { [t.take]: t.takeAmt } });
      notice(r.pending ? `Sent to ${n.shortName}: settled on the next server tick` : r.ok ? ('gift' in d ? `${n.shortName} thanks you for the gift (+${r.boost} opinion)` : `${n.shortName} accepts the trade`) : `${n.shortName}: ${r.error}`);
      return true;
    }
    if ('peace' in d) { this.actions.openPeace?.(id); return true; }
    if (d.war === 'ask') { this.confirmWar = true; return true; }
    if (d.war === 'cancel') { this.confirmWar = false; return true; }
    if (d.war === 'confirm') { issue('war.declare', { target: id }); this.confirmWar = false; notice(`You declared war on ${n.name}`); return true; }
    return false;
  }

  onChange(e) {
    const t = e.target;
    if (t.dataset.sort != null && t.matches('select[data-sort]')) {
      const k = t.value;
      this.dir = k === this.sort ? -this.dir : (k === 'name' || k === 'relation' ? 1 : -1);
      this.sort = k;
      return true;
    }
    if (t.matches('select[data-join]')) { this.joinTarget = Number(t.value); return true; }
    if (t.dataset.trade) {
      const f = t.dataset.trade;
      this.trade[f] = f.endsWith('Amt') ? Math.max(0, Math.round(Number(t.value) || 0)) : t.value;
      return true;
    }
    return false;
  }
}

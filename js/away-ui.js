/**
 * away-ui.js — "While you were away" (step 14).
 *
 * When a player comes back to a multiplayer game, the server's event log
 * (public.game_events, js/game-events.js) has what happened since they last
 * looked (game_players.read_events_to). This screen comes first, before any
 * proposal popups: a headline, counts (battles, land, wars, proposals) and the
 * list, newest first, each with a Show button when it happened somewhere.
 * Continue marks it read on the server, so another device won't show it again.
 */

import { esc } from './ui-kit.js';

const ICON = { war: '⚔', attacked: '⚠', battle: '✦', lost: '▼', gained: '▲', peace: '☮', treaty: '✍', proposal: '✉', answer: '↩', expired: '⌛', ended: '⚑' };
const TONE = { war: 'bad', attacked: 'bad', lost: 'bad', gained: 'good', peace: 'good', treaty: 'good', proposal: 'accent', answer: 'accent', expired: 'dim', ended: 'accent' };

export class AwayUI {
  constructor(state, { focusNode, enablePush } = {}) {
    this.state = state;
    this.focusNode = focusNode;
    this.enablePush = enablePush;
    this.el = document.getElementById('away-modal');
    this.onDone = null;
    this.events = [];
    this.el.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('keydown', (e) => {
      if (!this.el.hidden && (e.key === 'Escape' || e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); this.close(); }
    }, true);
  }

  get open() { return !this.el.hidden; }

  /** Show the summary. `push`: { state, label } for the opt-in line. → resolves when closed. */
  show(events, { since, push } = {}) {
    this.events = [...events].sort((a, b) => b.id - a.id);
    this.since = since;
    this.push = push;
    this.render();
    this.el.hidden = false;
    this.el.querySelector('[data-away="close"]')?.focus({ preventScroll: true });
    return new Promise((res) => { this.onDone = res; });
  }

  close() {
    if (this.el.hidden) return;
    this.el.hidden = true;
    const done = this.onDone;
    this.onDone = null;
    done?.();
  }

  stats() {
    const ev = this.events;
    const sum = (k, f) => ev.filter((e) => e.kind === k && (!f || f(e))).length;
    const provinces = (k) => ev.filter((e) => e.kind === k).reduce((t, e) => t + (e.data?.provinces?.length ?? 1), 0);
    return [
      { label: 'Battles won', value: sum('battle', (e) => e.data?.won), tone: 'good' },
      { label: 'Battles lost', value: sum('battle', (e) => e.data?.lost), tone: 'bad' },
      { label: 'Provinces lost', value: provinces('lost'), tone: 'bad' },
      { label: 'Provinces taken', value: provinces('gained'), tone: 'good' },
      { label: 'Wars on you', value: sum('war'), tone: 'bad' },
      { label: 'Proposals', value: sum('proposal'), tone: 'accent' },
    ];
  }

  headline() {
    const ev = this.events;
    const ended = ev.find((e) => e.kind === 'ended');
    if (ended) return ended.text;
    const war = ev.find((e) => e.kind === 'war');
    const lost = ev.filter((e) => e.kind === 'lost');
    if (lost.some((e) => e.data?.capital)) return 'Your capital fell while you were away.';
    if (war) return war.text;
    const nLost = lost.reduce((t, e) => t + (e.data?.provinces?.length ?? 1), 0);
    if (lost.length) return `You lost ${nLost} province${nLost === 1 ? '' : 's'}.`;
    const p = ev.filter((e) => e.kind === 'proposal').length;
    if (p) return `${p} proposal${p === 1 ? '' : 's'} waiting for your answer.`;
    return `${ev.length} thing${ev.length === 1 ? '' : 's'} happened.`;
  }

  render() {
    const ago = this.since ? Math.max(1, Math.round((Date.now() - Date.parse(this.since)) / 60000)) : null;
    const agoText = ago == null ? '' : ago < 90 ? `${ago} min` : ago < 48 * 60 ? `${Math.round(ago / 60)} h` : `${Math.round(ago / 1440)} days`;
    const stats = this.stats().filter((s) => s.value > 0);
    const rows = this.events.slice(0, 60).map((e) => `<li class="away-ev ${TONE[e.kind] ?? ''}">
      <span class="away-ic" aria-hidden="true">${ICON[e.kind] ?? '•'}</span>
      <span class="away-text">${esc(e.text)}</span>
      ${e.data?.node != null ? `<button type="button" class="link-btn" data-node="${e.data.node}">Show</button>` : '<span></span>'}</li>`).join('');
    const more = this.events.length > 60 ? `<li class="away-more">…and ${this.events.length - 60} older ones.</li>` : '';
    const push = this.push;
    this.el.innerHTML = `<div class="report-card away-card" role="dialog" aria-modal="true" aria-labelledby="away-title">
      <div class="alert-kicker">WHILE YOU WERE AWAY${agoText ? ` · ${esc(agoText)}` : ''}</div>
      <h2 id="away-title">${esc(this.headline())}</h2>
      ${stats.length ? `<dl class="away-stats">${stats.map((s) => `<div class="${s.tone}"><dt>${esc(s.label)}</dt><dd>${s.value}</dd></div>`).join('')}</dl>` : ''}
      <ol class="away-list">${rows}${more}</ol>
      ${push?.state === 'off' ? '<p class="away-push"><button type="button" class="btn small ghost" data-away="push">Notify me while I\'m away</button><small>Browser notifications for wars, attacks and proposals.</small></p>'
        : push?.state === 'ios-install' ? '<p class="away-push"><small>On iPhone and iPad, add Iron Meridian to your Home Screen (Share → Add to Home Screen) to get notifications while away.</small></p>' : ''}
      <div class="btn-row"><button type="button" class="btn primary" data-away="close">Continue</button></div>
    </div>`;
  }

  async onClick(e) {
    if (e.target === this.el) { this.close(); return; }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.away === 'close') { this.close(); return; }
    if (b.dataset.away === 'push') {
      b.disabled = true;
      const r = await this.enablePush?.().catch((err) => ({ error: err.message }));
      b.closest('.away-push').innerHTML = `<small>${esc(r?.error ?? 'Notifications are on for this device.')}</small>`;
      return;
    }
    if (b.dataset.node != null) { this.close(); this.focusNode?.(Number(b.dataset.node)); }
  }
}

/**
 * chat-ui.js — In-game chat for multiplayer games (step 14).
 *
 * Channels: Everyone (the whole game), Allies (the players allied with you,
 * when there are any) and a private channel with each other player. Messages
 * come from public.game_chat through the lobby backend; the server decides
 * who reads what (row-level security), caps length and rate, masks words when
 * the game's profanity filter is on, and refuses muted players.
 *
 * Collapsible panel: a "Chat" button in the game bar with an unread badge
 * opens it; on desktop it sits at the bottom right, on phones it is a bottom
 * sheet over the lower part of the map that collapses back to the button.
 * The game's creator gets a settings tab: the profanity filter and muting.
 * What was read is remembered per game in this browser (localStorage).
 */

import { esc } from './ui-kit.js';
import { drawFlag } from './flags.js';
import { CHAT } from './chat-filter.js';

const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export class ChatUI {
  constructor(state, { notice, onUnread } = {}) {
    this.state = state;
    this.notice = notice;
    this.onUnread = onUnread;
    this.el = document.getElementById('chat-panel');
    this.client = null;
    this.messages = [];
    this.channel = 'global';
    this.isOpen = false;
    this.error = '';
    this.draft = '';
    this.sending = false;
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('submit', (e) => { e.preventDefault(); this.send(); });
    this.el.addEventListener('input', (e) => {
      if (!e.target.matches('textarea')) return;
      this.draft = e.target.value;
      const c = this.el.querySelector('.chat-count');
      if (c) { c.textContent = `${this.draft.length}/${CHAT.maxLength}`; c.classList.toggle('over', this.draft.length > CHAT.maxLength); }
    });
    this.el.addEventListener('keydown', (e) => {
      if (e.target.matches('textarea') && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); }
      if (e.key === 'Escape') { e.stopPropagation(); this.close(); }
      // Typing in chat mustn't trigger the game's keyboard shortcuts.
      e.stopPropagation();
    });
    state.events.on('mp:roster', () => { if (this.client) this.render(); });
    state.events.on('diplomacy', () => { if (this.client && this.isOpen) this.render(); });
  }

  get me() { return this.state.playerNationId; }
  get gameId() { return this.client?.game?.id; }
  get players() { return this.state.mpPlayers ?? new Map(); }

  async enter(client) {
    this.client = client;
    this.messages = [];
    this.channel = 'global';
    this.error = '';
    this.draft = '';
    this.isOpen = false;
    this.read = this.loadRead();
    this.el.hidden = true;
    await this.fetch();
  }

  leave() { this.client = null; this.messages = []; this.close(); }

  async fetch() {
    if (!this.client) return;
    const after = this.messages.at(-1)?.id ?? 0;
    const rows = await this.client.net.chat(this.gameId, after).catch(() => []);
    this.add(rows);
  }

  /** A message from Realtime (or a nudge to fetch: the demo and tests send none). */
  async onMessage(row) {
    if (row?.id && row.body != null) this.add([row]);
    else await this.fetch();
  }

  add(rows) {
    const have = new Set(this.messages.map((m) => m.id));
    let added = false;
    for (const r of rows ?? []) if (!have.has(r.id)) { this.messages.push(r); added = true; }
    if (!added) return;
    this.messages.sort((a, b) => a.id - b.id);
    if (this.messages.length > 300) this.messages = this.messages.slice(-300);
    if (this.isOpen) this.markRead(this.channel);
    if (this.isOpen) this.render();
    this.onUnread?.(this.unread());
  }

  /** global | allies | dm:<nation> */
  channelOf(m) {
    if (m.channel !== 'dm') return m.channel;
    const other = m.nation_id === this.me ? (m.recipients ?? []).find((n) => n !== this.me) : m.nation_id;
    return `dm:${other}`;
  }

  /** The channels to show: Everyone, Allies (if allied with a player), one per other player. */
  channels() {
    const D = this.client?.sim?.diplomacy;
    const others = [...this.players.values()].filter((p) => !p.me);
    const out = [{ id: 'global', label: 'Everyone' }];
    const allied = others.filter((p) => D?.has(this.me, p.nation_id, 'alliance'));
    if (allied.length || this.messages.some((m) => m.channel === 'allies')) out.push({ id: 'allies', label: 'Allies', title: allied.map((p) => p.name).join(', ') || 'No allied players right now' });
    for (const p of others) out.push({ id: `dm:${p.nation_id}`, label: p.name, nation: p.nation_id, title: `Private: ${p.name} (${this.state.getNation(p.nation_id)?.shortName ?? ''})` });
    if (this.isCreator) out.push({ id: 'settings', label: '⚙', title: 'Chat settings (you created this game)' });
    return out;
  }

  get isCreator() { return !!this.client?.game?.created_by_me; }

  unread(channel = null) {
    let n = 0;
    for (const m of this.messages) {
      if (m.nation_id === this.me) continue;
      const c = this.channelOf(m);
      if (channel && c !== channel) continue;
      if (m.id > (this.read[c] ?? 0)) n++;
    }
    return n;
  }

  readKey() { return `im:chat-read:${this.gameId}:${this.me}`; }
  loadRead() { try { return JSON.parse(localStorage.getItem(this.readKey()) || '{}'); } catch { return {}; } }
  markRead(channel) {
    const last = this.messages.filter((m) => this.channelOf(m) === channel).at(-1);
    if (!last || (this.read[channel] ?? 0) >= last.id) return;
    this.read[channel] = last.id;
    try { localStorage.setItem(this.readKey(), JSON.stringify(this.read)); } catch { /* private mode */ }
    this.onUnread?.(this.unread());
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }
  open(channel = null) {
    if (!this.client) return;
    if (channel) this.channel = channel;
    this.isOpen = true;
    this.el.hidden = false;
    document.body.classList.add('chat-open');
    this.markRead(this.channel);
    this.render();
    requestAnimationFrame(() => this.el.querySelector('textarea')?.focus({ preventScroll: true }));
  }
  close() {
    this.isOpen = false;
    this.el.hidden = true;
    document.body.classList.remove('chat-open');
    this.onUnread?.(this.unread());
  }

  /** Open a private chat with a player (from the Diplomacy window). */
  openWith(nation) { this.open(`dm:${nation}`); }

  name(nation) {
    const p = this.players.get(nation);
    const n = this.state.getNation(nation);
    return p ? `${p.name}` : n?.shortName ?? 'Someone';
  }

  render() {
    if (!this.client || !this.isOpen) return;
    const chans = this.channels();
    if (!chans.some((c) => c.id === this.channel)) this.channel = 'global';
    const me = this.me;
    const tabs = chans.map((c) => {
      const u = c.id === 'settings' ? 0 : this.unread(c.id);
      return `<button type="button" role="tab" class="chat-tab ${c.id === this.channel ? 'on' : ''}" data-chan="${esc(c.id)}" aria-selected="${c.id === this.channel}" title="${esc(c.title ?? c.label)}">
        ${c.nation != null ? `<canvas class="chat-flag" data-flag="${c.nation}" width="18" height="12"></canvas>` : ''}<span>${esc(c.label)}</span>${u ? `<b class="badge">${u}</b>` : ''}</button>`;
    }).join('');
    let body;
    if (this.channel === 'settings') body = this.settingsHtml();
    else {
      const list = this.messages.filter((m) => this.channelOf(m) === this.channel);
      const seat = this.players.get(me);
      const muted = !!seat?.muted;
      const hint = this.channel === 'global' ? 'Everyone in this game reads this channel.'
        : this.channel === 'allies' ? 'Only the players allied with you right now.'
          : `Only you and ${esc(this.name(Number(this.channel.slice(3))))}.`;
      body = `<ol class="chat-list" aria-live="polite">${list.map((m) => {
        const mine = m.nation_id === me;
        return `<li class="chat-msg ${mine ? 'mine' : ''}"><div class="chat-meta"><canvas class="chat-flag" data-flag="${m.nation_id}" width="18" height="12"></canvas>
          <b>${esc(mine ? 'You' : this.name(m.nation_id))}</b><span>${esc(this.state.getNation(m.nation_id)?.shortName ?? '')}</span><time>${esc(time(m.created_at))}</time></div>
          <p>${esc(m.body)}</p></li>`;
      }).join('') || `<li class="chat-empty">No messages yet. ${hint}</li>`}</ol>
        <form class="chat-form">
          ${muted ? '<p class="chat-error">The game\'s creator has muted you in this game.</p>' : ''}
          ${this.error ? `<p class="chat-error" role="alert">${esc(this.error)}</p>` : ''}
          <div class="chat-input"><textarea rows="1" maxlength="${CHAT.maxLength + 50}" placeholder="${this.channel === 'global' ? 'Message everyone' : this.channel === 'allies' ? 'Message your allies' : `Message ${esc(this.name(Number(this.channel.slice(3))))}`}" aria-label="Message" ${muted ? 'disabled' : ''}>${esc(this.draft)}</textarea>
          <button type="submit" class="btn primary small" ${muted || this.sending ? 'disabled' : ''}>Send</button></div>
          <small class="chat-count ${this.draft.length > CHAT.maxLength ? 'over' : ''}">${this.draft.length}/${CHAT.maxLength}</small>
        </form>`;
    }
    this.el.innerHTML = `<div class="chat-card" role="dialog" aria-label="Chat">
      <header class="chat-head"><span class="chat-title">CHAT</span><span class="chat-game">${esc(this.client.game.name)}</span>
        <button type="button" class="icon-btn" data-chat="close" aria-label="Hide chat" title="Hide chat">▾</button></header>
      <nav class="chat-tabs" role="tablist">${tabs}</nav>${body}</div>`;
    for (const c of this.el.querySelectorAll('canvas[data-flag]')) {
      const n = this.state.getNation(Number(c.dataset.flag));
      if (n) drawFlag(c.getContext('2d'), n.flag, 0, 0, 18, 12);
    }
    const list = this.el.querySelector('.chat-list');
    if (list) list.scrollTop = list.scrollHeight;
  }

  settingsHtml() {
    const g = this.client.game;
    const others = [...this.players.values()].filter((p) => !p.me);
    return `<div class="chat-settings">
      <label class="chat-toggle"><input type="checkbox" data-chat="filter" ${g.chat_filter ? 'checked' : ''}> Profanity filter <small>masks common swear words and slurs in new messages, for everyone</small></label>
      <div class="section-title">Players</div>
      <ul class="chat-players">${others.map((p) => `<li><canvas class="chat-flag" data-flag="${p.nation_id}" width="18" height="12"></canvas>
        <span>${esc(p.name)} <small>${esc(this.state.getNation(p.nation_id)?.shortName ?? '')}${p.muted ? ' · muted' : ''}</small></span>
        <button type="button" class="btn small ${p.muted ? '' : 'ghost'}" data-mute="${p.nation_id}" data-on="${p.muted ? 0 : 1}">${p.muted ? 'Unmute' : 'Mute'}</button></li>`).join('') || '<li class="dim">No other players yet.</li>'}</ul>
      ${this.error ? `<p class="chat-error" role="alert">${esc(this.error)}</p>` : ''}
      <p class="hint-line">A muted player can still read the chat and play, but can't write in this game.</p></div>`;
  }

  async send() {
    if (this.sending || !this.client) return;
    const body = this.draft.trim();
    if (!body) return;
    if (body.length > CHAT.maxLength) { this.error = `Messages are at most ${CHAT.maxLength} characters.`; this.render(); return; }
    const [kind, to] = this.channel.startsWith('dm:') ? ['dm', Number(this.channel.slice(3))] : [this.channel, null];
    this.sending = true;
    this.error = '';
    try {
      const row = await this.client.net.sendChat(this.gameId, kind, body, to);
      this.draft = '';
      if (row?.id) this.add([{ channel: kind, nation_id: this.me, recipients: to != null ? [this.me, to] : null, created_at: new Date().toISOString(), ...row }]);
      this.markRead(this.channel);
    } catch (e) {
      this.error = e.message;
    }
    this.sending = false;
    this.render();
    this.el.querySelector('textarea')?.focus({ preventScroll: true });
  }

  async onClick(e) {
    const b = e.target.closest('button, input[data-chat]');
    if (!b) return;
    if (b.dataset.chat === 'close') { this.close(); return; }
    if (b.dataset.chan) { this.channel = b.dataset.chan; this.error = ''; this.markRead(this.channel); this.render(); return; }
    // Anything else (the Send button submits the form) is not ours: re-rendering now would drop the submit.
    if (b.dataset.chat !== 'filter' && b.dataset.mute == null) return;
    try {
      if (b.dataset.chat === 'filter') {
        this.client.game = { ...this.client.game, ...(await this.client.net.setGame(this.gameId, { chat_filter: b.checked })) };
        this.notice?.(b.checked ? 'Profanity filter on for this game.' : 'Profanity filter off.');
      }
      if (b.dataset.mute) {
        const on = b.dataset.on === '1';
        await this.client.net.mute(this.gameId, Number(b.dataset.mute), on);
        await this.client.refreshRoster();
        this.notice?.(`${this.name(Number(b.dataset.mute))} ${on ? 'muted' : 'unmuted'} in this game.`);
      }
      this.error = '';
    } catch (err) { this.error = err.message; }
    this.render();
  }
}

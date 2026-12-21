/**
 * lobby-ui.js — The multiplayer lobby screen (steps 11A–11B; a beta for approved testers).
 *
 * Shown only when config MULTIPLAYER_PREVIEW allows it (owners): everyone else
 * keeps the disabled "Multiplayer · Coming soon" menu item.
 *   list    open games (name, era, speed, seats taken), Create game, Refresh
 *   create  name, era, map seed (Fictional World), speed, player limit
 *   game    the game's facts, your seat, a nation picker (taken ones grayed
 *           out), Join / Leave
 *   game    also its alliance groups (step 16): create one (name, member limit,
 *           open or invitation only), join one, join a random open one,
 *           invite players, leave. Members are allied in the game.
 *   friends add by name, accept or decline requests, remove; your friends'
 *           games, to join them. Being friends is not a treaty.
 */

import { esc } from './ui-kit.js';
import { ERAS, getEra, loadEraData } from './eras.js';
import { generateMap } from './map.js';
import { eraArt } from './art.js';
import { SPEEDS, INACTIVE_DAYS, PROPOSAL_HOURS } from './lobby.js';

const STATUS = { open: 'waiting for players', running: 'running', paused: 'paused', finished: 'ended' };

export class LobbyUI {
  /** @param {object} lobby  js/lobby.js backend   @param {{ enter(game, seat) }} actions */
  constructor(lobby, actions = {}) {
    this.lobby = lobby;
    this.actions = actions;
    this.el = document.getElementById('lobby-body');
    this.view = 'list';
    this.games = [];
    this.game = null;      // the game open in the 'game' view
    this.nations = null;   // its nations: [{ id, name, major }]
    this.taken = [];
    this.seat = null;
    this.pick = -1;
    this.filter = '';
    this.message = '';
    this.busy = false;
    this.coalitions = [];  // the open game's alliance groups (step 16)
    this.friendList = [];
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('submit', (e) => {
      e.preventDefault();
      if (e.target.classList.contains('lobby-ally-form')) return this.createAlliance(e.target);
      if (e.target.classList.contains('lobby-friend-form')) return this.addFriend(e.target);
      this.createFromForm(e.target);
    });
    this.el.addEventListener('input', (e) => {
      if (e.target.id === 'lobby-filter') { this.filter = e.target.value; this.renderNations(); }
      if (e.target.name === 'era') this.el.querySelector('.lobby-seed').hidden = e.target.value !== 'fictional';
    });
  }

  async open() {
    this.view = 'list';
    this.message = '';
    await this.refresh();
  }

  async refresh() {
    // Its own flag, not busy: the create form disables its button while busy.
    this.loading = true;
    this.render();
    let message = '';
    try { this.games = await this.lobby.list(); } catch (err) { this.games = []; message = err.message; }
    this.loading = false;
    // The player may have moved on (Create game, a game page) while the list loaded: don't redraw that form over what they typed.
    if (this.view !== 'list') return;
    this.message = message;
    this.render();
  }

  render() {
    if (this.view === 'create') return this.renderCreate();
    if (this.view === 'game') return this.renderGame();
    if (this.view === 'friends') return this.renderFriends();
    const rows = this.games.map((g) => `<li class="lobby-game">
        <button type="button" class="lobby-open" data-game="${esc(g.id)}">
          ${eraArt(g.era) ? `<img class="lg-art" src="${esc(eraArt(g.era).url)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}
          <span class="lg-name">${esc(g.name)}${g.mine ? ' <span class="lg-mine">JOINED</span>' : ''}</span>
          <span class="lg-meta"><span class="lg-status st-${esc(g.status)}">${esc(STATUS[g.status] ?? g.status)}</span> · ${esc(getEra(g.era)?.label ?? g.era)}${g.map_seed ? ` · seed ${esc(g.map_seed)}` : ''} · 1 day per ${Number(g.minutes_per_day)} min</span>
          <span class="lg-seats" aria-label="${g.players} of ${g.max_players} players">${g.players}/${g.max_players}</span>
        </button></li>`).join('');
    this.el.innerHTML = `
      <div class="lobby-tools">
        <button type="button" class="btn primary small" data-lobby="create">Create game</button>
        <button type="button" class="btn ghost small" data-lobby="refresh" ${this.loading ? 'disabled' : ''}>${this.loading ? 'Loading…' : 'Refresh'}</button>
        ${this.lobby.friends ? '<button type="button" class="btn ghost small" data-lobby="friends">Friends</button>' : ''}
      </div>
      ${this.message ? `<p class="lobby-msg bad" role="alert">${esc(this.message)}</p>` : ''}
      ${this.games.length ? `<ul class="lobby-list" aria-label="Open games">${rows}</ul>` : this.loading ? '' : '<p class="hint">No open games yet. Create one.</p>'}
      <p class="lobby-note">Beta: expect rough edges, and games may be reset while multiplayer is tested. Games run on the server around the clock, also while everyone is offline; computer nations fill every seat without a player.${this.lobby.demo ? ' Demo: this browser plays the server, and only while the page is open.' : ''}</p>`;
  }

  renderCreate() {
    const eras = ERAS.map((e) => `<option value="${e.id}" ${e.id === 'ww2' ? 'selected' : ''}>${esc(e.label)}${e.year ? ` (${esc(String(e.year))})` : ''}</option>`).join('');
    const speeds = SPEEDS.map((s) => `<option value="${s.minutes}" ${s.minutes === 4 ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
    this.el.innerHTML = `<form class="lobby-form" novalidate>
      <label>Name <input name="name" maxlength="60" required value="New campaign"></label>
      <label>Era <select name="era">${eras}</select></label>
      <label class="lobby-seed" hidden>Map seed <input name="seed" maxlength="40" value="${esc(`MP-${Math.random().toString(36).slice(2, 7).toUpperCase()}`)}"></label>
      <label>Speed <select name="speed">${speeds}</select></label>
      <label>Players <input name="players" type="number" min="2" max="20" value="10"></label>
      <label>Hand a quiet player's nation to the computer after <select name="inactive">${INACTIVE_DAYS.map((d) => `<option value="${d}" ${d === 7 ? 'selected' : ''}>${d} day${d === 1 ? '' : 's'}</option>`).join('')}</select></label>
      <label>Proposals between players expire after <select name="proposals">${PROPOSAL_HOURS.map((h) => `<option value="${h}" ${h === 24 ? 'selected' : ''}>${h} hours</option>`).join('')}</select></label>
      <label class="lobby-check"><input type="checkbox" name="filter"> Profanity filter in chat <small>(off by default; you can change it in the game)</small></label>
      ${this.message ? `<p class="lobby-msg bad" role="alert">${esc(this.message)}</p>` : ''}
      <div class="btn-row">
        <button type="submit" class="btn primary" ${this.busy ? 'disabled' : ''}>Create game</button>
        <button type="button" class="btn ghost" data-lobby="list">Cancel</button>
      </div>
      <p class="lobby-note">Computer nations fill every nation without a player. The game starts when you start it, or by itself when every seat is taken.</p>
    </form>`;
  }

  async createFromForm(form) {
    const f = new FormData(form);
    const name = String(f.get('name') ?? '').trim();
    const players = Number(f.get('players'));
    if (!name) { this.message = 'Give the game a name.'; return this.render(); }
    if (!(players >= 2 && players <= 20)) { this.message = 'Players: 2 to 20.'; return this.render(); }
    this.busy = true;
    try {
      const g = await this.lobby.create({ name, era: String(f.get('era')), mapSeed: String(f.get('seed') ?? '').trim() || 'MP-1', minutesPerDay: Number(f.get('speed')), maxPlayers: players, inactiveDays: Number(f.get('inactive') ?? 7), proposalHours: Number(f.get('proposals') ?? 24), chatFilter: f.get('filter') === 'on' });
      this.message = '';
      this.busy = false;
      await this.openGame({ ...g, players: 0, mine: false });
    } catch (err) {
      this.busy = false;
      this.message = err.message;
      this.render();
    }
  }

  async openGame(g) {
    // Fresh lobby facts (a join can start the game by itself).
    g = (await this.lobby.list().catch(() => [])).find((x) => x.id === g.id) ?? g;
    this.view = 'game';
    this.game = g;
    this.nations = null;
    this.pick = -1;
    this.filter = '';
    this.message = '';
    this.render();
    try {
      const [taken, seat, nations] = await Promise.all([this.lobby.taken(g.id), this.lobby.seat(g.id), nationsOf(g)]);
      this.taken = taken;
      this.seat = seat;
      this.nations = nations;
      this.coalitions = seat && this.lobby.coalitions ? await this.lobby.coalitions(g.id).catch(() => []) : [];
    } catch (err) { this.message = err.message; }
    this.render();
  }

  renderGame() {
    const g = this.game;
    const n = (id) => this.nations?.find((x) => x.id === id)?.name ?? `Nation ${id}`;
    this.el.innerHTML = `
      <div class="lobby-game-head"${eraArt(g.era) ? ` style="--art:url('${esc(eraArt(g.era).url)}')"` : ''}>
        <h3>${esc(g.name)}</h3>
        <p class="lg-meta">${esc(getEra(g.era)?.label ?? g.era)}${g.map_seed ? ` · seed ${esc(g.map_seed)}` : ''} · 1 game day per ${Number(g.minutes_per_day)} real min · ${this.taken.length}/${g.max_players} players</p>
      </div>
      ${this.message ? `<p class="lobby-msg bad" role="alert">${esc(this.message)}</p>` : ''}
      ${this.seat ? `<div class="lobby-seat"><span>You play <b>${esc(n(this.seat.nation_id))}</b>${this.seat.ai_controlled ? ' (handed to the computer while you were away)' : ''}.</span>
          ${g.status !== 'finished' ? '<button type="button" class="btn ghost small" data-lobby="leave">Leave game</button>' : ''}</div>
          <div class="btn-row">
            ${g.status === 'running' || g.status === 'paused' || g.status === 'finished' ? `<button type="button" class="btn primary" data-lobby="enter">${g.status === 'finished' ? 'View final map' : 'Enter game'}</button>` : ''}
            ${g.created_by_me && g.status === 'open' ? '<button type="button" class="btn primary" data-lobby="start">Start game</button>' : ''}
            ${g.created_by_me && g.status === 'running' ? '<button type="button" class="btn ghost" data-lobby="pause">Pause</button>' : ''}
            ${g.created_by_me && g.status === 'paused' ? '<button type="button" class="btn ghost" data-lobby="resume">Resume</button>' : ''}
          </div>
          <p class="lobby-note">${g.status === 'open' ? (g.created_by_me ? 'Start the game when you\'re ready (it also starts by itself once every seat is taken). Computer nations fill the empty seats.' : 'Waiting for the creator to start the game, or for every seat to be taken.')
            : g.status === 'finished' ? `This game has ended${g.end_reason ? `: ${esc(g.end_reason)}` : '.'}`
            : `Leaving hands your nation to the computer. Away for ${g.inactive_days ?? 7} days, it's handed over too.`}</p>
          ${g.status !== 'finished' && this.lobby.coalitions ? this.allianceHtml(n) : ''}`
        : `<div class="lobby-pick">
          <input id="lobby-filter" type="search" placeholder="Find a nation" aria-label="Find a nation" value="${esc(this.filter)}">
          <ul class="lobby-nations" role="listbox" aria-label="Nations"></ul>
          <button type="button" class="btn primary" data-lobby="join" ${this.pick >= 0 && !this.busy ? '' : 'disabled'}>${this.pick >= 0 ? `Join as ${esc(n(this.pick))}` : 'Pick a nation'}</button>
        </div>`}
      <div class="btn-row"><button type="button" class="btn ghost small" data-lobby="list">‹ All games</button></div>`;
    this.renderNations();
  }

  /** The game's alliance groups (step 16), for a seated player. */
  allianceHtml(n) {
    const mine = this.coalitions.find((c) => c.mine);
    const grouped = new Set(this.coalitions.flatMap((c) => c.nations));
    const others = this.taken.filter((x) => !grouped.has(x));
    const rows = this.coalitions.map((c) => {
      const full = c.nations.length >= c.max_members;
      const canJoin = !mine && !full && (c.open || c.invited);
      return `<li class="lobby-ally${c.mine ? ' mine' : ''}">
        <div class="la-head"><b>${esc(c.name)}</b> <small>${c.nations.length}/${c.max_members} · ${c.open ? 'open' : 'invitation only'}${c.invited ? ' · <span class="la-inv">invited</span>' : ''}</small>
          ${canJoin ? `<button type="button" class="btn small primary" data-ally-join="${esc(c.id)}">${c.invited && !c.open ? 'Accept invitation' : 'Join'}</button>` : ''}
          ${c.mine ? '<button type="button" class="btn small ghost" data-lobby="ally-leave">Leave</button>' : ''}</div>
        <div class="la-members">${c.nations.map((x) => `<span>${esc(n(x))}</span>`).join('')}</div>
        ${c.mine && !full && others.length ? `<div class="la-invite"><select aria-label="Invite a player" data-ally-pick>${others.map((x) => `<option value="${x}">${esc(n(x))}</option>`).join('')}</select>
          <button type="button" class="btn small ghost" data-ally-invite="${esc(c.id)}">Invite</button></div>` : ''}
      </li>`;
    }).join('');
    return `<section class="lobby-alliances" aria-label="Alliances">
      <h4>Alliances</h4>
      <p class="lobby-note">Players in an alliance are allied in the game: they can't attack each other or end that alliance until one leaves it here. Each alliance has a member limit.</p>
      ${rows ? `<ul class="lobby-ally-list">${rows}</ul>` : '<p class="hint">No alliances in this game yet.</p>'}
      ${mine ? '' : `<div class="btn-row"><button type="button" class="btn small" data-lobby="ally-random">Join a random open alliance</button></div>
        <form class="lobby-ally-form" novalidate>
          <input name="name" maxlength="30" placeholder="New alliance name" aria-label="New alliance name" required>
          <label>Members <input name="max" type="number" min="2" max="20" value="4"></label>
          <label class="lobby-check"><input type="checkbox" name="open" checked> Open to anyone</label>
          <button type="submit" class="btn small primary">Create alliance</button>
        </form>`}
    </section>`;
  }

  async allianceAction(fn) {
    if (this.busy) return;
    this.busy = true;
    try {
      const note = await fn();
      this.message = '';
      this.coalitions = await this.lobby.coalitions(this.game.id);
      this.busy = false;
      this.render();
      if (note) this.flash(note);
    } catch (err) {
      this.busy = false;
      this.message = err.message;
      this.coalitions = await this.lobby.coalitions(this.game.id).catch(() => this.coalitions);
      this.render();
    }
  }

  createAlliance(form) {
    const f = new FormData(form);
    const name = String(f.get('name') ?? '').trim();
    if (!name) { this.message = 'Give the alliance a name.'; return this.render(); }
    return this.allianceAction(async () => { await this.lobby.createCoalition(this.game.id, name, Number(f.get('max')) || 4, f.get('open') === 'on'); return `Alliance "${name}" created.`; });
  }

  /** A short note under the heading (not an error). */
  flash(text) {
    const p = document.createElement('p');
    p.className = 'lobby-msg ok';
    p.setAttribute('role', 'status');
    p.textContent = text;
    this.el.querySelector('.lobby-game-head, .lobby-tools, .lobby-friends h3')?.after(p);
  }

  async openFriends() {
    this.view = 'friends';
    this.message = '';
    this.loading = true;
    this.render();
    try { this.friendList = await this.lobby.friends(); } catch (err) { this.friendList = []; this.message = err.message; }
    this.loading = false;
    if (this.view === 'friends') this.render();
  }

  renderFriends() {
    const by = (s) => this.friendList.filter((f) => f.status === s);
    const games = (f) => f.games.length ? `<ul class="lf-games">${f.games.map((g) => `<li><button type="button" class="btn small ghost" data-friend-game="${esc(g.id)}">${esc(g.name)} <small>${esc(getEra(g.era)?.label ?? g.era)}</small></button></li>`).join('')}</ul>` : '<small class="hint">Not in a game now.</small>';
    // Keep what was typed while the list loaded (this redraws the form).
    const typed = this.el.querySelector('.lobby-friend-form input')?.value ?? '';
    const hadFocus = document.activeElement?.closest?.('.lobby-friend-form') != null;
    const row = (f, buttons, extra = '') => `<li class="lobby-friend"><div class="lf-head"><b>${esc(f.name)}</b>${buttons}</div>${extra}</li>`;
    this.el.innerHTML = `<div class="lobby-friends">
      <h3>Friends</h3>
      ${this.message ? `<p class="lobby-msg bad" role="alert">${esc(this.message)}</p>` : ''}
      <form class="lobby-friend-form" novalidate>
        <input name="name" maxlength="60" placeholder="Player name" aria-label="Player name" required value="${esc(typed)}">
        <button type="submit" class="btn small primary" ${this.busy ? 'disabled' : ''}>Add friend</button>
      </form>
      ${by('incoming').length ? `<h4>Requests</h4><ul class="lobby-friend-list">${by('incoming').map((f) => row(f, `<button type="button" class="btn small primary" data-friend-yes="${esc(f.user_id)}">Accept</button><button type="button" class="btn small ghost" data-friend-no="${esc(f.user_id)}">Decline</button>`)).join('')}</ul>` : ''}
      <h4>Your friends</h4>
      ${by('friend').length ? `<ul class="lobby-friend-list">${by('friend').map((f) => row(f, `<button type="button" class="btn small ghost" data-friend-drop="${esc(f.user_id)}">Remove</button>`, games(f))).join('')}</ul>` : `<p class="hint">${this.loading ? 'Loading…' : 'No friends yet. Add one by their player name.'}</p>`}
      ${by('outgoing').length ? `<h4>Sent</h4><ul class="lobby-friend-list">${by('outgoing').map((f) => row(f, `<small>waiting</small><button type="button" class="btn small ghost" data-friend-drop="${esc(f.user_id)}">Cancel</button>`)).join('')}</ul>` : ''}
      <p class="lobby-note">Friends see which games you're in and can join you. Being friends is not a treaty: in a game, your alliance can still go to war with a friend.</p>
      <div class="btn-row"><button type="button" class="btn ghost small" data-lobby="list">‹ All games</button></div>
    </div>`;
    if (hadFocus) this.el.querySelector('.lobby-friend-form input')?.focus();
  }

  async friendAction(fn) {
    if (this.busy) return;
    this.busy = true;
    let note = '';
    try { note = await fn(); this.message = ''; } catch (err) { this.message = err.message; }
    this.friendList = await this.lobby.friends().catch(() => this.friendList);
    this.busy = false;
    this.render();
    if (note) this.flash(note);
  }

  addFriend(form) {
    const name = String(new FormData(form).get('name') ?? '').trim();
    if (!name) { this.message = 'Type a player name.'; return this.render(); }
    form.querySelector('input').value = '';
    return this.friendAction(async () => ((await this.lobby.friendRequest(name)) === 'accepted' ? `You and ${name} are friends now.` : `Friend request sent to ${name}.`));
  }

  renderNations() {
    const ul = this.el.querySelector('.lobby-nations');
    if (!ul) return;
    if (!this.nations) { ul.innerHTML = '<li class="hint">Loading nations…</li>'; return; }
    const q = this.filter.trim().toLowerCase();
    const list = this.nations.filter((x) => !q || x.name.toLowerCase().includes(q)).slice(0, 80);
    ul.innerHTML = list.map((x) => {
      const taken = this.taken.includes(x.id);
      return `<li><button type="button" role="option" class="lobby-nation ${this.pick === x.id ? 'on' : ''}" data-nation="${x.id}" ${taken ? 'disabled' : ''} aria-selected="${this.pick === x.id}">
        <span>${esc(x.name)}</span><small>${taken ? 'taken' : x.major ? 'major power' : ''}</small></button></li>`;
    }).join('') || '<li class="hint">No nation matches.</li>';
  }

  async onClick(e) {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.game) { const g = this.games.find((x) => x.id === b.dataset.game); if (g) this.openGame(g); return; }
    if (b.dataset.nation) { this.pick = Number(b.dataset.nation); this.renderGame(); return; }
    if (b.dataset.allyJoin) return this.allianceAction(() => this.lobby.joinCoalition(b.dataset.allyJoin).then(() => 'You joined the alliance: the next server tick makes you allies.'));
    if (b.dataset.allyInvite) {
      const nation = Number(this.el.querySelector('[data-ally-pick]')?.value);
      return this.allianceAction(() => this.lobby.inviteToCoalition(b.dataset.allyInvite, nation).then(() => 'Invitation sent.'));
    }
    if (b.dataset.friendYes) return this.friendAction(() => this.lobby.friendAnswer(b.dataset.friendYes, true).then(() => 'Friend added.'));
    if (b.dataset.friendNo) return this.friendAction(() => this.lobby.friendAnswer(b.dataset.friendNo, false));
    if (b.dataset.friendDrop) return this.friendAction(() => this.lobby.unfriend(b.dataset.friendDrop));
    if (b.dataset.friendGame) {
      const f = this.friendList.flatMap((x) => x.games).find((g) => g.id === b.dataset.friendGame);
      const g = (await this.lobby.list().catch(() => [])).find((x) => x.id === b.dataset.friendGame) ?? f;
      if (g) this.openGame(g);
      return;
    }
    const a = b.dataset.lobby;
    if (a === 'enter') {
      this.busy = true;
      try { await this.actions.enter?.(this.game, this.seat); this.busy = false; } catch (err) { this.busy = false; this.message = err.message; this.render(); }
      return;
    }
    if (a === 'start' || a === 'pause' || a === 'resume') {
      try {
        this.game = { ...this.game, ...(await this.lobby.setStatus(this.game.id, a === 'start' || a === 'resume' ? 'running' : 'paused')) };
        this.message = '';
      } catch (err) { this.message = err.message; }
      this.render();
      return;
    }
    if (a === 'ally-random') return this.allianceAction(async () => { await this.lobby.joinRandomCoalition(this.game.id); return 'You joined a random alliance: the next server tick makes you allies.'; });
    if (a === 'ally-leave') return this.allianceAction(async () => { await this.lobby.leaveCoalition(this.game.id); return 'You left the alliance: its alliances end with the next server tick.'; });
    if (a === 'friends') return this.openFriends();
    if (a === 'create') { this.view = 'create'; this.message = ''; this.render(); }
    if (a === 'list') { this.view = 'list'; this.message = ''; await this.refresh(); }
    if (a === 'refresh') await this.refresh();
    if (a === 'join' || a === 'leave') {
      this.busy = true;
      try {
        if (a === 'join') await this.lobby.join(this.game.id, this.pick); else await this.lobby.leave(this.game.id);
        this.busy = false;
        await this.openGame(this.game);
      } catch (err) {
        this.busy = false;
        this.message = err.message;
        this.taken = await this.lobby.taken(this.game.id).catch(() => this.taken);
        this.render();
      }
    }
  }
}

/** The nations a game's map has (ids as in the game), major powers first. */
async function nationsOf(g) {
  const era = getEra(g.era);
  const list = era.fictional ? generateMap(g.map_seed ?? 'MP-1').nations : (await loadEraData(era.id)).nations;
  return list.map((n, id) => ({ id, name: n.name, major: !!n.major })).sort((a, b) => b.major - a.major || a.name.localeCompare(b.name));
}

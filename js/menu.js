/**
 * menu.js — Screen flow after sign-in.
 *
 *   MAIN MENU → Single Player → ERA → NATION → game
 *             → Sandbox       → ERA → NATION → sandbox game (free tools)
 *             → Continue / Load Game → saved games (Save Game too while a game is paused)
 *             → Settings      → How to play
 *             → Multiplayer   → lobby (beta, see lobby-ui.js)
 *
 * Exactly one screen is visible at a time; Back always goes one step up.
 * The map keeps running behind every screen (it pans slowly on the menu).
 */

import { QUALITIES, deviceClass } from './settings.js';

const SCREENS = { menu: '#main-menu', era: '#era-screen', nation: '#start-screen', settings: '#settings-screen', saves: '#saves-screen', lobby: '#lobby-screen', help: '#help-screen' };
const PARENT = { era: 'menu', nation: 'era', settings: null, menu: null, saves: 'menu', lobby: 'menu', help: 'settings' };

export class Screens {
  /**
   * @param {object} opts
   * @param {import('./settings.js').Settings} opts.settings
   * @param {{ resume(): void, signOut(): void, enterGame(): void }} opts.actions
   */
  constructor({ settings, actions }) {
    this.settings = settings;
    this.actions = actions;
    this.current = null;
    this.returnTo = 'menu';
    this.gameInProgress = false;
    this.mode = 'single';
    this.el = Object.fromEntries(Object.entries(SCREENS).map(([k, sel]) => [k, document.querySelector(sel)]));

    document.querySelector('#main-menu .menu-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-menu]');
      if (!b || b.disabled) return;
      const a = b.dataset.menu;
      // The very first single-player game offers the tutorial (main.js).
      if (a === 'single' && this.actions.offerTutorial?.()) return;
      if (a === 'single' || a === 'sandbox' || a === 'ultra') this.setMode(a);
      if (a === 'single' || a === 'sandbox' || a === 'ultra') this.show('era');
      if (a === 'settings') this.show('settings');
      if (a === 'resume') this.actions.resume();
      if (a === 'continue') this.actions.continueGame?.();
      if (a === 'save' || a === 'load') this.actions.openSaves?.(a);
      if (a === 'multi') this.actions.openLobby?.();
      if (a === 'signout') this.actions.signOut();
    });
    for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', () => this.back());
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.target instanceof HTMLInputElement) return;
      if (!document.getElementById('admin-panel').hidden) return;
      if (this.current && this.current !== 'menu' && this.current !== 'game') { e.preventDefault(); this.back(); }
    });
    this.bindSettings();
  }

  /** 'single', 'sandbox' or 'ultra' (Ultra Sandbox: a sandbox with no upgrade limits): which game the era → nation screens start. */
  setMode(mode) {
    this.mode = mode;
    // Ultra Sandbox is a sandbox everywhere the page checks (data-mode), plus data-ultra.
    document.body.dataset.mode = mode === 'ultra' ? 'sandbox' : mode;
    document.body.dataset.ultra = mode === 'ultra' ? '1' : '';
    for (const el of document.querySelectorAll('.mode-label')) el.textContent = mode === 'ultra' ? 'ULTRA SANDBOX' : mode === 'sandbox' ? 'SANDBOX' : 'SINGLE PLAYER';
  }

  /** Show a screen: 'menu' | 'era' | 'nation' | 'settings' | 'game' | null (launcher). */
  show(name) {
    if (name === 'settings' && this.current !== 'settings' && this.current !== 'help') this.returnTo = this.current ?? 'menu';
    this.current = name;
    for (const [k, el] of Object.entries(this.el)) el.hidden = k !== name;
    document.body.dataset.screen = name ?? 'launcher';
    const resume = document.querySelector('[data-menu="resume"]');
    resume.hidden = !this.gameInProgress;
    document.querySelector('[data-menu="save"]').hidden = !this.gameInProgress;
    if (this.gameInProgress) document.querySelector('[data-menu="continue"]').hidden = true;
    if (name === 'settings') { this.renderSettings(); document.getElementById('help-note').textContent = ''; }
    if (name === 'menu') this.actions.menuShown?.();
    // Move focus into the new screen for keyboard users.
    const first = name && this.el[name]?.querySelector('[data-menu="resume"]:not([hidden]), [data-menu="continue"]:not([hidden]), .menu-item.primary, .back-btn');
    first?.focus({ preventScroll: true });
  }

  back() {
    const parent = this.current === 'settings' ? this.returnTo : PARENT[this.current];
    if (parent) this.show(parent);
  }

  /** The map pans by itself on these screens. */
  get ambient() { return this.current === 'menu' || this.current === 'era' || this.current === 'settings' || this.current === 'help'; }

  // --- Settings ----------------------------------------------------------------

  bindSettings() {
    const form = document.getElementById('settings-form');
    form.addEventListener('change', (e) => {
      const t = e.target;
      if (t.name === 'mapStyle') this.settings.set('mapStyle', t.value);
      if (t.name === 'quality') this.settings.set('quality', t.value);
      if (t.name === 'muted' || t.name === 'reduceMotion') this.settings.set(t.name, t.checked);
      this.renderSettings();
    });
    form.addEventListener('input', (e) => {
      const t = e.target;
      if (t.type === 'checkbox' || t.type === 'radio') return; // 'change' handles them; redrawing here would undo the tick
      if (t.name === 'uiScale') this.settings.set('uiScale', Number(t.value));
      if (t.name === 'volume' || t.name === 'musicVolume' || t.name === 'sfxVolume') this.settings.set(t.name, Number(t.value));
      this.renderSettings();
    });
    document.querySelector('#settings-form .help-btns').addEventListener('click', (e) => {
      const a = e.target.closest('[data-help]')?.dataset.help;
      if (a === 'open') this.show('help');
      if (a === 'tutorial') this.actions.startTutorial?.();
      if (a === 'tips') {
        this.actions.resetTips?.();
        document.getElementById('help-note').textContent = 'Tips will show again the next time you open each window.';
      }
    });
    document.getElementById('settings-reset').addEventListener('click', () => {
      this.settings.reset();
      this.renderSettings();
    });
  }

  renderSettings() {
    const s = this.settings;
    document.getElementById(`set-style-${s.mapStyle}`).checked = true;
    for (const q of QUALITIES) document.getElementById(`set-q-${q}`).checked = s.quality === q;
    const device = { phone: 'phone', tablet: 'tablet', desktop: 'computer' }[deviceClass()];
    document.getElementById('quality-note').textContent = s.qualityIsAuto
      ? `Picked automatically for this ${device}, and lowered by itself if the map gets choppy. Low keeps phones and older tablets smooth.`
      : 'Low keeps phones and older tablets smooth.';
    const scale = document.getElementById('set-ui-scale');
    scale.value = s.values.uiScale;
    document.getElementById('ui-scale-out').textContent = `${s.values.uiScale}%`;
    for (const [id, key] of [['volume', 'volume'], ['music', 'musicVolume'], ['sfx', 'sfxVolume']]) {
      const input = document.getElementById(`set-${id}`);
      input.value = s.values[key];
      input.disabled = !!s.values.muted;
      document.getElementById(`${id}-out`).textContent = s.values.muted ? 'muted' : `${s.values[key]}%`;
    }
    document.getElementById('set-muted').checked = !!s.values.muted;
    document.getElementById('set-reduce-motion').checked = !!s.values.reduceMotion;
    const osReduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('motion-note').textContent = osReduce
      ? 'Your device asks for reduced motion, so the game already keeps it calm.'
      : 'Also follows your device\'s "reduce motion" setting.';
  }
}

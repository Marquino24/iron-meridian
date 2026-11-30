/**
 * feel.js — Small feedback that makes the game feel responsive (step 15):
 *   • big battles in view: a short screen shake and a flash where they start
 *   • provinces changing hands with you: a capture flash (renderer.pulse)
 *   • "reduce motion": Settings, or the system preference. No shake or
 *     flash then, shorter and still animations (body.reduce-motion in CSS).
 * Shake and flash run on the compositor (Web Animations on the canvas and an
 * overlay), so the map isn't redrawn for them.
 */

/** A battle this big (units on both sides at the start) shakes the screen. */
export const BIG_BATTLE = 16;

export class Feel {
  constructor({ settings, state, sim, camera, renderer, canvas }) {
    Object.assign(this, { settings, state, sim, camera, renderer, canvas });
    this.stats = { shakes: 0, flashes: 0, pulses: 0 };
    this.lastShake = 0;
    this.apply();
    settings.onChange((k) => { if (k === 'reduceMotion') this.apply(); });
    window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => this.apply());
    state.events.on('battle:start', (b) => this.battle(b));
    state.events.on('province:owner', ({ provinceId, from, to }) => {
      const me = state.playerNationId;
      if (state.phase !== 'playing' || me < 0 || (from !== me && to !== me)) return;
      renderer.pulse(provinceId, { reduce: this.reduce });
      this.stats.pulses++;
    });
  }

  get reduce() { return this.settings.reduceMotion; }
  apply() {
    document.body.classList.toggle('reduce-motion', this.reduce);
    this.camera.motionScale = this.reduce ? 0.35 : 1;
  }

  /** Where a battle is on screen, or null if it's out of view. */
  onScreen(b) {
    const p = this.sim.armies.pos?.[b.node];
    if (!p) return null;
    const s = this.camera.worldToScreen(p.x, p.y);
    const m = 40;
    return s.x < -m || s.y < -m || s.x > this.camera.viewW + m || s.y > this.camera.viewH + m ? null : s;
  }

  battle(b) {
    if (this.state.phase !== 'playing' || this.reduce) return;
    const units = b.sides.reduce((t, s) => t + Object.values(s.initial).reduce((x, y) => x + y, 0), 0);
    const mine = b.sides.some((s) => s.nation === this.state.playerNationId);
    if (units < BIG_BATTLE || !mine) return;
    const at = this.onScreen(b);
    if (!at) return;
    this.flash(at.x, at.y);
    // At most one shake every 2 s: several battles at once don't rattle the screen.
    const now = performance.now();
    if (now - this.lastShake < 2000) return;
    this.lastShake = now;
    this.shake(Math.min(7, 3 + units / 12));
  }

  shake(px) {
    if (!this.canvas.animate) return;
    const k = [0, -1, 0.8, -0.6, 0.4, -0.2, 0].map((f, i) => ({ transform: `translate(${(f * px).toFixed(1)}px, ${((i % 2 ? -0.5 : 0.5) * f * px).toFixed(1)}px)` }));
    this.canvas.animate(k, { duration: 420, easing: 'ease-out' });
    this.stats.shakes++;
  }

  flash(x, y) {
    const el = document.createElement('div');
    el.className = 'battle-flash';
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    document.body.appendChild(el);
    const done = () => el.remove();
    if (el.animate) {
      el.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(0.4)' }, { opacity: 0.9, transform: 'translate(-50%, -50%) scale(1)', offset: 0.15 }, { opacity: 0, transform: 'translate(-50%, -50%) scale(1.6)' }], { duration: 650, easing: 'ease-out' }).onfinish = done;
    } else setTimeout(done, 650);
    this.stats.flashes++;
  }
}

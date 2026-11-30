/**
 * settings.js — Player settings, saved per device (localStorage).
 *
 * Graphics quality defaults by device: Low on phones, Medium on tablets,
 * High elsewhere. A saved choice always wins.
 *
 * Sound and motion (step 15) are remembered per signed-in user on this device
 * (`im:prefs:<user id>`, like onboarding.js), so two people sharing a browser
 * keep their own volumes; before sign-in, the device's values apply.
 */

const KEY = 'im:settings';
const USER_PREFIX = 'im:prefs:';
/** The settings kept per user. */
export const USER_KEYS = ['volume', 'musicVolume', 'sfxVolume', 'muted', 'reduceMotion'];

export const STYLES = ['political', 'satellite', 'terrain'];
export const QUALITIES = ['low', 'medium', 'high'];

/** 'phone' | 'tablet' | 'desktop' from pointer type and screen size. */
export function deviceClass() {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  const shortSide = Math.min(screen.width, screen.height);
  if (coarse && shortSide < 600) return 'phone';
  if (coarse) return 'tablet';
  return 'desktop';
}

export function autoQuality() {
  return { phone: 'low', tablet: 'medium', desktop: 'high' }[deviceClass()];
}

export const DIFFICULTIES = ['easy', 'normal', 'hard'];
export const DEFAULTS = () => ({ mapStyle: 'political', quality: null, uiScale: 100, volume: 70, musicVolume: 40, sfxVolume: 80, muted: false, reduceMotion: false, difficulty: 'normal', warLines: true, clouds: true, victory: 'points', timeLimit: 0 });

export class Settings {
  constructor() {
    this.values = DEFAULTS();
    this.listeners = new Set();
    try {
      Object.assign(this.values, JSON.parse(localStorage.getItem(KEY) || '{}'));
    } catch { /* storage unavailable: use defaults */ }
    if (!STYLES.includes(this.values.mapStyle)) this.values.mapStyle = 'political';
    if (!QUALITIES.includes(this.values.quality)) this.values.quality = null;
    if (!DIFFICULTIES.includes(this.values.difficulty)) this.values.difficulty = 'normal';
    this.user = null;
  }

  /** Switch to the signed-in user's sound and motion settings (null: the device's). */
  setUser(id) {
    this.user = id || null;
    let device = {};
    try { device = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* defaults */ }
    let mine = {};
    if (this.user) try { mine = JSON.parse(localStorage.getItem(USER_PREFIX + this.user) || 'null') ?? null; } catch { mine = null; }
    // A user's first visit starts from this device's values.
    const d = DEFAULTS();
    for (const k of USER_KEYS) {
      const v = mine && k in mine ? mine[k] : k in device ? device[k] : d[k];
      if (this.values[k] !== v) { this.values[k] = v; for (const fn of this.listeners) fn(k, v); }
    }
  }

  /** Reduce motion: the setting, or the system's "reduce motion" preference. */
  get reduceMotion() { return !!this.values.reduceMotion || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; }

  get mapStyle() { return this.values.mapStyle; }
  get difficulty() { return this.values.difficulty; }
  /** Effective quality: the saved choice, or the device default. */
  get quality() { return this.values.quality ?? autoQuality(); }
  get qualityIsAuto() { return this.values.quality == null; }
  get uiScale() { return this.values.uiScale / 100; }
  get volume() { return this.values.volume / 100; }

  set(key, value) {
    this.values[key] = value;
    try {
      if (this.user && USER_KEYS.includes(key)) {
        const mine = Object.fromEntries(USER_KEYS.map((k) => [k, this.values[k]]));
        localStorage.setItem(USER_PREFIX + this.user, JSON.stringify(mine));
      } else {
        // The device's own sound values stay as they were while someone is signed in.
        let rec = { ...this.values };
        if (this.user) {
          const device = JSON.parse(localStorage.getItem(KEY) || '{}');
          for (const k of USER_KEYS) { if (k in device) rec[k] = device[k]; else delete rec[k]; }
        }
        localStorage.setItem(KEY, JSON.stringify(rec));
      }
    } catch { /* ignore */ }
    for (const fn of this.listeners) fn(key, value);
  }

  reset() {
    const d = DEFAULTS();
    for (const k of Object.keys(d)) this.set(k, d[k]);
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

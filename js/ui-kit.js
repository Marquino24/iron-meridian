/**
 * ui-kit.js — Small helpers shared by the HUD panels and command windows.
 */

import { roleIcon } from './icons.js';
import { RESOURCES } from './resources.js';

/** Game hours as "14h" or "2d 3h". */
export const fmtHours = (h) => {
  if (!isFinite(h)) return '—';
  const r = Math.max(0, Math.round(h));
  if (r < 24) return `${r}h`;
  const d = Math.floor(r / 24), hh = r % 24;
  return hh ? `${d}d ${hh}h` : `${d}d`;
};

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function fmtNum(v) {
  const n = Math.floor(v);
  const a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  return n.toLocaleString('en-US');
}

/** Roman numerals for any level (Ultra Sandbox goes past IV): ROMAN[n]. */
export function roman(n) {
  if (!(n > 0)) return '0';
  if (n >= 4000) return String(n);
  let out = '';
  for (const [v, s] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]) while (n >= v) { out += s; n -= v; }
  return out;
}
export const ROMAN = new Proxy([], { get: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? roman(Number(k)) : t[k]) });
export const MONTHS3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** An in-game year: "323 BC" (year −322: there is no year 0), "AD 117", "1939". */
export const gameYear = (y) => (y <= 0 ? `${1 - y} BC` : y < 1000 ? `AD ${y}` : String(y));
/** An in-game date: "1 Sep 1939", "11 Jun 323 BC". */
export const gameDate = (t) => { const d = new Date(t); return `${d.getUTCDate()} ${MONTHS3[d.getUTCMonth()]} ${gameYear(d.getUTCFullYear())}`; };

export const ROLE_LABEL = { inf: 'Infantry', mob: 'Mobile', rng: 'Ranged', nav: 'Naval' };
/** Unit-role pictures for the current era (inline SVG), read like a map: ROLE_GLYPH.inf. */
export const ROLE_GLYPH = new Proxy({}, { get: (_, role) => roleIcon(role) });
export const BEATS = { inf: 'mob', mob: 'rng', rng: 'inf' };

/**
 * Cost as icon + amount chips, in the era's resource order. Amounts the
 * stock can't cover are marked `.short`.
 * @param {object} cost
 * @param {object|null} stock
 * @param {{ keys:string[], labels:object }} set
 */
export function costHtml(cost, stock, set) {
  return set.keys.filter((k) => cost[k]).map((k) => {
    const r = RESOURCES[k];
    const short = stock && (stock[k] ?? 0) < cost[k];
    return `<span class="cost-chip${short ? ' short' : ''}" title="${esc(set.labels[k])}"><i style="color:${r.color}">${r.icon}</i>${fmtNum(cost[k])}</span>`;
  }).join('');
}

/** Progress bar markup; `live` is a data attribute name/value for in-place updates. */
export const bar = (frac, live = '') => `<span class="progress"><i ${live} style="width:${(Math.max(0, Math.min(1, frac)) * 100).toFixed(0)}%"></i></span>`;

export const isNarrow = () => window.innerWidth <= 760;

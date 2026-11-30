/**
 * render.js — Canvas renderer for the strategic map.
 *
 * Performance strategy (60 fps pan/zoom with 1000+ provinces):
 *   - Geometry is converted once into Path2D objects: one per province, one
 *     per nation, and border/coast segments bucketed into spatial chunks.
 *   - Level of detail by on-screen province size (`provincePx`):
 *       zoomed out → one fill per nation, no province borders, no terrain
 *       zoomed in  → per-province fills, culled to the viewport, terrain
 *                    symbols and province borders fade in.
 *   - Border chunks outside the viewport are skipped.
 *   - Labels/icons appear only when their province or nation is big enough
 *     on screen, and labels never overlap (greedy placement).
 *   - Frames are drawn only when something changed (`requestRender()`).
 *
 * Cache layers:
 *   buildGeometry()    — depends only on map geometry (once per map)
 *   rebuildOwnership() — depends on province owners (on conquest etc.)
 */

import { drawRoutes, drawForces } from './render-units.js';
import { MapFx } from './render-fx.js';

const COLORS = {
  void: '#040709',
  ocean: '#0c4a7e',
  oceanDeep: '#072c52',
  shallow: 'rgba(80,200,240,0.1)',
  grid: 'rgba(160,215,255,0.06)',
  gridMajor: 'rgba(160,215,255,0.13)',
  coastGlow: 'rgba(150,230,255,0.28)',
  coast: 'rgba(220,245,255,0.75)',
  provinceBorder: 'rgba(10,16,30,0.3)',
  nationBorderDark: 'rgba(10,14,28,0.78)',
  nationBorderLight: 'rgba(255,255,255,0.6)',
  nationGlow: 'rgba(255,255,255,0.2)',
  playerOutline: '#ffd54a',
  playerGlow: 'rgba(255,205,60,0.38)',
  dimOthers: 'rgba(3,6,8,0.6)',
  hoverFill: 'rgba(255,255,255,0.12)',
  hoverStroke: 'rgba(255,255,255,0.7)',
  selectFill: 'rgba(255,200,80,0.16)',
  selectGlow: 'rgba(255,190,60,0.30)',
  select: '#ffd25a',
  label: '#ece6d2',
  labelDim: 'rgba(214,208,190,0.7)',
  labelHalo: 'rgba(4,7,9,0.88)',
  unclaimed: '#8b8f7d',
};

/** Alliance bloc outlines (one color per bloc). */
const BLOC_COLORS = ['#3df5a0', '#ff6ad5', '#45c8ff', '#ffb03b', '#c49bff', '#ff5f5f', '#d8ff4a'];

const FONT_UI = '"Rajdhani", "Segoe UI", system-ui, sans-serif';
const FONT_OLD = '"IM Fell English", "Iowan Old Style", Georgia, serif';

/**
 * Map looks. `political` is the default; Roman and Medieval eras draw their
 * political map as `parchment`. `satellite` and `terrain` lay imagery under
 * the borders.
 */
const LOOKS = {
  political: {
    ocean: COLORS.ocean, landAlpha: 1, patterns: true, glow: true, shallow: true, grid: true, waves: true, borderGlow: COLORS.nationGlow,
    provinceBorder: COLORS.provinceBorder, nationDark: COLORS.nationBorderDark, nationLight: COLORS.nationBorderLight, nationDash: true,
    coast: COLORS.coast, label: COLORS.label, labelDim: COLORS.labelDim, halo: COLORS.labelHalo, font: FONT_UI, nationWeight: 700, upper: true,
  },
  parchment: {
    ocean: '#b9c3ab', landAlpha: 1, patterns: true, glow: false, shallow: false, grid: true, gridColor: 'rgba(90,70,40,0.18)', paper: true,
    provinceBorder: 'rgba(92,62,32,0.32)', nationDark: 'rgba(74,44,22,0.85)', nationLight: 'rgba(168,52,40,0.55)', nationDash: true,
    coast: 'rgba(70,46,24,0.9)', coastHalo: 'rgba(80,96,80,0.35)', label: '#3b2414', labelDim: 'rgba(70,44,22,0.75)', halo: 'rgba(240,229,198,0.9)',
    font: FONT_OLD, nationWeight: 400, italic: true, upper: true,
  },
  satellite: {
    image: 'satellite', overlayAlpha: 0.16, patterns: false, glow: false, shallow: false, grid: true, gridColor: 'rgba(255,255,255,0.05)',
    imageFilter: 'contrast(1.14) saturate(1.3) brightness(1.04)', clouds: true,
    provinceBorder: 'rgba(255,255,255,0.18)', nationDark: 'rgba(0,0,0,0.6)', nationLight: 'rgba(255,255,255,0.95)', nationDash: false,
    coast: 'rgba(255,255,255,0.28)', label: '#ffffff', labelDim: 'rgba(235,240,240,0.8)', halo: 'rgba(0,0,0,0.75)', font: FONT_UI, nationWeight: 700, upper: true,
  },
  terrain: {
    image: 'terrain', overlayAlpha: 0.12, imageFilter: 'saturate(1.2) contrast(1.06)', patterns: false, glow: false, shallow: false, grid: false,
    provinceBorder: 'rgba(70,55,40,0.22)', nationDark: 'rgba(72,44,72,0.85)', nationLight: null, nationDash: false, thinNation: true,
    coast: null, label: '#2a2622', labelDim: 'rgba(50,46,40,0.75)', halo: 'rgba(255,255,255,0.8)', font: FONT_UI, nationWeight: 700, upper: true,
  },
};

/** Device-pixel caps and effects per graphics quality. */
const QUALITY = {
  low: { dpr: 1, pad: 0.2, effects: false, animFps: 0 },
  medium: { dpr: 1.5, pad: 0.3, effects: true, animFps: 12 },
  high: { dpr: 2, pad: 0.3, effects: true, animFps: 30 },
};

const PARCHMENT = [233, 220, 184];

/** On-screen province size (px) at which per-province detail switches on. */
const DETAIL_PX = 26;

/** How each terrain shifts the nation color: mix toward tint, then scale brightness. */
const TERRAIN_SHADE = {
  plains: { tint: null, amount: 0, k: 1.0 },
  forest: { tint: [30, 58, 36], amount: 0.3, k: 0.9 },
  mountains: { tint: [120, 110, 98], amount: 0.34, k: 0.88 },
  urban: { tint: [210, 205, 190], amount: 0.14, k: 1.04 },
};

// --- Small helpers -----------------------------------------------------------

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rgb = (c) => `rgb(${c.map((v) => clamp(Math.round(v), 0, 255)).join(',')})`;

/** Deterministic 0..1 hash for per-province shade jitter. */
function hash01(n) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function traceRings(path, rings) {
  for (const poly of rings) {
    if (poly.length < 3) continue;
    path.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) path.lineTo(poly[i].x, poly[i].y);
    path.closePath();
  }
}

const baseColor = (nation) => (nation ? mix(hexToRgb(nation.color), [20, 26, 30], 0.04) : hexToRgb(COLORS.unclaimed));

function provinceFill(province, nation) {
  const shade = TERRAIN_SHADE[province.terrain];
  let c = baseColor(nation);
  if (shade.tint) c = mix(c, shade.tint, shade.amount);
  const jitter = 0.95 + hash01(province.id) * 0.1;
  return rgb(c.map((v) => v * shade.k * jitter));
}

const intersects = (b, v) => b.x1 >= v.x0 && b.x0 <= v.x1 && b.y1 >= v.y0 && b.y0 <= v.y1;

/**
 * Line segments bucketed into a spatial grid so only on-screen chunks are
 * stroked. Each chunk tracks the real extent of its segments.
 */
class ChunkedPath {
  constructor(width, height, n = 10) {
    this.cw = width / n;
    this.ch = height / n;
    this.n = n;
    this.chunks = new Map();
  }
  add(x1, y1, x2, y2) {
    const gx = clamp(Math.floor((x1 + x2) / 2 / this.cw), 0, this.n - 1);
    const gy = clamp(Math.floor((y1 + y2) / 2 / this.ch), 0, this.n - 1);
    const key = gy * this.n + gx;
    let c = this.chunks.get(key);
    if (!c) {
      c = { path: new Path2D(), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      this.chunks.set(key, c);
    }
    c.path.moveTo(x1, y1);
    c.path.lineTo(x2, y2);
    c.x0 = Math.min(c.x0, x1, x2); c.y0 = Math.min(c.y0, y1, y2);
    c.x1 = Math.max(c.x1, x1, x2); c.y1 = Math.max(c.y1, y1, y2);
  }
  stroke(ctx, view) {
    for (const c of this.chunks.values()) if (intersects(c, view)) ctx.stroke(c.path);
  }
}

/** Greedy non-overlapping label placement for one frame. */
class LabelSpace {
  constructor() { this.rects = []; }
  claim(x, y, w, h) {
    const r = { x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 };
    // Strict overlap: boxes that merely touch are fine.
    for (const o of this.rects) if (r.x1 > o.x0 && r.x0 < o.x1 && r.y1 > o.y0 && r.y0 < o.y1) return false;
    this.rects.push(r);
    return true;
  }
}

/** Terrain symbol tiles, drawn at 2× (64px); scaled per map in buildGeometry(). */
function parchmentFill(province, nation) {
  const base = nation ? mix(hexToRgb(nation.color), PARCHMENT, 0.58) : PARCHMENT;
  const shade = province ? TERRAIN_SHADE[province.terrain] : TERRAIN_SHADE.plains;
  const jitter = province ? 0.97 + hash01(province.id) * 0.06 : 1;
  return rgb(base.map((v) => v * (0.94 + (shade.k - 0.9) * 0.4) * jitter));
}

/** Paper grain for the old-map look (generated, no image file). */
function createPaperPattern(ctx) {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  let seed = 1234567;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < S * S; i++) {
    const n = 225 + rand() * 30;
    img.data[i * 4] = n; img.data[i * 4 + 1] = n - 6; img.data[i * 4 + 2] = n - 22; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(120,90,50,0.08)';
  for (let i = 0; i < 70; i++) {
    g.beginPath();
    const x = rand() * S, y = rand() * S, l = 10 + rand() * 40, a = rand() * Math.PI;
    g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
  return ctx.createPattern(c, 'repeat');
}

/** Diagonal hatching for conquered land that is still integrating (step 10). */
function createHatch(ctx) {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(10,12,20,0.9)';
  g.lineWidth = 2.2;
  g.beginPath();
  for (let k = -16; k <= 16; k += 8) { g.moveTo(k, 16); g.lineTo(k + 16, 0); }
  g.stroke();
  return ctx.createPattern(c, 'repeat');
}

function createTerrainPatterns(ctx) {
  const S = 32, R = 2;
  const make = (draw) => {
    const c = document.createElement('canvas');
    c.width = c.height = S * R;
    const g = c.getContext('2d');
    g.scale(R, R);
    draw(g);
    const pattern = ctx.createPattern(c, 'repeat');
    return pattern;
  };
  const tree = (g, x, y) => {
    g.beginPath();
    g.moveTo(x, y - 5); g.lineTo(x + 3.6, y + 2); g.lineTo(x - 3.6, y + 2);
    g.closePath(); g.fill();
    g.fillRect(x - 0.6, y + 2, 1.2, 2);
  };
  return {
    forest: make((g) => {
      g.fillStyle = 'rgba(6,18,8,0.55)';
      tree(g, 8, 10); tree(g, 24, 24); tree(g, 13, 27);
    }),
    mountains: make((g) => {
      g.strokeStyle = 'rgba(18,14,10,0.6)';
      g.lineWidth = 1.5;
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(3, 15); g.lineTo(9, 7); g.lineTo(15, 15);
      g.moveTo(17, 29); g.lineTo(23, 21); g.lineTo(29, 29);
      g.stroke();
      g.strokeStyle = 'rgba(255,250,235,0.25)';
      g.beginPath();
      g.moveTo(9, 7.5); g.lineTo(11.5, 10.8);
      g.moveTo(23, 21.5); g.lineTo(25.5, 24.8);
      g.stroke();
    }),
    urban: make((g) => {
      g.fillStyle = 'rgba(10,12,14,0.42)';
      for (const [x, y, w, h] of [[3, 3, 5, 5], [10, 3, 4, 6], [3, 10, 6, 4], [19, 18, 5, 5], [26, 18, 3, 6], [19, 25, 7, 4]]) {
        g.fillRect(x, y, w, h);
      }
    }),
  };
}

// --- Renderer ------------------------------------------------------------------

export class Renderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('./camera.js').Camera} camera
   * @param {import('./state.js').GameState} state
   */
  constructor(canvas, camera, state) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.camera = camera;
    this.state = state;
    this.dpr = 1;
    this.dirty = true;
    this.cache = null;
    this.patterns = createTerrainPatterns(this.ctx);
    this.hatch = createHatch(this.ctx);
    this.paper = createPaperPattern(this.ctx);
    this.style = 'political';      // political | satellite | terrain
    this.quality = 'high';         // low | medium | high
    this.images = {};              // style imagery, filled by setImage()
    this.hasLetterSpacing = 'letterSpacing' in this.ctx;
    this.lastFrameMs = 0;
    this.pulses = []; // capture flashes (pulse())
    this.sim = null;               // { armies, combat }, set by main.js
    this.hits = [];                // clickable counters/battles from the last frame
    this.fx = new MapFx(this);
    this.showClouds = true;        // satellite clouds layer (toggle on the style bar)
    this.ambient = false;          // menus: satellite with clouds behind the screens

    const redraw = () => this.requestRender();
    const relayer = () => this.invalidateLayer();
    state.events.on('map:loaded', () => this.buildGeometry());
    // Borders are rebuilt once per frame however many provinces changed (sandbox painting).
    state.events.on('province:owner', () => { this.ownershipDirty = true; this.requestRender(); });
    for (const evt of ['hover', 'select', 'select:army', 'select:group', 'armies', 'war']) state.events.on(evt, redraw);
    for (const evt of ['focus:nation', 'player', 'phase', 'diplomacy', 'integration']) state.events.on(evt, relayer);
    document.fonts?.ready.then(redraw);
  }

  requestRender() { this.dirty = true; }

  setStyle(style) {
    if (!LOOKS[style] || style === 'parchment') return;
    this.style = style;
    this.invalidateLayer();
  }

  setQuality(quality) {
    if (!QUALITY[quality]) return;
    this.quality = quality;
    this.resize();
  }

  /** Provide a loaded imagery image (satellite/terrain). */
  setImage(name, img) {
    this.images[name] = img;
    this.invalidateLayer();
  }

  /** Menus show the satellite map with clouds, whatever the in-game style. */
  setAmbient(on) {
    if (on === this.ambient) return;
    this.ambient = on;
    this.invalidateLayer();
  }

  setClouds(on) {
    this.showClouds = on;
    this.invalidateLayer();
  }

  /** Clouds drift live on High; on Low and Medium they are baked into the map layer. */
  liveClouds() {
    return this.animFps() >= 20;
  }

  /** Frames per second the live effects (waves, clouds, battles) want; 0 = static. */
  animFps() {
    return QUALITY[this.quality].animFps;
  }

  /** True when this frame shows something that moves on its own. */
  animating() {
    if (!this.animFps() || !this.cache) return false;
    const L = this.look();
    return !!(L.waves || (this.cloudsOn(L) && this.liveClouds()) || this.sim?.combat.active.size);
  }

  cloudsOn(L) {
    return this.ambient ? !!this.images.satellite : !!(L.clouds && this.showClouds && this.images[L.image]);
  }

  /** The effective look: the chosen style, with parchment for old eras' political map. */
  look() {
    if (this.ambient && this.images.satellite) return LOOKS.satellite;
    if (this.style === 'political') return this.state.map?.era?.oldMap ? LOOKS.parchment : LOOKS.political;
    return LOOKS[this.style];
  }

  /** Match the backing store to CSS size × devicePixelRatio (capped by quality). */
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].dpr);
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.camera.setViewport(rect.width, rect.height);
    this.invalidateLayer();
  }

  // --- Caches ----------------------------------------------------------------

  buildGeometry() {
    const map = this.state.map;
    const provincePaths = map.provinces.map((p) => {
      const path = new Path2D();
      traceRings(path, p.rings);
      return path;
    });

    const shallowPath = new Path2D();
    for (const s of map.seaZones) if (s.coastalProvinces.length) traceRings(shallowPath, [s.polygon]);

    const coast = new ChunkedPath(map.width, map.height);
    for (const b of map.borders) if (b.kind === 'coast') coast.add(b.x1, b.y1, b.x2, b.y2);

    // Terrain symbols scale with the map's typical province size.
    const tile = clamp(map.provinceScale * 0.42, 14, 40);
    for (const pat of Object.values(this.patterns)) pat.setTransform?.(new DOMMatrix().scale(tile / 64));

    const cities = map.provinces.filter((p) => p.isCity).sort((a, b) => Number(b.isCapital) - Number(a.isCapital) || b.area - a.area);
    this.cache = { provincePaths, shallowPath, coast, cities };
    this.rebuildOwnership();
  }

  rebuildOwnership() {
    const map = this.state.map;
    const { provinces, nations, borders } = map;
    const c = this.cache;
    c.fills = provinces.map((p) => provinceFill(p, nations[p.owner]));
    c.nationFills = nations.map((n) => rgb(baseColor(n)));
    c.fillsOld = provinces.map((p) => parchmentFill(p, nations[p.owner]));
    c.nationFillsOld = nations.map((n) => parchmentFill(null, n));

    c.provinceBorders = new ChunkedPath(map.width, map.height);
    c.nationBorders = new ChunkedPath(map.width, map.height);
    c.nationOutlines = nations.map(() => new Path2D());
    c.nationAreas = nations.map(() => new Path2D());
    c.unclaimedArea = new Path2D();
    for (const p of provinces) traceRings(p.owner >= 0 ? c.nationAreas[p.owner] : c.unclaimedArea, p.rings);

    for (const b of borders) {
      const oa = provinces[b.a].owner;
      if (b.kind === 'coast') {
        if (oa >= 0) { c.nationOutlines[oa].moveTo(b.x1, b.y1); c.nationOutlines[oa].lineTo(b.x2, b.y2); }
        continue;
      }
      const ob = provinces[b.b].owner;
      if (oa === ob) { c.provinceBorders.add(b.x1, b.y1, b.x2, b.y2); continue; }
      c.nationBorders.add(b.x1, b.y1, b.x2, b.y2);
      for (const o of [oa, ob]) if (o >= 0) { c.nationOutlines[o].moveTo(b.x1, b.y1); c.nationOutlines[o].lineTo(b.x2, b.y2); }
    }

    // Labels: nations, plus named unclaimed regions (peoples/cultures in early eras).
    const groupLabel = (members) => {
      let area = 0, cx = 0, cy = 0;
      for (const p of members) {
        const w = Math.max(p.area, 1); // tiny islands can round to zero area
        area += w; cx += p.center.x * w; cy += p.center.y * w;
      }
      cx /= area; cy /= area;
      const candidates = members.filter((p) => !p.isCity);
      let best = members[0], bd = Infinity;
      for (const p of candidates.length ? candidates : members) {
        const d = (p.center.x - cx) ** 2 + (p.center.y - cy) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      return { x: best.center.x, y: best.center.y, area };
    };
    const byOwner = nations.map(() => []);
    const byRegion = new Map();
    for (const p of provinces) {
      if (p.owner >= 0) byOwner[p.owner].push(p);
      else if (p.region) { if (!byRegion.has(p.region)) byRegion.set(p.region, []); byRegion.get(p.region).push(p); }
    }
    // Nation labels sit on the homeland: the provinces connected to the capital
    // (so "FRANCE" is in France, not in the Sahara).
    const homeland = (n, members) => {
      const cap = provinces[n.capitalId];
      if (!cap || cap.owner !== n.id) return members;
      const seen = new Set([cap.id]);
      const stack = [cap.id];
      while (stack.length) {
        for (const nb of provinces[stack.pop()].neighbors) {
          if (!seen.has(nb) && provinces[nb].owner === n.id) { seen.add(nb); stack.push(nb); }
        }
      }
      return members.filter((p) => seen.has(p.id));
    };
    c.nationLabels = nations.map((n, i) => (byOwner[i].length ? { ...groupLabel(homeland(n, byOwner[i])), text: n.shortName.toUpperCase(), nation: n } : null));
    c.regionLabels = [...byRegion].map(([name, members]) => ({ ...groupLabel(members), text: name }));
    c.labelOrder = c.nationLabels.filter(Boolean).sort((a, b) => b.area - a.area);
    this.invalidateLayer();
  }

  /** World position for a nation's label / camera focus. */
  nationAnchor(nationId) {
    return this.cache?.nationLabels[nationId] ?? null;
  }

  /** Visible world rectangle (with a margin). */
  viewRect(margin = 0) {
    const cam = this.camera;
    const tl = cam.screenToWorld(-margin, -margin), br = cam.screenToWorld(cam.viewW + margin, cam.viewH + margin);
    return { x0: tl.x, y0: tl.y, x1: br.x, y1: br.y };
  }

  // --- Frame -----------------------------------------------------------------

  /** Static layer must be redrawn (ownership, focus, player, map, size changed). */
  invalidateLayer() {
    this.layerValid = false;
    this.requestRender();
  }

  /**
   * Draws a frame if anything changed. Returns true if it drew.
   *
   * The static map (ocean, land, terrain, borders) lives in an off-screen
   * layer covering the view plus a margin. Panning just blits it at an
   * offset; while zooming it is blitted scaled, then redrawn crisply once the
   * zoom settles. Hover, selection, icons and labels are drawn live on top.
   */
  render() {
    if (!this.dirty || !this.cache) return false;
    this.dirty = false;
    if (this.ownershipDirty) { this.ownershipDirty = false; this.rebuildOwnership(); }
    const t0 = performance.now();

    const { ctx, camera: cam, dpr, cache, state } = this;
    const z = cam.zoom;
    const px = 1 / z;

    const use = this.layerUsable();
    if (!use) {
      // Mid-gesture: a quick low-resolution layer now, the sharp one when the camera settles.
      const fast = this.cameraMoving();
      this.rebuildLayer(fast);
      if (fast) this.dirty = true;
    } else if (use === 'scaled') this.dirty = true; // redraw crisply once the camera stops
    this.prevCam = { x: cam.x, y: cam.y, zoom: z };

    // Blit the static layer.
    const L = this.layerFrame;
    const look = this.look();
    const effects = QUALITY[this.quality].effects;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (use === 'scaled') {
      ctx.fillStyle = look.waves ? COLORS.oceanDeep : COLORS.void;
      ctx.fillRect(0, 0, cam.viewW, cam.viewH);
    }
    // Copy only the visible part of the layer (much cheaper than the whole bitmap).
    const v = this.viewRect(1);
    const lx0 = L.x - L.w / 2 / L.zoom, ly0 = L.y - L.h / 2 / L.zoom;
    const ix0 = Math.max(v.x0, lx0), iy0 = Math.max(v.y0, ly0);
    const ix1 = Math.min(v.x1, lx0 + L.w / L.zoom), iy1 = Math.min(v.y1, ly0 + L.h / L.zoom);
    if (ix1 > ix0 && iy1 > iy0) {
      const s = L.zoom * L.dpr;
      const d = cam.worldToScreen(ix0, iy0);
      ctx.imageSmoothingEnabled = use === 'scaled';
      ctx.imageSmoothingQuality = 'low';
      ctx.drawImage(this.layer, (ix0 - lx0) * s, (iy0 - ly0) * s, (ix1 - ix0) * s, (iy1 - iy0) * s, d.x, d.y, (ix1 - ix0) * z, (iy1 - iy0) * z);
      ctx.imageSmoothingEnabled = true;
    }

    // Moving wave crests on the open sea (Medium and High).
    if (look.waves && this.animFps()) this.fx.drawCrests(ctx, this.animFps());

    // Dynamic world-space layer.
    const ox = cam.viewW / 2 - cam.x * z, oy = cam.viewH / 2 - cam.y * z;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * ox, dpr * oy);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const paths = cache.provincePaths;
    // Hover & selection.
    const hov = state.hoveredProvinceId, sel = state.selectedProvinceId;
    if (hov >= 0 && hov !== sel) {
      ctx.fillStyle = COLORS.hoverFill;
      ctx.fill(paths[hov], 'evenodd');
      ctx.strokeStyle = COLORS.hoverStroke;
      ctx.lineWidth = 1.5 * px;
      ctx.stroke(paths[hov]);
    }
    if (sel >= 0) {
      ctx.fillStyle = COLORS.selectFill;
      ctx.fill(paths[sel], 'evenodd');
      ctx.strokeStyle = COLORS.selectGlow;
      ctx.lineWidth = 7 * px;
      ctx.stroke(paths[sel]);
      ctx.strokeStyle = COLORS.select;
      ctx.lineWidth = 2.2 * px;
      ctx.stroke(paths[sel]);
    }

    if (this.pulses.length) this.drawPulses(ctx, px);
    drawRoutes(this, ctx, px);

    // Screen-space overlay: icons and labels stay a constant pixel size.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.cloudsOn(look) && this.liveClouds()) this.fx.drawClouds(ctx, this.animFps(), effects, this.ambient ? 0.7 : 1);
    this.drawOverlay(state.map.provinceScale * z);
    drawForces(this);

    this.lastFrameMs = performance.now() - t0;
    return true;
  }

  /**
   * A province changed hands (step 15): it flashes in its new owner's color
   * with a bright outline and, unless motion is reduced, a ring spreading out.
   */
  pulse(pid, { reduce = false } = {}) {
    if (!this.state.provinces[pid]) return;
    this.pulses = this.pulses.filter((p) => p.pid !== pid);
    if (this.pulses.length >= 12) this.pulses.shift();
    this.pulses.push({ pid, t0: performance.now(), dur: reduce ? 700 : 1400, reduce });
    this.dirty = true;
  }

  drawPulses(ctx, px) {
    const now = performance.now(), paths = this.cache.provincePaths, st = this.state;
    this.pulses = this.pulses.filter((p) => now - p.t0 < p.dur);
    for (const p of this.pulses) {
      const a = (now - p.t0) / p.dur, path = paths[p.pid], prov = st.provinces[p.pid];
      if (!path || !prov) continue;
      const color = st.getNation(prov.owner)?.color ?? '#ffffff';
      ctx.globalAlpha = 0.6 * (1 - a) ** 1.5;
      ctx.fillStyle = color;
      ctx.fill(path, 'evenodd');
      ctx.globalAlpha = 1 - a;
      ctx.strokeStyle = '#fff6d8';
      ctx.lineWidth = (5 - 3 * a) * px;
      ctx.stroke(path);
      if (!p.reduce) {
        const r = st.map.provinceScale * (0.35 + 0.9 * a);
        ctx.globalAlpha = 0.8 * (1 - a);
        ctx.strokeStyle = color;
        ctx.lineWidth = 3 * px;
        ctx.beginPath();
        ctx.arc(prov.center.x, prov.center.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    if (this.pulses.length) this.dirty = true;
  }

  /**
   * 'exact'  — same zoom and the view is fully inside the layer (pure pan);
   * 'scaled' — the camera is moving (drag, pinch, zoom animation): reuse the
   *            layer stretched/shifted and redraw crisply once it stops;
   * null     — redraw the layer now.
   */
  layerUsable() {
    const L = this.layerFrame;
    if (!this.layerValid || !L) return null;
    const cam = this.camera;
    const ratio = cam.zoom / L.zoom;
    const v = this.viewRect(0);
    const hw = L.w / 2 / L.zoom, hh = L.h / 2 / L.zoom;
    const ix = Math.max(0, Math.min(v.x1, L.x + hw) - Math.max(v.x0, L.x - hw));
    const iy = Math.max(0, Math.min(v.y1, L.y + hh) - Math.max(v.y0, L.y - hh));
    const coverage = (ix * iy) / ((v.x1 - v.x0) * (v.y1 - v.y0));
    const moving = this.cameraMoving();
    if (Math.abs(ratio - 1) < 1e-9 && coverage > 0.9999) return L.fast && !moving ? null : 'exact';
    return moving && ratio > 0.33 && ratio < 3 && coverage > 0.45 ? 'scaled' : null;
  }

  /** True while the camera moved within the last 150 ms (short pauses mid-gesture count). */
  cameraMoving() {
    const cam = this.camera, p = this.prevCam;
    const now = performance.now();
    if (!p || p.x !== cam.x || p.y !== cam.y || p.zoom !== cam.zoom) this.lastMoveAt = now;
    return now - (this.lastMoveAt ?? 0) < 150;
  }

  rebuildLayer(fast = false) {
    const cam = this.camera;
    const PAD = QUALITY[this.quality].pad;
    const w = Math.ceil(cam.viewW * (1 + 2 * PAD)), h = Math.ceil(cam.viewH * (1 + 2 * PAD));
    // iOS caps canvas area at ~16.7 MP; keep well under it.
    const ldpr = Math.min(fast ? 1 : this.dpr, Math.sqrt(14e6 / (w * h)));
    if (!this.layer) {
      this.layer = document.createElement('canvas');
      this.layerCtx = this.layer.getContext('2d', { alpha: false });
    }
    const pw = Math.round(w * ldpr), ph = Math.round(h * ldpr);
    if (this.layer.width !== pw || this.layer.height !== ph) {
      this.layer.width = pw;
      this.layer.height = ph;
    }
    this.layerFrame = { x: cam.x, y: cam.y, zoom: cam.zoom, w, h, dpr: ldpr, fast };
    this.drawStatic(this.layerCtx, this.layerFrame);
    this.layerValid = true;
    this.layerBuilds = (this.layerBuilds ?? 0) + 1;
  }

  /** Everything that doesn't change while the camera pans. */
  drawStatic(ctx, F) {
    const { cache, state } = this;
    const map = state.map;
    const L = this.look();
    const fx = QUALITY[this.quality].effects && !F.fast;
    const z = F.zoom;
    const px = 1 / z;
    const view = { x0: F.x - F.w / 2 / z, y0: F.y - F.h / 2 / z, x1: F.x + F.w / 2 / z, y1: F.y + F.h / 2 / z };
    const provincePx = map.provinceScale * z;
    const detail = provincePx >= DETAIL_PX;
    const paths = cache.provincePaths;
    const old = L === LOOKS.parchment;
    const image = L.image ? this.images[L.image] : null;

    ctx.setTransform(F.dpr, 0, 0, F.dpr, 0, 0);
    ctx.fillStyle = L.waves ? COLORS.oceanDeep : COLORS.void; // beyond the map's edge
    ctx.fillRect(0, 0, F.w, F.h);
    const ox = F.w / 2 - F.x * z, oy = F.h / 2 - F.y * z;
    ctx.setTransform(F.dpr * z, 0, 0, F.dpr * z, F.dpr * ox, F.dpr * oy);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 1. Base: imagery, or ocean + grid.
    if (image) {
      this.drawImagery(ctx, image, view, map, fx ? L.imageFilter : null);
    } else if (L.waves) {
      this.fx.bakeOcean(ctx, map, COLORS, fx, z);
    } else {
      ctx.fillStyle = L.ocean ?? COLORS.ocean;
      ctx.fillRect(0, 0, map.width, map.height);
    }
    if (L.grid) this.drawGrid(ctx, px, view, L.gridColor);
    if (!image && L.shallow && fx) {
      ctx.fillStyle = COLORS.shallow;
      ctx.fill(cache.shallowPath, 'evenodd');
    }
    if (L.glow && fx) {
      ctx.strokeStyle = COLORS.coastGlow;
      ctx.lineWidth = 12 * px;
      cache.coast.stroke(ctx, view);
    }
    if (L.coastHalo && fx) {
      ctx.strokeStyle = L.coastHalo;
      ctx.lineWidth = 7 * px;
      cache.coast.stroke(ctx, view);
    }

    // 2. Land: solid fills (political / parchment) or a tint over imagery.
    if (image || L.image) {
      if (!image) { ctx.fillStyle = COLORS.ocean; ctx.fillRect(0, 0, map.width, map.height); } // imagery still loading
      ctx.globalAlpha = image ? L.overlayAlpha : 0.9;
      if (detail) {
        for (let i = 0; i < paths.length; i++) {
          const p = map.provinces[i];
          if (p.owner < 0 || !intersects(p.bbox, view)) continue;
          ctx.fillStyle = cache.nationFills[p.owner];
          ctx.fill(paths[i], 'evenodd');
        }
      } else {
        cache.nationAreas.forEach((path, i) => { ctx.fillStyle = cache.nationFills[i]; ctx.fill(path, 'evenodd'); });
      }
      ctx.globalAlpha = 1;
    } else {
      const fills = old ? cache.fillsOld : cache.fills;
      if (detail) {
        for (let i = 0; i < paths.length; i++) {
          if (!intersects(map.provinces[i].bbox, view)) continue;
          ctx.fillStyle = fills[i];
          ctx.fill(paths[i], 'evenodd');
        }
      } else {
        const nf = old ? cache.nationFillsOld : cache.nationFills;
        cache.nationAreas.forEach((path, i) => { ctx.fillStyle = nf[i]; ctx.fill(path, 'evenodd'); });
        ctx.fillStyle = old ? rgb(PARCHMENT) : COLORS.unclaimed;
        ctx.fill(cache.unclaimedArea, 'evenodd');
      }
      if (detail && old) {
        ctx.fillStyle = rgb(PARCHMENT);
        ctx.fill(cache.unclaimedArea, 'evenodd');
      }
      const terrainAlpha = L.patterns && fx ? clamp((provincePx - 34) / 30, 0, 1) * (old ? 0.4 : 0.55) : 0;
      if (terrainAlpha > 0) {
        ctx.globalAlpha = terrainAlpha;
        for (let i = 0; i < paths.length; i++) {
          const p = map.provinces[i];
          const pat = this.patterns[p.terrain];
          if (!pat || !intersects(p.bbox, view)) continue;
          ctx.fillStyle = pat;
          ctx.fill(paths[i], 'evenodd');
        }
        ctx.globalAlpha = 1;
      }
    }

    // Conquered land still integrating: faint hatching, fading as it settles in.
    if (state.phase === 'playing' && this.hatch) {
      this.hatch.setTransform?.(new DOMMatrix().scale(px));
      ctx.fillStyle = this.hatch;
      for (let i = 0; i < paths.length; i++) {
        const p = map.provinces[i];
        if (p.integ == null || p.integ >= 1 || p.owner < 0 || !intersects(p.bbox, view)) continue;
        ctx.globalAlpha = 0.08 + 0.3 * (1 - p.integ) / 0.55;
        ctx.fill(paths[i], 'evenodd');
      }
      ctx.globalAlpha = 1;
    }

    // Old-map paper grain over everything.
    if (L.paper && fx) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.55;
      ctx.setTransform(F.dpr, 0, 0, F.dpr, 0, 0);
      ctx.fillStyle = this.paper;
      ctx.fillRect(0, 0, F.w, F.h);
      ctx.restore();
    }

    // Clouds, still, on Low and Medium (High draws them live, drifting).
    if (this.cloudsOn(L) && !this.liveClouds() && !F.fast) this.fx.bakeClouds(ctx, F, fx, this.ambient ? 0.7 : 1);

    // Start screen: dim every nation except the one being previewed.
    const focus = state.phase === 'setup' ? state.focusedNationId : -1;
    if (focus >= 0) {
      ctx.fillStyle = COLORS.dimOthers;
      cache.nationAreas.forEach((path, i) => { if (i !== focus) ctx.fill(path, 'evenodd'); });
      ctx.fill(cache.unclaimedArea, 'evenodd');
    }

    // 3. Borders: province (fade in with zoom) → nation → coastline.
    const provBorderAlpha = clamp((provincePx - DETAIL_PX) / 24, 0, 1);
    if (provBorderAlpha > 0) {
      ctx.globalAlpha = provBorderAlpha;
      ctx.strokeStyle = L.provinceBorder;
      ctx.lineWidth = 0.75 * px;
      cache.provinceBorders.stroke(ctx, view);
      ctx.globalAlpha = 1;
    }
    const thick = L.thinNation ? 1.3 : clamp(provincePx / 12, 1.6, 3.2);
    if (L.borderGlow && fx) {
      ctx.strokeStyle = L.borderGlow;
      ctx.lineWidth = (thick + 5) * px;
      cache.nationBorders.stroke(ctx, view);
    }
    ctx.strokeStyle = L.nationDark;
    ctx.lineWidth = thick * px;
    cache.nationBorders.stroke(ctx, view);
    if (L.nationLight && (detail || !L.nationDash)) {
      ctx.strokeStyle = L.nationLight;
      ctx.lineWidth = (L.nationDash ? 1 : 0.9) * px;
      if (L.nationDash) ctx.setLineDash([5 * px, 3 * px]);
      cache.nationBorders.stroke(ctx, view);
      ctx.setLineDash([]);
    }
    if (L.coast) {
      ctx.strokeStyle = L.coast;
      ctx.lineWidth = (old ? 1.2 : 1.1) * px;
      cache.coast.stroke(ctx, view);
    }

    // Alliance blocs: every member outlined in its bloc's color.
    const blocs = state.phase === 'playing' ? this.sim?.diplomacy?.blocs() : null;
    if (blocs?.size) {
      for (const [nation, bloc] of blocs) {
        const path = cache.nationOutlines[nation];
        if (!path) continue;
        ctx.strokeStyle = 'rgba(6,10,20,0.75)';
        ctx.lineWidth = 4.2 * px;
        ctx.stroke(path);
        ctx.strokeStyle = BLOC_COLORS[bloc % BLOC_COLORS.length];
        ctx.lineWidth = 2.2 * px;
        ctx.stroke(path);
      }
    }

    // Highlight outline: player's nation in game, previewed nation in setup.
    const outlined = state.phase === 'playing' ? state.playerNationId : focus;
    if (outlined >= 0) {
      // Your nation glows gold.
      if (fx) {
        ctx.strokeStyle = COLORS.playerGlow;
        ctx.lineWidth = 10 * px;
        ctx.stroke(cache.nationOutlines[outlined]);
        ctx.lineWidth = 5 * px;
        ctx.stroke(cache.nationOutlines[outlined]);
      }
      ctx.strokeStyle = COLORS.playerOutline;
      ctx.lineWidth = 2.4 * px;
      ctx.stroke(cache.nationOutlines[outlined]);
    }
  }

  /** Draw the visible part of a world image (it covers the map exactly). */
  drawImagery(ctx, img, view, map, filter) {
    const x0 = Math.max(0, view.x0), y0 = Math.max(0, view.y0);
    const x1 = Math.min(map.width, view.x1), y1 = Math.min(map.height, view.y1);
    ctx.fillStyle = '#0b1622';
    ctx.fillRect(0, 0, map.width, map.height);
    if (x1 <= x0 || y1 <= y0) return;
    const kx = img.width / map.width, ky = img.height / map.height;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = this.quality === 'low' ? 'low' : 'high';
    if (filter) ctx.filter = filter;
    ctx.drawImage(img, x0 * kx, y0 * ky, (x1 - x0) * kx, (y1 - y0) * ky, x0, y0, x1 - x0, y1 - y0);
    ctx.filter = 'none';
  }

  /** Lat/lon graticule on real maps, tactical grid on generated ones. */
  drawGrid(ctx, px, view, color) {
    const map = this.state.map;
    ctx.lineWidth = px;
    if (map.graticule) {
      if (!this.cache.graticule) {
        const path = new Path2D();
        for (const [a, b] of map.graticule) { path.moveTo(a.x, a.y); path.lineTo(b.x, b.y); }
        this.cache.graticule = path;
      }
      ctx.strokeStyle = color ?? COLORS.gridMajor;
      ctx.stroke(this.cache.graticule);
      return;
    }
    const step = map.gridSize;
    const x0 = Math.max(0, view.x0), x1 = Math.min(map.width, view.x1);
    const y0 = Math.max(0, view.y0), y1 = Math.min(map.height, view.y1);
    const minor = new Path2D(), major = new Path2D();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const path = x % (step * 5) === 0 ? major : minor;
      path.moveTo(x, y0); path.lineTo(x, y1);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const path = y % (step * 5) === 0 ? major : minor;
      path.moveTo(x0, y); path.lineTo(x1, y);
    }
    ctx.strokeStyle = COLORS.grid;
    ctx.stroke(minor);
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.stroke(major);
  }

  /**
   * Screen-space labels and icons, placed by priority without overlaps:
   * nation names → cities (icon, then name) → province names.
   */
  drawOverlay(provincePx) {
    const { ctx, camera: cam, cache, state } = this;
    const map = state.map;
    const L = this.look();
    this.theme = L;
    const W = cam.viewW, H = cam.viewH, M = 40;
    const onScreen = (s) => s.x > -M && s.y > -M && s.x < W + M && s.y < H + M;
    const space = new LabelSpace();
    const z = cam.zoom;
    const italic = L.italic ? 'italic ' : '';

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    // 1. Nation names, largest first, only where they fit; fade out when zoomed far in.
    const nationAlpha = clamp((130 - provincePx) / 50, 0, 1);
    if (nationAlpha > 0) {
      ctx.globalAlpha = nationAlpha * 0.9;
      for (const a of cache.labelOrder) {
        const s = cam.worldToScreen(a.x, a.y);
        if (!onScreen(s)) continue;
        const extent = Math.sqrt(a.area) * z;
        const size = clamp(extent * 0.14, 9, 28);
        ctx.font = `${italic}${L.nationWeight} ${size.toFixed(1)}px ${L.font}`;
        if (this.hasLetterSpacing) ctx.letterSpacing = `${(size * 0.22).toFixed(1)}px`;
        const text = L.upper ? a.text : a.nation.shortName;
        const w = ctx.measureText(text).width;
        if (w > extent * 1.7 && !(a.nation.major && extent > 18)) continue;
        const dy = [0, -1.15, 1.15].map((k) => k * size).find((d) => space.claim(s.x, s.y + d, w + 4, size + 2));
        if (dy === undefined) continue;
        this.haloText(text, s.x, s.y + dy, 3.5);
      }
      // Unclaimed regions (peoples, cultures), quieter.
      for (const a of cache.regionLabels) {
        const extent = Math.sqrt(a.area) * z;
        if (extent < 60) continue;
        const s = cam.worldToScreen(a.x, a.y);
        if (!onScreen(s)) continue;
        const size = clamp(extent * 0.07, 9, 15);
        ctx.font = `italic 500 ${size.toFixed(1)}px ${L.font}`;
        if (this.hasLetterSpacing) ctx.letterSpacing = '0.5px';
        const w = ctx.measureText(a.text).width;
        if (w > extent * 1.6 || !space.claim(s.x, s.y, w + 4, size + 2)) continue;
        this.haloText(a.text, s.x, s.y, 3, L.labelDim);
      }
      if (this.hasLetterSpacing) ctx.letterSpacing = '0px';
      ctx.globalAlpha = 1;
    }

    // 2. Cities: capitals and big provinces first; names once there's room.
    const iconScale = clamp(0.85 + (provincePx - 30) / 160, 0.85, 1.4);
    const me = state.phase === 'playing' ? state.playerNationId : -1;
    ctx.font = `${italic}600 ${Math.round(12 * iconScale)}px ${L.font}`;
    for (const p of cache.cities) {
      const ps = Math.sqrt(p.area) * z; // this province's size on screen
      const nation = map.nations[p.owner];
      const major = p.isCapital && nation?.major;
      if (!(major || (p.isCapital ? ps >= 12 : ps >= 18))) continue;
      const pos = p.cityPos ?? p.center;
      const s = cam.worldToScreen(pos.x, pos.y);
      if (!onScreen(s)) continue;
      // Sized by importance: capitals of majors, other capitals, then cities by province size.
      const imp = clamp(Math.sqrt(p.area) / map.provinceScale, 0.6, 2);
      const r = (p.isCapital ? (major ? 10.5 : 8.5) : 4.6 + imp * 1.6) * iconScale;
      // Major powers' capitals always show; everything else yields to what's already placed.
      if (!space.claim(s.x, s.y, r * 2 + 2, r * 2 + 2) && !major) continue;
      const color = nation?.color ?? COLORS.unclaimed;
      if (p.isCapital) this.fx.drawCapital(ctx, s.x, s.y, r, color, p.owner === me && QUALITY[this.quality].effects);
      else this.fx.drawCity(ctx, s.x, s.y, r, color, imp > 1.25);
      if (ps < (p.isCapital ? 30 : 42)) continue;
      const name = p.cityName ?? p.name;
      const y = s.y + r + 10;
      const w = ctx.measureText(name).width;
      if (space.claim(s.x, y, w + 4, 14)) this.haloText(name, s.x, y, 3);
    }

    // 3. Province names when zoomed in far enough for them to fit.
    if (provincePx > 70) {
      ctx.font = `${italic}500 11px ${L.font}`;
      ctx.globalAlpha = clamp((provincePx - 70) / 40, 0, 1) * 0.85;
      const view = this.viewRect(0);
      for (const p of map.provinces) {
        if ((p.isCity && p.cityName === p.name) || Math.sqrt(p.area) * z < 80 || !intersects(p.bbox, view)) continue;
        const s = cam.worldToScreen(p.center.x, p.center.y);
        const text = L.upper ? p.name.toUpperCase() : p.name;
        if (!space.claim(s.x, s.y, ctx.measureText(text).width + 4, 13)) continue;
        this.haloText(text, s.x, s.y, 3, L.labelDim);
      }
      ctx.globalAlpha = 1;
    }
  }

  haloText(text, x, y, halo, color) {
    const ctx = this.ctx;
    const t = this.theme ?? LOOKS.political;
    color = color ?? t.label;
    ctx.strokeStyle = t.halo;
    ctx.lineWidth = halo;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
}

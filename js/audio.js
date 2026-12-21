/**
 * audio.js — Sound effects and era music (step 15), made with the Web Audio
 * API: every sound is synthesized in the browser, so there are no audio files
 * to download or license (docs/AUDIO.md).
 *
 *   audio.play('battleStart')  a sound effect, in the current era's timbre
 *   audio.setEra('rome')       ancient (drums, horns), industrial (artillery,
 *                              engines, bugles) or modern (synths, jets)
 *   audio.setMusic(true)       the era's ambient loop (rendered on first use,
 *                              off the main thread, then kept for the session)
 *
 * Nothing plays, and no AudioContext exists, until the player taps or presses
 * a key (iOS and Chrome autoplay rules): the first gesture unlocks audio.
 * Volumes come from Settings: volume (master), musicVolume, sfxVolume, muted.
 */

export const SOUNDS = ['click', 'build', 'recruit', 'move', 'battleStart', 'battleWon', 'battleLost', 'capture', 'captureLost', 'war', 'peace', 'research', 'chat', 'proposal'];
const FAMILY = { alexander: 'ancient', rome: 'ancient', viking: 'ancient', medieval: 'ancient', mongol: 'ancient', discovery: 'ancient', napoleon: 'industrial', empires: 'industrial', ww1: 'industrial', ww2: 'industrial', coldwar: 'modern', modern: 'modern', fictional: 'modern' };
export const familyOf = (era) => FAMILY[era] ?? 'modern';
/** The shortest gap between two plays of the same sound (s): busy wars don't turn into noise. */
const GAP = { click: 0.04, battleStart: 1.5, battleWon: 0.8, battleLost: 0.8, capture: 0.6, captureLost: 0.8, move: 0.15, recruit: 0.3, build: 0.5, chat: 0.5, proposal: 1 };
const MUSIC_SECONDS = 48; // one loop
const MUSIC_TAIL = 6;     // rendered past the loop and folded onto its start: a seamless loop
const MUSIC_RATE = 22050;

// --- Synthesis helpers (a real AudioContext or an OfflineAudioContext) ---------------------------

const noiseCache = new WeakMap();
function noiseBuffer(c) {
  let b = noiseCache.get(c);
  if (!b) {
    b = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = b.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < d.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; d[i] = (seed / 0x3fffffff) - 1; }
    noiseCache.set(c, b);
  }
  return b;
}
/** An attack/decay envelope on a new gain node. */
function env(c, t, { gain = 0.3, attack = 0.005, hold = 0, release = 0.2 }) {
  const g = c.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  if (hold) g.gain.setValueAtTime(gain, t + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
  return g;
}
/** One oscillator note. */
function tone(c, out, t, { type = 'sine', freq = 440, to = null, dur = 0.2, gain = 0.2, attack = 0.005, hold = 0, vibrato = 0, lowpass = 0, detune = 0 }) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + attack + hold + dur);
  if (detune) o.detune.value = detune;
  const g = env(c, t, { gain, attack, hold, release: dur });
  let node = o;
  if (lowpass) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lowpass; o.connect(f); node = f; }
  node.connect(g).connect(out);
  if (vibrato) {
    const lfo = c.createOscillator(), lg = c.createGain();
    lfo.frequency.value = 5.5; lg.gain.value = vibrato;
    lfo.connect(lg).connect(o.frequency);
    lfo.start(t); lfo.stop(t + attack + hold + dur + 0.05);
  }
  o.start(t); o.stop(t + attack + hold + dur + 0.05);
}
/** Filtered noise: hits, hiss, explosions. */
function noise(c, out, t, { dur = 0.3, gain = 0.3, type = 'lowpass', freq = 1000, to = null, q = 0.7, attack = 0.003, hold = 0 }) {
  const s = c.createBufferSource();
  s.buffer = noiseBuffer(c);
  s.loop = true;
  const f = c.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + attack + hold + dur);
  const g = env(c, t, { gain, attack, hold, release: dur });
  s.connect(f).connect(g).connect(out);
  s.start(t, Math.random() * 0.5); s.stop(t + attack + hold + dur + 0.05);
}
const drum = (c, out, t, gain = 0.5, pitch = 90) => { tone(c, out, t, { freq: pitch * 1.6, to: pitch * 0.6, dur: 0.35, gain }); noise(c, out, t, { dur: 0.08, gain: gain * 0.35, freq: 900 }); };
const horn = (c, out, t, freq, dur = 0.5, gain = 0.16) => { tone(c, out, t, { type: 'sawtooth', freq, dur, gain, attack: 0.06, hold: dur * 0.5, vibrato: freq * 0.012, lowpass: 1100 }); tone(c, out, t, { type: 'sawtooth', freq: freq * 1.003, dur, gain: gain * 0.6, attack: 0.08, hold: dur * 0.5, lowpass: 900 }); };
const brass = (c, out, t, freq, dur = 0.35, gain = 0.14) => { tone(c, out, t, { type: 'sawtooth', freq, dur, gain, attack: 0.03, hold: dur * 0.4, lowpass: 1800 }); tone(c, out, t, { type: 'square', freq: freq / 2, dur, gain: gain * 0.25, attack: 0.03, hold: dur * 0.4, lowpass: 700 }); };
const synth = (c, out, t, freq, dur = 0.25, gain = 0.12) => { tone(c, out, t, { type: 'triangle', freq, dur, gain, attack: 0.01, hold: dur * 0.2 }); tone(c, out, t, { type: 'sine', freq: freq * 2, dur: dur * 0.7, gain: gain * 0.3 }); };
const pluck = (c, out, t, freq, gain = 0.16) => { tone(c, out, t, { type: 'triangle', freq, dur: 0.9, gain, attack: 0.002 }); tone(c, out, t, { type: 'sine', freq: freq * 3, dur: 0.25, gain: gain * 0.25, attack: 0.002 }); };
const bell = (c, out, t, freq, gain = 0.14, dur = 1.6) => { for (const [m, g] of [[1, 1], [2.76, 0.4], [5.4, 0.2], [0.5, 0.3]]) tone(c, out, t, { freq: freq * m, dur: dur / Math.sqrt(m), gain: gain * g, attack: 0.002 }); };
const boom = (c, out, t, gain = 0.6, size = 1) => { noise(c, out, t, { dur: 1.1 * size, gain, freq: 600, to: 60, attack: 0.004 }); tone(c, out, t, { freq: 90, to: 32, dur: 0.9 * size, gain: gain * 0.9 }); };
const note = (semi, base = 261.63) => base * 2 ** (semi / 12);
/** A short run of notes with one voice. */
function phrase(c, out, t, voice, semis, step, base) { semis.forEach((s, i) => voice(c, out, t + i * step, note(s, base))); }

/** The effects, by family. Each gets (context, output, start time). */
const SFX = {
  click: {
    ancient: (c, o, t) => { noise(c, o, t, { dur: 0.03, gain: 0.12, type: 'bandpass', freq: 2200, q: 3 }); tone(c, o, t, { freq: 700, dur: 0.03, gain: 0.05 }); },
    industrial: (c, o, t) => { tone(c, o, t, { type: 'square', freq: 1700, dur: 0.018, gain: 0.04 }); noise(c, o, t, { dur: 0.02, gain: 0.08, type: 'highpass', freq: 3000 }); },
    modern: (c, o, t) => tone(c, o, t, { freq: 1250, to: 1600, dur: 0.045, gain: 0.07 }),
  },
  build: {
    ancient: (c, o, t) => { for (let i = 0; i < 3; i++) noise(c, o, t + i * 0.13, { dur: 0.06, gain: 0.3, type: 'bandpass', freq: 1500, q: 4 }); bell(c, o, t + 0.42, 880, 0.08, 1); },
    industrial: (c, o, t) => { tone(c, o, t, { freq: 610, dur: 0.6, gain: 0.14 }); tone(c, o, t, { freq: 1597, dur: 0.4, gain: 0.08 }); noise(c, o, t + 0.12, { dur: 0.5, gain: 0.05, type: 'highpass', freq: 4000 }); },
    modern: (c, o, t) => phrase(c, o, t, synth, [0, 4, 7], 0.09, 523.25),
  },
  recruit: {
    ancient: (c, o, t) => { drum(c, o, t, 0.45); drum(c, o, t + 0.16, 0.35); drum(c, o, t + 0.32, 0.5); },
    industrial: (c, o, t) => { brass(c, o, t, note(7, 196), 0.18); brass(c, o, t + 0.2, note(12, 196), 0.35); },
    modern: (c, o, t) => { noise(c, o, t, { dur: 0.12, gain: 0.06, type: 'bandpass', freq: 2500, q: 2 }); synth(c, o, t + 0.12, 880, 0.12); synth(c, o, t + 0.24, 1318.5, 0.18); },
  },
  move: {
    ancient: (c, o, t) => horn(c, o, t, 196, 0.35, 0.1),
    industrial: (c, o, t) => { tone(c, o, t, { type: 'sawtooth', freq: 55, to: 95, dur: 0.5, gain: 0.1, attack: 0.05, lowpass: 400 }); noise(c, o, t, { dur: 0.45, gain: 0.06, freq: 500 }); },
    modern: (c, o, t) => noise(c, o, t, { dur: 0.35, gain: 0.12, type: 'bandpass', freq: 400, to: 2400, q: 1.5, attack: 0.05 }),
  },
  battleStart: {
    ancient: (c, o, t) => { horn(c, o, t, 146.83, 0.9, 0.14); horn(c, o, t + 0.05, 220, 0.85, 0.09); drum(c, o, t + 0.5, 0.55, 80); drum(c, o, t + 0.75, 0.55, 80); },
    industrial: (c, o, t) => { boom(c, o, t, 0.55); boom(c, o, t + 0.45, 0.35, 0.7); },
    modern: (c, o, t) => { noise(c, o, t, { dur: 0.6, gain: 0.15, type: 'bandpass', freq: 3000, to: 300, q: 1, attack: 0.1 }); boom(c, o, t + 0.55, 0.5); },
  },
  battleWon: {
    ancient: (c, o, t) => phrase(c, o, t, (c2, o2, tt, f) => horn(c2, o2, tt, f, 0.3, 0.12), [0, 4, 7, 12], 0.16, 196),
    industrial: (c, o, t) => phrase(c, o, t, (c2, o2, tt, f) => brass(c2, o2, tt, f, 0.28), [0, 4, 7, 12], 0.15, 233.08),
    modern: (c, o, t) => phrase(c, o, t, synth, [0, 4, 7, 12], 0.11, 523.25),
  },
  battleLost: {
    ancient: (c, o, t) => { phrase(c, o, t, (c2, o2, tt, f) => horn(c2, o2, tt, f, 0.45, 0.1), [7, 3, 0], 0.3, 146.83); drum(c, o, t + 0.9, 0.4, 60); },
    industrial: (c, o, t) => phrase(c, o, t, (c2, o2, tt, f) => brass(c2, o2, tt, f, 0.45, 0.11), [7, 3, -2], 0.32, 174.61),
    modern: (c, o, t) => phrase(c, o, t, synth, [7, 3, 0], 0.22, 329.63),
  },
  capture: {
    ancient: (c, o, t) => { horn(c, o, t, 261.63, 0.5, 0.11); bell(c, o, t + 0.1, 1046.5, 0.05, 1); },
    industrial: (c, o, t) => { bell(c, o, t, 523.25, 0.1); bell(c, o, t + 0.18, 783.99, 0.08); },
    modern: (c, o, t) => { synth(c, o, t, 783.99, 0.15); synth(c, o, t + 0.12, 1174.7, 0.25); },
  },
  captureLost: {
    ancient: (c, o, t) => { drum(c, o, t, 0.4, 55); horn(c, o, t + 0.05, 110, 0.6, 0.08); },
    industrial: (c, o, t) => { boom(c, o, t, 0.3, 0.6); tone(c, o, t + 0.1, { type: 'sawtooth', freq: 233, to: 165, dur: 0.6, gain: 0.06, lowpass: 900 }); },
    modern: (c, o, t) => { tone(c, o, t, { type: 'square', freq: 330, to: 220, dur: 0.35, gain: 0.06, lowpass: 1500 }); },
  },
  war: {
    ancient: (c, o, t) => { horn(c, o, t, 110, 1.3, 0.16); horn(c, o, t, 164.81, 1.3, 0.1); for (let i = 0; i < 4; i++) drum(c, o, t + 0.3 + i * 0.28, 0.5, 70); },
    industrial: (c, o, t) => { tone(c, o, t, { type: 'sawtooth', freq: 300, to: 720, dur: 0.9, gain: 0.08, attack: 0.4, lowpass: 2000 }); tone(c, o, t + 1.3, { type: 'sawtooth', freq: 720, to: 300, dur: 0.6, gain: 0.07, lowpass: 2000 }); boom(c, o, t + 0.2, 0.5); },
    modern: (c, o, t) => { for (let i = 0; i < 3; i++) { tone(c, o, t + i * 0.4, { type: 'square', freq: 880, dur: 0.15, gain: 0.06, hold: 0.1, lowpass: 2500 }); tone(c, o, t + i * 0.4 + 0.2, { type: 'square', freq: 660, dur: 0.12, gain: 0.06, lowpass: 2500 }); } },
  },
  peace: {
    ancient: (c, o, t) => phrase(c, o, t, pluck, [0, 7, 12, 16, 19], 0.12, 293.66),
    industrial: (c, o, t) => { bell(c, o, t, 392, 0.1, 2.2); bell(c, o, t + 0.25, 523.25, 0.08, 2.2); bell(c, o, t + 0.5, 659.25, 0.07, 2.4); },
    modern: (c, o, t) => { for (const s of [0, 4, 7, 11]) tone(c, o, t, { type: 'triangle', freq: note(s, 349.23), dur: 1.8, gain: 0.05, attack: 0.25 }); },
  },
  research: {
    ancient: (c, o, t) => phrase(c, o, t, pluck, [0, 4, 7, 12], 0.08, 392),
    industrial: (c, o, t) => { for (let i = 0; i < 3; i++) tone(c, o, t + i * 0.07, { type: 'square', freq: 1800, dur: 0.02, gain: 0.04 }); phrase(c, o, t + 0.25, (c2, o2, tt, f) => bell(c2, o2, tt, f, 0.06, 0.9), [0, 7], 0.12, 783.99); },
    modern: (c, o, t) => phrase(c, o, t, synth, [0, 7, 12, 19], 0.07, 659.25),
  },
  chat: {
    ancient: (c, o, t) => pluck(c, o, t, 880, 0.08),
    industrial: (c, o, t) => tone(c, o, t, { freq: 900, to: 700, dur: 0.08, gain: 0.08 }),
    modern: (c, o, t) => tone(c, o, t, { freq: 880, to: 660, dur: 0.07, gain: 0.08 }),
  },
  proposal: {
    ancient: (c, o, t) => { bell(c, o, t, 659.25, 0.07, 1.2); bell(c, o, t + 0.22, 880, 0.06, 1.2); },
    industrial: (c, o, t) => { for (const [d, len] of [[0, 0.05], [0.1, 0.05], [0.2, 0.16]]) tone(c, o, t + d, { type: 'sine', freq: 1000, dur: 0.01, hold: len, gain: 0.07 }); },
    modern: (c, o, t) => { synth(c, o, t, 1046.5, 0.18, 0.09); synth(c, o, t + 0.16, 1318.5, 0.3, 0.09); },
  },
};

// --- Music --------------------------------------------------------------------------------------

/** Each era's loop: a key, a chord progression (semitones from the key), timbre and accents. */
const MUSIC = {
  rome: { key: 146.83, chords: [[0, 7, 12], [-2, 5, 10], [-4, 3, 8], [-2, 5, 10]], pad: 'triangle', cutoff: 900, drone: true, melody: [0, 2, 3, 5, 7, 8, 10], lead: 'flute', drum: 2 },
  alexander: { key: 164.81, chords: [[0, 7, 12], [1, 8, 13], [-2, 5, 10], [0, 7, 12]], pad: 'triangle', cutoff: 850, drone: true, melody: [0, 1, 4, 5, 7, 8, 10], lead: 'flute', drum: 2 },
  viking: { key: 110, chords: [[0, 7, 12], [-2, 5, 10], [-5, 2, 7], [0, 7, 12]], pad: 'sawtooth', cutoff: 650, drone: true, melody: [0, 3, 5, 7, 10], lead: 'flute', drum: 1 },
  mongol: { key: 130.81, chords: [[0, 7, 12], [0, 5, 12], [-3, 4, 9], [0, 7, 12]], pad: 'triangle', cutoff: 950, drone: true, melody: [0, 2, 4, 7, 9], lead: 'flute', drum: 3 },
  discovery: { key: 146.83, chords: [[0, 4, 7], [5, 9, 12], [-5, -1, 2], [0, 4, 7]], pad: 'triangle', cutoff: 1100, melody: [0, 2, 4, 5, 7, 9, 11], lead: 'flute', bells: true },
  napoleon: { key: 116.54, chords: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]], pad: 'sawtooth', cutoff: 900, timpani: true, snare: true },
  empires: { key: 98, chords: [[0, 4, 7], [-3, 0, 4], [5, 9, 12], [7, 11, 14]], pad: 'sawtooth', cutoff: 850, timpani: true },
  medieval: { key: 146.83, chords: [[0, 7, 12], [3, 10, 15], [-2, 5, 10], [0, 7, 12]], pad: 'triangle', cutoff: 1000, drone: true, melody: [0, 2, 3, 5, 7, 9, 10], lead: 'flute', bells: true },
  ww1: { key: 110, chords: [[0, 3, 7], [-4, 0, 3], [-7, -3, 0], [-5, -1, 2]], pad: 'sawtooth', cutoff: 700, timpani: true },
  ww2: { key: 110, chords: [[0, 3, 7], [5, 8, 12], [-4, 0, 3], [-5, -1, 2]], pad: 'sawtooth', cutoff: 800, timpani: true, snare: true },
  coldwar: { key: 98, chords: [[0, 3, 7, 10], [-4, 0, 3, 7], [-2, 2, 5, 9], [-5, -1, 2, 5]], pad: 'sawtooth', cutoff: 600, pulse: true },
  modern: { key: 130.81, chords: [[0, 4, 7, 11], [-3, 0, 4, 7], [-7, -3, 0, 4], [-5, -1, 2, 5]], pad: 'triangle', cutoff: 1400, arp: true },
  fictional: { key: 123.47, chords: [[0, 4, 7, 11], [2, 6, 9, 14], [-1, 2, 6, 9], [0, 4, 7, 11]], pad: 'triangle', cutoff: 1200, arp: true },
};

/** Render one era's loop (mono, MUSIC_RATE Hz) → AudioBuffer of MUSIC_SECONDS. Deterministic per era. */
export async function renderMusic(era, AudioCtx = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext) {
  const m = MUSIC[era] ?? MUSIC.modern;
  const L = MUSIC_SECONDS, total = L + MUSIC_TAIL;
  const c = new AudioCtx(1, Math.ceil(total * MUSIC_RATE), MUSIC_RATE);
  let seed = [...era].reduce((s, ch) => s * 31 + ch.charCodeAt(0), 7) >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const out = c.createGain();
  out.gain.value = 0.9;
  // A cheap room: two feedback delays.
  const wet = c.createGain(); wet.gain.value = 0.35;
  for (const [time, fb] of [[0.37, 0.42], [0.53, 0.35]]) {
    const d = c.createDelay(1); d.delayTime.value = time;
    const g = c.createGain(); g.gain.value = fb;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2200;
    out.connect(d); d.connect(f).connect(g).connect(d); f.connect(wet);
  }
  out.connect(c.destination); wet.connect(c.destination);
  const bar = L / m.chords.length; // one chord per bar
  // Pads: each chord swells in over 3 s and lasts into the next one; the last one carries past L (folded later).
  m.chords.forEach((ch, i) => {
    const t = i * bar;
    for (const s of ch) {
      for (const det of [-7, 6]) {
        const o = c.createOscillator();
        o.type = m.pad; o.frequency.value = note(s, m.key); o.detune.value = det;
        const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = m.cutoff;
        const g = c.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.045 / ch.length * 3, t + 3);
        g.gain.setValueAtTime(0.045 / ch.length * 3, t + bar);
        g.gain.linearRampToValueAtTime(0, t + bar + 4);
        o.connect(f).connect(g).connect(out);
        o.start(t); o.stop(t + bar + 4.1);
      }
    }
  });
  // A drone (ancient eras) over exactly one loop, its frequency fitted to whole cycles: no seam.
  if (m.drone) {
    for (const [mult, gain] of [[0.5, 0.05], [0.75, 0.025]]) {
      const o = c.createOscillator();
      o.type = 'sine'; o.frequency.value = Math.round(m.key * mult * L) / L;
      const g = c.createGain(); g.gain.value = gain;
      o.connect(g).connect(out); o.start(0); o.stop(L);
    }
  }
  // A slow melody (flute-like) from the era's mode.
  if (m.melody) {
    let t = 2 + rnd() * 2;
    while (t < L - 1) {
      const deg = m.melody[Math.floor(rnd() * m.melody.length)];
      const len = 0.8 + rnd() * 1.6;
      tone(c, out, t, { type: 'sine', freq: note(deg + 12, m.key), dur: len, gain: 0.035, attack: 0.15, hold: len * 0.4, vibrato: 3 });
      t += len + 0.4 + rnd() * 2.5;
    }
  }
  if (m.bells) for (let t = 6; t < L; t += 12) bell(c, out, t, note(m.chords[Math.floor(t / bar)][1] + 24, m.key), 0.018, 3);
  if (m.drum) for (let t = 0; t < L; t += m.drum) drum(c, out, t, t % (m.drum * 4) === 0 ? 0.09 : 0.05, 70);
  if (m.timpani) for (let t = bar - 2; t < L; t += bar) { for (let k = 0; k < 6; k++) tone(c, out, t + k * 0.09, { freq: 55, to: 50, dur: 0.5, gain: 0.025 + k * 0.006 }); }
  if (m.snare) for (let t = bar / 2; t < L; t += bar) for (let k = 0; k < 3; k++) noise(c, out, t + k * 0.12, { dur: 0.08, gain: 0.02, type: 'bandpass', freq: 1800, q: 1 });
  if (m.pulse) for (let t = 0; t < L; t += 0.5) tone(c, out, t, { freq: note(m.chords[Math.floor(t / bar)][0] - 12, m.key), dur: 0.35, gain: 0.03 });
  if (m.arp) for (let t = 0, i = 0; t < L; t += 0.375, i++) {
    const ch = m.chords[Math.floor(t / bar)];
    tone(c, out, t, { type: 'sine', freq: note(ch[i % ch.length] + 12, m.key), dur: 0.3, gain: 0.018 });
  }
  const rendered = await c.startRendering();
  // Fold the tail onto the start: whatever rings past the loop's end plays over its beginning.
  const data = rendered.getChannelData(0);
  const n = Math.round(L * MUSIC_RATE), tail = data.length - n;
  for (let i = 0; i < tail; i++) data[i] += data[n + i];
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(data[i]));
  const scale = peak > 0 ? 0.7 / peak : 1;
  const loop = c.createBuffer(1, n, MUSIC_RATE);
  const ld = loop.getChannelData(0);
  for (let i = 0; i < n; i++) ld[i] = data[i] * scale;
  return loop;
}

// --- The player ------------------------------------------------------------------------------------

export class GameAudio {
  /** @param {import('./settings.js').Settings} settings */
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.era = 'ww2';
    this.last = new Map();
    this.counts = {};
    this.wantMusic = false;
    this.musicCache = new Map(); // era → Promise<AudioBuffer> (the current and the last era only)
    this.musicSource = null;
    this.musicEra = null;
    this.renderMs = {};
    const unlock = () => this.unlock();
    for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, unlock, { capture: true, passive: true });
    this.removeUnlock = () => { for (const ev of ['pointerdown', 'keydown', 'touchend']) window.removeEventListener(ev, unlock, { capture: true }); };
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) this.ctx.suspend().catch(() => {}); else this.ctx.resume().catch(() => {});
    });
    settings.onChange((k) => { if (['volume', 'musicVolume', 'sfxVolume', 'muted'].includes(k)) { this.applyVolumes(); this.updateMusic(); } });
  }

  /** The first tap or key press: create and start the AudioContext (it may only start in a gesture). */
  unlock() {
    const AC = window.AudioContext ?? window.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) {
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.sfx = this.ctx.createGain();
      this.music = this.ctx.createGain();
      // A gentle limiter so many effects at once don't clip.
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -12; comp.ratio.value = 6;
      this.sfx.connect(this.master); this.music.connect(this.master);
      this.master.connect(comp).connect(this.ctx.destination);
      this.applyVolumes(true);
      // iOS: play a silent sample inside the gesture to wake the output.
      const b = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.ctx.destination); s.start(0);
    }
    if (this.ctx.state !== 'running') this.ctx.resume().then(() => this.updateMusic()).catch(() => {});
    else { this.removeUnlock(); this.updateMusic(); }
  }

  get unlocked() { return this.ctx?.state === 'running'; }
  levels() {
    const v = this.settings.values;
    const master = v.muted ? 0 : (v.volume ?? 70) / 100;
    return { master, music: (v.musicVolume ?? 40) / 100, sfx: (v.sfxVolume ?? 80) / 100 };
  }

  applyVolumes(now = false) {
    if (!this.ctx) return;
    const l = this.levels(), t = this.ctx.currentTime;
    // Perceived loudness: square the slider.
    for (const [node, val] of [[this.master, l.master], [this.music, l.music * 0.6], [this.sfx, l.sfx]]) {
      if (now) node.gain.value = val * val; else node.gain.setTargetAtTime(val * val, t, 0.05);
    }
  }

  setEra(era) {
    if (era === this.era) return;
    this.era = era;
    for (const k of this.musicCache.keys()) if (k !== era && k !== this.musicEra) this.musicCache.delete(k);
    this.updateMusic();
  }

  /** Play a sound effect now. → true if it played. */
  play(name) {
    const fn = SFX[name]?.[familyOf(this.era)];
    if (!fn || !this.unlocked) return false;
    const l = this.levels();
    if (!l.master || !l.sfx) return false;
    const t = this.ctx.currentTime, gap = GAP[name] ?? 0.1;
    if (t - (this.last.get(name) ?? -9) < gap) return false;
    this.last.set(name, t);
    fn(this.ctx, this.sfx, t + 0.01);
    this.counts[name] = (this.counts[name] ?? 0) + 1;
    return true;
  }

  /** Music on (in a game) or off (menus). */
  setMusic(on) { this.wantMusic = on; this.updateMusic(); }

  musicFor(era) {
    if (!this.musicCache.has(era)) {
      const t0 = performance.now();
      this.musicCache.set(era, renderMusic(era).then((b) => { this.renderMs[era] = Math.round(performance.now() - t0); return b; }));
    }
    return this.musicCache.get(era);
  }

  async updateMusic() {
    const l = this.levels();
    const want = this.wantMusic && this.unlocked && l.master > 0 && l.music > 0;
    if (!want || this.musicEra !== this.era) this.stopMusic();
    if (!want || this.musicSource) return;
    const era = this.era;
    this.musicEra = era;
    const buf = await this.musicFor(era).catch(() => null);
    if (!buf || this.musicEra !== era || this.musicSource || !this.wantMusic) return;
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.loop = true;
    const g = this.ctx.createGain();
    const t = this.ctx.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 4);
    s.connect(g).connect(this.music);
    s.start(t);
    this.musicSource = { s, g };
  }

  stopMusic() {
    if (!this.musicSource) { this.musicEra = null; return; }
    const { s, g } = this.musicSource, t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + 1.2);
    s.stop(t + 1.3);
    this.musicSource = null;
    this.musicEra = null;
  }

  get musicPlaying() { return !!this.musicSource; }
}

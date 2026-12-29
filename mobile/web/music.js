// The music under the voice, and the hook's sound. The voice is never changed: the music is set a fixed distance under
// its measured loudness, is lowered just before someone speaks, and comes up a little in pauses and on the outro.
// Same rules as the desktop app's Add audio page.
import { FRAME, RATE, biquad, levels, loudness } from './dsp.js';

export const LEVELS = { soft: 24, balanced: 20, louder: 16 };              // dB under the voice while someone speaks
export const SHAPE = 50;                                                    // values per second of a song's drawing
const LIFT = 7, ALONE = -16;                                               // dB more when nobody speaks; loudness without any voice
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Evens out loud and soft parts, and turns down the range where speech is understood. Changes the sound it is given. */
export function evenOut(sides) {
  const w = 2 * Math.PI * 2200 / RATE, al = Math.sin(w) * Math.sinh(Math.log(2) / 2 * 2 * w / Math.sin(w)), A = 10 ** (-5 / 40), a0 = 1 + al / A;
  for (const x of sides) biquad(x, (1 + al * A) / a0, -2 * Math.cos(w) / a0, (1 - al * A) / a0, -2 * Math.cos(w) / a0, (1 - al / A) / a0);
  const hop = Math.round(RATE * 0.4), n = Math.ceil(sides[0].length / hop), want = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0, top = 1e-6, count = 0;
    for (const x of sides) for (let j = i * hop, e = Math.min(x.length, j + hop); j < e; j++) { sum += x[j] * x[j]; top = Math.max(top, Math.abs(x[j])); count++; }
    want[i] = Math.min(4, 0.12 / Math.sqrt(sum / count + 1e-9), 0.95 / top);
  }
  const around = (list, i, fn) => { const out = []; for (let k = -10; k <= 10; k++) out.push(fn(list[clamp(i + k, 0, n - 1)], k)); return out; };
  const low = want.map((_, i) => Math.min(...around(want, i, (v) => v)));
  const gain = low.map((_, i) => { let s = 0, all = 0; around(low, i, (v, k) => { const g = Math.exp(-(k * k) / 24.5); s += v * g; all += g; }); return s / all; });
  for (const x of sides) for (let j = 0; j < x.length; j++) {
    const p = clamp(j / hop - 0.5, 0, n - 1), i = Math.floor(p);
    x[j] *= gain[i] + (gain[Math.min(n - 1, i + 1)] - gain[i]) * (p - i);
  }
  return sides;
}

/** Is there speech, for every 20 ms: from 0.25 s before it to 0.5 s after, so short gaps count as speech. */
export function speaking(voice) {
  const db = levels(voice), out = new Uint8Array(db.length);
  if (!db.length) return out;
  const limit = Math.max(Float32Array.from(db).sort()[Math.floor(0.9 * (db.length - 1))] - 22, -50);
  for (let i = 0; i < db.length; i++) if (db[i] > limit) out.fill(1, Math.max(0, i - 12), i + 26);
  return out;
}

/** The music in a sound of `all` samples, from sample `first` on and n long: repeated or silent after its end, with a soft start and end. */
function bed(sides, all, first, n, repeat) {
  const length = sides[0].length, tail = Math.min(length, RATE / 2), up = Math.min(n, RATE * 0.3), down = Math.min(n, RATE * 0.7);
  return sides.map((x) => {
    const whole = new Float32Array(all), out = whole.subarray(first, first + n);
    for (let at = 0; at < n; at += length) {
      const part = x.subarray(0, n - at);
      out.set(part, at);
      if (length < n) for (let j = Math.max(0, length - tail); j < part.length; j++) out[at + j] *= (length - j) / tail;   // no click where it stops or starts again
      if (!repeat) break;
    }
    for (let j = 0; j < up; j++) out[j] *= j / up;
    for (let j = 0; j < down; j++) out[n - 1 - j] *= j / down;
    return whole;
  });
}

/**
 * Voice, music and hook sound together. seconds: how long the whole video is, with the outro. music: {sides, level, repeat,
 * from, to} or null, where from and to are seconds of the video (all of it when left out); hook: {sides, at, volume} or null. Returns the left and right side; one and the same when there is neither.
 */
export function mix(voice, seconds, music, hook) {
  const n = Math.max(1, voice.length, Math.round(seconds * RATE)), full = new Float32Array(n);
  full.set(voice);
  let out = [full];
  if (music?.sides[0].length) {
    const first = clamp(Math.round((music.from || 0) * RATE), 0, n - 1), last = clamp(Math.round((music.to ?? n / RATE) * RATE), first + 1, n);
    const sides = bed(music.sides.length > 1 ? music.sides : [music.sides[0], music.sides[0]], n, first, last - first, music.repeat);
    const middle = new Float32Array(n);
    for (let j = 0; j < n; j++) middle[j] = (sides[0][j] + sides[1][j]) / 2;
    const mine = loudness(middle), said = loudness(voice);
    if (Number.isFinite(mine)) {
      const silent = !Number.isFinite(said) || said < -60, talk = speaking(full), gain = new Float32Array(talk.length + 1);
      for (let i = 0; i <= talk.length; i++) {                             // glides over 0.4 s
        let lift = 0;
        for (let k = -10; k <= 10; k++) lift += talk[clamp(i + k, 0, talk.length - 1)] ? 0 : LIFT;
        gain[i] = 10 ** ((silent ? ALONE - mine : said - LEVELS[music.level] - mine + lift / 21) / 20);
      }
      const hop = RATE * FRAME;
      out = sides.map((x) => {
        for (let j = 0; j < n; j++) {
          const p = clamp(j / hop - 0.5, 0, talk.length - 1), i = Math.floor(p);
          x[j] = full[j] + x[j] * (gain[i] + (gain[i + 1] - gain[i]) * (p - i));
        }
        return x;
      });
    }
  }
  if (hook) {
    if (out.length < 2) out = [out[0], out[0].slice()];
    const at = Math.round(hook.at * RATE);
    out.forEach((x, c) => { const pcm = hook.sides[c]; for (let j = 0; j < pcm.length && at + j < n; j++) x[at + j] += pcm[j] * hook.volume; });
  }
  let top = 0;
  if (music || hook) for (const x of out) for (let j = 0; j < n; j++) { const v = Math.abs(x[j]); if (v > top) top = v; }
  if (top > 0.98) for (const x of out) for (let j = 0; j < n; j++) x[j] *= 0.98 / top;   // never distort: all of it a touch softer
  return out.length > 1 ? out : [out[0], out[0]];
}

// ---------------------------------------------------------------- the hook's sound
const noise = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 31 - 1; };
/** A camera shutter: two short clicks, the second a little lower. Used until the person loads the desktop app's own one. */
function shutter() {
  const x = new Float32Array(RATE * 0.26), r = noise(7);
  // [when, how loud, tone, how fast it dies away]: the mirror going up with its low knock, the shutter, the mirror coming down
  for (const [at, loud, tone, fall] of [[0, 0.8, 2900, 0.005], [0.002, 0.5, 210, 0.018], [0.012, 0.35, 1500, 0.01], [0.095, 1, 2400, 0.007], [0.099, 0.55, 170, 0.022], [0.112, 0.4, 1100, 0.018]]) {
    for (let j = 0, from = Math.round(at * RATE); from + j < x.length; j++) { const t = j / RATE; x[from + j] += loud * Math.exp(-t / fall) * (0.65 * r() + 0.35 * Math.sin(2 * Math.PI * tone * t)); }
  }
  return x;
}
/** Takes the desktop app's own shutter: 48 kHz, 16 bit, left and right in turn, as base64. It is not part of this app. */
export function useShutter(base64) {
  const bytes = atob(base64), n = Math.floor(bytes.length / 4), at = (i) => ((bytes.charCodeAt(i) | bytes.charCodeAt(i + 1) << 8) << 16 >> 16) / 32768;
  if (!n) throw new Error('the camera shutter in this file is empty');
  made.shutter = [0, 2].map((side) => Float32Array.from({ length: n }, (_, j) => at(4 * j + side)));
}
/** Air rushing past: noise through a filter that opens and closes. */
function whoosh() {
  const x = new Float32Array(RATE * 0.55), r = noise(11);
  let low = 0, band = 0;
  for (let j = 0; j < x.length; j++) {
    const p = j / x.length, f = 2 * Math.sin(Math.PI * (300 + 3800 * Math.sin(Math.PI * p ** 0.7) ** 2) / RATE);
    low += f * band; band += f * (r() - low - 0.7 * band);
    x[j] = band * Math.sin(Math.PI * p ** 0.6) ** 2;
  }
  return x;
}
const made = {};
/** A sound for the hook, left and right. */
export function hookSound(name) {
  if (made[name]) return made[name];
  const x = name === 'shutter' ? shutter() : whoosh();
  let top = 0;
  for (const v of x) top = Math.max(top, Math.abs(v));
  const even = x.map((v) => v / top * 0.9);
  return (made[name] = [even, even]);
}

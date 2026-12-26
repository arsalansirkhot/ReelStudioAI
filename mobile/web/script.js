// Finds each sentence of a written script in the recording, without the internet and without speech-to-text:
// a small built-in voice reads the script, and that reading is lined up with the real voice by sound.
import { FRAME, NC, RATE, features, levels, speechThreshold } from './dsp.js';

/** Sentences of the script: split at . ? ! । and at line ends. Very short pieces join the one before. */
export function sentences(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    let first = true;
    for (const part of line.split(/(?<=[.?!।॥]["'”’)]*)\s+/)) {
      const s = part.trim();
      if (!/[\p{L}\p{N}]/u.test(s)) continue;
      if (!first && s.split(/\s+/).length < 2) out[out.length - 1] += ` ${s}`; else out.push(s);
      first = false;
    }
  }
  return out;
}

const VOWELS = { aa: 'ा', ee: 'ी', ii: 'ी', oo: 'ू', uu: 'ू', ai: 'ै', au: 'ौ', ou: 'ौ', a: '', i: 'ि', u: 'ु', e: 'े', o: 'ो' };
const ALONE = { aa: 'आ', ee: 'ई', ii: 'ई', oo: 'ऊ', uu: 'ऊ', ai: 'ऐ', au: 'औ', ou: 'औ', a: 'अ', i: 'इ', u: 'उ', e: 'ए', o: 'ओ' };
const CONS = {
  cch: 'च्छ', chh: 'छ', ksh: 'क्ष', kh: 'ख', gh: 'घ', ch: 'च', jh: 'झ', th: 'थ', dh: 'ध', ph: 'फ', bh: 'भ', sh: 'श', gn: 'ज्ञ', ck: 'क',
  k: 'क', g: 'ग', c: 'क', j: 'ज', t: 'त', d: 'द', n: 'न', p: 'प', f: 'फ', b: 'ब', m: 'म', y: 'य', r: 'र', l: 'ल', v: 'व', w: 'व', s: 'स', h: 'ह', z: 'ज़', q: 'क', x: 'क्स',
};
/** Kokni or Hindi typed in English letters, written as it sounds so the voice can read it. */
export function toDevanagari(text) {
  return text.replace(/[a-z]+/gi, (word) => {
    const w = word.toLowerCase();
    let out = '', open = false;                                            // open: the last consonant still needs its vowel
    for (let i = 0; i < w.length;) {
      const v = [w.slice(i, i + 2), w[i]].find((k) => k in VOWELS);
      if (v) {
        const long = v === 'a' && i + 1 === w.length && w.length > 1;        // a final "a" is said long: mera, khana
        out += open ? (long ? 'ा' : VOWELS[v]) : ALONE[long ? 'aa' : v];
        open = false; i += v.length; continue;
      }
      const c = [w.slice(i, i + 3), w.slice(i, i + 2), w[i]].find((k) => k in CONS);
      if (open) out += '्';
      out += CONS[c]; open = true; i += c.length;
    }
    return out;
  });
}

export async function createVoice(load) {
  const engine = await load(), voice = await new engine.eSpeakNGWorker();
  return (text, lang) => {
    voice.set_voice(lang); voice.set_rate(150);
    const parts = [], words = [], ends = [];                               // words: when each script word starts, in seconds
    text.replace(/\S+/g, (w, at) => { ends.push(at + w.length); return w; });
    voice.synthesize(text, (audio, events) => {
      for (const e of events || []) {
        const k = e.type === 'word' ? ends.findIndex((end) => e.text_position - 1 < end) : -1;
        if (k >= 0) words[k] ??= e.audio_position / 1000;
      }
      if (audio) parts.push(audio instanceof ArrayBuffer ? new Int16Array(audio) : Int16Array.from(audio));
    });
    const n = parts.reduce((s, p) => s + p.length, 0), pcm = new Float32Array(Math.ceil(n * RATE / 22050));
    const all = new Int16Array(n);
    let o = 0;
    for (const p of parts) { all.set(p, o); o += p.length; }
    for (let i = 0; i < pcm.length; i++) {
      const x = i * 22050 / RATE, k = Math.floor(x), f = x - k;
      pcm[i] = ((all[k] || 0) * (1 - f) + (all[k + 1] || 0) * f) / 32768;
    }
    for (let k = 0; k < ends.length; k++) words[k] ??= k ? words[k - 1] : 0;
    return { pcm, words };
  };
}

const speechFrames = (db) => { const t = speechThreshold(db), f = []; for (let i = 0; i < db.length; i++) if (db[i] >= t) f.push(i); return f; };

/** Reads every sentence with the built-in voice. Kokni and Hindi typed in English letters are respelled first. */
export function readAloud(lines, language, say) {
  // The Konkani voice reads at half speed, so Kokni uses the Marathi one, as the desktop app does.
  const lang = { kokni: 'mr', hindi: 'hi', english: 'en' }[language];
  return lines.map((l) => say(language === 'english' ? l : toDevanagari(l), lang));
}

/** Two 20 ms frames become one 40 ms step. */
function halve(F, n) {
  const m = n >> 1, out = new Float32Array(m * NC);
  for (let i = 0; i < m; i++) for (let q = 0; q < NC; q++) out[i * NC + q] = (F[2 * i * NC + q] + F[(2 * i + 1) * NC + q]) / 2;
  return out;
}

export const COST = { other: 1.02, jump: 3, midJump: 4, noPause: 5, stay: 0.08, skip: 0.08, inside: 5 };

/**
 * readings: the built-in voice's sound for each sentence. The search may go back to the start of any sentence (a
 * retake), leave sentences out, and pass over speech that is not in the script.
 * Returns every take found: [{line, from, to, part, score, words}], part = how much of the sentence it covers (0 to 1),
 * words = [word number, from, to] for each word that was said.
 */
export function matchScript(pcm, db, readings, onProgress) {
  const frames = speechFrames(db), n = frames.length >> 1;
  const A = halve(features(pcm, frames), frames.length);
  let total = 0;
  for (const r of readings) total += r.pcm.length;
  const all = new Float32Array(total);
  let o = 0;
  const bounds = readings.map((r) => { all.set(r.pcm, o); o += r.pcm.length; return o; });
  const vdb = levels(all), vf = speechFrames(vdb), B = halve(features(all, vf), vf.length), m = vf.length >> 1;
  const start = new Uint8Array(m + 1), line = new Int32Array(m);
  for (let t = 0, k = 0; t < m; t++) {
    const at = vf[2 * t] * FRAME * RATE;
    while (k < bounds.length - 1 && at >= bounds[k]) k++;
    line[t] = k;
    if (!t || line[t - 1] !== k) start[t] = 1;
  }
  start[m] = 1;
  if (!n || !m) return [];
  const dist = (i, t) => {
    let s = 0;
    for (let q = 0, a = i * NC, b = t * NC; q < NC; q++) { const d = A[a + q] - B[b + q]; s += d * d; }
    return Math.sqrt(s);
  };
  const sample = Array.from({ length: 4000 }, (_, k) => dist((k * 7919) % n, (k * 104729 + 31) % m)).sort((a, b) => a - b);
  const usual = sample[2000];
  const pause = (i) => i > 0 && frames[2 * i] - frames[2 * i - 2] > 7;      // a gap in the speech just before step i
  // Per audio step: one byte per script position (0 stay, 1 next, 2 skip one, 3 jumped in), plus where a jump came from.
  const step = new Uint8Array(n * m), hubFrom = new Int32Array(n), otherEnter = new Uint8Array(n);
  let P = new Float64Array(m).fill(1e9), C = new Float64Array(m), hub = 0, other = 1e9;
  for (let i = 0; i < n; i++) {
    if (onProgress && i % 100 === 0) onProgress(i / n);
    const into = hub + (i ? COST.jump + (pause(i) ? 0 : COST.noPause) : 0), row = i * m;
    const enter = hub + (i && !pause(i) ? COST.noPause : 0) + COST.jump * 0.5;
    if (enter < other) { other = enter; otherEnter[i] = 1; }
    other += COST.other;
    const gap = i ? Math.min(1, Math.max(0, (frames[2 * i] - frames[2 * i - 2] - 2) * FRAME - 0.15)) : 0;
    const inside = COST.inside * gap;                                     // a long pause belongs between sentences
    let best = other, from = -1;
    for (let t = 0; t < m; t++) {
      let v = P[t] + COST.stay + inside, s = 0;
      const on = start[t] ? 0 : inside;
      if (t && P[t - 1] + on < v) { v = P[t - 1] + on; s = 1; }
      if (t > 1 && P[t - 2] + COST.skip + on < v) { v = P[t - 2] + COST.skip + on; s = 2; }
      if (start[t] && into < v) { v = into; s = 3; }
      v += dist(i, t) / usual;
      C[t] = v; step[row + t] = s;
      const leave = v + (start[t + 1] || start[Math.min(m, t + 2)] ? 0 : COST.midJump);
      if (leave < best) { best = leave; from = t; }
    }
    hub = best; hubFrom[i] = from;
    [P, C] = [C, P];
  }
  const runs = [];
  let t = hubFrom[n - 1], cur = null;
  for (let i = n - 1; i >= 0; i--) {
    if (t < 0) { cur = null; if (otherEnter[i] && i) t = hubFrom[i - 1]; continue; }
    if (!cur || cur.line !== line[t]) { cur = { line: line[t], i1: i, t1: t, sum: 0, path: [] }; runs.push(cur); }
    cur.i0 = i; cur.t0 = t; cur.path.push(i, t); cur.sum += dist(i, t) / usual;
    const s = step[i * m + t];
    if (s === 3) { cur = null; if (i) t = hubFrom[i - 1]; } else t -= s;
  }
  const size = readings.map(() => 0);
  for (let k = 0; k < m; k++) size[line[k]]++;
  return runs.reverse().map((r) => {
    const from = frames[2 * r.i0] * FRAME, to = (frames[2 * r.i1 + 1] + 1) * FRAME;
    const offset = (r.line ? bounds[r.line - 1] : 0) / RATE, words = [];
    let p = r.path.length - 2;                                             // the path runs backwards in time
    readings[r.line].words.forEach((s, k) => {
      while (p >= 0 && (vf[2 * r.path[p + 1]] + 2) * FRAME <= offset + s) p -= 2;
      if (p >= 0 && (k === 0 || vf[2 * r.t0] * FRAME <= offset + s + 0.12)) words.push([k, frames[2 * r.path[p]] * FRAME]);
    });
    words.forEach((w, n) => { w[2] = Math.max(w[1] + 0.04, words[n + 1]?.[1] ?? to); });
    return { line: r.line, from, to, words, part: (r.t1 - r.t0 + 1) / size[r.line], score: r.sum / (r.i1 - r.i0 + 1) };
  });
}

export const PAUSE = { stay: 1.5, between: 6, inWord: 20 };
/**
 * Lines known words up with the recording in which they were heard, from its start to its end.
 * reading: the built-in voice saying the words. pauses: seconds where a long pause was cut out of the sound. Returns [from, to] in seconds for every word.
 */
export function timeWords(pcm, db, reading, pauses = []) {
  const vdb = levels(reading.pcm), vf = speechFrames(vdb), af = speechFrames(db), n = af.length >> 1, m = vf.length >> 1;
  if (!n || !m) return reading.words.map(() => null);
  const A = halve(features(pcm, af), af.length), B = halve(features(reading.pcm, vf), vf.length);
  // A pause in the recording belongs between two words, best of all where the built-in voice pauses too.
  const edge = new Float64Array(m).fill(PAUSE.inWord);
  for (let t = 1, k = 0; t < m; t++) {
    while (k < reading.words.length && reading.words[k] < vf[2 * t] * FRAME - 0.03) k++;
    if (reading.words[k] < (vf[2 * t] + 2) * FRAME + 0.03) edge[t] = PAUSE.between;
    if (vf[2 * t] - vf[2 * t - 2] > 6) edge[t] = 0;
  }
  const cost = new Float64Array(n * m).fill(1e9), step = new Uint8Array(n * m);
  for (let i = 0; i < n; i++) {
    const cutOut = i && pauses.some((p) => p / FRAME > af[2 * i - 2] && p / FRAME <= af[2 * i]);
    const gap = cutOut ? 1 : i ? Math.min(1, Math.max(0, (af[2 * i] - af[2 * i - 2] - 7) / 12)) : 0;
    for (let t = Math.max(0, m - 1 - 3 * (n - 1 - i)); t < m; t++) {
      let d = 0;
      for (let q = 0, a = i * NC, b = t * NC; q < NC; q++) { const x = A[a + q] - B[b + q]; d += x * x; }
      let v = i ? 1e9 : t * 1.5, s = 0;
      if (i) for (let k = 0; k <= Math.min(3, t); k++) { const c = cost[(i - 1) * m + t - k] + [PAUSE.stay, 0, PAUSE.stay, PAUSE.stay * 3][k] + (k ? edge[t] : PAUSE.inWord) * gap; if (c < v) { v = c; s = k; } }
      cost[i * m + t] = v + Math.sqrt(d); step[i * m + t] = s;
    }
  }
  const when = new Float64Array(m).fill(-1);
  for (let i = n - 1, t = m - 1; i >= 0; t -= step[i * m + t], i--) when[t] = af[2 * i] * FRAME;
  for (let t = m - 1, next = when[m - 1]; t >= 0; t--) if (when[t] < 0) when[t] = next; else next = when[t];
  const starts = reading.words.map((s) => { let t = 0; while (t < m - 1 && (vf[2 * t] + 2) * FRAME <= s) t++; return when[t]; });
  const end = (af[af.length - 1] + 1) * FRAME, loud = new Set(af);
  return starts.map((from, k) => {
    let to = Math.max(from + 0.04, starts[k + 1] ?? end);
    for (let f = Math.ceil(from / FRAME) + 2; f * FRAME < to; f++) {        // a word ends where a real pause begins
      let quiet = 0;
      while (quiet < 10 && !loud.has(f + quiet)) quiet++;
      if (quiet === 10) { to = f * FRAME; break; }
    }
    return [from, to];
  });
}

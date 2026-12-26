// Sound analysis and clean-up for MobileReelStudio. Pure functions, no browser APIs, so tests run in Node.
// Pause detection and zoom sentences follow the desktop app (compute_keep, snap_keep, sentence_spans in app.py).

export const RATE = 48000;
export const FRAME = 0.02;
export const CUT_PRESETS = {
  Tight: { minSilence: 0.30, pad: 0.08 },
  Normal: { minSilence: 0.45, pad: 0.12 },
  Gentle: { minSilence: 0.80, pad: 0.18 },
  Aggressive: { minSilence: 0.18, pad: 0.05 },
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

// ---------------------------------------------------------------- pauses
export function levels(pcm) {
  const frame = Math.round(RATE * FRAME), n = Math.floor(pcm.length / frame), db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * frame, e = j + frame; j < e; j++) s += pcm[j] * pcm[j];
    db[i] = 20 * Math.log10(Math.sqrt(s / frame) + 1e-9);
  }
  return db;
}

export function speechThreshold(db, offsetDb = -22) {
  const sorted = Float32Array.from(db).sort();
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return clamp(at(0.95) + offsetDb, -60, -25);
}

/** Parts where the person is talking, in the original video's seconds. */
export function computeKeep(db, duration, { minSilence, pad, offsetDb = -22, minSpeech = 0.10 }) {
  if (!db.length) return [];
  const thr = speechThreshold(db, offsetDb), merged = [];
  for (let i = 0; i < db.length;) {
    if (db[i] < thr) { i++; continue; }
    let j = i;
    while (j < db.length && db[j] >= thr) j++;
    const a = i * FRAME, b = j * FRAME;
    i = j;
    if (b - a < minSpeech - 1e-6) continue;
    const last = merged[merged.length - 1];
    if (last && a - last[1] < minSilence) last[1] = b; else merged.push([a, b]);
  }
  return joinRanges(merged.map(([a, b]) => [Math.max(0, a - pad), Math.min(duration, b + pad)]));
}

/**
 * The talking part at a moment, from one short pause to the next, or null where nobody talks. In a long part without a
 * pause, quieter and quieter moments count as one, until it is short enough to be a sentence.
 */
export function talkAt(db, duration, t, offsetDb = -22, longest = 8) {
  let found = null;
  for (let more = 0; more <= 14; more += 2) {
    const parts = computeKeep(db, duration, { minSilence: more ? 0.12 : 0.3, pad: 0.05, offsetDb: offsetDb + more });
    const part = parts.find(([a, b]) => t >= a - 0.12 && t <= b + 0.12);
    if (!part) break;
    found = part;
    if (part[1] - part[0] <= longest) break;
  }
  return found;
}

export function joinRanges(ranges) {
  const out = [];
  for (const [a, b] of ranges.filter((r) => r[1] > r[0]).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

export function subtract(keep, cuts) {
  let out = keep.map((r) => [...r]);
  for (const [c, d] of cuts) {
    out = out.flatMap(([a, b]) => (d <= a || c >= b ? [[a, b]] : [[a, c], [d, b]].filter((r) => r[1] - r[0] > 0.02)));
  }
  return out;
}

/** Every cut lands exactly on a frame, so picture and sound cannot drift apart over many cuts. */
export function snapKeep(keep, fps, duration, minLen = 0.1) {
  const out = [], last = Math.floor(duration * fps + 1e-6);
  for (const [a, b] of keep) {
    const x = Math.round(a * fps), y = Math.min(Math.round(b * fps), last), p = out[out.length - 1];
    if ((y - x) / fps < minLen - 1e-9) continue;
    if (p && x <= p[1]) p[1] = Math.max(p[1], y); else out.push([x, y]);
  }
  return out.map(([x, y]) => [x / fps, y / fps]);
}

export const totalOf = (keep) => keep.reduce((s, [a, b]) => s + b - a, 0);

export function outToSrc(t, keep) {
  let o = 0;
  for (const [a, b] of keep) { if (t < o + b - a) return a + Math.max(0, t - o); o += b - a; }
  return keep.length ? keep[keep.length - 1][1] : 0;
}

/** A part that nearly reaches the start or the end of the edited video reaches it. */
export function toEdges([a, b], keep, gap = 0.35) {
  return [srcToOut(a, keep) < gap ? Math.min(a, keep[0][0]) : a, totalOf(keep) - srcToOut(b, keep) < gap ? Math.max(b, keep[keep.length - 1][1]) : b];
}
/** Adds a part to a list of parts [from, to]. Parts that end up less than gap seconds apart in the edited video become one. */
export function addPart(parts, part, keep, gap = 0.35) {
  const out = [];
  part = toEdges(part, keep, gap);
  for (const [a, b] of [...parts, part].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && (a <= last[1] || srcToOut(a, keep) - srcToOut(last[1], keep) < gap)) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

/**
 * Position in the edited video for a moment of the original. A removed moment gives where it was cut: next to the kept
 * part that is nearest in the original. In a vlog the parts need not be in the original's order.
 */
export function srcToOut(t, keep) {
  let o = 0, near = Infinity, at = 0;
  for (const [a, b] of keep) {
    if (t >= a && t < b) return o + t - a;
    if (t < a ? a - t < near : t - b < near) { near = t < a ? a - t : t - b; at = t < a ? o : o + b - a; }
    o += b - a;
  }
  return at;
}

/** The edited sound, with 4 ms fades at each join so cuts do not click. */
export function cutAudio(pcm, keep) {
  const parts = keep.map(([a, b]) => [Math.round(a * RATE), Math.round(b * RATE)]);
  const out = new Float32Array(parts.reduce((s, [a, b]) => s + b - a, 0)), f = Math.round(RATE * 0.004);
  let o = 0;
  for (const [a, b] of parts) {
    out.set(pcm.subarray(Math.min(a, pcm.length), Math.min(b, pcm.length)), o);
    const n = b - a;
    for (let i = 0; i < Math.min(f, n >> 1); i++) { out[o + i] *= i / f; out[o + n - 1 - i] *= i / f; }
    o += n;
  }
  return out;
}

// ---------------------------------------------------------------- zoom
/** Sentences as [from, to] in the edited video, found from the longer pauses of the original. */
export function sentenceSpans(keep, pause = 0.75, maxLen = 9) {
  const clips = [];
  let o = 0;
  keep.forEach(([a, b], i) => { clips.push({ s: o, e: o + b - a, gap: i ? a - keep[i - 1][1] : 0 }); o += b - a; });
  let groups = [];
  for (const c of clips) {
    if (groups.length && c.gap < pause) groups[groups.length - 1].push(c); else groups.push([c]);
  }
  // A very long run without a real pause is split at its longest short pause.
  const split = (g) => {
    if (g.length < 2 || g[g.length - 1].e - g[0].s <= maxLen) return [g];
    let k = -1;
    for (let i = 1; i < g.length; i++) {
      const edge = Math.min(g[i].s - g[0].s, g[g.length - 1].e - g[i].s);
      if (edge >= 1.6 && (k < 0 || g[i].gap > g[k].gap)) k = i;
    }
    return k < 0 ? [g] : [...split(g.slice(0, k)), ...split(g.slice(k))];
  };
  groups = groups.flatMap(split);
  const out = [];
  for (const g of groups) {
    const s = g[0].s, e = g[g.length - 1].e, last = out[out.length - 1];
    if (last && last[1] - last[0] < 1.6) last[1] = e; else out.push([s, e]);
  }
  if (out.length > 1 && out[out.length - 1][1] - out[out.length - 1][0] < 1.6) out[out.length - 2][1] = out.pop()[1];
  return out;
}

/**
 * Zoom factor at time t. plan: [{from, to, amount}]. slow: moves in steadily for the whole sentence;
 * smooth: in at the start and out at the end; instant: already zoomed from the first frame.
 */
export function zoomAt(plan, t, style) {
  for (const z of plan) {
    if (t < z.from || t >= z.to) continue;
    if (style === 'instant') return 1 + z.amount;
    if (style === 'slow') return 1 + z.amount * (t - z.from) / (z.to - z.from);
    const r = Math.min(0.4, (z.to - z.from) / 2);
    return 1 + z.amount * smooth((t - z.from) / r) * (1 - smooth((t - (z.to - r)) / r));
  }
  return 1;
}

// ---------------------------------------------------------------- repeats
const tables = {};
function fft(re, im) {
  const n = re.length;
  const [cos, sin] = tables[n] ??= [Math.cos, Math.sin].map((f) => Float64Array.from({ length: n / 2 }, (_, i) => f(-2 * Math.PI * i / n)));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let v = re[i]; re[i] = re[j]; re[j] = v; v = im[i]; im[i] = im[j]; im[j] = v; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let k = 0; k < half; k++) {
      const wr = cos[k * step], wi = sin[k * step];
      for (let i = k; i < n; i += len) {
        const j = i + half, xr = re[j] * wr - im[j] * wi, xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr; im[j] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  }
}

export const NC = 24;
const NM = 12, HOP = 0.02;

/** Voice-shape features (MFCC 1-12 and how they change) every 20 ms, only for the given speech frames. */
export function features(pcm, frames) {
  const N = 512, step = 3, hop = Math.round(RATE * HOP), win = 400;       // 16 kHz, 25 ms window
  const hann = Float32Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (win - 1)));
  const mel = (f) => 2595 * Math.log10(1 + f / 700), inv = (m) => 700 * (10 ** (m / 2595) - 1);
  const nm = 26, lo = mel(100), hi = mel(7000);
  const edge = Array.from({ length: nm + 2 }, (_, i) => inv(lo + (hi - lo) * i / (nm + 1)) * N / 16000);
  const out = new Float32Array(frames.length * NC), re = new Float64Array(N), im = new Float64Array(N);
  const x = new Float32Array(win + 1), e = new Float64Array(nm);
  frames.forEach((fr, r) => {
    const c = fr * hop + hop / 2 - (win * step) / 2;
    for (let i = 0; i <= win; i++) {
      const p = Math.floor(c + (i - 1) * step);
      x[i] = ((pcm[p - 1] || 0) + (pcm[p] || 0) + (pcm[p + 1] || 0)) / 3;
    }
    re.fill(0); im.fill(0);
    for (let i = 0; i < win; i++) re[i] = (x[i + 1] - 0.97 * x[i]) * hann[i];
    fft(re, im);
    for (let m = 0; m < nm; m++) {
      let s = 0;
      for (let k = Math.ceil(edge[m]); k < edge[m + 2]; k++) {
        const w = k < edge[m + 1] ? (k - edge[m]) / (edge[m + 1] - edge[m]) : (edge[m + 2] - k) / (edge[m + 2] - edge[m + 1]);
        s += w * (re[k] * re[k] + im[k] * im[k]);
      }
      e[m] = Math.log(s + 1e-8);
    }
    for (let q = 0; q < NM; q++) {
      let s = 0;
      for (let m = 0; m < nm; m++) s += e[m] * Math.cos(Math.PI * (q + 1) * (m + 0.5) / nm);
      out[r * NC + q] = s;
    }
  });
  for (let r = 0; r < frames.length; r++) {
    const a = Math.min(frames.length - 1, r + 2) * NC, b = Math.max(0, r - 2) * NC;
    for (let q = 0; q < NM; q++) out[r * NC + NM + q] = out[a + q] - out[b + q];
  }
  for (let q = 0; q < NC; q++) {                                           // even weights, change counts 0.7
    let m = 0, v = 0;
    const n = frames.length || 1;
    for (let r = 0; r < frames.length; r++) m += out[r * NC + q] / n;
    for (let r = 0; r < frames.length; r++) v += (out[r * NC + q] - m) ** 2 / n;
    const sd = (Math.sqrt(v) || 1) / (q < NM ? 1 : 0.7);
    for (let r = 0; r < frames.length; r++) out[r * NC + q] = (out[r * NC + q] - m) / sd;
  }
  return out;
}

/**
 * Finds a phrase that is said again soon afterwards, by comparing the sound itself. No speech-to-text is
 * involved, so it works the same for Kokni, Hindi or any language. Each phrase (speech between two small gaps)
 * is lined up with the start of the next few phrases, allowing for a different speed, so a half-finished take
 * matches the full one after it. Returns [{from, to, nextFrom, nextTo, score}] in seconds: from..to is the earlier
 * take, nextFrom..nextTo the later one, and a lower score means more alike.
 */
export function findRepeats(pcm, db, { limit = 0.7, onProgress } = {}) {
  const thr = speechThreshold(db), frames = [];
  for (let i = 0; i < db.length; i++) if (db[i] >= thr) frames.push(i);
  const n = frames.length;
  if (n < 50) return [];
  const F = features(pcm, frames);
  const dist = (i, j) => {
    let s = 0;
    for (let q = 0, a = i * NC, b = j * NC; q < NC; q++) { const d = F[a + q] - F[b + q]; s += d * d; }
    return Math.sqrt(s);
  };
  const sample = Array.from({ length: 4000 }, (_, k) => dist((k * 7919) % n, (k * 104729 + 31) % n)).sort((a, b) => a - b);
  const usual = sample[2000], slip = 0.1 * usual;                          // distance between two unrelated moments
  const compare = (A, B) => {
    const la = A[1] - A[0], lb = Math.min(B[1] - B[0], Math.round(la * 1.6));
    if (lb < la * 0.6) return [Infinity, 0];
    let P = new Float64Array(lb + 1).fill(1e9), C = new Float64Array(lb + 1);
    P[0] = 0;
    for (let i = 1; i <= la; i++) {
      C[0] = 1e9;
      for (let j = 1; j <= lb; j++) C[j] = dist(A[0] + i - 1, B[0] + j - 1) + Math.min(P[j - 1], P[j] + slip, C[j - 1] + slip);
      [P, C] = [C, P];
    }
    let best = Infinity, end = 0;
    for (let j = Math.round(la * 0.6); j <= lb; j++) {
      const v = P[j] / Math.max(la, j) / usual;
      if (v < best) { best = v; end = B[0] + j - 1; }
    }
    return [best, end];
  };
  const found = [];
  [[0.3, 0.4], [0.1, 0.6]].forEach(([gap, shortest], pass) => {            // whole phrases first, then smaller pieces
    const units = [];
    for (let i = 1, s = 0; i <= n; i++) {
      if (i < n && (frames[i] - frames[i - 1] - 1) * HOP < gap) continue;
      if ((i - s) * HOP >= 0.2) units.push([s, i]);
      s = i;
    }
    units.forEach((A, a) => {
      if (onProgress && a % 10 === 0) onProgress((pass + a / units.length) / 2);
      if ((A[1] - A[0]) * HOP < shortest) return;
      for (let b = a + 1; b < Math.min(units.length, a + 4); b++) {
        const [score, end] = compare(A, units[b]);
        if (score > limit) continue;
        // A few half-said words between the two takes go as well; anything longer stays.
        const between = units[b][0] - A[1], to = between * HOP < 0.5 ? units[b][0] : A[1];
        found.push({
          from: Math.max(0, frames[A[0]] * HOP - 0.06), to: to === units[b][0] ? frames[to] * HOP - 0.06 : frames[to - 1] * HOP + 0.08,
          nextFrom: frames[units[b][0]] * HOP - 0.06, nextTo: (frames[end] + 1) * HOP + 0.1, score,
        });
        break;
      }
    });
  });
  const taken = [];
  for (const c of found) if (!taken.some((t) => c.from < t.to && t.from < c.to)) taken.push(c);
  return taken.sort((a, b) => a.from - b.from);
}

// ---------------------------------------------------------------- noise
export function biquad(x, b0, b1, b2, a1, a2) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}

export function highpass(x, f) {
  const w = 2 * Math.PI * f / RATE, al = Math.sin(w) / Math.SQRT2, c = Math.cos(w), a0 = 1 + al;
  return biquad(x, (1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0);
}

/** Integrated loudness, ITU-R BS.1770 (K-weighting and gating), mono shown as two equal channels. */
export function loudness(pcm) {
  const x = Float32Array.from(pcm);
  biquad(x, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585);
  biquad(x, 1, -2, 1, -1.99004745483398, 0.99007225036621);
  const hop = RATE / 10, sums = [];
  for (let i = 0; i + hop <= x.length; i += hop) { let s = 0; for (let j = i; j < i + hop; j++) s += x[j] * x[j]; sums.push(s); }
  let blocks = [];
  for (let i = 0; i + 4 <= sums.length; i++) blocks.push(2 * (sums[i] + sums[i + 1] + sums[i + 2] + sums[i + 3]) / (4 * hop));
  const lufs = (p) => -0.691 + 10 * Math.log10(p + 1e-12), mean = (b) => b.reduce((s, p) => s + p, 0) / (b.length || 1);
  blocks = blocks.filter((p) => lufs(p) > -70);
  if (!blocks.length) return -Infinity;
  const gate = lufs(mean(blocks)) - 10;
  return lufs(mean(blocks.filter((p) => lufs(p) > gate)));
}

/** Gentle 2:1 compressor, then -14 LUFS with a -2 dB limiter, as on the desktop. */
export function finishVoice(x, target = -14) {
  const co = (ms) => Math.exp(-1 / (RATE * ms / 1000));
  const ca = co(15), cr = co(150);
  let env = 0;
  for (let i = 0; i < x.length; i++) {
    const v = Math.abs(x[i]);
    env = v > env ? ca * env + (1 - ca) * v : cr * env + (1 - cr) * v;
    if (env > 0.125) x[i] *= Math.sqrt(0.125 / env);
  }
  const l = loudness(x), gain = Number.isFinite(l) ? 10 ** (clamp(target - l, -40, 40) / 20) : 1;
  const look = Math.round(RATE * 0.002), rel = co(50), lim = 0.79;
  let g = 1;
  for (let i = 0; i < x.length; i++) x[i] *= gain;
  const need = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) need[i] = Math.abs(x[i]) > lim ? lim / Math.abs(x[i]) : 1;
  for (let i = x.length - 2; i >= 0; i--) need[i] = Math.min(need[i], need[i + 1] + 1 / look * 0.5);   // ease in before peaks
  for (let i = 0; i < x.length; i++) {
    g = Math.min(need[i], rel * g + (1 - rel));
    x[i] = clamp(x[i] * g, -lim, lim);
  }
  return x;
}

/** DeepFilterNet3 over the whole recording, the same noise cleaner as the desktop app. */
export function engineOutput(x, engine, onProgress) {
  const N = engine.frameLength, delay = 3 * N;                             // the engine answers three frames late
  const out = new Float32Array(x.length), buf = new Float32Array(N);
  for (let i = 0, f = 0; i < x.length + delay; i += N, f++) {
    buf.fill(0);
    if (i < x.length) buf.set(x.subarray(i, i + N));
    const y = engine.process(buf), p = i - delay;
    if (p >= 0) out.set(y.subarray(0, Math.max(0, Math.min(N, out.length - p))), Math.min(p, out.length));
    if (onProgress && f % 50 === 0) onProgress(i / x.length * 0.85);
  }
  return out;
}

/**
 * engine: the most the noise engine may remove (dB).
 * voiceFloor and pauseFloor: the most any pitch is turned down while someone talks, and in pauses (dB).
 * fall: how fast a pitch may be turned down (dB per ms). spread: how many neighbouring pitches move together.
 */
export const CLEANING = {
  natural: { engine: 15, voiceFloor: -18, pauseFloor: -40, fall: 0.05, spread: 5 },
  strong: { engine: 100, voiceFloor: -30, pauseFloor: -55, fall: 0.1, spread: 3 },
};

/**
 * Noise cleaning that keeps the real voice. The engine's own output switches single pitches on and off from moment
 * to moment, which is heard as trembling. So its output is only used to see how much of each pitch is noise, and
 * the original recording is turned down by that amount, evenly over time and over neighbouring pitches.
 */
export function denoise(pcm, engine, { voiceFloor, pauseFloor, fall, spread }, onProgress) {
  const x = highpass(highpass(Float32Array.from(pcm), 65), 65), y = engineOutput(x, engine, onProgress);
  const N = 1024, H = 256, K = N / 2 + 1, n = x.length, F = Math.ceil(n / H) + 4, out = new Float32Array(n);
  const win = Float64Array.from({ length: N }, (_, i) => Math.sin(Math.PI * (i + 0.5) / N));
  // Talking or not, held from 100 ms before to 160 ms after, with soft edges.
  const level = new Float64Array(F);
  let top = 1e-9;
  for (let f = 0; f < F; f++) {
    let s = 0;
    for (let i = Math.max(0, f * H - N / 2), e = Math.min(n, f * H + N / 2); i < e; i++) s += y[i] * y[i];
    level[f] = Math.sqrt(s / N); top = Math.max(top, level[f]);
  }
  const talk = new Float64Array(F);
  for (let f = 0; f < F; f++) if (level[f] > top * 0.012) talk.fill(1, Math.max(0, f - 18), Math.min(F, f + 31));
  for (let f = 1, p = talk[0]; f < F; f++) { p += (talk[f] - p) * 0.12; talk[f] = p; }

  const re = new Float64Array(N), im = new Float64Array(N), Xr = new Float64Array(K), Xi = new Float64Array(K);
  const px = new Float64Array(K + 1), py = new Float64Array(K + 1), gain = new Float64Array(K).fill(pauseFloor);
  for (let f = 0; f < F; f++) {
    const a = f * H - N / 2, floor = pauseFloor + (voiceFloor - pauseFloor) * talk[f];
    for (let i = 0; i < N; i++) { re[i] = (x[a + i] || 0) * win[i]; im[i] = (y[a + i] || 0) * win[i]; }
    fft(re, im);                                                           // both sounds in one transform
    for (let k = 0; k < K; k++) {                                          // px, py: running sums of each one's power
      const j = (N - k) % N, yr = (im[k] + im[j]) / 2, yi = (re[j] - re[k]) / 2;
      Xr[k] = (re[k] + re[j]) / 2; Xi[k] = (im[k] - im[j]) / 2;
      px[k + 1] = px[k] + Xr[k] * Xr[k] + Xi[k] * Xi[k]; py[k + 1] = py[k] + yr * yr + yi * yi;
    }
    re.fill(0); im.fill(0);
    for (let k = 0; k < K; k++) {
      const w = spread + (k >> 6), lo = Math.max(0, k - w), hi = Math.min(K, k + w + 1);
      const want = 10 * Math.log10((py[hi] - py[lo] + 1e-14) / (px[hi] - px[lo] + 1e-12));
      gain[k] = Math.max(Math.min(0, Math.max(floor, want)), gain[k] - fall * H / 48);
      const g = 10 ** (gain[k] / 20) / N;
      re[k] = g * Xr[k]; im[k] = -g * Xi[k];
      if (k && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    }
    fft(re, im);
    for (let i = Math.max(0, -a), e = Math.min(N, n - a); i < e; i++) out[a + i] += re[i] * win[i] / 2;
    if (onProgress && f % 200 === 0) onProgress(0.85 + 0.15 * f / F);
  }
  return out;
}

/**
 * One voice track from a phone's two microphones. Adding them makes the voice hollow when the sound reaches one a
 * moment later, so then only the one with the clearer voice is used. Two unrelated tracks are still added.
 */
export function toMono(left, right) {
  let ab = 0, aa = 1e-12, bb = 1e-12;
  for (let i = 0; i < left.length; i += 3) { ab += left[i] * right[i]; aa += left[i] ** 2; bb += right[i] ** 2; }
  const alike = ab / Math.sqrt(aa * bb);
  if (alike > 0.35 && alike < 0.95) {
    const clear = (c) => { const l = Float32Array.from(levels(c)).sort(); return l[Math.floor(l.length * 0.95)] - l[Math.floor(l.length * 0.1)]; };
    return clear(left) >= clear(right) ? left : right;
  }
  return left.map((v, i) => (v + right[i]) / 2);
}

/** Loudest point of every 5 ms, for drawing the sound strip up close. */
export function peaks(pcm) {
  const step = RATE / 200, out = new Float32Array(Math.ceil(pcm.length / step));
  for (let i = 0; i < pcm.length; i++) { const v = Math.abs(pcm[i]), k = Math.floor(i / step); if (v > out[k]) out[k] = v; }
  return out;
}

/** Pieces of at most `most` seconds, parted where it is quietest, for the speech engine. */
export function pieces(db, duration, most = 20) {
  const out = [];
  let from = 0;
  while (duration - from > most) {
    let best = Infinity, cut = from + most;
    for (let t = from + most * 0.4; t < from + most - 0.15; t += FRAME) {
      let s = 0;
      for (let k = -7; k <= 7; k++) s = Math.max(s, (db[Math.round(t / FRAME) + k] ?? -90) + 90);
      s -= (t - from) * 0.4;                                              // later is a little better: longer pieces are understood better
      if (s < best) { best = s; cut = t; }
    }
    out.push([from, cut]); from = cut;
  }
  out.push([from, duration]);
  return out;
}

/** 48 kHz to the 16 kHz the speech engine listens to, as 16-bit samples. */
export function to16k(pcm) {
  const R = 24, taps = Float64Array.from({ length: 2 * R + 1 }, (_, i) => {
    const k = i - R, x = Math.PI * k * 0.3;
    return (k ? Math.sin(x) / x : 1) * 0.3 * (0.5 + 0.5 * Math.cos(Math.PI * k / (R + 1)));
  });
  const out = new Int16Array(Math.floor(pcm.length / 3));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let k = -R; k <= R; k++) s += (pcm[3 * i + k] || 0) * taps[k + R];
    out[i] = Math.max(-1, Math.min(1, s)) * 32767;
  }
  return out;
}

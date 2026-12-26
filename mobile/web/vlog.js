// The vlog flow: several clips, B-roll on top of the talking and B-roll on its own. Pure functions, so tests run in Node.
// All clips stand one after another on one line of time, "the original". So pauses, repeats and subtitles work as for
// one video. The clips keep their place there for good; their order in the vlog is only the order of the kept parts.
import { computeKeep, cutAudio, outToSrc, RATE, sentenceSpans, srcToOut, totalOf } from './dsp.js';

/** How loud a B-roll clip's own sound is. */
export const LOUD = { off: 0, soft: 0.25, full: 1 };
/** The clip at a moment of the original. Moments between two clips belong to the one before. */
export const clipAt = (clips, t) => clips.findLast((c) => t >= c.from - 1e-6) || clips[0];
/** Where the next clip can start: on a whole second, with a gap, so parts of two clips never grow together. */
export const nextFrom = (clips) => (clips.length ? Math.ceil(Math.max(...clips.map((c) => c.to)) + 1) : 0);

/** The clips with talking, in the vlog's order. order: [{id, talk}]. */
export const talking = (order, clips) => order.filter((o) => o.talk).map((o) => clips.find((c) => c.id === o.id)).filter(Boolean);
/** Where someone speaks, clip by clip, because every recording has its own loudness. */
export const speechIn = (db, clips, cut) => clips.flatMap((c) => computeKeep(db.subarray(Math.round(c.from * 50), Math.floor(c.to * 50)), c.to - c.from, cut).map(([a, b]) => [a + c.from, b + c.from]));
/** Puts kept parts in the vlog's order. */
export const arrange = (parts, clips) => clips.flatMap((c) => parts.filter(([a]) => a >= c.from - 1e-6 && a < c.to));

/**
 * Puts B-roll that plays on its own in between. alone: [{id, src, len, at}], at: the moment of the talking before which
 * it plays, null for the end. order: the talking clips as they come in the vlog. Returns {keep, solo: [{id, from, to, src}]} with solo in the edited video's seconds.
 */
export function insertAlone(talk, alone, clips, order, fps) {
  let items = talk.map((part) => ({ part }));
  const snap = (t) => Math.round(t * fps) / fps;
  for (const b of alone) {
    const part = [snap(b.src), snap(b.src + b.len)];
    let k = items.length;
    if (b.at !== null) {
      const home = clipAt(clips, b.at), inside = items.findIndex((i) => !i.id && b.at > i.part[0] + 0.1 && b.at < i.part[1] - 0.1), mine = (i) => !i.id && clipAt(clips, i.part[0]) === home;
      if (inside >= 0) {
        const [x, y] = items[inside].part, at = snap(b.at);
        items.splice(inside, 1, { part: [x, at] }, { part: [at, y] }); k = inside + 1;
      } else {
        const next = items.findIndex((i) => mine(i) && i.part[0] >= b.at - 0.1), last = items.findLastIndex(mine);
        // A clip that is cut completely: after what comes before it in the vlog
        const before = order.slice(0, Math.max(0, order.indexOf(home)));
        k = next >= 0 ? next : last >= 0 ? last + 1 : items.findLastIndex((i) => !i.id && before.includes(clipAt(clips, i.part[0]))) + 1;
      }
      // Two in the same place play in the order in which they are listed. Those already there stand before k.
    }
    items.splice(k, 0, { part, id: b.id });
  }
  const solo = [];
  let o = 0;
  for (const { part: [a, b], id } of items) { if (id) solo.push({ id, from: o, to: o + b - a, src: a }); o += b - a; }
  return { keep: items.map((i) => i.part), solo };
}

/** The moment of the talking at a moment of the vlog: B-roll on its own counts as the moment where it was put in. */
export function talkTime(t, talk, solo, ends) {
  let less = 0;
  for (const s of solo) less += Math.max(0, Math.min(t, s.to) - s.from);
  const u = Math.min(totalOf(talk), Math.max(0, t - less));
  return ends ? outToSrc(Math.max(0, u - 1e-3), talk) + 1e-3 : outToSrc(u, talk);
}

/**
 * B-roll on top. over: [{id, src, a, b}], src: where it starts in the original, a and b: from which to which moment of the
 * talking it lies there. Returns pieces [{id, from, to, src}] in the edited video's seconds. It ends early when the clip is
 * over, makes room for the next one, and leaves out B-roll that plays on its own.
 */
export function placeOver(over, keep, solo, clips, fps) {
  const snap = (t) => Math.round(t * fps) / fps, out = [];
  const list = over.map((o) => ({ id: o.id, src: snap(o.src), from: snap(srcToOut(o.a, keep)), to: snap(srcToOut(o.b - 1e-3, keep) + 1e-3), end: clipAt(clips, o.src).to })).sort((x, y) => x.from - y.from);
  list.forEach((o, i) => {
    let { src } = o, pieces = [[o.from, Math.min(o.to, list[i + 1]?.from ?? Infinity)]];
    for (const s of solo) pieces = pieces.flatMap(([a, b]) => (s.to <= a || s.from >= b ? [[a, b]] : [[a, s.from], [s.to, b]]));
    for (const [a, b] of pieces) {
      const to = Math.min(b, a + Math.floor((o.end - src) * fps + 1e-6) / fps);
      if (to - a < 0.25) continue;                                           // shorter would only flash up
      out.push({ id: o.id, from: a, to, src }); src += to - a;
    }
  });
  return out;
}

/** What is seen: the kept parts, with B-roll on top in place of the talking picture. */
export function shotsOf(keep, top) {
  if (!top.length) return keep;
  const out = [];
  let o = 0;
  for (const [a, b] of keep) {
    const end = o + b - a;
    let at = o;
    for (const t of top) {
      const from = Math.max(at, t.from), to = Math.min(end, t.to);
      if (to - from < 1e-6) continue;
      if (from - at > 1e-6) out.push([a + at - o, a + from - o]);
      const src = t.src + from - t.from, last = out[out.length - 1];
      if (last && last.id === t.id && Math.abs(last[1] - src) < 1e-6) last[1] = src + to - from; else out.push(Object.assign([src, src + to - from], { id: t.id }));
      at = to;
    }
    if (end - at > 1e-6) out.push([a + at - o, b]);
    o = end;
  }
  return out;
}

/** The talking and the B-roll's own sound together. solo and top: pieces with gain. */
export function vlogSound(pcm, original, keep, solo, top) {
  const out = cutAudio(pcm, keep), at = (t) => Math.round(t * RATE), f = Math.round(RATE * 0.05);
  for (const { from, to, src, gain } of solo) {
    const a = at(from), n = Math.min(out.length, at(to)) - a, s = at(src), soft = RATE * 0.01;   // its own sound, also when the talking is cleaned
    for (let i = 0; i < n; i++) out[a + i] = (original[s + i] || 0) * gain * Math.min(1, i / soft, (n - i) / soft);
  }
  for (const { from, to, src, gain } of top) {
    if (!gain) continue;
    const a = at(from), n = Math.min(out.length, at(to)) - a, s = at(src);
    for (let i = 0; i < n; i++) out[a + i] += (original[s + i] || 0) * gain * Math.min(1, i / f, (n - i) / f);
  }
  return out;
}

/** Runs of talking without B-roll on its own and within one clip: [{from, to, parts}], from and to in the edited video. */
export function runsOf(keep, solo, clips) {
  const out = [];
  let o = 0;
  for (const [a, b] of keep) {
    const last = out[out.length - 1], clip = clipAt(clips, a);
    if (!solo.some((s) => Math.abs(s.from - o) < 1e-6)) { if (last && last.clip === clip && Math.abs(last.to - o) < 1e-6) { last.parts.push([a, b]); last.to += b - a; } else out.push({ clip, from: o, to: o + b - a, parts: [[a, b]] }); }
    o += b - a;
  }
  return out;
}
export const vlogSpans = (runs) => runs.flatMap((r) => sentenceSpans(r.parts).map(([from, to]) => [from + r.from, to + r.from]));
/** Only the sound of these clips; silence everywhere else. */
export function onlyOf(pcm, clips) {
  const out = new Float32Array(pcm.length);
  for (const c of clips) { const a = Math.round(c.from * RATE); out.set(pcm.subarray(a, Math.min(pcm.length, Math.round(c.to * RATE))), a); }
  return out;
}

import * as D from './dsp.js';
import { drawBackdrop, outputSize, place, ratioOf, turned, turning } from './frame.js';
import { FONTS, current, drawText, punchPlan, subtitlePlan, wordKey, wordsOf } from './text.js';
import { alike, retype, skeleton } from './transcript.js';
import { Picture } from './picture.js';
import { openVideo, readAudio, exportVideo, BufferTarget, StreamTarget } from './export.js';

const $ = (id) => document.getElementById(id);
const phone = window.Phone;                                                // the Android side; absent in a browser
const clockText = (t) => { const d = Math.round(t * 10); return `${Math.floor(d / 600)}:${(d % 600 / 10).toFixed(1).padStart(4, '0')}`; };

// ---------------------------------------------------------------- background work
const worker = new Worker('worker.js', { type: 'module' }), waiting = new Map();
let jobId = 0;
worker.onmessage = ({ data }) => {
  const w = waiting.get(data.id);
  if (data.progress !== undefined) return w.tick?.(data.progress);
  waiting.delete(data.id);
  data.error ? w.no(new Error(data.error)) : w.ok(data.result);
};
worker.onerror = (e) => { for (const w of waiting.values()) w.no(new Error(e.message || 'The sound engine stopped.')); waiting.clear(); };
const run = (job, args, tick) => new Promise((ok, no) => { waiting.set(++jobId, { ok, no, tick }); worker.postMessage({ id: jobId, job, args }); });

function busy(msg, cancel) {
  $('busy').hidden = !msg;
  if (!msg) return;
  $('busyMsg').textContent = msg; $('busyBar').removeAttribute('value');
  $('busyCancel').hidden = !cancel; $('busyCancel').onclick = cancel || null;
}
const tick = (p) => { $('busyBar').value = p; };
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000); }

/** Small things kept between videos: the language, and spellings learned from corrections. */
const remembered = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.error(e); } };

// ---------------------------------------------------------------- the edit
// All cuts are kept in the original video's seconds, so any choice can be changed later without redoing others.
const HOME = { sub: { x: 0.5, y: 0.91 }, punch: { x: 0.5, y: 0.33 } };         // as in the sample video
const usualSize = ({ width, height }) => (width > height ? 3.6 : 5.2);
const defaults = () => ({
  clean: false, strength: 'natural', preset: 'Normal', ...D.CUT_PRESETS.Normal, offsetDb: -22,
  likeness: 0.7, accepted: [], manual: [], zoomMode: 'other', flips: [], zoomStyle: 'slow', amount: 15, focus: 35, size: 1080,
  turn: 0, shape: 'original', fill: true, move: 50, script: { text: '', language: remembered('language') || 'kokni', heard: false, lines: [], takes: [], notes: [] },
  subs: true, subSize: 0, subCount: 4, subPlain: true, subAt: { ...HOME.sub },
  chosen: [], punchSize: 16, punchAt: { ...HOME.punch }, punchPlaces: {}, punchEach: false,
});
let S = defaults(), V = null;                                              // S: choices, V: the loaded video
let keep = [], plan = [], spans = [], repeats = [], text = null, history = [], sel = null;

const view = () => turned(V, S.turn);                                      // the video's size as it is shown
const same = (a, b) => Math.abs(a - b) < 0.3;
const activeRepeats = () => repeats.filter((r) => S.accepted.some((k) => same(k, r.from)));
const sound = () => (S.clean ? V.cleaned[S.strength] : { pcm: V.raw, db: V.db, peaks: V.peaks });

/** Suggested cuts: lines of the script said more than once, then repeats found by sound that those do not cover. */
function suggestions() {
  const { takes, lines } = S.script, out = [];
  takes.forEach((t, i) => {
    const j = takes.findLastIndex((u) => u.line === t.line);
    if (j <= i || takes[j].part < 0.6) return;                             // the take that stays must be a full one
    const next = takes[i + 1];
    out.push({ from: Math.max(0, t.from - 0.06), to: next.from - t.to < 0.5 ? next.from - 0.06 : t.to + 0.08, nextFrom: takes[j].from - 0.06, nextTo: takes[j].to + 0.1, text: lines[t.line] });
  });
  for (const r of V.repeats) if (!out.some((s) => r.from < s.to && s.from < r.to)) out.push(r);
  return out.sort((a, b) => a.from - b.from);
}

/** Sentences to zoom on: the script's when it is matched, else guessed from the pauses. */
function findSpans() {
  if (!S.script.takes.length) return D.sentenceSpans(keep).map(([from, to]) => ({ from, to }));
  const out = S.script.takes.map((t) => ({ from: D.srcToOut(t.from, keep), to: D.srcToOut(t.to, keep), text: S.script.lines[t.line] })).filter((s) => s.to - s.from > 0.3);
  out.forEach((s, i) => {                                                  // run up to the next sentence, so the zoom lasts the full one
    const end = out[i + 1]?.from ?? D.totalOf(keep);
    if (Math.abs(end - s.to) < 0.6) s.to = end;
  });
  return out;
}

function change(fn, { undo = true } = {}) {
  if (undo) { history.push(structuredClone(S)); if (history.length > 50) history.shift(); }
  fn(S); refresh();
}

function refresh() {
  const at = D.outToSrc(P.pos, keep);
  const db = sound()?.db || V.db;
  const speech = S.preset === 'Off' ? [[0, V.duration]] : D.computeKeep(db, V.duration, S);
  repeats = suggestions();
  const cuts = [...activeRepeats().map((r) => [r.from, r.to]), ...S.manual];
  keep = D.snapKeep(D.subtract(speech, cuts), V.fps, V.duration);
  V.speechParts = speech;
  spans = findSpans().map(({ from, to, text }, i) => {
    const key = D.outToSrc((from + to) / 2, keep);
    let on = S.zoomMode === 'all' || (S.zoomMode === 'other' && i % 2 === 1);
    if (S.flips.some((k) => D.srcToOut(k, keep) >= from && D.srcToOut(k, keep) < to)) on = !on;
    return { from, to, text, key, on };
  });
  plan = spans.filter((s) => s.on).map((s) => ({ from: s.from, to: s.to, amount: S.amount / 100 }));
  text = {
    subs: S.subs ? subtitlePlan(S.script, keep, { count: S.subCount, plain: S.subPlain }) : [],
    punches: punchPlan(S.script, keep, S.chosen, S.punchPlaces, S.punchAt),
    subAt: S.subAt, subSize: S.subSize, punchSize: S.punchSize,
  };
  P.load(D.srcToOut(at, keep));
  draw();
}

// ---------------------------------------------------------------- playing the edit
// The edited sound is the clock; the picture follows it over the cuts (see picture.js).
const picture = new Picture([$('video'), $('video2')], () => drawBack());
const P = {
  pos: 0, playing: false, only: null, back: 0, node: null, ctx: null, until: null, original: false, backAt: 0,
  get parts() { return this.only || keep; },
  buffer() {
    const s = this.original ? V.raw : (sound()?.pcm || V.raw), pcm = D.cutAudio(s, this.parts);
    if (this.original && Number.isFinite(V.lufs)) {                        // same loudness, so the comparison is fair
      const g = Math.min(10 ** ((-14 - V.lufs) / 20), 0.98 / (V.peak || 1));
      for (let i = 0; i < pcm.length; i++) pcm[i] *= g;
    }
    const b = this.ctx.createBuffer(1, Math.max(1, pcm.length), D.RATE);
    b.copyToChannel(pcm, 0);
    return b;
  },
  load(pos) {
    const was = this.playing;
    this.stop();
    this.buf = null;
    this.pos = Math.min(Math.max(0, pos), D.totalOf(this.parts));
    if (was) this.start(); else this.show(true);
  },
  src() { return D.outToSrc(this.pos, this.parts); },
  start(until = null) {
    if (!this.parts.length) return toast('Everything is cut. Lower a setting or press Undo.');
    if (this.playing) this.stop();
    this.ctx ??= new AudioContext({ sampleRate: D.RATE });
    this.ctx.resume(); this.waitFrom = 0;
    this.buf ??= this.buffer();
    if (this.pos >= D.totalOf(this.parts) - 0.05) this.pos = 0;
    this.until = until;
    this.node = this.ctx.createBufferSource();
    this.node.buffer = this.buf; this.node.connect(this.ctx.destination);
    this.t0 = this.ctx.currentTime + 0.05 - this.pos;
    this.node.start(this.ctx.currentTime + 0.05, this.pos);
    this.playing = true;
    if (!this.only && !inView(this.src())) look(this.src() - W.span * 0.05, W.span);
    picture.start(this.parts, this.pos);
    $('play').textContent = 'Pause';
    this.loop();
  },
  stop() {
    cancelAnimationFrame(this.raf);
    this.node?.stop(); this.node = null;
    if (this.only && this.playing) { this.only = null; this.buf = null; this.pos = this.back; }
    picture.stop();
    this.playing = false;
    $('play').textContent = 'Play';
  },
  loop() {
    const now = this.ctx.currentTime - this.t0 - (this.ctx.outputLatency || 0);
    const seen = inView(this.src());
    this.pos = Math.max(this.pos, now);
    if (seen && !this.only && !fingers.size && !inView(this.src())) look(this.src() - W.span * 0.05, W.span);   // the strip follows
    const end = this.until ?? D.totalOf(this.parts);
    if (this.pos >= end) { this.pos = end; this.stop(); this.show(true); return; }
    this.show(false);
    this.raf = requestAnimationFrame(() => this.loop());
  },
  show(exact) {
    if (exact) picture.still(D.outToSrc(this.pos, this.parts)); else this.pair(picture.follow(this.parts, this.pos));
    const z = this.only ? 1 : D.zoomAt(plan, this.pos, S.zoomStyle), pic = $('pic');
    pic.style.transformOrigin = `50% ${S.focus}%`;
    pic.style.transform = z === 1 ? '' : `scale(${z})`;
    const t = performance.now();
    if (t - this.backAt > 100) { this.backAt = t; drawBack(); }              // the blurred edges can change more slowly
    showText();
    $('now').textContent = clockText(this.pos);
    drawWave();
  },
  /** Sound and picture stay together: if the picture is not ready, the sound pauses for that moment. */
  pair(waiting) {
    const t = performance.now();
    if (!waiting) { this.waitFrom = 0; if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    this.waitFrom ||= t;
    if (t - this.waitFrom > 8000) this.ctx.resume();                       // never silent for good
    else if (t - this.waitFrom > 150 && this.ctx.state === 'running') this.ctx.suspend();
  },
  seek(pos) { const was = this.playing; this.stop(); this.pos = pos; if (was) this.start(); else this.show(true); },
};

// ---------------------------------------------------------------- drawing
// The sound strip shows W.span seconds of the original video from W.from on; stretching makes the span shorter.
const W = { from: 0, span: 1, base: null };
const minSpan = () => Math.min(1.5, V.duration / 1.01);
const xOf = (t) => (t - W.from) / W.span, timeAt = (x) => W.from + x * W.span;
const inView = (t) => t >= W.from && t <= W.from + W.span;
function look(from, span) {
  W.span = Math.min(V.duration, Math.max(minSpan(), span));
  W.from = Math.min(V.duration - W.span, Math.max(0, from));
  const times = V.duration / W.span;
  $('stretch').value = 100 * Math.log(times) / Math.log(V.duration / minSpan());
  $('stretchV').textContent = `${times.toFixed(times > 9.5 ? 0 : 1)}×`;
  drawWaveBase(); drawWave();
}
function drawWaveBase() {
  if (!$('wave').clientWidth) return;                                      // hidden while typing
  const c = $('wave'), k = devicePixelRatio || 1, w = c.width = Math.round(c.clientWidth * k), h = c.height = Math.round(c.clientHeight * k);
  W.base = new OffscreenCanvas(w, h);
  const g = W.base.getContext('2d'), pk = sound()?.peaks || V.peaks, x = (t) => xOf(t) * w;
  if (V.top?.of !== pk) V.top = { of: pk, db: 20 * Math.log10(pk.reduce((a, b) => Math.max(a, b), 1e-3)) };
  g.fillStyle = '#2b3c38';
  for (const [a, b] of keep) g.fillRect(x(a), 0, x(b) - x(a), h);
  g.fillStyle = '#ffc247';
  for (const z of plan) for (const [a, b] of keepBetween(z.from, z.to)) g.fillRect(x(a), 0, x(b) - x(a), 4 * k);
  let o = 0;
  for (let px = 0; px < w; px++) {
    let m = 1e-5;
    const t = timeAt((px + 0.5) / w), end = timeAt((px + 1) / w) * 200;    // 200 peaks a second
    for (let i = Math.floor(timeAt(px / w) * 200); i <= end && i < pk.length; i++) m = Math.max(m, pk[i]);
    while (o < keep.length && keep[o][1] < t) o++;
    g.fillStyle = o < keep.length && t >= keep[o][0] ? '#6fc7ae' : '#7d4038';
    const y = Math.max(1, (20 * Math.log10(m) - V.top.db + 45) / 45 * h * 0.8);
    g.fillRect(px, (h - y) / 2 + 2 * k, 1, y);
  }
  if (W.span < V.duration * 0.99) {                                        // which piece of the whole video is showing
    g.fillStyle = '#16211f'; g.fillRect(0, h - 4 * k, w, 4 * k);
    g.fillStyle = '#a9bcb6'; g.fillRect(W.from / V.duration * w, h - 4 * k, Math.max(8 * k, W.span / V.duration * w), 4 * k);
  }
  if (sel) {
    const [a, b] = sel.map(x);
    g.fillStyle = 'rgb(232 112 95 / .35)'; g.fillRect(a, 0, b - a, h);
    g.fillStyle = '#e8705f';
    for (const e of [a, b]) { g.fillRect(e - k, 0, 2 * k, h); g.beginPath(); g.arc(e, h / 2, 9 * k, 0, 7); g.fill(); }
  }
}
function keepBetween(from, to) {
  const out = []; let o = 0;
  for (const [a, b] of keep) { const s = Math.max(from, o), e = Math.min(to, o + b - a); if (e > s) out.push([a + s - o, a + e - o]); o += b - a; }
  return out;
}
/** Shapes the preview exactly like the saved video. */
function layoutFrame() {
  const stage = $('stage'), r = ratioOf(view(), S.shape), w = Math.min(stage.clientWidth, stage.clientHeight * r);
  $('frame').style.width = `${w}px`; $('frame').style.height = `${w / r}px`;
  const p = place(view(), S.shape, S.fill, S.move / 100);
  for (const { style: v } of [$('video'), $('video2')]) {
    const bw = p.w * w, bh = p.h * w / r, [vw, vh] = S.turn % 2 ? [bh, bw] : [bw, bh];
    v.width = `${vw}px`; v.height = `${vh}px`;
    v.left = `${p.x * w + (bw - vw) / 2}px`; v.top = `${p.y * w / r + (bh - vh) / 2}px`;
    v.transform = S.turn ? `rotate(${S.turn * 90}deg)` : '';
  }
  const bare = p.w < 0.999 || p.h < 0.999, c = $('back');
  if (c.hidden === bare) c.hidden = !bare;
  const o = $('text'), k = devicePixelRatio || 1;
  o.width = Math.round(w * k); o.height = Math.round(w / r * k); shown = '';
  showText();
  c.width = 270; c.height = Math.round(270 / r);
  drawBack();
}
let shown = '', boxes = {};
/** Draws the subtitles and punch words for this moment, only when they change. */
function showText() {
  const c = $('text'), ok = text && !P.only;
  const id = ok ? JSON.stringify([current(text.subs, P.pos)?.text, current(text.punches, P.pos), text.subAt, text.subSize, text.punchSize, c.width, c.height]) : '-';
  if (id === shown) return;
  shown = id;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  boxes = ok ? drawText(g, c.width, c.height, P.pos, text) : {};
  if (drag?.guide) { g.fillStyle = '#ffc247'; g.fillRect(c.width / 2 - 1, 0, 2, c.height); }
}

let drag = null;
function startDrag(e) {
  const c = $('text'), r = c.getBoundingClientRect(), k = c.width / r.width, x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k, slack = 14 * k;
  const hit = ['punch', 'sub'].find((n) => boxes[n] && x > boxes[n].x - slack && x < boxes[n].x + boxes[n].w + slack && y > boxes[n].y - slack && y < boxes[n].y + boxes[n].h + slack);
  if (!hit) return;
  if (P.playing) { P.stop(); P.show(true); }                               // hold the text still under the finger
  const b = boxes[hit];
  c.setPointerCapture(e.pointerId);
  drag = { hit, key: b.key, r, dx: (b.x + b.w / 2) / c.width - (e.clientX - r.left) / r.width, dy: (b.y + b.h / 2) / c.height - (e.clientY - r.top) / r.height, before: structuredClone(S), moved: false };
}
function moveDrag(e) {
  if (!drag) return;
  const { r, hit, key } = drag, part = (v) => Math.min(1, Math.max(0, v));
  const at = { x: part((e.clientX - r.left) / r.width + drag.dx), y: part((e.clientY - r.top) / r.height + drag.dy) };
  drag.guide = Math.abs(at.x - 0.5) < 0.02;
  if (drag.guide) at.x = 0.5;
  drag.moved = true;
  if (hit === 'sub') S.subAt = text.subAt = at;
  else if (S.punchEach) S.punchPlaces = { ...S.punchPlaces, [key]: at };
  else { S.punchAt = at; S.punchPlaces = {}; }
  if (hit === 'punch') text.punches = punchPlan(S.script, keep, S.chosen, S.punchPlaces, S.punchAt);
  shown = ''; showText();
}
function endDrag() {
  if (!drag) return;
  const { moved, before } = drag;
  drag = null; shown = '';
  if (moved) { history.push(before); refresh(); } else showText();
}

function drawTextTabs() {
  const { lines, takes } = S.script, ready = takes.length > 0;
  $('noText').hidden = ready; $('textTools').hidden = $('subTools').hidden = !ready;
  if (!ready) return;
  $('subsOn').checked = S.subs;
  for (const [id, unit] of [['subSize', '%'], ['subCount', ''], ['punchSize', '%']]) { $(id).value = S[id]; $(`${id}V`).textContent = `${S[id]}${unit}`; }
  choose('subPlain', S.subPlain ? 1 : 0); choose('punchEach', S.punchEach ? 1 : 0);
  $('wordList').replaceChildren(...lines.map((line, n) => {
    const box = document.createElement('div'), mine = takes.filter((t) => t.line === n);
    box.className = 'words';
    if (!mine.length) box.hidden = true;
    wordsOf(line).forEach((w, k) => {
      const b = document.createElement('button'), key = wordKey(S.script, n, k), on = S.chosen.includes(key);
      b.textContent = w; b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => {
        change((s) => { s.chosen = on ? s.chosen.filter((c) => c !== key) : [...s.chosen, key]; });
        const times = mine.flatMap((t) => t.words.filter((x) => x[0] === k)).map((x) => D.srcToOut((x[1] + x[2]) / 2, keep));
        if (!on && times.length) { P.stop(); P.pos = Math.min(times[times.length - 1], D.totalOf(keep) - 0.05); P.show(true); }   // show it straight away
      });
      box.append(b);
    });
    return box;
  }));
}

function drawBack() {
  const c = $('back'), v = picture.front;
  if (!c.hidden && v.readyState >= 2) drawBackdrop(c.getContext('2d'), c.width, c.height, turning((g, ...r) => g.drawImage(v, ...r), S.turn), view());
}
function drawWave() {
  if (!W.base) return;
  const c = $('wave'), g = c.getContext('2d'), k = devicePixelRatio || 1;
  g.clearRect(0, 0, c.width, c.height); g.drawImage(W.base, 0, 0);
  g.fillStyle = '#eef4f1'; g.fillRect(xOf(D.outToSrc(P.pos, P.parts)) * c.width - k, 0, 2 * k, c.height);
}

function row(text, small, ...buttons) {
  const li = document.createElement('li'), d = document.createElement('div'), s = document.createElement('small');
  d.textContent = text; s.textContent = small; d.append(s); li.append(d);
  for (const [label, cls, fn] of buttons) {
    const b = document.createElement('button'); b.textContent = label; b.className = cls; b.addEventListener('click', fn); li.append(b);
  }
  return li;
}
const choose = (id, v) => { for (const b of $(id).children) { b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(b.dataset.v === String(v))); } };

/** Plays the earlier take and then the later one, as they were recorded. */
function hear(...t) {                                                      // from, to, and a second from, to
  P.stop();
  P.back = D.srcToOut(t[0], keep);
  P.only = D.joinRanges([[t[0], t[1]], [t[2] ?? 0, t[3] ?? 0]].map(([a, b]) => [Math.max(0, a), Math.min(V.duration, b)])); P.buf = null; P.pos = 0;
  P.start();
}

/** Selecting a part on the sound strip, in the original video's seconds. */
function startSelection(from, to) {
  P.stop();
  sel = [Math.max(0, from), Math.min(V.duration, to)];
  const long = sel[1] - sel[0], span = Math.min(Math.max(W.span, long * 1.4), Math.max(long * 2.5, 4));   // stretched enough to be exact, with both handles in view
  look((sel[0] + sel[1] - span) / 2, span);
  drawSelection(); picture.still(sel[0]);
  $('selecting').scrollIntoView({ block: 'nearest' });
}
function drawSelection() {
  $('select').hidden = !!sel; $('selecting').hidden = !sel;
  if (sel) $('selNote').textContent = `${(sel[1] - sel[0]).toFixed(2)} s selected. Drag the two red handles on the sound strip to set where the part starts and ends.`;
}

function draw() {
  const total = D.totalOf(keep);
  $('length').textContent = `${clockText(V.duration)} now ${clockText(total)}`;
  $('undo').disabled = !history.length;
  $('cleanOn').checked = S.clean; choose('strength', S.strength); $('compare').disabled = !S.clean;
  $('compare').textContent = P.original ? 'Listen to the cleaned sound' : 'Listen to the original sound';
  choose('preset', S.preset);
  for (const [id, v] of [['minSilence', S.minSilence], ['pad', S.pad], ['offset', S.offsetDb]]) { $(id).value = v; $(id).disabled = S.preset === 'Off'; }
  $('minSilenceV').textContent = `${S.minSilence.toFixed(2)} s`; $('padV').textContent = `${S.pad.toFixed(2)} s`;
  $('offsetV').textContent = S.offsetDb < -26 ? 'keep more' : S.offsetDb > -18 ? 'cut more' : 'normal';
  const cut = V.duration - D.totalOf(V.speechParts);
  $('pauseNote').textContent = S.preset === 'Off' ? 'Pauses are kept.' : `${cut.toFixed(1)} s of pauses removed. If soft words get cut, move Quiet speech to the left.`;

  choose('sens', S.likeness);
  const n = repeats.length;
  $('repeatNote').textContent = V.repeatsBusy ? 'Looking for repeats…' : n
    ? `${n} likely ${n === 1 ? 'repeat' : 'repeats'} found. Press Hear to play both takes. Cut removes the earlier one and keeps the last. Adjust lets you move where the cut starts and ends.`
    : 'No repeats found. Try Find more, or cut a part yourself below.';
  $('cutAll').hidden = n < 2 || activeRepeats().length === n;
  $('repeatList').replaceChildren(...repeats.map((r) => {
    const on = S.accepted.some((k) => same(k, r.from));
    return row(r.text || `${clockText(r.from)} to ${clockText(r.to)}`, `${r.text ? `At ${clockText(r.from)}, ` : ''}${(r.to - r.from).toFixed(1)} s, ${on ? 'cut' : 'not cut'}`,
      ['Hear', '', () => hear(r.from, r.to, r.nextFrom, r.nextTo)],
      ['Adjust', '', () => startSelection(r.from, r.to)],
      [on ? 'Restore' : 'Cut', on ? '' : 'off', () => change((s) => { s.accepted = on ? s.accepted.filter((k) => !same(k, r.from)) : [...s.accepted, r.from]; })]);
  }));
  drawSelection();
  $('manualList').replaceChildren(...S.manual.map((m, i) => row(`${clockText(m[0])} to ${clockText(m[1])}`, 'cut by you',
    ['Restore', '', () => change((s) => { s.manual.splice(i, 1); })])));

  choose('zoomMode', S.zoomMode); choose('zoomStyle', S.zoomStyle);
  $('amount').value = S.amount; $('amountV').textContent = `${S.amount}%`;
  $('focus').value = S.focus; $('focusV').textContent = S.focus <= 25 ? 'top' : S.focus >= 75 ? 'bottom' : S.focus < 45 ? 'face' : 'middle';
  $('sentenceList').replaceChildren(...spans.map((s, i) => row(s.text || `${i + 1}. ${clockText(s.from)} to ${clockText(s.to)}`, `${s.text ? `${clockText(s.from)} to ${clockText(s.to)}, ` : ''}${s.on ? `zooms ${S.amount}%` : 'no zoom'}`,
    ['Play', '', () => { P.stop(); P.pos = s.from; P.start(s.to); }],
    [s.on ? 'Zoom on' : 'Zoom off', s.on ? 'on' : '', () => change((c) => {
      const mine = (k) => { const o = D.srcToOut(k, keep); return o >= s.from && o < s.to; };
      c.flips = c.flips.some(mine) ? c.flips.filter((k) => !mine(k)) : [...c.flips, s.key];
    })])));

  choose('ratio', S.shape); choose('fill', S.fill ? 1 : 0); $('move').value = S.move;
  $('shape').textContent = S.shape === 'original' ? 'Shape' : `Shape ${S.shape}`;
  $('fitting').hidden = S.shape === 'original'; $('moveRow').hidden = !S.fill;
  drawScript(); drawTextTabs(); layoutFrame();

  choose('size', S.size);
  const [w, h] = outputSize(view(), S.size, S.shape, S.fill);
  $('exportNote').textContent = `${w} × ${h}, ${V.fps} frames per second, ${clockText(total)} long. Keep the app open while it saves.`;
  drawWaveBase(); drawWave();
}

/** Moves the ends of a take and spreads its words over the new length. */
function retime(take, from, to) {
  const k = (to - from) / (take.to - take.from), move = (t) => from + (t - take.from) * k;
  take.words = take.words.map(([n, a, b]) => [n, move(a), move(b)]);
  take.from = from; take.to = to;
}

function drawScript() {
  const { text, language, lines, takes } = S.script, box = $('scriptText'), pack = !phone || phone.packReady();
  choose('language', language);
  if (document.activeElement !== box) box.value = text;
  $('packBox').hidden = pack; $('transcribe').hidden = !pack; $('packRemove').hidden = !phone || !pack;
  $('transcribe').textContent = S.script.heard ? 'Transcribe again' : 'Transcribe';
  $('scriptMatch').hidden = !text.trim();
  const learned = Object.keys(spellings()).length;
  $('forget').hidden = !learned; $('forget').textContent = `Forget ${learned} learned ${learned === 1 ? 'spelling' : 'spellings'}`;
  if (S.script.heard) return drawHeard();
  const heard = new Set(takes.map((t) => t.line)), missing = lines.length - heard.size;
  $('scriptNote').textContent = !takes.length ? '' : `${heard.size} of ${lines.length} sentences found.${missing ? ' The ones not found may have been left out or said differently.' : ''} Press Play to check. If a sentence starts at the wrong place, go to where it starts and press Starts here.`;
  const rows = [];
  lines.forEach((l, k) => {
    if (!heard.has(k)) return rows.push([k, row(l, 'not found in the video')]);
    takes.forEach((t, i) => {
      if (t.line !== k) return;
      const count = takes.filter((u) => u.line === k).length;
      rows.push([k, row(l, `${clockText(D.srcToOut(t.from, keep))}${count > 1 ? `, take ${takes.slice(0, i + 1).filter((u) => u.line === k).length} of ${count}` : ''}`,
        ['Play', '', () => hear(t.from - 0.06, t.to + 0.1)],
        ['Starts here', '', () => {
          const at = D.outToSrc(P.pos, keep);
          if (at >= t.to - 0.2 || (i && at <= takes[i - 1].from + 0.2)) return toast('Go to where this sentence starts first, between the sentences around it.');
          change((s) => { const all = s.script.takes; retime(all[i], at, all[i].to); if (i && all[i - 1].to > at) retime(all[i - 1], all[i - 1].from, at); });
        }])]);
    });
  });
  $('scriptList').replaceChildren(...rows.map((r) => r[1]));
}

const spellings = () => remembered('spellings')?.[S.script.language] || {};
/** A corrected word is spelled that way from now on. Only spellings count, not a different word put in its place. */
function learn(pairs) {
  const all = remembered('spellings') || {}, mine = (all[S.script.language] ??= {});
  const bare = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  for (const [from, to] of pairs.map((p) => p.map(bare))) {
    const key = from.toLowerCase();
    if (key.length < 4 || !to || key === to.toLowerCase() || alike(skeleton(from), skeleton(to)) < 0.5) continue;
    for (const k of Object.keys(mine)) if (mine[k].toLowerCase() === key) mine[k] = to;
    mine[key] = to;
    for (const k of Object.keys(mine)) if (k === mine[k].toLowerCase()) delete mine[k];   // changed back
  }
  remember('spellings', all);
}

let editing = null;                                                        // the line that is being corrected
function drawHeard() {
  const { lines, takes, notes } = S.script, total = notes.filter((n) => n?.script).length;
  $('scriptNote').textContent = takes.length
    ? `Check the lines and press Edit to correct one. ${total ? `Your script was used for ${total} of ${takes.length} lines.` : S.script.text.trim() ? 'None of it sounded like your script, so your script was not used.' : 'Your corrections are remembered for the next video.'}`
    : 'No speech was heard in this video.';
  if (editing !== null && document.activeElement?.closest?.('.edit')) return;   // do not take the line away while typing
  $('scriptList').replaceChildren(...takes.map((t) => {
    if (editing === t.line) return editRow(t);
    const li = row(lines[t.line], clockText(D.srcToOut(t.from, keep)), ['Play', '', () => hear(t.from - 0.06, t.to + 0.1)], ['Edit', '', () => { editing = t.line; draw(); $('scriptList').querySelector('.edit input')?.focus(); }]);
    const swapped = notes[t.line]?.swapped;
    if (swapped?.length) { const m = document.createElement('mark'); m.textContent = ` From your script. The app heard: ${swapped.join(', ')}`; li.querySelector('small').append(m); }
    return li;
  }));
}
function editRow(take) {
  const li = document.createElement('li'), input = document.createElement('input'), pair = document.createElement('div');
  li.className = 'edit'; pair.className = 'pair'; input.value = S.script.lines[take.line]; input.setAttribute('aria-label', 'Correct this line'); input.enterKeyHint = 'done';
  const button = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.addEventListener('click', fn); pair.append(b); };
  const close = () => { input.blur(); editing = null; };
  const store = () => { const v = input.value; close(); correct(take.line, v); };
  button('Hear it', '', () => hear(take.from - 0.06, take.to + 0.1));
  button('Cancel', '', () => { close(); draw(); });
  button('Save line', 'go', store);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') store(); });
  li.append(input, pair);
  return li;
}
/** Puts the corrected text in a line. An empty line is taken out of the subtitles. */
function correct(line, value) {
  const now = value.trim().replace(/\s+/g, ' ');
  if (now === S.script.lines[line]) return draw();
  const take = S.script.takes.find((t) => t.line === line), old = wordsOf(S.script.lines[line]);
  const { words, changed } = now ? retype(take.words.map(([k, from, to]) => ({ text: old[k], from, to })), now) : { words: [], changed: [] };
  learn(changed);
  change((s) => {
    const mine = s.script.takes.findIndex((t) => t.line === line), before = (key) => key.startsWith(`#${line}|`);
    const moved = new Map(words.map((w, k) => [wordKey(s.script, line, w.was), wordKey(s.script, line, k)]));
    s.chosen = s.chosen.flatMap((c) => (before(c) ? moved.get(c) || [] : c));
    s.punchPlaces = Object.fromEntries(Object.entries(s.punchPlaces).flatMap(([c, p]) => (before(c) ? (moved.has(c) ? [[moved.get(c), p]] : []) : [[c, p]])));
    s.script.lines[line] = now; s.script.notes[line] = { ...s.script.notes[line], swapped: [] };
    if (now) s.script.takes[mine].words = words.map((w, k) => [k, w.from, w.to]); else s.script.takes.splice(mine, 1);
  });
}

// The speech engine is on the Android side: one piece goes in, onHeard brings its text back.
const listening = new Map();
let piece = 0;
window.onHeard = ({ id, text, lang, error }) => { const w = listening.get(id); listening.delete(id); error ? w?.no(new Error(error)) : w?.ok({ text, lang }); };
const listen = (data, languages) => new Promise((ok, no) => {
  listening.set(++piece, { ok, no });
  const id = piece;
  b64(new Uint8Array(data.buffer)).then((s) => phone.hear(id, s, languages), no);
});
// People who speak Kokni or Hindi say whole sentences in English too, so each piece may be either. The engine does not
// know Kokni; its Hindi is much better than its Marathi, and comes closer.
const MAYBE = { kokni: 'hi,en', hindi: 'hi,en', english: 'en' };

async function transcribe() {
  $('scriptText').blur();
  if (!phone?.hear) return toast('Transcribing works in the Android app.');
  if (!keep.length) return toast('Everything is cut. Lower a setting or press Undo.');
  const { text, language } = S.script, edit = keep, mine = V;
  let stopped = false;
  const stop = () => { stopped = true; busy('Stopping…'); };
  P.stop(); phone.awake(true); busy('Getting ready to listen…', stop);
  try {
    const pcm = D.cutAudio(sound().pcm, edit), { parts } = await run('cutUp', { pcm }), heard = [];
    for (const { from, to, data } of parts) {
      busy(`Writing down what you say… ${clockText(from)} of ${clockText(D.totalOf(edit))}`, stop); tick(from / D.totalOf(edit));
      heard.push({ from, to, ...await listen(data, MAYBE[language]) });
      if (stopped || V !== mine) return;
    }
    busy('Placing every word…');
    const pauses = edit.slice(1).map(([from], k) => ({ at: D.srcToOut(from, edit), length: from - edit[k][1] }));
    const { lines } = await run('transcript', { pcm, heard, script: text, language, fixes: spellings(), pauses }, tick);
    // From the edited sound back to the original video, inside the part where the word begins.
    const place = (w) => {
      const mid = D.outToSrc((w.from + w.to) / 2, edit), [a, b] = edit.find(([x, y]) => mid >= x && mid < y) || edit[edit.length - 1];
      const start = D.srcToOut(a, edit), at = (t) => Math.min(b, Math.max(a, a + t - start));
      return [at(w.from), Math.max(at(w.to), at(w.from) + 0.02)];
    };
    editing = null;
    change((s) => {
      s.chosen = []; s.punchPlaces = {}; s.subs = true;
      s.script = {
        text, language, heard: true, lines: lines.map((l) => l.words.map((w) => w.text).join(' ')), notes: lines.map(({ script, swapped }) => ({ script, swapped })),
        takes: lines.map((l, line) => { const words = l.words.map((w, k) => [k, ...place(w)]); return { line, from: words[0][1], to: words[words.length - 1][2], part: 1, score: 0, words }; }),
      };
    });
    if (language !== 'english' && heard.every((h) => h.lang === 'en')) toast('This video sounds like English. Choose English and transcribe again if so.');
  } catch (e) { console.error(e); toast(`The video could not be transcribed: ${e.message}`); }
  finally { phone.hearDone(); busy(); phone.awake(false); }
}

/** News about the speech pack from the Android side. */
window.onPack = ({ part, ready, error }) => {
  if (part !== undefined) { phone.awake(true); if ($('busy').hidden || !part) busy('Setting up the speech pack. This takes a minute or two…'); tick(part); return; }
  phone.awake(false); busy();
  if (error) toast(`The speech pack could not be set up: ${error}. Check that the download finished, then choose the file again.`);
  else toast(ready ? 'Transcribing is ready. You can delete the downloaded file now.' : 'The speech pack was removed.');
  if (V) draw();
};

async function matchScript() {
  $('scriptText').blur();
  const { text, language } = S.script;
  if (!text.trim()) return toast('Paste your script or open a .txt file first.');
  P.stop(); phone?.awake(true); busy('Matching your script to the video…');
  try {
    const { lines, takes } = await run('match', { ...sound(), text, language }, tick);
    change((s) => { s.script = { text, language, heard: false, lines, takes, notes: [] }; });
    if (!takes.length) toast('No sentence of the script was found in this video.');
  } catch (e) { console.error(e); toast(`The script could not be matched: ${e.message}`); }
  finally { busy(); phone?.awake(false); }
}

/** Reads a .txt file, also the UTF-16 kind that Windows Notepad can save. */
async function readText(file) {
  const b = new Uint8Array(await file.arrayBuffer());
  const kind = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(kind).decode(b);
}

// ---------------------------------------------------------------- opening a video
async function load(file) {
  phone?.awake(true);
  try {
    $('startMsg').textContent = '';
    busy('Opening the video…');
    const src = await openVideo(file);
    busy('Reading the sound…');
    const raw = await readAudio(src, tick);
    busy('Finding pauses…');
    const { db, peaks, lufs } = await run('analyse', { pcm: raw });
    let peak = 0;
    for (const v of raw) if (Math.abs(v) > peak) peak = Math.abs(v);
    if (peak < 0.001) throw new Error('The sound in this video is silent, so there are no pauses to find.');
    if (V) { URL.revokeObjectURL(V.url); V.input.dispose(); }
    V = { ...src, file, raw, db, peaks, lufs, peak, cleaned: {}, repeats: [], url: URL.createObjectURL(file) };
    S = defaults(); history = []; W.span = V.duration; W.from = 0;
    S.subSize = usualSize(V);                               // the sample's size; tall videos need larger letters
    await Promise.all(FONTS.map((f) => document.fonts.load(f, 'Aaअ'))); sel = null; keep = []; P.pos = 0; P.original = false;
    $('start').hidden = true; $('editor').hidden = false; $('done').hidden = true;
    picture.open(V.url);
    openTab('noise');
    refresh();
    busy();
    await lookForRepeats();
  } catch (e) {
    console.error(e);
    busy();
    (V ? toast : (m) => { $('startMsg').textContent = m; })(e.message || 'This video could not be opened.');
  } finally { phone?.awake(false); }
}

async function lookForRepeats() {
  const mine = V, limit = S.likeness;
  V.repeatsBusy = true; draw();
  try {
    const found = await run('repeats', { pcm: V.raw, db: V.db, limit });
    if (V !== mine || S.likeness !== limit) return;
    V.repeats = found;
  } catch (e) { toast(e.message); }
  V.repeatsBusy = false;
  refresh();
}

async function ensureClean(strength) {
  if (V.cleaned[strength]) return true;
  P.stop(); phone?.awake(true);
  busy('Cleaning the sound on your phone…');
  try { V.cleaned = { [strength]: await run('clean', { pcm: V.raw, strength }, tick) }; return true; }
  catch (e) { console.error(e); toast(`The sound could not be cleaned: ${e.message}`); return false; }
  finally { busy(); phone?.awake(false); }
}

// ---------------------------------------------------------------- saving
const b64 = (bytes) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error);
  r.readAsDataURL(new Blob([bytes]));
});

async function save() {
  if (!keep.length) return toast('Everything is cut. Lower a setting or press Undo.');
  P.stop(); $('done').hidden = true;
  const stop = new AbortController(), name = `MobileReelStudio_${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_')}.mp4`;
  busy('Saving your video… 0%', () => stop.abort());
  phone?.awake(true);
  const started = performance.now();
  try {
    let target;
    if (phone) {
      const check = (r) => { if (r) throw new Error(r); };
      check(phone.begin());
      target = new StreamTarget(new WritableStream({
        async write({ data, position }) {                                  // the header is written last, at the start of the file
          for (let i = 0; i < data.length; i += 1 << 20) check(phone.write(String(position + i), await b64(data.subarray(i, i + (1 << 20)))));
        },
      }), { chunked: true, chunkSize: 4 << 20 });
    } else target = new BufferTarget();
    await exportVideo({
      src: V, pcm: sound().pcm, keep, plan, zoomStyle: S.zoomStyle, focusY: S.focus / 100, short: S.size, shape: S.shape, fill: S.fill, move: S.move / 100, turn: S.turn, text, target, signal: stop.signal,
      onProgress: (p) => {
        const left = (performance.now() - started) / p * (1 - p) / 1000;
        $('busyMsg').textContent = `Saving your video… ${Math.round(p * 100)}%${p > 0.05 ? `, about ${left < 60 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`;
        tick(p);
      },
    });
    if (phone) {
      busy('Adding it to your gallery…');
      await new Promise((ok) => setTimeout(ok, 50));
      const r = phone.finish(name);
      if (r) throw new Error(r);
      $('doneMsg').textContent = 'Saved to your gallery, in the MobileReelStudio album.';
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([target.buffer], { type: 'video/mp4' })); a.download = name; a.click();
      $('doneMsg').textContent = 'Saved to your downloads.';
    }
    $('share').hidden = !phone; $('done').hidden = false;
  } catch (e) {
    phone?.discard();
    if (e.name !== 'AbortError') { console.error(e); toast(`The video could not be saved: ${e.message}`); }
  } finally { busy(); phone?.awake(false); }
}

// ---------------------------------------------------------------- controls
// The order of work. Shape is not a step; it opens from its own button.
const STEPS = [['noise'], ['pauses', 'Remove pauses'], ['repeats', 'Remove repeats'], ['subs', 'Subtitles'], ['punch', 'Punch words'], ['zoom', 'Zoom'], ['export', 'Save']];
let tab = 'noise';
function openTab(name) {
  if (sel && name !== 'repeats') $('selCancel').click();
  tab = name;
  for (const s of document.querySelectorAll('#panels > section')) s.hidden = s.dataset.tab !== name;
  for (const b of $('tabs').children) b.setAttribute('aria-current', String(b.dataset.tab === name));
  const next = STEPS[STEPS.findIndex(([n]) => n === name) + 1];
  $('next').hidden = name === 'shape' || !next; if (next) $('next').textContent = `Next: ${next[1]}`;
  $('panels').scrollTop = 0;
}
const onChoice = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) fn(b.dataset.v); });
/** One undo step per drag, however many small moves it has. */
function onSlide(id, fn) {
  let fresh = true;
  $(id).addEventListener('input', () => { change((s) => fn(s, Number($(id).value)), { undo: fresh }); fresh = false; });
  $(id).addEventListener('change', () => { fresh = true; });
}
$('pick').onclick = () => $('file').click();
$('close').onclick = () => { P.stop(); $('file').click(); };
$('file').onchange = () => { const f = $('file').files[0]; $('file').value = ''; if (f) load(f); };
$('play').onclick = () => { if (P.playing) { P.stop(); P.show(true); } else P.start(); };
$('undo').onclick = async () => {
  const last = history.pop(), sens = S.likeness;
  if (last.clean && !(await ensureClean(last.strength))) return;
  S = last; if (!S.clean) P.original = false;
  refresh(); if (S.likeness !== sens) lookForRepeats();
};
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) openTab(b.dataset.tab); };
$('cleanOn').onchange = async (e) => {
  const on = e.target.checked;
  if (on && !(await ensureClean(S.strength))) { e.target.checked = false; return; }
  P.original = false; change((s) => { s.clean = on; });
};
onChoice('strength', async (v) => { if (S.clean && !(await ensureClean(v))) return; change((s) => { s.strength = v; }); });
$('compare').onclick = () => { P.original = !P.original; P.load(P.pos); if (!P.playing) P.start(); draw(); };
onChoice('preset', (v) => change((s) => { s.preset = v; Object.assign(s, D.CUT_PRESETS[v]); }));
onSlide('minSilence', (s, v) => { s.minSilence = v; s.preset = 'Custom'; });
onSlide('pad', (s, v) => { s.pad = v; s.preset = 'Custom'; });
onSlide('offset', (s, v) => { s.offsetDb = v; });
onChoice('sens', (v) => { change((s) => { s.likeness = Number(v); }); lookForRepeats(); });
$('cutAll').onclick = () => change((s) => { s.accepted = repeats.map((r) => r.from); });
$('stretch').oninput = () => {
  const span = V.duration * (minSpan() / V.duration) ** ($('stretch').value / 100);
  look((sel ? (sel[0] + sel[1]) / 2 : D.outToSrc(P.pos, P.parts)) - span / 2, span);
};
$('select').onclick = () => {
  const at = Math.min(D.outToSrc(P.pos, P.parts), V.duration - 0.5);
  startSelection(at, at + 2);
};
$('selHear').onclick = () => hear(...sel);
$('selWithout').onclick = () => hear(sel[0] - 1.5, sel[0], sel[1], sel[1] + 1.5);
$('selCancel').onclick = () => { P.stop(); sel = null; draw(); drawWaveBase(); drawWave(); };
$('selCut').onclick = () => {
  const [a, b] = sel;
  P.stop(); sel = null;
  change((s) => {
    // This cut takes the place of a suggested one that it touches.
    s.accepted = s.accepted.filter((k) => !repeats.some((q) => same(q.from, k) && q.to > a && q.from < b));
    s.manual.push([a, b]);
  });
  P.seek(D.srcToOut(a, keep));
};
onChoice('zoomMode', (v) => change((s) => { s.zoomMode = v; s.flips = []; }));
onChoice('zoomStyle', (v) => change((s) => { s.zoomStyle = v; }));
onSlide('amount', (s, v) => { s.amount = v; });
onSlide('focus', (s, v) => { s.focus = v; });
onChoice('size', (v) => change((s) => { s.size = Number(v); }));
$('goSubs').onclick = () => openTab('subs');
$('transcribe').onclick = transcribe;
$('packGet').onclick = () => { const e = phone.packGet(); toast(e ? `The download could not be opened: ${e}` : 'When the download has finished, come back and press Choose the file.'); };
$('packOpen').onclick = () => { const e = phone.packOpen(); if (e) toast(`The file could not be chosen: ${e}`); };
$('packRemove').onclick = () => phone.packRemove();
$('forget').onclick = () => { const all = remembered('spellings') || {}; delete all[S.script.language]; remember('spellings', all); draw(); };
$('next').onclick = () => openTab(STEPS[STEPS.findIndex(([name]) => name === tab) + 1][0]);
// Correcting a line needs the room of the video too, like typing the script.
$('scriptList').addEventListener('focusin', (e) => { if (e.target.matches('.edit input')) { clearTimeout(typing); document.body.classList.add('typing'); } });
$('scriptList').addEventListener('focusout', (e) => { if (e.target.matches('.edit input')) typing = setTimeout(() => document.body.classList.remove('typing'), 300); });
$('subsOn').onchange = (e) => change((s) => { s.subs = e.target.checked; });
for (const id of ['subSize', 'subCount', 'punchSize']) onSlide(id, (s, v) => { s[id] = v; });
onChoice('subPlain', (v) => change((s) => { s.subPlain = v === '1'; }));
onChoice('punchEach', (v) => change((s) => { s.punchEach = v === '1'; }));
$('resetPlaces').onclick = () => change((s) => { s.subAt = { ...HOME.sub }; s.punchAt = { ...HOME.punch }; s.punchPlaces = {}; });
$('text').onpointerdown = startDrag; $('text').onpointermove = moveDrag;
$('text').onpointerup = $('text').onpointercancel = endDrag;
$('rotate').onclick = () => change((s) => {
  const usual = s.subSize === usualSize(view());
  s.turn = (s.turn + 1) % 4;
  if (usual) s.subSize = usualSize(turned(V, s.turn));
});
$('shape').onclick = () => openTab('shape');
onChoice('ratio', (v) => change((s) => { s.shape = v; }));
onChoice('fill', (v) => change((s) => { s.fill = v === '1'; }));
onSlide('move', (s, v) => { s.move = v; });
onChoice('language', (v) => { remember('language', v); change((s) => { s.script.language = v; }); });
let typing;
$('scriptText').onfocus = () => { clearTimeout(typing); document.body.classList.add('typing'); };
// The video comes back a moment later, so the button being tapped does not move away under the finger.
$('scriptText').onblur = () => { typing = setTimeout(() => document.body.classList.remove('typing'), 300); };
$('scriptText').oninput = () => { S.script.text = $('scriptText').value; $('scriptMatch').hidden = !S.script.text.trim(); };
$('scriptOpen').onclick = () => $('textFile').click();
$('textFile').onchange = async () => {
  const f = $('textFile').files[0]; $('textFile').value = '';
  if (!f) return;
  if (f.size > 200000) return toast('This file is too large for a script. Choose a plain .txt file.');
  const text = await readText(f);
  change((s) => { s.script.text = text; });
};
$('scriptMatch').onclick = matchScript;
$('export').onclick = save;
$('share').onclick = () => phone?.share();
// Sound strip: tap to go there, two fingers to stretch it, one finger to slide it when stretched, red handles for a selection.
const fingers = new Map();
let grip = null;
const spot = (e) => { const r = $('wave').getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, px: r.width }; };
const goTo = (x) => P.seek(D.srcToOut(Math.min(V.duration - 0.001, Math.max(0, timeAt(x))), keep));
$('wave').onpointerdown = (e) => {
  $('wave').setPointerCapture(e.pointerId);
  const { x, px } = spot(e);
  fingers.set(e.pointerId, x);
  if (fingers.size > 1) {
    const [a, b] = fingers.values();
    grip = { kind: 'stretch', t: timeAt((a + b) / 2), apart: Math.max(0.05, Math.abs(a - b)), span: W.span };
    return;
  }
  const far = sel ? sel.map((t) => Math.abs(xOf(t) - x) * px) : [Infinity], i = far[1] < far[0] || (far[1] === far[0] && x > xOf(sel?.[1])) ? 1 : 0;
  if (far[i] < 26) { P.stop(); grip = { kind: 'handle', i, off: sel[i] - timeAt(x) }; }
  else if (W.span < V.duration * 0.99) grip = { kind: 'slide', x, from: W.from, moved: false };
  else { grip = { kind: 'scrub' }; goTo(x); }
};
$('wave').onpointermove = (e) => {
  if (!grip || !fingers.has(e.pointerId)) return;
  const { x, px } = spot(e);
  fingers.set(e.pointerId, x);
  if (grip.kind === 'stretch') {
    const [a, b] = fingers.values(), span = Math.min(V.duration, Math.max(minSpan(), grip.span * grip.apart / Math.max(0.05, Math.abs(a - b))));
    look(grip.t - (a + b) / 2 * span, span);
  } else if (grip.kind === 'handle') {
    const t = Math.min(V.duration, Math.max(0, timeAt(x) + grip.off));
    sel[grip.i] = grip.i ? Math.max(t, sel[0] + 0.05) : Math.min(t, sel[1] - 0.05);
    drawWaveBase(); drawWave(); drawSelection();
    picture.still(sel[grip.i]);                                            // the picture at the edge being moved
  } else if (grip.kind === 'slide') {
    if (Math.abs(x - grip.x) * px > 8) grip.moved = true;
    if (grip.moved) look(grip.from - (x - grip.x) * W.span, W.span);
  } else goTo(x);
};
$('wave').onpointerup = $('wave').onpointercancel = (e) => {
  if (!fingers.delete(e.pointerId)) return;
  if (grip?.kind === 'slide' && !grip.moved && e.type === 'pointerup') goTo(spot(e).x);
  grip = null;                                                             // after stretching, the finger that stays does nothing
};
new ResizeObserver(() => { if (V) { layoutFrame(); drawWaveBase(); drawWave(); } }).observe($('stage'));
window.onHide = () => { if (P.playing) { P.stop(); P.show(true); } };       // also called by Android when the app is left
document.addEventListener('visibilitychange', () => { if (document.hidden) window.onHide(); });
/** Android's Back button: true means the app dealt with it. */
window.onBack = () => {
  if (document.body.classList.contains('typing')) { document.activeElement.blur(); return true; }
  if (!$('busy').hidden) { if (!$('busyCancel').hidden) $('busyCancel').click(); return true; }
  if (P.playing) { P.stop(); return true; }
  if (sel) { $('selCancel').click(); return true; }
  return false;
};
if (!window.VideoEncoder || !window.AudioDecoder || !HTMLScriptElement.supports?.('importmap')) {
  $('pick').disabled = true;
  $('startMsg').textContent = 'This phone needs a newer Android System WebView. Update it in the Play Store, then open this app again.';
}

import * as D from './dsp.js';
import { drawBackdrop, outputSize, place, ratioOf, turned, turning } from './frame.js';
import { FONTS, current, drawText, punchPlan, subtitlePlan, wordKey, wordsOf } from './text.js';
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

// ---------------------------------------------------------------- the edit
// All cuts are kept in the original video's seconds, so any choice can be changed later without redoing others.
const HOME = { sub: { x: 0.5, y: 0.91 }, punch: { x: 0.5, y: 0.33 } };         // as in the sample video
const usualSize = ({ width, height }) => (width > height ? 3.6 : 5.2);
const defaults = () => ({
  clean: false, strength: 100, preset: 'Normal', ...D.CUT_PRESETS.Normal, offsetDb: -22,
  likeness: 0.7, accepted: [], manual: [], zoomMode: 'other', flips: [], zoomStyle: 'slow', amount: 15, focus: 35, size: 1080,
  turn: 0, shape: 'original', fill: true, move: 50, script: { text: '', language: 'kokni', lines: [], takes: [] },
  subs: true, subSize: 0, subCount: 4, subPlain: true, subAt: { ...HOME.sub },
  chosen: [], punchSize: 16, punchAt: { ...HOME.punch }, punchPlaces: {}, punchEach: false,
});
let S = defaults(), V = null;                                              // S: choices, V: the loaded video
let keep = [], plan = [], spans = [], repeats = [], text = null, history = [], markA = null;

const view = () => turned(V, S.turn);                                      // the video's size as it is shown
const same = (a, b) => Math.abs(a - b) < 0.3;
const activeRepeats = () => repeats.filter((r) => S.accepted.some((k) => same(k, r.from)));
const sound = () => (S.clean ? V.cleaned[S.strength] : { pcm: V.raw, db: V.db });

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
    this.pos = Math.max(this.pos, now);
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
let waveBase = null;
function drawWaveBase() {
  if (!$('wave').clientWidth) return;                                      // hidden while typing
  const c = $('wave'), k = devicePixelRatio || 1, w = c.width = Math.round(c.clientWidth * k), h = c.height = Math.round(c.clientHeight * k);
  waveBase = new OffscreenCanvas(w, h);
  const g = waveBase.getContext('2d'), db = sound()?.db || V.db, x = (t) => t / V.duration * w;
  const top = Math.max(-60, db.reduce((a, b) => Math.max(a, b), -60));
  g.fillStyle = '#2b3c38';
  for (const [a, b] of keep) g.fillRect(x(a), 0, x(b) - x(a), h);
  g.fillStyle = '#ffc247';
  for (const z of plan) for (const [a, b] of keepBetween(z.from, z.to)) g.fillRect(x(a), 0, x(b) - x(a), 4 * k);
  let o = 0;
  for (let px = 0; px < w; px++) {
    let m = -90;
    for (let i = Math.floor(px / w * db.length); i <= (px + 1) / w * db.length && i < db.length; i++) m = Math.max(m, db[i]);
    const t = (px + 0.5) / w * V.duration;
    while (o < keep.length && keep[o][1] < t) o++;
    g.fillStyle = o < keep.length && t >= keep[o][0] ? '#6fc7ae' : '#7d4038';
    const y = Math.max(1, (m - top + 45) / 45 * h * 0.8);
    g.fillRect(px, (h - y) / 2 + 2 * k, 1, y);
  }
  if (markA !== null) { g.fillStyle = '#e8705f'; g.fillRect(x(markA) - k, 0, 3 * k, h); }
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

function drawTextTab() {
  const ready = S.script.takes.length > 0;
  $('noText').hidden = ready; $('textTools').hidden = !ready;
  if (!ready) return;
  $('subsOn').checked = S.subs;
  for (const [id, unit] of [['subSize', '%'], ['subCount', ''], ['punchSize', '%']]) { $(id).value = S[id]; $(`${id}V`).textContent = `${S[id]}${unit}`; }
  choose('subPlain', S.subPlain ? 1 : 0); choose('punchEach', S.punchEach ? 1 : 0);
  $('punchNote').textContent = 'Tap the words that should show big and red. Words next to each other show together.';
  const heard = S.script.lines.filter((l, k) => S.script.takes.some((t) => t.line === k));
  $('wordList').replaceChildren(...[...new Set(heard)].map((line) => {
    const box = document.createElement('div');
    box.className = 'words';
    wordsOf(line).forEach((w, k) => {
      const b = document.createElement('button'), key = wordKey(line, k), on = S.chosen.includes(key);
      b.textContent = w; b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => {
        change((s) => { s.chosen = on ? s.chosen.filter((c) => c !== key) : [...s.chosen, key]; });
        const times = S.script.takes.filter((t) => S.script.lines[t.line] === line).flatMap((t) => t.words.filter((x) => x[0] === k)).map((x) => D.srcToOut((x[1] + x[2]) / 2, keep));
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
  if (!waveBase) return;
  const c = $('wave'), g = c.getContext('2d'), k = devicePixelRatio || 1;
  g.clearRect(0, 0, c.width, c.height); g.drawImage(waveBase, 0, 0);
  g.fillStyle = '#eef4f1'; g.fillRect(D.outToSrc(P.pos, P.parts) / V.duration * c.width - k, 0, 2 * k, c.height);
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
    ? `${n} likely ${n === 1 ? 'repeat' : 'repeats'} found. Press Hear to play both takes. Cut removes the earlier one and keeps the last.`
    : 'No repeats found. Try Find more, or cut a part yourself below.';
  $('cutAll').hidden = n < 2 || activeRepeats().length === n;
  $('repeatList').replaceChildren(...repeats.map((r) => {
    const on = S.accepted.some((k) => same(k, r.from));
    return row(r.text || `${clockText(r.from)} to ${clockText(r.to)}`, `${r.text ? `At ${clockText(r.from)}, ` : ''}${(r.to - r.from).toFixed(1)} s, ${on ? 'cut' : 'not cut'}`,
      ['Hear', '', () => hear(r.from, r.to, r.nextFrom, r.nextTo)],
      [on ? 'Restore' : 'Cut', on ? '' : 'off', () => change((s) => { s.accepted = on ? s.accepted.filter((k) => !same(k, r.from)) : [...s.accepted, r.from]; })]);
  }));
  $('markA').textContent = markA === null ? 'Start here' : `Start ${clockText(markA)}`;
  $('markB').disabled = markA === null;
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
  drawScript(); drawTextTab(); layoutFrame();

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
  const { text, language, lines, takes } = S.script, box = $('scriptText');
  choose('language', language);
  if (document.activeElement !== box) box.value = text;
  const heard = new Set(takes.map((t) => t.line)), missing = lines.length - heard.size;
  $('scriptNote').textContent = !takes.length
    ? 'The app finds each sentence of your script in the video. It then suggests cutting earlier takes, and zooms on real sentences. The Text tab uses it for subtitles and punch words.'
    : `${heard.size} of ${lines.length} sentences found.${missing ? ' The ones not found may have been left out or said differently.' : ''} Press Play to check. If a sentence starts at the wrong place, go to where it starts and press Starts here.`;
  $('scriptMatch').textContent = takes.length ? 'Match again' : 'Match to video';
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

async function matchScript() {
  $('scriptText').blur();
  const { text, language } = S.script;
  if (!text.trim()) return toast('Paste your script or open a .txt file first.');
  P.stop(); phone?.awake(true); busy('Matching your script to the video…');
  try {
    const { lines, takes } = await run('match', { ...sound(), text, language }, tick);
    change((s) => { s.script = { text, language, lines, takes }; });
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
    const { db, lufs } = await run('analyse', { pcm: raw });
    let peak = 0;
    for (const v of raw) if (Math.abs(v) > peak) peak = Math.abs(v);
    if (peak < 0.001) throw new Error('The sound in this video is silent, so there are no pauses to find.');
    if (V) { URL.revokeObjectURL(V.url); V.input.dispose(); }
    V = { ...src, file, raw, db, lufs, peak, cleaned: {}, repeats: [], url: URL.createObjectURL(file) };
    S = defaults(); history = [];
    S.subSize = usualSize(V);                               // the sample's size; tall videos need larger letters
    await Promise.all(FONTS.map((f) => document.fonts.load(f, 'Aaअ'))); markA = null; keep = []; P.pos = 0; P.original = false;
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
  try { V.cleaned = { [strength]: await run('clean', { pcm: V.raw, limit: strength }, tick) }; return true; }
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
function openTab(name) {
  for (const s of document.querySelectorAll('#panels > section')) s.hidden = s.dataset.tab !== name;
  for (const b of $('tabs').children) b.setAttribute('aria-current', String(b.dataset.tab === name));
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
onChoice('strength', async (v) => { if (S.clean && !(await ensureClean(Number(v)))) return; change((s) => { s.strength = Number(v); }); });
$('compare').onclick = () => { P.original = !P.original; P.load(P.pos); if (!P.playing) P.start(); draw(); };
onChoice('preset', (v) => change((s) => { s.preset = v; Object.assign(s, D.CUT_PRESETS[v]); }));
onSlide('minSilence', (s, v) => { s.minSilence = v; s.preset = 'Custom'; });
onSlide('pad', (s, v) => { s.pad = v; s.preset = 'Custom'; });
onSlide('offset', (s, v) => { s.offsetDb = v; });
onChoice('sens', (v) => { change((s) => { s.likeness = Number(v); }); lookForRepeats(); });
$('cutAll').onclick = () => change((s) => { s.accepted = repeats.map((r) => r.from); });
$('markA').onclick = () => { markA = D.outToSrc(P.pos, keep); draw(); };
$('markB').onclick = () => {
  const b = D.outToSrc(P.pos, keep), r = [Math.min(markA, b), Math.max(markA, b)];
  if (r[1] - r[0] < 0.1) return toast('Move to the end of the part first, then press End here.');
  markA = null; P.stop(); change((s) => { s.manual.push(r); });
};
onChoice('zoomMode', (v) => change((s) => { s.zoomMode = v; s.flips = []; }));
onChoice('zoomStyle', (v) => change((s) => { s.zoomStyle = v; }));
onSlide('amount', (s, v) => { s.amount = v; });
onSlide('focus', (s, v) => { s.focus = v; });
onChoice('size', (v) => change((s) => { s.size = Number(v); }));
$('goScript').onclick = () => openTab('script');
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
onChoice('language', (v) => change((s) => { s.script.language = v; }));
let typing;
$('scriptText').onfocus = () => { clearTimeout(typing); document.body.classList.add('typing'); };
// The video comes back a moment later, so the button being tapped does not move away under the finger.
$('scriptText').onblur = () => { typing = setTimeout(() => document.body.classList.remove('typing'), 300); };
$('scriptText').oninput = () => { S.script.text = $('scriptText').value; };
$('scriptOpen').onclick = () => $('textFile').click();
$('textFile').onchange = async () => {
  const f = $('textFile').files[0]; $('textFile').value = '';
  if (!f) return;
  if (f.size > 200000) return toast('This file is too large for a script. Choose a plain .txt file.');
  const text = await readText(f);
  change((s) => { s.script.text = text; });
  matchScript();
};
$('scriptMatch').onclick = matchScript;
$('export').onclick = save;
$('share').onclick = () => phone?.share();
const scrub = (e) => { const r = $('wave').getBoundingClientRect(); P.seek(D.srcToOut(Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * V.duration, keep)); };
$('wave').onpointerdown = (e) => { $('wave').setPointerCapture(e.pointerId); scrub(e); };
$('wave').onpointermove = (e) => { if (e.buttons) scrub(e); };
new ResizeObserver(() => { if (V) { layoutFrame(); drawWaveBase(); drawWave(); } }).observe($('stage'));
window.onHide = () => { if (P.playing) { P.stop(); P.show(true); } };       // also called by Android when the app is left
document.addEventListener('visibilitychange', () => { if (document.hidden) window.onHide(); });
/** Android's Back button: true means the app dealt with it. */
window.onBack = () => {
  if (document.body.classList.contains('typing')) { $('scriptText').blur(); return true; }
  if (!$('busy').hidden) { if (!$('busyCancel').hidden) $('busyCancel').click(); return true; }
  if (P.playing) { P.stop(); return true; }
  return false;
};
if (!window.VideoEncoder || !window.AudioDecoder || !HTMLScriptElement.supports?.('importmap')) {
  $('pick').disabled = true;
  $('startMsg').textContent = 'This phone needs a newer Android System WebView. Update it in the Play Store, then open this app again.';
}

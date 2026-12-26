import * as D from './dsp.js';
import { drawBackdrop, filterAt, outputSize, place, ratioOf, turned, turning } from './frame.js';
import { joinWords, lessons, readDesktop } from './words.js';
import { FONTS, current, saidAt, drawText, punchPlan, shift, spoken, subtitlePlan, wordKey, wordsOf } from './text.js';
import { alike, retype, roman, skeleton } from './transcript.js';
import { Picture } from './picture.js';
import { Timeline } from './timeline.js';
import { HOOK_FONTS, brightAt, drawHook, drawOutro, hookLength, hookSoundAt, introPhrases, typedPhrases } from './hook.js';
import { steadied } from './steady.js';
import { hookSound, useShutter } from './music.js';
import { dropProject, keepCard, keepPart, keepWork, keptPart, keptWork, newProject, projects, trimParts } from './keep.js';
import { openVideo, openSong, readAudio, exportVideo, cutOut, drawPerson, cutOutPainter, measureShake, layOf, thumbnails, isHeavy, lightCopy, BufferTarget, StreamTarget } from './export.js';

const $ = (id) => document.getElementById(id);
const phone = window.Phone;                                                // the Android side; absent in a browser
const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
/** Kokni and Hindi can also be put into English. That needs a second, larger speech pack. */
/** Which speech pack this needs: English speech, Kokni or Hindi as it is said, or put into English. */
const packOf = () => (toEnglish() ? 'translate' : S.script.language);
const toEnglish = () => S.script.language !== 'english' && S.script.into === 'english';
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

function busy(msg, cancel, label = 'Cancel') {
  $('busy').hidden = !msg;
  if (!msg) return;
  $('busyMsg').textContent = msg; $('busyBar').removeAttribute('value');
  $('busyCancel').hidden = !cancel; $('busyCancel').onclick = cancel || null; $('busyCancel').textContent = label;
}
const tick = (p) => { $('busyBar').value = p; };
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000); }

/** Small things kept between videos: the language, and spellings learned from corrections. */
const remembered = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.error(e); } };

/** The desktop app's own shutter sound, when the person has loaded it. */
const ownShutter = () => { const s = remembered('shutter'); if (s) try { useShutter(s); return true; } catch (e) { console.error(e); } return false; };
let shutterIn = ownShutter();

// ---------------------------------------------------------------- the edit
// All cuts are kept in the original video's seconds, so any choice can be changed later without redoing others.
const HOME = { sub: { x: 0.5, y: 0.91 }, punch: { x: 0.5, y: 0.33 } };         // as in the sample video
const usualSize = ({ width, height }) => (width > height ? 3.6 : 5.2);
const defaults = () => ({
  clean: false, strength: 'natural', preset: 'Normal', ...D.CUT_PRESETS.Normal, offsetDb: -22,
  steady: { on: false, strength: 'balanced' },
  likeness: 0.7, accepted: [], kept: [], manual: [], zoomMode: 'other', flips: [], zoomStyle: 'slow', amount: 15, focus: 35, size: 1080, mono: [],
  turn: 0, shape: 'original', fill: true, move: 50, script: { text: '', language: remembered('language') || 'kokni', into: remembered('into') || 'same', heard: false, lines: [], takes: [], notes: [] },
  subs: true, subSize: 0, subCount: 4, subPlain: true, subHot: 'color', subHotColor: '#FFD84A', subAt: { ...HOME.sub },
  chosen: [], punchSize: 16, punchAt: { ...HOME.punch }, punchPlaces: {}, punchEach: false, times: {},
  hook: { style: 'none', speed: 1, sound: 'shutter', volume: 60, seconds: 2.5, line: 47, color: '#A9D3DF', edits: {}, own: '' },
  outro: { preset: 'follow', text1: '', text2: '', seconds: 1.5, size: 1, dark: false, ...remembered('outro'), on: false },
  music: { id: null, name: '', duration: 0, level: 'balanced', start: 0, repeat: true },
});
let S = defaults(), V = null;                                              // S: choices, V: the loaded video
let hook = null, outro = null;                                             // the opening and the end card, ready to draw; null when off
let keep = [], plan = [], spans = [], repeats = [], text = null, history = [], undone = [], sel = null;

/** What takes the shake out, or null. */
const steady = () => (S.steady.on && !unsteadied && V?.steady?.[S.steady.strength]) || null;
let unsteadied = false;                                                    // looking at the picture as it was recorded
/** Draws the picture of a <video> as the finished video shows it, steadied and turned. */
const picturePainter = (v) => turning(steadied((g, ...r) => g.drawImage(v, ...r), steady(), v.shownAt ?? v.currentTime), S.turn);
/** Length of the finished video. The end card comes after the edit. */
const full = () => D.totalOf(keep) + (outro?.seconds || 0);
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

/** Notes the state before a change, for Undo. */
function noteUndo(before) { history.push(before); if (history.length > 50) history.shift(); undone = []; }
function change(fn, { undo = true } = {}) {
  if (undo) noteUndo(structuredClone(S));
  fn(S); refresh();
}
function planText() {
  text = {
    subs: S.subs ? subtitlePlan(S.script, keep, { count: S.subCount, plain: S.subPlain, times: S.times }) : [],
    punches: punchPlan(S.script, keep, S.chosen, S.punchPlaces, S.punchAt, S.times),
    subAt: S.subAt, subSize: S.subSize, punchSize: S.punchSize, hot: S.subHot === 'none' ? null : { style: S.subHot, color: S.subHotColor },
  };
}

const OUTROS = { follow: ['', 'follow'], mostly: ['mostly', 'kokni'], randomly: ['randomly', 'arsalan'] };
function planEnds() {
  const h = S.hook, o = S.outro, seconds = Math.min(h.seconds, D.totalOf(keep));
  hook = h.style === 'none' || !keep.length ? null : { style: h.style, speed: h.speed, seconds, line: h.line / 100, color: h.color, phrases: h.style !== 'intro' ? [] : S.script.takes.length ? introPhrases(spoken(S.script, keep), seconds, h.edits) : typedPhrases(h.own, seconds) };
  const [text1, text2] = OUTROS[o.preset] || [o.text1.trim(), o.text2.trim()];
  outro = o.on && keep.length ? { text1, text2, seconds: o.seconds, size: o.size, dark: o.dark } : null;
}

function refresh() {
  const at = D.outToSrc(P.pos, keep), after = outro && P.pos >= D.totalOf(keep) ? P.pos - D.totalOf(keep) : -1;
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
  planText(); planEnds(); keepSoon();
  P.load(outro && after >= 0 ? D.totalOf(keep) + Math.min(after, outro.seconds - 0.02) : D.srcToOut(at, keep));
  draw(); wantCutOut();
}

// ---------------------------------------------------------------- playing the edit
// The edited sound is the clock; the picture follows it over the cuts (see picture.js).
const picture = new Picture([$('video'), $('video2')], () => { drawSteady(); drawBack(); showOver(); });
const P = {
  pos: 0, playing: false, only: null, back: 0, node: null, ctx: null, until: null, original: false, backAt: 0, lineAt: 0,
  get parts() { return this.only || keep; },
  /** Length of what plays. */
  get length() { return this.only ? D.totalOf(this.only) : full(); },
  /** Is this moment on the end card? */
  get ended() { return !this.only && !!outro && this.pos >= D.totalOf(keep); },
  buffer() {
    if (!this.only && !this.original) {
      const key = soundKey();
      if (this.whole?.key === key) return this.whole.b;                    // changing a text does not change the sound
      return soundtrack().then((sides) => {
        const b = this.ctx.createBuffer(sides.length, sides[0].length, D.RATE);
        sides.forEach((x, c) => b.copyToChannel(x, c));
        this.whole = { key, b };
        return b;
      });
    }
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
    if (this.playing && this.buf && !this.only && !this.original && this.whole?.b === this.buf && this.whole.key === soundKey()) return;   // nothing that is heard or cut has changed: play on
    const was = this.playing || !!this.again;
    this.stop();
    this.buf = null;
    this.pos = Math.min(Math.max(0, pos), this.length);
    this.show(true);
    // While a slider moves there is a change for every step. The sound is made again once, after the last one.
    if (was) { this.again = setTimeout(() => this.start(), 250); showPlay(true); }
  },
  src() { return D.outToSrc(this.pos, this.parts); },
  async start(until = null) {
    clearTimeout(this.again); this.again = 0;
    if (!this.parts.length) return toast('Everything is cut. Lower a setting or press Undo.');
    if (this.playing) this.stop();
    songStop();
    this.ctx ??= new AudioContext({ sampleRate: D.RATE });
    this.ctx.resume(); this.waitFrom = 0;
    this.playing = true; showPlay(true);
    if (!this.buf) {
      const turn = this.turn = {};                                         // Stop, or another start, takes its place
      let made;
      try { made = await this.buffer(); } catch (e) { console.error(e); if (this.turn === turn) { this.stop(); toast(`The sound could not be made: ${e.message}`); } return; }
      if (this.turn !== turn) return;
      this.buf = made;
    }
    if (this.pos >= this.length - 0.05) this.pos = 0;
    this.until = until;
    this.node = this.ctx.createBufferSource();
    this.node.buffer = this.buf; this.node.connect(this.ctx.destination);
    this.t0 = this.ctx.currentTime + 0.05 - this.pos;
    this.node.start(this.ctx.currentTime + 0.05, this.pos);
    if (!this.ended) picture.start(this.parts, this.pos);
    this.loop();
  },
  stop() {
    clearTimeout(this.again); this.again = 0; this.turn = null;
    cancelAnimationFrame(this.raf);
    setTimeout(useLight);
    this.node?.stop(); this.node = null;
    if (this.only && this.playing) { this.only = null; this.buf = null; this.pos = this.back; if (sel) line.center((sel[0] + sel[1]) / 2); }
    picture.stop();
    this.playing = false;
    showPlay(false);
  },
  loop() {
    const now = this.ctx.currentTime - this.t0 - (this.ctx.outputLatency || 0);
    this.pos = Math.max(this.pos, now);
    const end = this.until ?? this.length;
    if (this.pos >= end) { this.pos = end; this.stop(); this.show(true); return; }
    this.show(false);
    this.raf = requestAnimationFrame(() => this.loop());
  },
  /** src: a moment of the original to look at while sliding, which may be one that is cut. */
  show(exact, src) {
    if (this.ended && !exact) { if (picture.playing) picture.stop(); this.pair(false); } else if (exact) picture.still(src ?? Math.min(D.outToSrc(this.pos, this.parts), V.duration - 0.03)); else this.pair(picture.follow(this.parts, this.pos));
    if (picture.front !== steadyOf) drawSteady();                          // the two copies of the video changed places
    const z = this.only ? 1 : D.zoomAt(plan, this.pos, S.zoomStyle), pic = $('pic');
    pic.style.transformOrigin = `50% ${S.focus}%`;
    pic.style.transform = z === 1 ? '' : `scale(${z})`;
    const t = performance.now();
    // A phone screen can refresh 120 times a second. The picture needs that; the timeline does not.
    const calm = !this.playing || t - this.lineAt > 30;
    if (t - this.backAt > 100) { this.backAt = t; drawBack(); }              // the blurred edges can change more slowly
    showText(); showOver();
    if (!calm) return;
    this.lineAt = t;
    $('now').textContent = clockText(this.pos);
    if (src === undefined && (this.playing || !sel)) here();
    line.draw();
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

/** Everything that is heard in the finished video, left and right. Preview and saved video both use this. */
let mixer = null, mixId = 0;
const mixing = new Map();
function mixWorker() {
  if (mixer) return mixer;
  mixer = new Worker('mixwork.js', { type: 'module' });
  mixer.onmessage = ({ data }) => { const w = mixing.get(data.id); mixing.delete(data.id); data.error ? w.no(new Error(data.error)) : w.ok(data.sides); };
  mixer.onerror = (e) => { for (const w of mixing.values()) w.no(new Error(e.message || 'the mixing stopped')); mixing.clear(); mixer = song = null; };
  return mixer;
}
/** Two times the same text here means the same sound. */
const soundKey = () => JSON.stringify([V.url, S.clean && S.strength, keep, full(), S.music, !!song, hook && S.hook.sound !== 'none' ? [S.hook.sound, S.hook.volume, hookSoundAt(hook), shutterIn] : 0]);
function soundtrack() {
  const voice = D.cutAudio(sound()?.pcm || V.raw, keep), seconds = full(), music = S.music.id && song ? { level: S.music.level, repeat: S.music.repeat } : null;
  const effect = (hook && S.hook.sound !== 'none' ? { sides: hookSound(S.hook.sound), at: hookSoundAt(hook), volume: S.hook.volume / 100 } : null);
  return new Promise((ok, no) => { mixing.set(++mixId, { ok, no }); mixWorker().postMessage({ id: mixId, voice, seconds, music, hook: effect }, [voice.buffer]); });
}

// ---------------------------------------------------------------- drawing
const showPlay = (on) => { $('play').innerHTML = icon(on ? 'pause' : 'play'); $('play').setAttribute('aria-label', on ? 'Pause' : 'Play'); };
let tool = null, pick = null;                                              // the open sheet, and the text chosen on the timeline
const WHOLE = ['pauses', 'repeats'];                                       // these show the whole video, with the cut parts dark
let whole = null;
/** Puts the timeline where the player is. */
const here = () => { if (P.ended && !WHOLE.includes(tool)) line.at = P.pos; else line.center(P.src()); };
const line = new Timeline($('line'), () => ({ lane: WHOLE.includes(tool) ? whole : keep, keep, plan, peaks: V && (sound()?.peaks || V.peaks), text, sel, pick, thumbs: V.thumbs, turn: S.turn, tail: outro && !WHOLE.includes(tool) ? outro.seconds : 0, hook: WHOLE.includes(tool) ? 0 : hookLength(hook), mono: S.mono, song: S.music.id && !WHOLE.includes(tool) ? S.music.name : '' }), {
  touch() { if (P.playing) { P.stop(); P.show(true); } },
  song() { openTab('music'); },
  tap: (src) => tool === 'repeats' && selectTalk(src),
  slide(src, at) {
    if (outro && !WHOLE.includes(tool) && at >= D.totalOf(keep)) { P.pos = Math.min(at, full() - 0.02); return P.show(true); }
    P.pos = Math.min(D.srcToOut(src, keep), Math.max(0, D.totalOf(keep) - 0.02)); P.show(true, src);
  },
  stretched() { $('stretch').value = line.stretched * 100; },
  select(i, t) {
    sel[i] = i ? Math.max(t, sel[0] + 0.05) : Math.min(t, sel[1] - 0.05);
    line.draw(); drawSelection(); if (greying) drawMono(); picture.still(sel[i]);                   // the picture at the edge being moved
  },
  pick: choosePick,
  text({ kind, id, part }, by) {
    moving ??= { before: structuredClone(S), list: listOf(kind) };
    S.times = { ...moving.before.times };
    for (const [k, [a, b]] of Object.entries(shift(moving.list, id, part, by, D.totalOf(keep)))) S.times[k] = [D.outToSrc(a, keep), D.outToSrc(b - 1e-3, keep) + 1e-3];
    planText(); shown = ''; showText(); line.draw(); drawPick();
  },
  textDone() { if (!moving) return; noteUndo(moving.before); moving = null; refresh(); },
});
let moving = null;
const listOf = (kind) => (kind === 'sub' ? text.subs : text.punches);

/** Chooses a text on the timeline: it gets handles, and its own buttons take the place of the tools. */
function choosePick(p) {
  if (!p && !pick) return;
  pick = p;
  if (!p) $('toast').hidden = true;
  if (p && tool && !(tool === 'punch' && p.kind === 'punch')) openTab(null);
  draw();
  if (p && !remembered('movedText')) { remember('movedText', true); toast('Drag it to move it. Drag its white ends to change how long it stays.'); }
}
function drawPick() {
  const it = pick && listOf(pick.kind).find((x) => x.id === pick.id);
  if (!it) pick = null;
  const bar = pick && !tool;
  $('pickBar').hidden = !bar; $('tools').hidden = !!tool || !!bar;
  // The bars are equally high, so the timeline does not move away under the finger. The times go in the top line.
  $('length').replaceChildren(...(bar ? [`${(it.to - it.from).toFixed(1)} s`, small(` from ${clockText(it.from)}`)] : [minutes(full()), small(` was ${minutes(V.duration)}`)]));
  if (!bar) return;
  $('pickEdit').hidden = pick.kind !== 'sub' || !S.script.heard; $('pickOff').hidden = pick.kind !== 'punch'; $('pickUsual').disabled = !S.times[it.id];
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
  const still = $('steady'), sharp = devicePixelRatio || 1;
  still.hidden = !steady();
  still.style.width = `${p.w * w}px`; still.style.height = `${p.h * w / r}px`; still.style.left = `${p.x * w}px`; still.style.top = `${p.y * w / r}px`;
  still.width = Math.round(p.w * w * sharp); still.height = Math.round(p.h * w / r * sharp);
  drawSteady();
  const bare = p.w < 0.999 || p.h < 0.999, c = $('back');
  if (c.hidden === bare) c.hidden = !bare;
  const o = $('text'), k = devicePixelRatio || 1;
  o.width = Math.round(w * k); o.height = Math.round(w / r * k); shown = '';
  showText();
  const over = $('over'), fine = Math.min(2, k);
  over.width = Math.round(w * fine); over.height = Math.round(w / r * fine); overlaid = ''; showOver();
  c.width = 270; c.height = Math.round(270 / r);
  drawBack();
}
let shown = '', boxes = {};
/** Draws the subtitles and punch words for this moment, only when they change. */
function showText() {
  const c = $('text'), ok = text && !P.only && !P.ended && !(hook?.style === 'intro' && P.pos < hook.seconds);   // the intro has its own words
  const sub = ok && current(text.subs, P.pos), id = ok ? JSON.stringify([sub?.text, sub && text.hot && [text.hot, saidAt(sub, P.pos)], current(text.punches, P.pos), text.subAt, text.subSize, text.punchSize, c.width, c.height]) : '-';
  if (id === shown) return;
  shown = id;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  boxes = ok ? drawText(g, c.width, c.height, P.pos, text) : {};
  if (drag?.guide) { g.fillStyle = '#ffc247'; g.fillRect(c.width / 2 - 1, 0, 2, c.height); }
}

let steadyOf = null;
/**
 * The steadied picture. It is drawn once for every frame the video shows, with the correction for exactly that frame:
 * moving the video itself would be a frame early or late, and that looks like shaking.
 */
function drawSteady() {
  const c = $('steady'), v = steadyOf = picture.front;
  if (c.hidden || v.readyState < 2) return;
  const g = c.getContext('2d', { alpha: false });
  g.imageSmoothingQuality = 'high';
  picturePainter(v)(g, 0, 0, c.width, c.height);
}
for (const v of [$('video'), $('video2')]) {
  const shown = (_, { mediaTime }) => { v.shownAt = mediaTime; if (v === picture.front) drawSteady(); v.requestVideoFrameCallback(shown); };
  v.requestVideoFrameCallback(shown);
}

let shaking = null;
/** Measures the shake once for each video, and works out the smooth way for this strength. */
async function ensureSteady(strength) {
  if (V.steady?.[strength]) return true;
  P.stop(); phone?.awake(true);
  const stop = new AbortController(), mine = V;
  try {
    shaking ??= new Worker('steadywork.js', { type: 'module' });
    const answers = [];
    shaking.onmessage = ({ data }) => answers.shift().ok(data);
    shaking.onerror = (e) => { for (const a of answers.splice(0)) a.no(new Error(e.message || 'the measuring stopped')); };
    const ask = (what) => new Promise((ok, no) => { answers.push({ ok, no }); shaking.postMessage(what, what.pixels ? [what.pixels.buffer] : []); });
    if (!V.shake) {
      busy('Measuring the shake in every frame…', () => stop.abort());
      const from = performance.now();
      mine.shake = await measureShake(mine, ask, (p) => {
        const left = (performance.now() - from) / p * (1 - p) / 1000;
        $('busyMsg').textContent = `Measuring the shake in every frame… ${Math.round(p * 100)}%${p > 0.05 ? `, about ${left < 60 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`; tick(p);
      }, stop.signal);
      keepPart(mine.project, 'shake', signature(mine.file), mine.shake);
    }
    busy('Smoothing the movement…');
    mine.steady = { ...mine.steady, [strength]: await ask({ ...mine.shake, strength }) };
    return true;
  } catch (e) {
    shaking?.terminate(); shaking = null;
    if (e.name !== 'AbortError') { console.error(e); toast(`The video could not be made steady: ${e.message}`); }
    return false;
  } finally { busy(); phone?.awake(false); }
}

let overlaid = '';
/** Draws the hook and the end card over the picture, with the same functions as the saved video. */
function showOver() {
  if (!V) return;
  const c = $('over'), w = c.width, h = c.height, opening = !P.only && !P.ended && hook && P.pos < hookLength(hook), pic = $('pic');
  const filter = P.ended ? '' : filterAt(S.mono, P.src(), opening ? brightAt(hook, P.pos) : 1);
  if (pic.style.filter !== filter) { pic.style.filter = filter; $('frame').classList.toggle('grey', !!filter); }
  if (!opening && !P.ended && !overlaid) return;
  const g = c.getContext('2d');
  g.clearRect(0, 0, w, h);
  overlaid = opening || P.ended;
  if (P.ended) return drawOutro(g, w, h, P.pos - D.totalOf(keep), outro);
  if (!opening) return;
  const v = picture.front, masks = V.masks?.key === cutKey() ? V.masks.list : [], z = D.zoomAt(plan, P.pos, S.zoomStyle), p = place(view(), S.shape, S.fill, S.move / 100), t = v.shownAt ?? v.currentTime, box = [p.x * w, p.y * h, p.w * w, p.h * h];
  drawHook(g, w, h, P.pos, hook, masks.length && v.readyState >= 2
    ? () => drawPerson(g, w, h, masks, t, { z, x: w * (1 - z) * 0.5, y: h * (1 - z) * S.focus / 100 }, filter, (q) => picturePainter(v)(q, ...box), (q, c) => cutOutPainter(c, steady(), t, S.turn)(q, ...box)) : null);
}

// ---------------------------------------------------------------- the person cut out for the opening words
let cutter = null, cutting = null, cutTimer = 0;
/** The moments of the original video that the opening shows, at most 30 a second. */
function cutTimes() {
  const out = [], step = V.fps >= 50 ? 2 : 1;
  let left = Math.round(hook.seconds * V.fps) + 1;
  for (const [a, b] of keep) for (let i = Math.round(a * V.fps); i < Math.round(b * V.fps) && left > 0; i++, left--) if (left % step === 0) out.push((i + 0.5) / V.fps);
  return out;
}
const needsCut = () => hook?.style === 'intro' && hook.phrases.some((p) => p.text);
const cutKey = () => { const t = cutTimes(); return `${S.turn}|${t.length}|${t.reduce((s, x, i) => s + x * (i + 1), 0).toFixed(2)}`; };
/** Makes the cut-out a moment after the last change, while the person goes on working. */
function wantCutOut() {
  clearTimeout(cutTimer);
  if (!needsCut()) { if (cutting) cutting.stopped = true; return drawCut(); }
  const key = cutKey();
  if (V.masks?.key === key || (cutting?.key === key && !cutting.stopped)) return drawCut();
  if (cutting) cutting.stopped = true;
  cutTimer = setTimeout(() => cutOutNow(), 700);
  drawCut();
}
async function cutOutNow(onPart) {
  clearTimeout(cutTimer);
  if (!needsCut()) return;
  const key = cutKey(), mine = V;
  if (V.masks?.key === key) return;
  if (cutting?.key === key && !cutting.stopped) { cutting.onPart = onPart; return cutting.promise; }
  const before = cutting?.promise, job = { key, part: 0, stopped: false, onPart };
  if (cutting) cutting.stopped = true;
  cutting = job;
  const ask = (picture) => new Promise((ok, no) => {
    cutter ??= new Worker('cutout.js', { type: 'module' });
    cutter.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data.alpha));
    cutter.onerror = (e) => no(new Error(e.message || 'the cut-out stopped'));
    cutter.postMessage(picture, [picture.pixels.buffer]);
  });
  // It waits while the video plays, so the picture does not stop.
  const ready = async () => { while (P.playing && !job.stopped && V === mine) await new Promise((ok) => setTimeout(ok, 300)); return !job.stopped && V === mine; };
  job.promise = (async () => {
    try {
      await before;
      if (!(await ready())) return;
      const list = await cutOut(mine, S.turn, cutTimes(), ask, (p) => { job.part = p; job.onPart?.(p); drawCut(); }, ready);
      if (list && !job.stopped) mine.masks = { key, list };
    } catch (e) {
      console.error(e);
      if (!job.stopped) { mine.masks = { key, list: [] }; toast(`You could not be cut out of the picture, so the words stand in front of you: ${e.message}`); }
    } finally {
      if (cutting === job) cutting = null;
      if (V === mine) { drawCut(); if (!P.playing) showOver(); }
    }
  })();
  return job.promise;
}
function drawCut() {
  if (tool !== 'hook') return;
  $('hookNote').textContent = S.hook.style === 'none' ? 'An effect on the first moments of the video.'
    : S.hook.style === 'flash' ? 'A black frame, a warm flash and a few very bright frames that settle into your video.'
    : cutting && !cutting.stopped ? `Cutting you out of the first ${hook.seconds.toFixed(1)} s, so the words can stand behind you… ${Math.round(cutting.part * 100)}%`
    : V.masks?.list.length && V.masks.key === cutKey() ? 'The picture opens from a thin strip while your first words stand big behind you.'
    : 'The picture opens from a thin strip while your first words stand big behind you. You are cut out of the picture first, which takes a little while.';
}

// ---------------------------------------------------------------- the music
let song = null, songFile = null, solo = null;                        // the sound in use, the file it came from, and what is played on its own
const readSong = async (id) => {
  if (songFile?.id === id) return songFile;
  const answer = await fetch(`/music/${encodeURIComponent(id)}`);
  if (!answer.ok) throw new Error('it is no longer in the folder');
  const blob = await answer.blob(), open = await openSong(blob);
  if (songFile) { songFile.open.close(); URL.revokeObjectURL(songFile.url); }
  return (songFile = { id, open, url: URL.createObjectURL(blob) });
};
/** Makes sure the sound for these music choices is there. */
async function ensureSong({ id, start, name }) {
  const key = `${id}|${start}`;
  if (!id || song?.key === key) return true;
  P.stop(); songStop(); busy('Reading the song…');
  try { const { open } = await readSong(id); const sides = await open.read(start, V.duration + 5); mixWorker().postMessage({ sides }, sides.map((x) => x.buffer)); song = { key }; return true; }
  catch (e) { console.error(e); toast(`${name} could not be used: ${e.message}.`); return false; }
  finally { busy(); }
}
function songStop() { if (!solo) return; solo.pause(); solo = null; drawSongs(); }
/** Plays a song on its own, or stops it. */
async function songPlay(id, name, start = 0) {
  const was = solo?.song;
  P.stop(); songStop();
  if (was === id) return;
  try {
    const { url } = await readSong(id), a = new Audio(url);
    a.song = id; a.currentTime = start; a.onended = songStop; solo = a; drawSongs();
    await a.play();
  } catch (e) { if (e.name !== 'AbortError') { console.error(e); songStop(); toast(`${name} could not be played: ${e.message}.`); } }
}
let songs = {};
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function findSongs() {
  songs = phone?.musicList ? JSON.parse(phone.musicList()) : { error: 'music works in the Android app' };
  songs.files?.sort((a, b) => byName.compare(a.name, b.name));
}
window.onMusic = () => { findSongs(); drawSongs(); };
const title = (name) => name.replace(/\.[^.]+$/, '');
function drawSongs() {
  if (tool !== 'music') return;
  const { folder, files, error } = songs, find = $('musicFind').value.trim().toLowerCase(), found = (files || []).filter((f) => f.name.toLowerCase().includes(find));
  $('musicFolder').textContent = folder === undefined ? 'Choose your music folder' : 'Choose another folder';
  $('musicFolder').className = folder === undefined ? 'main' : 'wide';
  $('musicTitle').hidden = !files?.length; $('musicFind').hidden = !(files?.length > 8);
  $('musicNote').textContent = error ? `The folder could not be read: ${error}.` : folder === undefined ? 'Put your songs in one folder on the phone, for example a new folder inside Music, and choose it here once. Android does not allow the Download folder itself, but a folder inside it is fine.'
    : !files.length ? `There are no audio files in ${folder}.` : !found.length ? 'No song has that name.' : `${files.length} ${files.length === 1 ? 'song' : 'songs'} in ${folder}.`;
  $('musicFiles').replaceChildren(...found.map((f) => row(title(f.name), S.music.id === f.id ? 'in your video' : '',
    [solo?.song === f.id ? 'Stop' : 'Listen', '', () => songPlay(f.id, title(f.name))],
    [S.music.id === f.id ? 'Used' : 'Use', S.music.id === f.id ? 'on' : '', () => useSong(f)])));
  $('musicHear').lastChild.textContent = solo && solo.song === S.music.id ? 'Stop' : 'Hear the song';
}
async function useSong({ id, name }) {
  if (S.music.id === id) return;
  const next = { ...S.music, id, name: title(name), start: 0 };
  if (!(await ensureSong(next))) return;
  next.duration = songFile.open.duration;
  change((s) => { s.music = next; }); $('panels').scrollTop = 0;
}

let drag = null, justDragged = false;
function startDrag(e) {
  justDragged = false;
  const c = $('text'), r = c.getBoundingClientRect(), k = c.width / r.width, x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k, slack = 14 * k;
  const hit = ['punch', 'sub'].find((n) => boxes[n] && x > boxes[n].x - slack && x < boxes[n].x + boxes[n].w + slack && y > boxes[n].y - slack && y < boxes[n].y + boxes[n].h + slack);
  if (!hit) return;
  justDragged = true;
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
  if (moved) { noteUndo(before); refresh(); } else showText();
}

function drawTextTabs() {
  const { lines, takes } = S.script, ready = takes.length > 0;
  $('noText').hidden = ready; $('textTools').hidden = $('subTools').hidden = !ready;
  if (!ready) return;
  $('subsOn').checked = S.subs;
  for (const [id, unit] of [['subSize', '%'], ['subCount', ''], ['punchSize', '%']]) { $(id).value = S[id]; $(`${id}V`).textContent = `${S[id]}${unit}`; }
  choose('subHot', S.subHot); choose('subHotColor', S.subHotColor); $('subHotColor').hidden = S.subHot === 'none'; choose('subPlain', S.subPlain ? 1 : 0); choose('punchEach', S.punchEach ? 1 : 0);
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
        if (!on && times.length) {
          P.stop(); P.pos = Math.min(times[times.length - 1], D.totalOf(keep) - 0.05);
          const it = current(text.punches, P.pos);                         // show it straight away, ready to be moved
          pick = it ? { kind: 'punch', id: it.id } : null; P.show(true);
        }
      });
      box.append(b);
    });
    return box;
  }));
}

function drawBack() {
  const c = $('back'), v = picture.front;
  if (!c.hidden && v.readyState >= 2) drawBackdrop(c.getContext('2d'), c.width, c.height, picturePainter(v), view());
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

/** Selecting a part on the timeline, in the original video's seconds. */
let own = false, turnOf = 0;                                               // own: cutting a part yourself; turnOf: which repeat is shown
function startSelection(from, to) {
  P.stop();
  sel = [Math.max(0, from), Math.min(V.duration, to)];
  line.stretch(Math.min(Math.max(line.pps, 40), Math.max(10, line.c.clientWidth * 0.62 / (sel[1] - sel[0]))));   // both handles in view
  line.center((sel[0] + sel[1]) / 2);
  P.pos = D.srcToOut(sel[0], keep); P.show(true, sel[0]);
  $('stretch').value = line.stretched * 100;
  drawSelection();
}
/** Puts the two handles around the talking part at this moment. Returns false when there is nothing to select. */
function selectTalk(src) {
  if (sel && src > sel[0] && src < sel[1]) return false;                   // already selected: only go there
  const i = repeats.findIndex((r) => src >= r.from && src <= r.to);
  if (i >= 0) { showRepeat(i); return true; }                              // a suggested cut, or one to put back
  if (S.manual.some(([a, b]) => src >= a && src <= b)) return false;       // cut already
  const part = D.talkAt(sound()?.db || V.db, V.duration, src, S.offsetDb);
  if (!part) return false;
  // Not into what is cut already on either side
  const gone = [...S.manual, ...activeRepeats().map((r) => [r.from, r.to])];
  const from = Math.max(part[0], ...gone.filter(([, b]) => b <= src).map(([, b]) => b)), to = Math.min(part[1], ...gone.filter(([a]) => a >= src).map(([a]) => a));
  if (to - from < 0.1) return false;
  own = true; startSelection(from, to); draw();
  return true;
}
function drawSelection() {
  $('select').hidden = own; $('selecting').hidden = !own;
  if (own && sel) $('selNote').textContent = `${(sel[1] - sel[0]).toFixed(2)} s selected. Drag the two red handles to adjust it, or tap another talking part.`;
}
/** What was decided about a suggested repeat: cut, own (cut with moved edges), kept, or nothing yet. */
const decided = (r) => (S.accepted.some((k) => same(k, r.from)) ? 'cut' : S.manual.some(([a, b]) => r.to > a + 0.05 && r.from < b - 0.05) ? 'own' : S.kept.some((k) => same(k, r.from)) ? 'kept' : '');
/** Shows one suggested repeat at a time, with its cut on the timeline. */
function showRepeat(i) {
  own = false; sel = null;
  turnOf = Math.max(0, Math.min(repeats.length - 1, i));
  const r = repeats[turnOf];
  if (r && !['cut', 'own'].includes(decided(r))) startSelection(r.from, r.to);
  else if (r) { P.stop(); line.center((r.from + r.to) / 2); P.pos = D.srcToOut(r.to, keep); P.show(true, r.to); }
  draw();
}
function nextRepeat() {
  const open = (r) => !decided(r), after = repeats.findIndex((r, i) => i > turnOf && open(r)), any = repeats.findIndex(open);
  showRepeat(after >= 0 ? after : any >= 0 ? any : turnOf);
}
function drawRepeats() {
  const n = repeats.length, left = repeats.filter((r) => !decided(r)).length, r = repeats[Math.min(turnOf, n - 1)], state = r && decided(r);
  $('oneRepeat').hidden = !n || own;
  if (tool === 'repeats') $('sheetTitle').textContent = n && !own ? `Repeat ${Math.min(turnOf, n - 1) + 1} of ${n}` : 'Repeats';
  if (r) {
    $('repText').textContent = r.text || `${clockText(r.from)} to ${clockText(r.to)}`;
    const gone = state === 'cut' || state === 'own';
    $('repChoose').hidden = gone; $('repBack').hidden = !gone; $('repWithout').disabled = gone; $('repHear').disabled = gone;
    $('repKeep').setAttribute('aria-pressed', String(state === 'kept'));
    $('repPrev').disabled = turnOf < 1; $('repNext').disabled = turnOf >= n - 1;
  }
  $('repeatNote').hidden = own;
  $('repeatNote').textContent = V.repeatsBusy ? 'Looking for repeats…' : !n ? 'No repeats found. Try to find more below.'
    : !left ? 'You have checked all repeats.' : state === 'cut' || state === 'own' ? 'This take is cut. The later one stays.'
    : 'The earlier take is in the red box and the later one stays. Drag the red handles to adjust.';
  if (!V.repeatsBusy) $('repeatNote').textContent += ' Tap any talking part on the timeline to select it.';
  $('cutAll').hidden = left < 2 || own;
  const badge = $('tools').querySelector('[data-tab=repeats]');
  if (left) badge.dataset.count = left; else delete badge.dataset.count;
}

/** Black and white, sentence by sentence or for a part chosen on the timeline. Kept in the original video's seconds. */
const partOf = ({ from, to }) => [D.outToSrc(from + 1e-3, keep), D.outToSrc(to - 2e-3, keep) + 1e-3];
const inMono = (s) => { const [a, b] = partOf(s), real = (x, y) => D.srcToOut(y, keep) - D.srcToOut(x, keep); return S.mono.reduce((n, [x, y]) => n + Math.max(0, real(Math.max(a, x), Math.min(b, y))), 0) > real(a, b) / 2; };
function setMono(part, on) { change((s) => { s.mono = on ? D.addPart(s.mono, part, keep) : D.subtract(s.mono, [D.toEdges(part, keep)]); }); }
let greying = false;                                                       // choosing a part on the timeline
function drawMono() {
  $('monoSelect').hidden = greying; $('monoSelecting').hidden = !greying; $('monoList').hidden = greying; $('monoNote').hidden = greying;
  $('monoNone').hidden = greying || !S.mono.length;
  if (greying && sel) $('monoSel').textContent = `${(sel[1] - sel[0]).toFixed(2)} s selected. Drag the two red handles on the timeline to set where black and white starts and ends.`;
  $('monoList').replaceChildren(...spans.map((s, i) => {
    const on = inMono(s);
    return row(s.text || `${i + 1}. ${clockText(s.from)} to ${clockText(s.to)}`, s.text ? `${clockText(s.from)} to ${clockText(s.to)}` : '',
      ['Play', '', () => { P.stop(); P.pos = s.from; P.start(s.to); }],
      [on ? 'B&W' : 'Colour', on ? 'on' : '', () => { setMono(partOf(s), !on); if (!P.playing && !P.again) P.seek((s.from + Math.min(s.to, s.from + 1)) / 2); }]);
  }));
}

const minutes = (t) => `${Math.floor(Math.round(t) / 60)}:${String(Math.round(t) % 60).padStart(2, '0')}`;
/** The Hook, Outro and Music sheets. */
function drawEnds() {
  const h = S.hook, o = S.outro, m = S.music, heard = S.script.takes.length > 0;
  choose('hookStyle', h.style); choose('hookSpeed', h.speed); choose('hookSound', h.sound); choose('hookColor', h.color);
  $('hookBox').hidden = h.style === 'none'; $('introBox').hidden = h.style !== 'intro'; $('hookVolumeRow').hidden = h.sound === 'none'; $('shutterBox').hidden = h.sound !== 'shutter' || shutterIn;
  for (const [id, v, label] of [['hookVolume', h.volume, `${h.volume}%`], ['hookSeconds', h.seconds, `${h.seconds.toFixed(1)} s`], ['hookLine', h.line, h.line < 35 ? 'high' : h.line > 62 ? 'low' : 'middle'], ['outroSeconds', o.seconds, `${o.seconds.toFixed(1)} s`]]) { $(id).value = v; $(`${id}V`).textContent = label; }
  $('hookOwnBox').hidden = heard; $('hookReset').hidden = !heard || !Object.keys(h.edits).length;
  if (document.activeElement !== $('hookOwn')) $('hookOwn').value = h.own;
  if (!$('hookWords').contains(document.activeElement)) $('hookWords').replaceChildren(...(heard && hook?.style === 'intro' ? hook.phrases : []).map((p) => {
    const li = document.createElement('li'), box = document.createElement('div'), input = document.createElement('input');
    input.type = 'text'; input.value = p.text; input.enterKeyHint = 'done'; input.setAttribute('aria-label', `Words at ${clockText(p.from)}`);
    // A moment later, because the list is drawn again and a field that is taken away does not say that typing ended.
    input.addEventListener('change', () => setTimeout(() => { const text = input.value.trim(); change((s) => { s.hook.edits = { ...s.hook.edits, [p.key]: text }; if (text === p.said) delete s.hook.edits[p.key]; }); }));
    box.append(small(clockText(p.from)), input); li.append(box);
    return li;
  }));
  drawCut();
  $('outroOn').checked = o.on; $('outroBox').hidden = !o.on; $('outroOwn').hidden = o.preset !== 'own';
  choose('outroPreset', o.preset); choose('outroSize', o.size); choose('outroDark', o.dark ? 1 : 0);
  for (const [id, v] of [['outroText1', o.text1], ['outroText2', o.text2]]) if (document.activeElement !== $(id)) $(id).value = v;
  $('musicSet').hidden = !m.id; $('songName').textContent = m.name; choose('musicLevel', m.level); $('musicRepeat').checked = m.repeat;
  $('musicStart').max = Math.max(0, Math.floor(m.duration - 5)); $('musicStart').value = m.start; $('musicStartV').textContent = clockText(m.start);
  drawSongs();
}
const small = (t) => { const s = document.createElement('small'); s.textContent = t; return s; };
const seen = new Set();                                                    // tools that were opened for this video
function draw() {
  const total = full();
  whole = [[0, V.duration]];
  $('undo').disabled = !history.length; $('redo').disabled = !undone.length;
  $('cleanOn').checked = S.clean; choose('strength', S.strength); $('compare').disabled = !S.clean;
  $('compare').textContent = P.original ? 'Listen to the cleaned sound' : 'Listen to the original sound';
  $('steadyOn').checked = S.steady.on; choose('steadyHow', S.steady.strength); $('steadyBox').hidden = !S.steady.on;
  const fixed = V.steady?.[S.steady.strength];
  if (S.steady.on && fixed) $('steadyNote').textContent = fixed.zoom < 1.005 ? 'This video is already steady, so nothing is cut off.' : `Cuts ${(100 * (1 - 1 / fixed.zoom)).toFixed(0)}% off the width and height, so that no edges show.`;
  $('steadyCompare').textContent = unsteadied ? 'Show the steady picture' : 'Show the original picture';
  choose('preset', S.preset);
  for (const [id, v] of [['minSilence', S.minSilence], ['pad', S.pad], ['offset', S.offsetDb]]) { $(id).value = v; $(id).disabled = S.preset === 'Off'; }
  $('minSilenceV').textContent = `${S.minSilence.toFixed(2)} s`; $('padV').textContent = `${S.pad.toFixed(2)} s`;
  $('offsetV').textContent = S.offsetDb < -26 ? 'keep more' : S.offsetDb > -18 ? 'cut more' : 'normal';
  const cut = V.duration - D.totalOf(V.speechParts);
  $('pauseNote').textContent = S.preset === 'Off' ? 'Pauses are kept.' : `${cut.toFixed(1)} s of pauses removed. If soft words get cut, move Quiet speech to the left.`;

  choose('sens', S.likeness);
  drawRepeats();
  drawSelection();
  $('manualList').replaceChildren(...S.manual.map((m, i) => row(`${clockText(m[0])} to ${clockText(m[1])}`, 'cut by you',
    ['Put back', '', () => change((s) => { s.manual.splice(i, 1); })])));

  choose('zoomMode', S.zoomMode); choose('zoomStyle', S.zoomStyle);
  $('amount').value = S.amount; $('amountV').textContent = `${S.amount}%`;
  $('focus').value = S.focus; $('focusV').textContent = S.focus <= 25 ? 'top' : S.focus >= 75 ? 'bottom' : S.focus < 45 ? 'face' : 'middle';
  $('sentenceList').replaceChildren(...spans.map((s, i) => row(s.text || `${i + 1}. ${clockText(s.from)} to ${clockText(s.to)}`, `${s.text ? `${clockText(s.from)} to ${clockText(s.to)}, ` : ''}${s.on ? `zooms ${S.amount}%` : 'no zoom'}`,
    ['Play', '', () => { P.stop(); P.pos = s.from; P.start(s.to); }],
    [s.on ? 'Zoom on' : 'Zoom off', s.on ? 'on' : '', () => change((c) => {
      const mine = (k) => { const o = D.srcToOut(k, keep); return o >= s.from && o < s.to; };
      c.flips = c.flips.some(mine) ? c.flips.filter((k) => !mine(k)) : [...c.flips, s.key];
    })])));

  drawMono();
  choose('ratio', S.shape); choose('fill', S.fill ? 1 : 0); $('move').value = S.move;
  $('fitting').hidden = S.shape === 'original'; $('moveRow').hidden = !S.fill;
  drawScript(); drawTextTabs(); drawEnds(); layoutFrame();

  choose('size', S.size);
  const [w, h] = outputSize(view(), S.size, S.shape, S.fill);
  $('exportNote').textContent = `${w} × ${h}, ${V.fps} frames per second, ${clockText(total)} long. Keep the app open while it saves.`;
  const done = { noise: S.clean, steady: S.steady.on, pauses: seen.has('pauses'), repeats: seen.has('repeats'), subs: S.subs && S.script.takes.length > 0, punch: S.chosen.length > 0, zoom: seen.has('zoom'), mono: S.mono.length > 0, hook: !!hook, outro: !!outro, music: !!S.music.id };
  for (const b of $('tools').children) b.classList.toggle('done', done[b.dataset.tab]);
  drawPick(); line.draw();
}

/** Moves the ends of a take and spreads its words over the new length. */
function retime(take, from, to) {
  const k = (to - from) / (take.to - take.from), move = (t) => from + (t - take.from) * k;
  take.words = take.words.map(([n, a, b]) => [n, move(a), move(b)]);
  take.from = from; take.to = to;
}

function drawScript() {
  const { text, language, lines, takes } = S.script, box = $('scriptText'), pack = !phone || phone.packReady(packOf());
  choose('language', language); choose('into', S.script.into);
  const name = { kokni: 'Kokni', hindi: 'Hindi', english: 'English' }[language], abroad = toEnglish();
  $('intoBox').hidden = language === 'english'; $('intoSame').textContent = name;
  $('intoNote').textContent = abroad ? `The app puts what you say into English. ${language === 'kokni' ? 'It knows Hindi better than Kokni, so please check every line.' : 'Check the lines, because it can get a sentence wrong.'}` : 'The words you say, in Roman letters.';
  const own = !abroad && language !== 'english';
  $('packTitle').textContent = abroad ? 'Set up English subtitles, once' : `Set up transcribing in ${name}, once`;
  $('packNote').textContent = abroad ? 'Putting Hindi and Kokni into English happens on your phone too, and needs its own speech pack: a 1.1 GB download that takes 1.8 GB on the phone. Use Wi-Fi.' : own ? `Transcribing happens on your phone, with an engine made for Indian languages. ${name} needs its own speech pack: a 659 MB download that takes the same on the phone. Use Wi-Fi.` : 'Transcribing happens on your phone and needs the speech pack: a 564 MB download that takes about 1 GB on the phone. Use Wi-Fi.';
  $('packRemove').textContent = `Remove the ${abroad ? 'pack for putting it into English (1.8 GB)' : own ? `${name} pack (0.7 GB)` : 'speech pack (1 GB)'}`; $('scriptMatch').disabled = abroad;
  if (document.activeElement !== box) box.value = text;
  $('packBox').hidden = pack; $('transcribe').hidden = !pack; $('packRemove').hidden = !phone || !pack;
  $('transcribe').textContent = abroad ? 'Write subtitles in English' : `Transcribe in ${name}${S.script.heard ? ' again' : ''}`;
  $('scriptMatch').hidden = !text.trim();
  const mine = remembered('desktopWords')?.[language];
  $('wordsBox').hidden = language === 'english' || abroad;
  $('wordsNote').textContent = mine?.taught ? `The app knows ${Object.keys(mine.usual).length} of your ${name} words and ${Object.keys(mine.fixes).length} corrections, from ${mine.reels} of your reels.` : mine ? `${Object.keys(mine.usual).length} words and ${Object.keys(mine.fixes).length} corrections from ${mine.reels} ${mine.reels === 1 ? 'reel' : 'reels'} are in use for ${name}. Transcribe again to use them.` : `The desktop app has learnt how you spell ${name}. Choose the file with your words here once.`;
  $('wordsOpen').textContent = mine ? 'Choose a newer file' : 'Add my words';
  drawTaught(abroad ? '' : language);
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

const written = () => (S.script.made === 'english' ? 'english' : S.script.language);   // the language the lines are in
const spellings = () => remembered('spellings')?.[written()] || {};
/** A corrected word is spelled that way from now on. Only spellings count, not a different word put in its place. */
function learn(pairs) {
  const all = remembered('spellings') || {}, mine = (all[written()] ??= {}), taught = [];
  const bare = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  for (const [from, to] of pairs.map((p) => p.map(bare))) {
    const key = from.toLowerCase();
    if (key.length < 4 || !to || key === to.toLowerCase() || alike(skeleton(from), skeleton(to)) < 0.5) continue;
    for (const k of Object.keys(mine)) if (mine[k].toLowerCase() === key) mine[k] = to;
    mine[key] = to; taught.push([from, to]);
    for (const k of Object.keys(mine)) if (k === mine[k].toLowerCase()) delete mine[k];   // changed back
  }
  remember('spellings', all);
  return taught;
}
/** The words from the desktop app together with what was corrected here, which counts more. */
function myWords(language) {
  const base = remembered('desktopWords')?.[language];
  return { usual: base?.usual || {}, fixes: { ...base?.fixes, ...remembered('taught')?.[language] } };
}
/** Kokni and Hindi: remembers what the engine wrote for each corrected word, so it comes out right the next time it is heard. */
function teach(raws, text) {
  if (!text) return [];
  const all = remembered('taught') || {}, fresh = lessons(raws, text, myWords(written()));
  all[written()] = { ...all[written()], ...fresh };
  remember('taught', all);
  return Object.entries(fresh).map(([from, to]) => [from.split(' ').map(roman).join(' '), to]);
}
/** The list of what was learnt here, each with a button to forget it. */
function drawTaught(language) {
  const mine = remembered('taught')?.[language] || {}, list = Object.entries(mine).reverse();
  $('taughtBox').hidden = !list.length;
  $('taughtTitle').textContent = `Learnt from your corrections (${list.length})`;
  $('taughtList').replaceChildren(...list.map(([from, to]) => row(to, `when it hears ${from.split(' ').map(roman).join(' ')}`, ['Forget', '', () => {
    const all = remembered('taught'); delete all[language][from]; remember('taught', all); draw();
  }])));
}

let editing = null;                                                        // the line that is being corrected
function drawHeard() {
  const { lines, takes, notes } = S.script, total = notes.filter((n) => n?.script).length;
  $('scriptNote').textContent = takes.length
    ? `Check the lines and press Edit to correct one. ${total ? `Your script helped with the spelling in ${total} of ${takes.length} lines.` : S.script.made === 'english' && S.script.language !== 'english' ? 'The English is the app\'s own translation and can be wrong, so read every line.' : S.script.text.trim() ? 'None of it sounded like your script, so your script was not used.' : 'Your corrections are remembered for the next video.'}`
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
  const raws = S.script.notes[line]?.raws, taught = written() !== 'english' && raws ? teach(raws, now) : learn(changed);
  if (taught.length) toast(`Learnt for next time: ${taught.map(([from, to]) => `${from} → ${to}`).slice(0, 4).join(', ')}${taught.length > 4 ? ` and ${taught.length - 4} more` : ''}.`);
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
window.onHeard = ({ id, text, lang, tokens, times, error }) => { const w = listening.get(id); listening.delete(id); error ? w?.no(new Error(error)) : w?.ok({ text, lang, tokens, times }); };
const listen = (data, pack) => new Promise((ok, no) => {
  listening.set(++piece, { ok, no });
  const id = piece;
  b64(new Uint8Array(data.buffer)).then((s) => phone.hear(id, s, pack), no);
});
async function transcribe() {
  $('scriptText').blur();
  if (!phone?.hear) return toast('Transcribing works in the Android app.');
  if (!keep.length) return toast('Everything is cut. Lower a setting or press Undo.');
  const { text, language, into } = S.script, abroad = toEnglish(), edit = keep, mine = V;
  let stopped = false;
  const stop = () => { stopped = true; busy('Stopping…'); };
  P.stop(); phone.awake(true); busy('Getting ready to listen…', stop);
  try {
    const pcm = D.cutAudio(sound().pcm, edit), { parts } = await run('cutUp', { pcm, most: abroad ? 12 : 20 }), heard = [];
    for (const { from, to, data } of parts) {
      busy(`${abroad ? 'Putting what you say into English' : 'Writing down what you say'}… ${clockText(from)} of ${clockText(D.totalOf(edit))}`, stop); tick(from / D.totalOf(edit));
      heard.push({ from, to, ...await listen(data, packOf()) });
      if (stopped || V !== mine) return;
    }
    busy('Placing every word…');
    const pauses = edit.slice(1).map(([from], k) => ({ at: D.srcToOut(from, edit), length: from - edit[k][1] }));
    const { lines } = await run('transcript', { pcm, heard, script: text, language, abroad, desktop: abroad || language === 'english' ? null : myWords(language), fixes: remembered('spellings')?.[abroad ? 'english' : language] || {}, pauses }, tick);
    // From the edited sound back to the original video, inside the part where the word begins.
    const place = (w) => {
      const mid = D.outToSrc((w.from + w.to) / 2, edit), [a, b] = edit.find(([x, y]) => mid >= x && mid < y) || edit[edit.length - 1];
      const start = D.srcToOut(a, edit), at = (t) => Math.min(b, Math.max(a, a + t - start));
      return [at(w.from), Math.max(at(w.to), at(w.from) + 0.02)];
    };
    editing = null;
    change((s) => {
      s.chosen = []; s.punchPlaces = {}; s.times = {}; s.subs = true;
      s.script = {
        text, language, into, made: abroad ? 'english' : language, heard: true, lines: lines.map((l) => l.words.map((w) => w.text).join(' ')), notes: lines.map(({ script, swapped, raws }) => ({ script, swapped, raws })),
        takes: lines.map((l, line) => { const words = l.words.map((w, k) => [k, ...place(w)]); return { line, from: words[0][1], to: words[words.length - 1][2], part: 1, score: 0, words }; }),
      };
    });
    $('setup').open = false; $('panels').scrollTop = 0;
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
    change((s) => { s.script = { text, language, into: S.script.into, heard: false, lines, takes, notes: [] }; });
    if (takes.length) { $('setup').open = false; $('panels').scrollTop = 0; }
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
const signature = (f) => `${f.name}|${f.size}`;
/** Saved choices, also from an older version of the app that did not have all of them. */
function filled(saved) {
  const s = { ...defaults(), ...saved };
  for (const [k, v] of Object.entries(defaults())) if (v && typeof v === 'object' && !Array.isArray(v)) s[k] = { ...v, ...s[k] };
  return s;
}
let keptText = '', keptEdit = '', keepTimer = 0, keepFailed = false;
/** Writes the project down when something changed. While the video plays, only its edits count and not the place. */
function keepNow() {
  clearTimeout(keepTimer);
  if (!V?.ready) return;
  const edit = V.project + JSON.stringify([S, [...seen]]);
  if (P.playing && edit === keptEdit) return;
  const text = JSON.stringify({ of: signature(V.file), name: V.file.name, S, pos: P.only ? P.back : P.pos, seen: [...seen] });
  if (text === keptText) return;
  try {
    keepWork(V.project, text);
    keptText = text; keptEdit = edit;
    keepCard({ ...V.card, id: V.project, of: signature(V.file), duration: V.duration, length: full(), edited: Date.now(), picture: (V.card.picture ||= smallPicture()) });
    keepFailed = false;
  } catch (e) { console.error(e); if (!keepFailed) toast(`Your work could not be saved: ${e.message}. Make some room on the phone.`); keepFailed = true; }
}
/** The picture of a project in the list. */
function smallPicture() {
  const first = V.thumbs[Math.min(2, V.thumbs.length - 1)]?.c;
  if (!first) return '';
  const c = document.createElement('canvas'), k = 112 / Math.min(first.width, first.height);
  c.width = c.height = 112;
  c.getContext('2d').drawImage(first, (112 - first.width * k) / 2, (112 - first.height * k) / 2, first.width * k, first.height * k);
  return c.toDataURL('image/jpeg', 0.75);
}
function keepSoon() { clearTimeout(keepTimer); keepTimer = setTimeout(keepNow, 200); }
setInterval(keepNow, 3000);

/** Puts the kept choices back, with everything they need. What cannot be made again is switched off, and said. */
async function putBack(work) {
  const s = filled(work.S), of = signature(V.file), lost = [];
  if (s.clean) {
    const kept = await keptPart(V.project, 'clean', of);
    if (kept?.strength === s.strength) { busy('Getting your work back…'); V.cleaned = { [s.strength]: { pcm: kept.pcm, ...await run('analyse', { pcm: kept.pcm }) } }; }
    else if (!(await ensureClean(s.strength))) { s.clean = false; lost.push('the cleaned sound'); }
  }
  if (s.steady.on) {
    V.shake = await keptPart(V.project, 'shake', of);
    if (!(await ensureSteady(s.steady.strength))) { s.steady.on = false; lost.push('Stabilise'); }
  }
  if (s.music.id && !(await ensureSong(s.music))) { s.music.id = null; lost.push('the music'); }
  S = s; for (const name of work.seen || []) seen.add(name);
  P.pos = 0; refresh();
  P.seek(Math.min(work.pos || 0, full()));
  if (lost.length) toast(`Your work is back, but without ${lost.join(' and ')}. You can switch it on again.`);
}

/** card: the project this video belongs to, with its work; without it a new project begins. */
async function load(file, card, work) {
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
    P.stop(); keepNow();
    if (V) { for (const u of [V.url, V.lightUrl]) if (u) URL.revokeObjectURL(u); V.input.dispose(); }
    card ??= { id: newProject(), name: file.name.replace(/\.[^.]*$/, '') };
    phone?.own?.(card.id);
    V = { ...src, file, project: card.id, card, raw, db, peaks, lufs, peak, cleaned: {}, repeats: [], thumbs: [], url: URL.createObjectURL(file) };
    V.lay = layOf(V, V.url);
    S = defaults(); song = null; songStop(); overlaid = 'old'; history = []; undone = []; seen.clear(); pick = null; whole = [[0, V.duration]]; line.pps = 62; line.at = 0;
    S.subSize = usualSize(V);                               // the sample's size; tall videos need larger letters
    await Promise.all([...FONTS, ...HOOK_FONTS].map((f) => document.fonts.load(f, 'Aaअ'))); sel = null; keep = []; P.pos = 0; P.original = false;
    $('start').hidden = true; $('editor').hidden = false; $('done').hidden = true;
    $('find').hidden = true; P.whole = null;
    picture.open(V.url);
    openTab(null);
    refresh();
    await V.lay;                                                           // before anything can be played, so it does not slow that down
    if (work) await putBack(work);
    V.ready = true; keepNow();
    drawThumbs(V);
    await firstLight(V);
    busy();
    trimParts(projects().map((p) => p.id));
    await lookForRepeats();
  } catch (e) {
    console.error(e);
    busy();
    (V ? toast : (m) => { $('startMsg').textContent = m; })(e.message || 'This video could not be opened.');
  } finally { phone?.awake(false); }
}

/** The timeline's small pictures come in while the person is already working, and wait while the video plays. */
async function drawThumbs(mine) {
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const ready = async () => { while (V === mine && (P.playing || !$('busy').hidden)) await pause(300); return V === mine; };
  try { await thumbnails(mine, (t) => { mine.thumbs.push(t); if (!P.playing && V === mine) line.draw(); }, ready); }
  catch (e) { console.error(e); }                                          // the timeline works without them
}

/**
 * Makes the light copy for the preview, or takes the kept one. It waits while the video plays, is transcribed or saved.
 * Android can take the video hardware away at any time, for example when another app comes to the front. Then it begins
 * again, because without the copy the full video has to play, and that can be very slow.
 */
async function makeLight(mine, onPart) {
  const note = $('lightNote'), pause = (ms) => new Promise((ok) => setTimeout(ok, ms)), of = signature(mine.file);
  const ready = async () => { while (V === mine && (P.playing || saving || document.hidden || (!onPart.first && !$('busy').hidden))) await pause(200); return V === mine; };
  note.onclick = null;
  let copy = await keptPart(mine.project, 'light', of);
  for (let tries = 0; !copy && V === mine && tries < 6; tries++) {
    if (tries) await pause(1000);
    if (!(await ready())) return;
    try {
      copy = await lightCopy(mine, (p) => { if (V === mine) onPart(p); }, ready);
      if (!copy) { if (V === mine) note.hidden = true; return; }           // another video was opened, or this phone cannot make one
      keepPart(mine.project, 'light', of, copy);
    } catch (e) { console.error(e); }
  }
  if (V !== mine) return;
  note.hidden = !!copy;
  if (copy) { mine.lightUrl = URL.createObjectURL(copy); useLight(); return; }
  note.textContent = 'Playback can be slow. Tap to fix it.';
  note.onclick = () => makeLight(mine, lightPart());
}
function lightPart() { return (p) => { $('lightNote').hidden = false; $('lightNote').textContent = `Making playback smooth… ${Math.round(p * 100)}%`; }; }
/** Right after opening, the copy comes first. The person can also begin at once and have it made in between. */
function firstLight(mine) {
  if (!isHeavy(mine)) return;
  return new Promise((ok) => {
    const later = lightPart(), from = performance.now();
    const onPart = (p) => {
      if (!onPart.first) return later(p);
      const left = (performance.now() - from) / p * (1 - p) / 1000;
      $('busyMsg').textContent = `Getting the video ready for smooth playback, once for each project… ${Math.round(p * 100)}%${p > 0.05 ? `, about ${left < 60 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`; tick(p);
    };
    const go = () => { onPart.first = false; ok(); };
    onPart.first = true;
    busy('Getting the video ready for smooth playback…', go, 'Start now');
    makeLight(mine, onPart).then(go);
  });
}
/** Shows the light copy from the next standstill on. */
function useLight() {
  if (!V?.lightUrl || V.light || P.playing) return;
  V.light = true;
  picture.open(V.lightUrl);
  P.show(true);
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
  if (tool === 'repeats' && !own && !P.playing) nextRepeat();
}

async function ensureClean(strength) {
  if (V.cleaned[strength]) return true;
  P.stop(); phone?.awake(true);
  busy('Cleaning the sound on your phone…');
  try {
    V.cleaned = { [strength]: await run('clean', { pcm: V.raw, strength }, tick) };
    keepPart(V.project, 'clean', signature(V.file), { strength, pcm: V.cleaned[strength].pcm });
    return true;
  }
  catch (e) { console.error(e); toast(`The sound could not be cleaned: ${e.message}`); return false; }
  finally { busy(); phone?.awake(false); }
}

// ---------------------------------------------------------------- saving
const b64 = (bytes) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error);
  r.readAsDataURL(new Blob([bytes]));
});

let saving = false;
async function save() {
  if (!keep.length) return toast('Everything is cut. Lower a setting or press Undo.');
  P.stop(); $('done').hidden = true; saving = true;
  const stop = new AbortController(), name = `MobileReelStudio_${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_')}.mp4`;
  busy('Saving your video… 0%', () => stop.abort());
  phone?.awake(true);
  try {
    await cutOutNow((p) => { $('busyMsg').textContent = `Cutting you out for the opening… ${Math.round(p * 100)}%`; tick(p); });
    stop.signal.throwIfAborted();
    const started = performance.now();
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
      src: V, sound: await soundtrack(), hook, outro, masks: V.masks?.list, steady: steady(), mono: S.mono, keep, plan, zoomStyle: S.zoomStyle, focusY: S.focus / 100, short: S.size, shape: S.shape, fill: S.fill, move: S.move / 100, turn: S.turn, text, target, signal: stop.signal,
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
      $('doneMsg').textContent = phone.where?.() || 'Saved to your gallery, in the MobileReelStudio album.';
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([target.buffer], { type: 'video/mp4' })); a.download = name; a.click();
      $('doneMsg').textContent = 'Saved to your downloads.';
    }
    $('share').hidden = !phone; $('done').hidden = false;
  } catch (e) {
    phone?.discard();
    if (e.name !== 'AbortError') { console.error(e); toast(`The video could not be saved: ${e.message}`); }
  } finally { saving = false; busy(); phone?.awake(false); }
}

// ---------------------------------------------------------------- controls
// The order of work. Shape and Save are not steps; they open from their own buttons.
const STEPS = [['noise', 'Audio'], ['steady', 'Stabilise'], ['pauses', 'Pauses'], ['repeats', 'Repeats'], ['subs', 'Subtitles'], ['punch', 'Punch words'], ['zoom', 'Zoom'], ['mono', 'Black and white'], ['hook', 'Hook'], ['outro', 'Outro'], ['music', 'Music']];
const TITLES = { ...Object.fromEntries(STEPS), shape: 'Shape of the video', export: 'Save video' };
/** Opens a tool in place of the tool bar, or goes back to the bar when there is no name. */
function openTab(name) {
  if (P.only) P.stop();
  songStop();
  sel = null; own = greying = false; tool = name; unsteadied = false;
  if (name) { pick = null; $('toast').hidden = true; }
  $('sheet').hidden = !name; document.body.classList.toggle('open', !!name);
  if (!name) { if (V && keep.length) { here(); draw(); } return; }
  seen.add(name);
  for (const s of document.querySelectorAll('#panels > section')) s.hidden = s.dataset.tab !== name;
  const step = STEPS.findIndex(([n]) => n === name), next = step >= 0 && STEPS[step + 1];
  $('next').hidden = !next; if (next) $('next').textContent = `Next: ${next[1]}`;
  $('sheetTitle').textContent = TITLES[name]; $('panels').scrollTop = 0;
  if (name === 'subs') $('setup').open = !S.script.takes.length;
  if (name === 'music') findSongs();
  here();
  if (name === 'repeats' && repeats.length) { const i = repeats.findIndex((r) => !decided(r)); showRepeat(i < 0 ? 0 : i); } else draw();
}
const onChoice = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) fn(b.dataset.v); });
/** One undo step per drag, however many small moves it has. */
function onSlide(id, fn) {
  let fresh = true;
  $(id).addEventListener('input', () => { change((s) => fn(s, Number($(id).value)), { undo: fresh }); fresh = false; });
  $(id).addEventListener('change', () => { fresh = true; });
}
// The start screen: all projects, and a new one. For a project Android hands over its video without asking for it.
let opened = null, naming = null, dropping = null;                         // the project whose video is awaited; the one being renamed; the one to delete
const ago = (t) => {
  const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5), at = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return days <= 0 ? `today, ${at}` : days === 1 ? `yesterday, ${at}` : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};
function drawHome() {
  const list = projects();
  $('intro').hidden = list.length > 0; $('projects').hidden = !list.length; $('pick').textContent = list.length ? 'New project' : 'Choose a video';
  $('projectList').replaceChildren(...list.map((p) => {
    const li = document.createElement('li'), button = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = fn; return b; };
    if (dropping === p.id) {
      const q = document.createElement('p'); q.textContent = `Delete the project “${p.name}”? Your edits are lost. The video itself stays on the phone.`;
      li.append(q, button('Keep it', '', () => { dropping = null; drawHome(); }), button('Delete', 'red', async () => {
        dropping = null;
        if (V?.project === p.id) { V.ready = false; URL.revokeObjectURL(V.url); if (V.lightUrl) URL.revokeObjectURL(V.lightUrl); V = null; }
        await dropProject(p.id); drawHome();
      }));
      li.className = 'ask'; return li;
    }
    if (naming === p.id) {
      const input = document.createElement('input'); input.type = 'text'; input.value = p.name; input.maxLength = 60; input.enterKeyHint = 'done'; input.setAttribute('aria-label', 'Name of the project');
      const store = () => {
        const name = input.value.trim() || p.name; naming = null;
        try { if (V?.project === p.id) V.card.name = name; keepCard({ ...p, name }); } catch (e) { toast(`The name could not be saved: ${e.message}.`); }
        drawHome();
      };
      input.onkeydown = (e) => { if (e.key === 'Enter') store(); };
      li.append(input, button('Cancel', '', () => { naming = null; drawHome(); }), button('Save', 'go', store)); setTimeout(() => input.focus());
      li.className = 'ask'; return li;
    }
    const open = document.createElement('button'), pic = document.createElement(p.picture ? 'img' : 'i'), text = document.createElement('span'), note = document.createElement('small');
    if (p.picture) { pic.src = p.picture; pic.alt = ''; }
    text.textContent = p.name; note.textContent = [p.length ? minutes(p.length) : '', p.edited ? ago(p.edited) : ''].filter(Boolean).join(' · ');
    text.append(note); open.append(pic, text); open.className = 'open'; open.onclick = () => openProject(p);
    li.append(open, button('Rename', 'quiet', () => { naming = p.id; dropping = null; drawHome(); }), button('Delete', 'quiet', () => { dropping = p.id; naming = null; drawHome(); }));
    return li;
  }));
}
/** Back to the projects. The open one stays ready, so going back into it takes no time. */
function goHome() {
  P.stop(); songStop(); P.show(true); keepNow();
  opened = naming = dropping = null; $('startMsg').textContent = ''; $('editor').hidden = true; $('start').hidden = false; drawHome();
}
function openProject(p) {
  if (V?.project === p.id) { $('start').hidden = true; $('editor').hidden = false; layoutFrame(); P.show(true); return; }
  opened = p; $('startMsg').textContent = ''; $('find').hidden = true;
  const how = phone?.again?.(p.id, p.of || keptWork(p.id)?.of || '');
  if (how === 'lost') window.onLost(); else if (how === 'copy') openCopy(p); else $('file').click();
}
/** The phone kept a copy, because the app this video came from does not let it be opened again later. */
async function openCopy(p) {
  busy('Opening the video…');
  try {
    const r = await fetch(`/project/${p.id}`), name = keptWork(p.id).name;
    if (!r.ok) throw new Error('it is gone');
    open(new File([await r.blob()], name, { type: /\.mov$/i.test(name) ? 'video/quicktime' : 'video/mp4' }));
  } catch (e) { console.error(e); busy(); window.onLost(); }
}
drawHome();
if (phone?.restarted?.()) $('startMsg').textContent = 'The app had to start again. Your work is safe: open your project to go on.';
$('pick').onclick = () => { opened = null; $('file').click(); };
$('close').onclick = goHome;
$('file').onchange = () => { const f = $('file').files[0]; $('file').value = ''; if (f) open(f); };
/** Opens a video: as a new project, or with the work of the project that was tapped. */
function open(f) {
  const mine = opened; opened = null;
  if (!mine) return load(f);
  const work = keptWork(mine.id);
  if (!work) { $('startMsg').textContent = 'The edits of this project could not be read.'; return; }
  if (work.of.split('|').pop() !== String(f.size)) { opened = mine; $('startMsg').textContent = `This is not the video of “${mine.name}”. That one is called ${work.name}. Tap the project to choose again.`; return; }
  load(f, { ...mine }, work);
}
$('play').onclick = () => { if (P.playing || P.again) { P.stop(); P.show(true); } else P.start(); };
/** Undo and Redo: takes the last state from one list and puts the present one in the other. */
async function goBack(from, to) {
  const last = from[from.length - 1], sens = S.likeness;
  if (last.clean && !(await ensureClean(last.strength))) return;
  if (!(await ensureSong(last.music))) return;
  from.pop(); to.push(structuredClone(S));
  S = last; if (!S.clean) P.original = false;
  sel = null; own = greying = false; refresh();
  if (S.likeness !== sens) lookForRepeats(); else if (tool === 'repeats' && repeats.length) showRepeat(turnOf);
}
$('undo').onclick = () => goBack(history, undone);
$('redo').onclick = () => goBack(undone, history);
$('tools').onclick = (e) => { const b = e.target.closest('button'); if (b) openTab(b.dataset.tab); };
$('sheetDone').onclick = () => openTab(null);
$('save').onclick = () => { P.stop(); unsteadied = false; openTab('export'); };
$('full').onclick = () => document.body.classList.toggle('full');
$('pickDone').onclick = () => choosePick(null);
$('pickPlay').onclick = () => { const it = listOf(pick.kind).find((x) => x.id === pick.id); P.stop(); P.pos = Math.max(0, it.from - 0.3); P.start(Math.min(D.totalOf(keep), it.to + 0.3)); };
$('pickUsual').onclick = () => change((s) => { s.times = { ...s.times }; delete s.times[pick.id]; });
$('pickOff').onclick = () => {
  const it = text.punches.find((x) => x.id === pick.id), gone = it.keys;
  pick = null; change((s) => { s.chosen = s.chosen.filter((k) => !gone.includes(k)); });
};
$('pickEdit').onclick = () => {
  const it = text.subs.find((x) => x.id === pick.id);
  $('toast').hidden = true; openTab('subs'); editing = it.line; draw(); $('scriptList').querySelector('.edit input')?.focus();
};
$('cleanOn').onchange = async (e) => {
  const on = e.target.checked;
  if (on && !(await ensureClean(S.strength))) { e.target.checked = false; return; }
  P.original = false; change((s) => { s.clean = on; });
};
$('steadyOn').onchange = async (e) => {
  const on = e.target.checked;
  if (on && !(await ensureSteady(S.steady.strength))) { e.target.checked = false; return; }
  unsteadied = false; change((s) => { s.steady.on = on; });
};
onChoice('steadyHow', async (v) => { if (await ensureSteady(v)) { unsteadied = false; change((s) => { s.steady.strength = v; }); } });
$('steadyCompare').onclick = () => { unsteadied = !unsteadied; draw(); if (!P.playing) P.start(); };
onChoice('strength', async (v) => { if (S.clean && !(await ensureClean(v))) return; change((s) => { s.strength = v; }); });
$('compare').onclick = () => { P.original = !P.original; P.load(P.pos); if (!P.playing) P.start(); draw(); };
onChoice('preset', (v) => change((s) => { s.preset = v; Object.assign(s, D.CUT_PRESETS[v]); }));
onSlide('minSilence', (s, v) => { s.minSilence = v; s.preset = 'Custom'; });
onSlide('pad', (s, v) => { s.pad = v; s.preset = 'Custom'; });
onSlide('offset', (s, v) => { s.offsetDb = v; });
onChoice('sens', (v) => { change((s) => { s.likeness = Number(v); }); lookForRepeats(); });
$('cutAll').onclick = () => { P.stop(); sel = null; change((s) => { s.accepted = repeats.filter((r) => !['own', 'kept'].includes(decided(r))).map((r) => r.from); }); showRepeat(turnOf); };
$('stretch').oninput = () => { line.stretched = $('stretch').value / 100; };
$('select').onclick = () => {
  const at = Math.min(line.srcAt(line.w / 2), V.duration - 0.5);
  sel = null;
  if (!repeats.some((r) => at >= r.from && at <= r.to) && selectTalk(at)) return;
  own = true; startSelection(at, at + 2); draw();
};
const hearWithout = () => hear(sel[0] - 1.5, sel[0], sel[1], sel[1] + 1.5);
$('selHear').onclick = () => hear(...sel);
$('selWithout').onclick = $('repWithout').onclick = hearWithout;
$('selCancel').onclick = () => { P.stop(); if (repeats.length) showRepeat(turnOf); else { own = false; sel = null; draw(); } };
/** Cuts the selected part. It takes the place of a suggested cut that it touches. */
function cutSelection() {
  const [a, b] = sel;
  P.stop(); sel = null; own = false;
  change((s) => {
    s.accepted = s.accepted.filter((k) => !repeats.some((q) => same(q.from, k) && q.to > a && q.from < b));
    s.manual.push([a, b]);
  });
  line.center(b); P.pos = D.srcToOut(b, keep); P.show(true);
}
$('selCut').onclick = cutSelection;
$('repPrev').onclick = () => showRepeat(turnOf - 1);
$('repNext').onclick = () => showRepeat(turnOf + 1);
$('repHear').onclick = () => { const r = repeats[turnOf]; hear(sel[0], sel[1], r.nextFrom, r.nextTo); };
$('repKeep').onclick = () => { const r = repeats[turnOf]; P.stop(); change((s) => { s.kept = [...s.kept.filter((k) => !same(k, r.from)), r.from]; }); nextRepeat(); };
$('repCut').onclick = () => {
  const r = repeats[turnOf], usual = Math.abs(sel[0] - r.from) < 0.02 && Math.abs(sel[1] - r.to) < 0.02;
  P.stop();
  if (usual) { sel = null; change((s) => { s.accepted = [...s.accepted, r.from]; }); } else cutSelection();
  nextRepeat();
};
$('repBack').onclick = () => {
  const r = repeats[turnOf];
  P.stop();
  change((s) => { s.accepted = s.accepted.filter((k) => !same(k, r.from)); s.manual = s.manual.filter(([a, b]) => !(r.to > a + 0.05 && r.from < b - 0.05)); });
  showRepeat(turnOf);
};
$('monoSelect').onclick = () => { const at = Math.min(P.src(), V.duration - 0.5); greying = true; startSelection(at, at + 2); draw(); };
const monoDone = () => { P.stop(); sel = null; greying = false; };
$('monoHear').onclick = () => { const [a, b] = sel.map((t) => D.srcToOut(t, keep)); P.stop(); P.pos = a; P.start(b); };
$('monoCancel').onclick = () => { monoDone(); draw(); };
for (const [id, on] of [['monoColour', false], ['monoSet', true]]) $(id).onclick = () => { const part = sel; monoDone(); setMono(part, on); P.seek(Math.min(full(), D.srcToOut(part[0], keep) + 0.05)); };
$('monoNone').onclick = () => change((s) => { s.mono = []; });
onChoice('zoomMode', (v) => change((s) => { s.zoomMode = v; s.flips = []; }));
onChoice('zoomStyle', (v) => change((s) => { s.zoomStyle = v; }));
onSlide('amount', (s, v) => { s.amount = v; });
onSlide('focus', (s, v) => { s.focus = v; });
onChoice('size', (v) => change((s) => { s.size = Number(v); }));
/** Goes to where the opening words can be seen. */
function showWords() { if (hook && !P.playing && (P.pos < 1 || P.pos >= hook.seconds)) P.seek(Math.min(1.2, hook.seconds * 0.6)); }
for (const id of ['hookStyle', 'hookSound', 'hookColor']) onChoice(id, (v) => { change((s) => { s.hook[id.slice(4).toLowerCase()] = v; }); if (id === 'hookSound' || v === 'flash') playHook(); else if (v !== 'none') { P.stop(); showWords(); } });
onChoice('hookSpeed', (v) => { change((s) => { s.hook.speed = Number(v); }); playHook(); });
for (const id of ['hookVolume', 'hookLine', 'hookSeconds']) onSlide(id, (s, v) => { s.hook[id.slice(4).toLowerCase()] = v; });
$('hookLine').addEventListener('input', () => { showWords(); });
function playHook() { if (!hook) return; P.stop(); P.pos = 0; P.start(Math.min(full(), hookLength(hook) + 1)); }
$('hookPlay').onclick = playHook;
$('hookOwn').onchange = () => change((s) => { s.hook.own = $('hookOwn').value; });
$('hookReset').onclick = () => change((s) => { s.hook.edits = {}; });
/** The end card's look is kept for the next video. */
const changeOutro = (fn, options) => { change((s) => fn(s.outro), options); remember('outro', S.outro); };
const playOutro = () => { if (!outro) return; P.stop(); P.pos = Math.max(0, D.totalOf(keep) - 1); P.start(); };
$('outroOn').onchange = (e) => { changeOutro((o) => { o.on = e.target.checked; }); if (outro) playOutro(); };
onChoice('outroPreset', (v) => { changeOutro((o) => { o.preset = v; }); if (v !== 'own' || S.outro.text2) playOutro(); });
onChoice('outroSize', (v) => changeOutro((o) => { o.size = Number(v); }));
onChoice('outroDark', (v) => changeOutro((o) => { o.dark = v === '1'; }));
for (const id of ['outroText1', 'outroText2']) $(id).onchange = () => { const v = $(id).value; changeOutro((o) => { o[id.slice(5).toLowerCase()] = v; }); P.seek(D.totalOf(keep) + 0.01); };
onSlide('outroSeconds', (s, v) => { s.outro.seconds = v; }); $('outroSeconds').addEventListener('change', () => remember('outro', S.outro));
$('outroPlay').onclick = playOutro;
onChoice('musicLevel', (v) => change((s) => { s.music.level = v; }));
$('musicStart').oninput = () => { songStop(); $('musicStartV').textContent = clockText(Number($('musicStart').value)); };
$('musicStart').onchange = async () => {
  const start = Number($('musicStart').value);
  if (await ensureSong({ ...S.music, start })) change((s) => { s.music.start = start; }); else drawEnds();
};
$('musicHear').onclick = () => songPlay(S.music.id, S.music.name, S.music.start);
$('musicOff').onclick = () => { songStop(); change((s) => { s.music = { ...s.music, id: null, start: 0 }; }); };
$('musicRepeat').onchange = (e) => change((s) => { s.music.repeat = e.target.checked; });
$('musicFind').oninput = drawSongs;
$('musicFolder').onclick = () => { if (!phone?.musicPick) return toast('Choosing a folder works in the Android app.'); const e = phone.musicPick(); if (e) toast(`The folder could not be chosen: ${e}`); };
$('goSubs').onclick = () => openTab('subs');
$('transcribe').onclick = transcribe;
$('packGet').onclick = () => { const e = phone.packGet(packOf()); toast(e ? `The download could not be opened: ${e}` : 'When the download has finished, come back and press Choose the file.'); };
$('packOpen').onclick = () => { const e = phone.packOpen(packOf()); if (e) toast(`The file could not be chosen: ${e}`); };
$('packRemove').onclick = () => phone.packRemove(packOf());
$('forget').onclick = () => { const all = remembered('spellings') || {}; delete all[written()]; remember('spellings', all); draw(); };
$('next').onclick = () => openTab(STEPS[STEPS.findIndex(([name]) => name === tool) + 1][0]);
// Correcting a line needs the room of the video too, like typing the script.
const TYPED = 'input:not([type]), input[type=text]';
$('panels').addEventListener('focusin', (e) => { if (e.target.matches(TYPED)) { clearTimeout(typing); document.body.classList.add('typing'); } });
$('panels').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[type=text]')) e.target.blur(); });
$('panels').addEventListener('focusout', (e) => { if (e.target.matches(TYPED)) typing = setTimeout(() => document.body.classList.remove('typing'), 300); });
$('subsOn').onchange = (e) => change((s) => { s.subs = e.target.checked; });
for (const id of ['subSize', 'subCount', 'punchSize']) onSlide(id, (s, v) => { s[id] = v; });
for (const id of ['subHot', 'subHotColor']) onChoice(id, (v) => change((s) => { s[id] = v; }));
onChoice('subPlain', (v) => change((s) => { s.subPlain = v === '1'; }));
onChoice('punchEach', (v) => change((s) => { s.punchEach = v === '1'; }));
$('resetPlaces').onclick = () => change((s) => { s.subAt = { ...HOME.sub }; s.punchAt = { ...HOME.punch }; s.punchPlaces = {}; });
$('text').onclick = () => { if (!justDragged) $('play').click(); };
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
onChoice('into', (v) => { remember('into', v); change((s) => { s.script.into = v; }); });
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
$('wordsOpen').onclick = $('shutterOpen').onclick = () => $('wordsFile').click();
$('wordsFile').onchange = async () => {
  const f = $('wordsFile').files[0]; $('wordsFile').value = '';
  if (!f) return;
  try {
    if (f.size > 20e6) throw new Error('it is too large');
    const read = await readText(f), sound = JSON.parse(read).sounds?.shutter;
    localStorage.setItem('desktopWords', JSON.stringify(joinWords(remembered('desktopWords'), readDesktop(read))));
    if (typeof sound === 'string') { useShutter(sound); localStorage.setItem('shutter', JSON.stringify(sound)); shutterIn = true; }
    refresh(); toast(`Your words ${sound ? 'and the camera shutter of the desktop app are' : 'are'} in the app now. Transcribe again to use the words.`);
  } catch (e) { console.error(e); toast(`The words could not be read: ${e instanceof SyntaxError ? 'this is not the my_spellings.json of the desktop app' : e.message}.`); }
};
$('scriptMatch').onclick = matchScript;
$('export').onclick = save;
$('share').onclick = () => phone?.share();
new ResizeObserver(() => { if (V && $('stage').clientWidth) { layoutFrame(); line.draw(); } }).observe($('stage'));
new ResizeObserver(() => { if (V && $('line').clientWidth) line.draw(); }).observe($('line'));
/** Android could not open the video of a project: it was moved, deleted, or may no longer be read. */
window.onLost = () => {
  const p = opened;
  if (p) $('startMsg').textContent = `The video of “${p.name}” could not be opened by itself. Choose the same video once, and your edits come back.`;
  if (p) { $('find').hidden = false; $('find').onclick = () => { $('find').hidden = true; opened = p; $('file').click(); }; }
};
window.onHide = () => { songStop(); if (P.playing) { P.stop(); P.show(true); } keepNow(); };       // also called by Android when the app is left
document.addEventListener('visibilitychange', () => { if (document.hidden) window.onHide(); });
/** Android's Back button: true means the app dealt with it. */
window.onBack = () => {
  if (document.body.classList.contains('typing')) { document.activeElement.blur(); return true; }
  if (!$('busy').hidden) { if (!$('busyCancel').hidden) $('busyCancel').click(); return true; }
  if (P.playing) { P.stop(); return true; }
  if (solo) { songStop(); return true; }
  if (document.body.classList.contains('full')) { document.body.classList.remove('full'); return true; }
  if (own) { $('selCancel').click(); return true; }
  if (greying) { $('monoCancel').click(); return true; }
  if (pick) { choosePick(null); return true; }
  if (tool) { openTab(null); return true; }
  if (naming || dropping) { naming = dropping = null; drawHome(); return true; }
  if (!$('editor').hidden) { goHome(); return true; }
  return false;
};
if (!window.VideoEncoder || !window.AudioDecoder || !HTMLScriptElement.supports?.('importmap')) {
  $('pick').disabled = true;
  $('startMsg').textContent = 'This phone needs a newer Android System WebView. Update it in the Play Store, then open this app again.';
}

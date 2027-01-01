import * as D from './dsp.js';
import { drawBackdrop, filterAt, inSquare, mixed, outputSize, ownOfWhole, place, ratioOf, turned, turning, zoomRange } from './frame.js';
import { joinWords, lessons, readDesktop } from './words.js';
import { FONTS, current, saidAt, drawText, plainWord, punchPlan, shift, spoken, subtitlePlan, titlePlan, wordKey, wordsOf } from './text.js';
import { alike, retype, roman, skeleton } from './transcript.js';
import { Picture } from './picture.js';
import { Timeline } from './timeline.js';
import { HOOK_FONTS, brightAt, drawHook, drawOutro, hookLength, hookSoundAt, introPhrases, typedPhrases } from './hook.js';
import { steadied } from './steady.js';
import { hookSound, useShutter } from './music.js';
import { dropProject, keepCard, keepPart, keepWork, keptPart, keptWork, newProject, projects, trimParts } from './keep.js';
import { LOUD, arrange, clipAt, insertAlone, nextFrom, onlyOf, placeOver, runsOf, shotsOf, speechIn, talkTime, talking, vlogSound, vlogSpans } from './vlog.js';
import { audioScreen } from './audio.js';
import { firstPicture, joinCopies, openVideo, openSong, readAudio, songShape, exportVideo, cutOut, drawPerson, cutOutPainter, measureShake, layOf, thumbnails, isHeavy, lightCopy, BufferTarget, StreamTarget } from './export.js';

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
  turn: 0, shape: 'original', fill: true, move: 50, views: {}, whole: true, script: { text: '', language: remembered('language') || 'kokni', into: remembered('into') || 'same', heard: false, lines: [], takes: [], notes: [] },
  subs: true, subSize: 0, subCount: 4, subPlain: true, subHot: 'color', subHotColor: '#FFD84A', subAt: { ...HOME.sub },
  chosen: [], punchSize: 16, punchAt: { ...HOME.punch }, punchPlaces: {}, punchEach: false, times: {},
  // from, seconds: in the finished video, so a title at the start stays there; seconds is null for until the end. size: percent of the usual one.
  title: { text: '', from: 0, seconds: 3, back: 'box', color: '#111111', backColor: '#FFFFFF', solid: 100, size: 100, at: { x: 0.5, y: 0.2 } },
  hook: { style: 'none', speed: 1, sound: 'shutter', volume: 60, seconds: 2.5, line: 47, color: '#A9D3DF', edits: {}, own: '' },
  outro: { preset: 'follow', text1: '', text2: '', seconds: 1.5, size: 1, dark: false, ...remembered('outro'), on: false },
  music: { id: null, name: '', duration: 0, level: 'balanced', start: 0, from: 0, to: null, repeat: true },   // start: second of the song; from, to: seconds of the finished video, null for its end
  // Only in a vlog. clips: their order and which have talking; over: B-roll on top; alone: B-roll on its own (see vlog.js)
  clips: null, over: [], alone: [],
});
let S = defaults(), V = null;                                              // S: choices, V: the loaded video
let hook = null, outro = null;                                             // the opening and the end card, ready to draw; null when off
// talk: the talking that stays; keep: the same with B-roll on its own in between; shots: what is seen, with B-roll on top.
let talk = [], alones = [], top = [], shots = [], stops = [];
let keep = [], plan = [], spans = [], repeats = [], text = null, history = [], undone = [], sel = null;

/** What takes the shake out, or null. */
const steady = () => (S.steady.on && !unsteadied && V?.steady?.[S.steady.strength]) || null;
let unsteadied = false;                                                    // looking at the picture as it was recorded
/** The part of the preview's picture that is the clip: all of it, or what it takes of the square (see frame.js). */
function onlyClip(v) {
  const { videoWidth: w, videoHeight: h } = v, [a, b] = V.square ? inSquare(clipAt(V.clips, (v.seeking ? v.shownAt ?? v.currentTime : v.currentTime) + 0.01)) : [1, 1];
  return [w * (1 - a) / 2, h * (1 - b) / 2, w * a, h * b];
}
/** Draws the picture of a <video> as the finished video shows it, steadied and turned. */
const picturePainter = (v) => turning(steadied((g, ...r) => g.drawImage(v, ...onlyClip(v), ...r), steady(), v.shownAt ?? v.currentTime), S.turn);
/** Length of the finished video. The end card comes after the edit. */
const full = () => D.totalOf(keep) + (outro?.seconds || 0);
const view = () => turned(V, S.turn);                                      // the video's size as it is shown
/** The clips with talking, in the vlog's order. */
const talkers = () => talking(S.clips, V.clips);
const recorded = () => (V.clips ? talkers().reduce((n, c) => n + c.to - c.from, 0) : V.duration);
/** From where to where a part may go: one clip of a vlog, or the whole video. */
function bounds(a, b = a) {
  if (!V.clips) return [0, V.duration];
  const inside = (c) => Math.min(b, c.to) - Math.max(a, c.from), c = V.clips.reduce((m, x) => (inside(x) > inside(m) + 1e-6 ? x : m));
  return [c.from, c.to];
}
/** The sound levels, with silence where nobody talks. */
function talkDb(db) {
  if (!V.clips) return db;
  const out = new Float32Array(db.length).fill(-180);
  for (const c of talkers()) { const a = Math.round(c.from * 50); out.set(db.subarray(a, Math.floor(c.to * 50)), a); }
  return out;
}
const talkPcm = (pcm) => (V.clips ? onlyOf(pcm, talkers()) : pcm);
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
  const who = V.clips && talkers(), heard = !who ? V.repeats : V.repeats.filter((r) => who.includes(clipAt(V.clips, r.from)) && who.includes(clipAt(V.clips, r.nextFrom))).map((r) => { const [, end] = bounds(r.from); return { ...r, to: Math.min(r.to, end) }; });
  for (const r of heard) if (!out.some((s) => r.from < s.to && s.from < r.to)) out.push(r);
  return out.sort((a, b) => a.from - b.from);
}

/** Sentences to zoom on: the script's when it is matched, else guessed from the pauses. */
function findSpans() {
  if (!S.script.takes.length) return (V.clips ? vlogSpans(runsOf(keep, alones, V.clips)) : D.sentenceSpans(keep)).map(([from, to]) => ({ from, to }));
  const out = S.script.takes.map((t) => ({ from: D.srcToOut(t.from, keep), to: D.srcToOut(t.to, keep), text: S.script.lines[t.line] })).filter((s) => s.to - s.from > 0.3);
  out.sort((a, b) => a.from - b.from);
  out.forEach((s, i) => {                                                  // run up to the next sentence, so the zoom lasts the full one
    const end = out[i + 1]?.from ?? D.totalOf(keep);
    if (Math.abs(end - s.to) < 0.6) s.to = end;
    s.to = Math.min(s.to, stops.find((t) => t > s.from + 0.02) ?? Infinity);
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
    title: titlePlan(S.title, D.totalOf(keep)),
    subs: S.subs ? subtitlePlan(S.script, keep, { count: S.subCount, plain: S.subPlain, times: S.times, stops }) : [],
    punches: punchPlan(S.script, keep, S.chosen, S.punchPlaces, S.punchAt, S.times, stops),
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

/** Puts B-roll where it belongs. */
function placeBroll() {
  if (!V.clips) { keep = shots = talk; return; }
  const talks = talkers(), who = (t) => talks.includes(clipAt(V.clips, t)), loud = (list, id) => LOUD[list.find((b) => b.id === id).sound];
  const { keep: all, solo: own } = insertAlone(talk, S.alone, V.clips, talkers(), V.fps);
  keep = all; alones = own.map((s) => ({ ...s, gain: loud(S.alone, s.id) }));
  top = placeOver(S.over, keep, alones, V.clips, V.fps).map((s) => ({ ...s, gain: loud(S.over, s.id) }));
  shots = shotsOf(keep, top);
  for (const p of shots) p.free = !!p.id || !who(p[0]);
  stops = [...alones.map((s) => s.from), ...runsOf(keep, alones, V.clips).slice(1).map((r) => r.from)].sort((a, b) => a - b);
}

function refresh() {
  const at = D.outToSrc(P.pos, keep), after = outro && P.pos >= D.totalOf(keep) ? P.pos - D.totalOf(keep) : -1;
  const db = sound()?.db || V.db, who = V.clips && talkers();
  const speech = S.preset === 'Off' ? (who ? who.map((c) => [c.from, c.to]) : [[0, V.duration]]) : who ? speechIn(db, who, S) : D.computeKeep(db, V.duration, S);
  repeats = suggestions();
  const cuts = [...activeRepeats().map((r) => [r.from, r.to]), ...S.manual];
  talk = D.snapKeep(D.subtract(speech, cuts).sort((a, b) => a[0] - b[0]), V.fps, V.duration);
  if (who) talk = arrange(talk, who);
  placeBroll();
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
const picture = new Picture([$('video'), $('video2')], () => { placePicture(); drawSteady(); drawBack(); showOver(); });
const P = {
  pos: 0, playing: false, only: null, back: 0, node: null, ctx: null, until: null, original: false, backAt: 0, lineAt: 0,
  get parts() { return this.only || keep; },
  /** The same moments as what is seen: B-roll on top takes the place of the talking. */
  get shots() { return this.only || shots; },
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
  /** The moment of the original that is seen. */
  looks() { return D.outToSrc(this.pos, this.shots); },
  async start(until = null) {
    clearTimeout(this.again); this.again = 0;
    if (!this.parts.length) return toast('Everything is cut. Lower a setting or press Undo.');
    if (this.playing) this.stop();
    songStop(); hideEnds();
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
    if (!this.ended) picture.start(this.shots, this.pos);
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
    if (this.ended && !exact) { if (picture.playing) picture.stop(); this.pair(false); } else if (exact) picture.still(src ?? peeked() ?? Math.min(this.looks(), V.duration - 0.03)); else this.pair(picture.follow(this.shots, this.pos));
    placePicture();
    if (picture.front !== steadyOf) drawSteady();                          // the two copies of the video changed places
    const z = this.only || peeked() !== undefined || top.some((b) => this.pos >= b.from && this.pos < b.to) ? 1 : D.zoomAt(plan, this.pos, S.zoomStyle), pic = $('pic');
    this.z = z;
    pic.style.transformOrigin = `50% ${S.focus}%`;
    pic.style.transform = z === 1 ? '' : `scale(${z})`;
    const t = performance.now();
    // A phone screen can refresh 120 times a second. The picture needs that; the timeline does not.
    const calm = !this.playing || t - this.lineAt > 30;
    if (t - this.backAt > 100) { this.backAt = t; drawBack(); }              // the blurred edges can change more slowly
    showText(); showOver();
    if (!calm) return;
    this.lineAt = t;
    if (trim) { if (this.only) trim.at = Math.min(trim.clip.to - 0.03, this.src()); drawTrim(); }
    $('now').textContent = clockText(trim ? trim.at - trim.clip.from : this.pos);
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
const soundKey = () => JSON.stringify([V.url, S.clean && S.strength, keep, full(), S.music, !!song, hook && S.hook.sound !== 'none' ? [S.hook.sound, S.hook.volume, hookSoundAt(hook), shutterIn] : 0, V.clips && [alones, top]]);
function soundtrack() {
  const pcm = sound()?.pcm || V.raw, voice = V.clips ? vlogSound(pcm, V.raw, keep, alones, top) : D.cutAudio(pcm, keep), seconds = full(), music = S.music.id && song ? { level: S.music.level, repeat: S.music.repeat, from: songBar().from, to: songBar().to } : null;
  const effect = (hook && S.hook.sound !== 'none' ? { sides: hookSound(S.hook.sound), at: hookSoundAt(hook), volume: S.hook.volume / 100 } : null);
  return new Promise((ok, no) => { mixing.set(++mixId, { ok, no }); mixWorker().postMessage({ id: mixId, voice, seconds, music, hook: effect }, [voice.buffer]); });
}

// ---------------------------------------------------------------- drawing
const showPlay = (on) => { $('play').innerHTML = icon(on ? 'pause' : 'play'); $('play').setAttribute('aria-label', on ? 'Pause' : 'Play'); };
let trim = null, sliding = null, carry = null, ends = null;                 // the vlog's clips: see the shelf
/** The moment of a clip that is looked at instead of the edit, if there is one. */
const peeked = () => carry?.src ?? trim?.at;
let tool = null, pick = null;                                              // the open sheet, and the text chosen on the timeline
const WHOLE = ['pauses', 'repeats'];                                       // these show the whole video, with the cut parts dark
let whole = null;
/** Puts the timeline where the player is. */
const here = () => { if (P.only && V.clips && !WHOLE.includes(tool)) return; if ((P.ended || V.clips) && !WHOLE.includes(tool)) line.at = P.pos; else line.center(P.src()); };
const line = new Timeline($('line'), () => ({ lane: WHOLE.includes(tool) ? whole : keep, keep, plan, peaks: V && (sound()?.peaks || V.peaks), text, sel, pick, thumbs: V.thumbs, turn: S.turn, tail: outro && !WHOLE.includes(tool) ? outro.seconds : 0, hook: WHOLE.includes(tool) ? 0 : hookLength(hook), mono: S.mono, vlog: !!V?.clips && !WHOLE.includes(tool), ghost: carry?.id, mark: carry?.mark, top, alones, clips: V?.clips, song: WHOLE.includes(tool) ? null : songBar() }), {
  touch() { if (P.playing) { P.stop(); P.show(true); } if (trim) { trim = null; draw(); P.show(true); } },
  part: (start) => moveSong('strip', start),
  tap: (src) => tool === 'repeats' && selectTalk(src),
  slide(src, at) {
    if (V.clips && !WHOLE.includes(tool)) { P.pos = Math.min(at, Math.max(0, full() - 0.02)); return P.show(true); }
    if (outro && !WHOLE.includes(tool) && at >= D.totalOf(keep)) { P.pos = Math.min(at, full() - 0.02); return P.show(true); }
    P.pos = Math.min(D.srcToOut(src, keep), Math.max(0, D.totalOf(keep) - 0.02)); P.show(true, src);
  },
  stretched() { $('stretch').value = line.stretched * 100; },
  select(i, t) {
    const [lo, hi] = bounds(...sel);
    sel[i] = i ? Math.min(hi, Math.max(t, sel[0] + 0.05)) : Math.max(lo, Math.min(t, sel[1] - 0.05));
    line.draw(); drawSelection(); if (greying) drawMono(); picture.still(sel[i]);                   // the picture at the edge being moved
  },
  pick: choosePick,
  text({ kind, id, part }, by, row) {
    if (kind === 'song') return moveSong(part, by);
    if (kind === 'title') return moveTitle(part, by);
    if (kind === 'over' || kind === 'alone') return moveBroll({ kind, id, part }, by, row);
    moving ??= { before: structuredClone(S), list: listOf(kind) };
    S.times = { ...moving.before.times };
    for (const [k, [a, b]] of Object.entries(shift(moving.list, id, part, by, D.totalOf(keep)))) S.times[k] = [D.outToSrc(a, keep), D.outToSrc(b - 1e-3, keep) + 1e-3];
    planText(); shown = ''; showText(); line.draw(); drawPick();
  },
  textDone() { if (songMove) return songMoved(); hideEnds(); if (!moving) return; noteUndo(moving.before); const { title } = moving; moving = null; if ((V.clips || title) && !WHOLE.includes(tool)) P.pos = Math.min(line.at, Math.max(0, full() - 0.02)); refresh(); },
});
let moving = null;
const listOf = (kind) => (kind === 'title' ? [text.title].filter(Boolean) : kind === 'sub' ? text.subs : kind === 'punch' ? text.punches : kind === 'song' ? [songBar()].filter(Boolean) : kind === 'over' ? top : alones);

/** Chooses a text on the timeline: it gets handles, and its own buttons take the place of the tools. */
function choosePick(p) {
  if (!p && !pick) return;
  const clip = p && ['over', 'alone'].includes(p.kind);
  if (!p) $('toast').hidden = true;
  if (clip) { if (tool !== 'clips') openTab('clips'); trim = null; } else if (p && tool && !(['punch', 'title'].includes(tool) && p.kind === tool)) openTab(null, true);
  if (p?.id !== pick?.id) { sliding = null; slipping = false; }
  pick = p;
  if (!p && !tool && V.clips) openTab('clips'); else draw();
  if (p?.kind === 'song') { if (!remembered('trimmedSong')) { remember('trimmedSong', true); toast('Drag the white ends to trim the song. The strip below is the whole song: drag its frame to choose the part you want.'); } } else if (p && !clip && !remembered('movedText')) { remember('movedText', true); toast('Drag it to move it. Drag its white ends to change how long it stays.'); }
}
function drawPick() {
  if (pick && V.clips && ['over', 'alone'].includes(pick.kind)) pick.kind = S.over.some((b) => b.id === pick.id) ? 'over' : 'alone';   // it was moved from one to the other
  const it = pick && listOf(pick.kind).find((x) => x.id === pick.id);
  if (!it) pick = null;
  const bar = pick && !tool, home = tool === 'clips' || (bar && !!V.clips);
  $('pickBar').hidden = !bar; $('tools').hidden = !home && (!!tool || !!bar);
  // The bars are equally high, so the timeline does not move away under the finger. The times go in the top line.
 const tune = bar && pick.kind === 'song', inSong = (t) => clockText(Math.min(t, S.music.duration));
  $('length').replaceChildren(...(tune ? [`${(it.to - it.from).toFixed(1)} s`, small(` ${inSong(it.start)} to ${inSong(it.start + it.to - it.from)} of ${clockText(it.duration)}`)] : bar ? [`${(it.to - it.from).toFixed(1)} s`, small(` from ${clockText(it.from)}`)] : [minutes(full()), small(` was ${minutes(recorded())}`)]));
  if (!bar) return;
  $('pickEdit').hidden = pick.kind !== 'title' && (pick.kind !== 'sub' || !S.script.heard); $('pickOff').hidden = tune || pick.kind === 'sub'; $('pickUsual').hidden = tune || pick.kind === 'title';
  for (const id of ['songFrom', 'songTo', 'songSlip', 'songMore']) $(id).hidden = !tune;
  $('songSlip').setAttribute('aria-pressed', String(slipping)); $('songSlip').lastChild.textContent = slipping ? 'Slide done' : 'Slide inside';
  $('pickUsual').disabled = !S.times[it.id];
}
/** Shapes the preview exactly like the saved video. */
function layoutFrame() {
  const stage = $('stage'), r = ratioOf(view(), S.shape), w = Math.min(stage.clientWidth, stage.clientHeight * r);
  $('frame').style.width = `${w}px`; $('frame').style.height = `${w / r}px`;
  size = [w, w / r]; placePicture(true);
  drawSteady();
  const c = $('back'), o = $('text'), k = devicePixelRatio || 1;
  o.width = Math.round(w * k); o.height = Math.round(w / r * k); shown = '';
  showText();
  const over = $('over'), fine = Math.min(2, k);
  over.width = Math.round(w * fine); over.height = Math.round(w / r * fine); overlaid = ''; showOver();
  c.width = 270; c.height = Math.round(270 / r);
  drawBack();
}

/** The clip of a vlog that a player shows. Every clip can be placed on its own; a single video has one place. */
let seenClip = null, size = [0, 0], placedAs = '';
function seenNow() {
  if (!V.clips) return null;
  const v = picture.front;
  const t = v.seeking ? v.shownAt : v.currentTime;                         // while it jumps, the last picture it reached still shows
  if (t !== undefined || !V.clips.includes(seenClip)) seenClip = clipAt(V.clips, (t ?? v.currentTime) + 0.01);
  return seenClip;
}
const viewKey = (clip) => clip?.id ?? 'all';
/** Where the picture of this clip sits in the frame. The saved video works it out in the same way. */
const shapeNow = () => ratioOf(view(), S.shape), clipView = (clip) => turned(clip || V, S.turn);
const placed = (clip) => place(clipView(clip), shapeNow(), S.fill, S.move / 100, S.views[viewKey(clip)]);
/** Puts the picture in its place. fresh: also give the steadied picture the right number of pixels. */
function placePicture(fresh) {
  const clip = seenNow(), p = placed(clip), [w, h] = size, id = [viewKey(clip), p.x, p.y, p.w, p.h, w, h, S.turn].join(), other = viewKey(clip) !== placedAs.split(',')[0];
  if (id === placedAs && !fresh) return;
  placedAs = id;
  const bare = p.w < 0.999 || p.h < 0.999;
  for (const { style: v } of [$('video'), $('video2')]) {
    const bw = p.w * w, bh = p.h * h, [a, b] = V.square ? inSquare(clip) : [1, 1], [iw, ih] = S.turn % 2 ? [bh, bw] : [bw, bh], vw = iw / a, vh = ih / b;
    v.width = `${vw}px`; v.height = `${vh}px`;
    v.left = `${p.x * w + (bw - vw) / 2}px`; v.top = `${p.y * h + (bh - vh) / 2}px`;
    v.transform = S.turn ? `rotate(${S.turn * 90}deg)` : '';
    v.clipPath = V.square && bare ? `inset(${50 * (1 - b)}% ${50 * (1 - a)}%)` : '';   // what is beside the clip in the square
  }
  const still = $('steady'), sharp = Math.min(devicePixelRatio || 1, Math.max(1, 2000 / Math.max(p.w * w, p.h * h)), 4000 / Math.max(p.w * w, p.h * h));
  still.hidden = !steady();
  still.style.width = `${p.w * w}px`; still.style.height = `${p.h * h}px`; still.style.left = `${p.x * w}px`; still.style.top = `${p.y * h}px`;
  if ((fresh || other) && !still.hidden) { still.width = Math.round(p.w * w * sharp); still.height = Math.round(p.h * h * sharp); if (!fresh) drawSteady(); }
  const c = $('back');
  if (c.hidden === bare) { c.hidden = !bare; if (bare && !fresh) drawBack(); }
  $('refit').hidden = !S.views[viewKey(clip)];
}
let shown = '', boxes = {};
/** Draws the title, subtitles and punch words for this moment, only when they change. */
function showText() {
  const c = $('text'), ok = text && !P.only && peeked() === undefined && !P.ended, intro = hook?.style === 'intro' && P.pos < hook.seconds;   // the intro has its own words
  const words = ok && !intro, sub = words && current(text.subs, P.pos), id = ok ? JSON.stringify([text.title && current([text.title], P.pos), sub?.text, sub && text.hot && [text.hot, saidAt(sub, P.pos)], words && current(text.punches, P.pos), text.subAt, text.subSize, text.punchSize, c.width, c.height]) : '-';
  if (id === shown) return;
  shown = id;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  boxes = ok ? drawText(g, c.width, c.height, P.pos, text, intro) : {};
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
  const shown = (_, { mediaTime }) => { v.shownAt = mediaTime; if (v === picture.front && V) { placePicture(); drawSteady(); } v.requestVideoFrameCallback(shown); };
  v.requestVideoFrameCallback(shown);
}

let shaking = null;
/** What the kept measuring belongs to. Before 3.8 clips of another shape were measured without their sides. */
const shakeOf = (v) => (v.square ? `${v.of}|whole` : v.of);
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
      keepPart(mine.project, 'shake', shakeOf(mine), mine.shake);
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
  const c = $('over'), w = c.width, h = c.height, opening = !P.only && peeked() === undefined && !P.ended && hook && P.pos < hookLength(hook), pic = $('pic');
  const filter = P.ended ? '' : filterAt(S.mono, P.looks(), opening ? brightAt(hook, P.pos) : 1);
  if (pic.style.filter !== filter) { pic.style.filter = filter; $('frame').classList.toggle('grey', !!filter); }
  if (!opening && !P.ended && !overlaid) return;
  const g = c.getContext('2d');
  g.clearRect(0, 0, w, h);
  overlaid = opening || P.ended;
  if (P.ended) return drawOutro(g, w, h, P.pos - D.totalOf(keep), outro);
  if (!opening) return;
  const v = picture.front, masks = V.masks?.key === cutKey() ? V.masks.list : [], z = D.zoomAt(plan, P.pos, S.zoomStyle), p = placed(seenNow()), t = v.shownAt ?? v.currentTime, box = [p.x * w, p.y * h, p.w * w, p.h * h];
  drawHook(g, w, h, P.pos, hook, masks.length && v.readyState >= 2
    ? () => drawPerson(g, w, h, masks, t, { z, x: w * (1 - z) * 0.5, y: h * (1 - z) * S.focus / 100 }, filter, (q) => picturePainter(v)(q, ...box), (q, c) => cutOutPainter(c, steady(), t, S.turn)(q, ...box)) : null);
}

// ---------------------------------------------------------------- the person cut out for the opening words
let cutter = null, cutting = null, cutTimer = 0;
/** The moments of the original video that the opening shows, at most 30 a second. */
function cutTimes() {
  const out = [], step = V.fps >= 50 ? 2 : 1;
  let left = Math.round(hook.seconds * V.fps) + 1;
  for (const [a, b] of shots) for (let i = Math.round(a * V.fps); i < Math.round(b * V.fps) && left > 0; i++, left--) if (left % step === 0) out.push((i + 0.5) / V.fps);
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
  return (songFile = { id, open, blob, url: URL.createObjectURL(blob) });
};
/** Makes sure the sound for these music choices is there. */
async function ensureSong({ id, start, name }) {
  const key = `${id}|${start}`;
  if (!id || song?.key === key) return true;
  P.stop(); songStop(); busy('Reading the song…');
  try { const { open } = await readSong(id); shapeOf(id); const sides = await open.read(start, V.duration + 5); mixWorker().postMessage({ sides }, sides.map((x) => x.buffer)); song = { key }; return true; }
  catch (e) { console.error(e); toast(`${name} could not be used: ${e.message}.`); return false; }
  finally { busy(); }
}
/** Works out what the song looks like, in the background. */
const shapes = new Map();
function shapeOf(id) {
  if (shapes.has(id)) return;
  shapes.set(id, null);
  songShape(songFile.blob).then((shape) => { shapes.set(id, shape); if (V) line.draw(); }, (e) => { shapes.delete(id); console.error(e); });
}
/** The song's bar on the timeline: what is heard of it, in seconds of the finished video. */
function songBar() {
  const m = S.music, all = full();
  if (!m.id) return null;
  const from = Math.max(0, Math.min(m.from, all - 0.5)), to = Math.min(m.to ?? all, all, m.repeat || !m.duration ? all : from + m.duration - m.start);
  return { id: 'song', from, to: Math.min(all, Math.max(from + 0.5, to)), text: m.name, start: m.start, duration: m.duration || all, shape: shapes.get(m.id) };
}
let songMove = null, slipping = false;                                     // slipping: dragging the bar moves the song inside it
/** The song's choices after a drag. part: an end, the whole bar (move), or the song inside it (slip; strip gives its new start). */
function songAfter(m, bar, part, by) {
  const all = full(), len = bar.to - bar.from, near = 7 / line.pps, last = Math.max(0, bar.duration - 1), snap = (t) => (line.at === P.pos && Math.abs(t - P.pos) < near ? P.pos : t);
  if (part === 'from') {
    const least = -Math.min(bar.from, m.start), most = Math.max(least, Math.min(len - 0.5, last - m.start)), go = Math.max(least, Math.min(most, snap(bar.from + by) - bar.from));
    return { ...m, from: bar.from + go, start: m.start + go };
  }
  if (part === 'to') {
    const end = m.repeat ? all : Math.min(all, bar.from + bar.duration - m.start), to = Math.max(bar.from + 0.5, Math.min(end, snap(bar.to + by)));
    return { ...m, from: bar.from, to: to > end - near ? null : to };
  }
  if (part === 'move') { const from = Math.max(0, Math.min(all - 0.5, snap(bar.from + by))); return { ...m, from, to: m.to === null ? null : from + m.to - bar.from }; }
  return { ...m, start: Math.max(0, Math.min(Math.max(m.start, bar.duration - len), part === 'slip' ? m.start - by : by)) };   // the bar stays filled
}
function moveSong(part, by) {
  songMove ??= { before: structuredClone(S), bar: songBar() };
  S.music = songAfter(songMove.before.music, songMove.bar, part === 'move' && slipping ? 'slip' : part, by);
  line.draw(); drawPick();
}
/** The end of a drag: one undo step, and the song is read again when it starts somewhere else. */
async function songMoved() {
  const { before } = songMove, next = S.music;
  songMove = null; P.pos = Math.min(line.at, Math.max(0, full() - 0.02));
  if (JSON.stringify(next) === JSON.stringify(before.music)) return refresh();
  if (await ensureSong(next)) noteUndo(before); else S.music = before.music;
  refresh();
}
/** Start here, End here: trims the song at the white line. */
function songCut(part) {
  P.stop();
  const bar = songBar(), at = P.pos, by = at - bar[part];
  if (part === 'from' ? at > bar.to - 0.5 : at < bar.from + 0.5) return toast(part === 'from' ? 'The song has already ended here. Move the white line into the song first.' : 'The song has not started here yet. Move the white line into the song first.');
  moveSong(part, by);
  const short = Math.abs(songBar()[part] - at) > 0.05;
  songMoved();
  if (short) toast(part === 'from' ? 'The song has nothing before this. Drag the bar to move it.' : 'The song is over before this. Repeat it, or choose an earlier part.');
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
  const next = { ...S.music, id, name: title(name), start: 0, from: 0, to: null };
  if (!(await ensureSong(next))) return;
  next.duration = songFile.open.duration;
  change((s) => { s.music = next; }); $('panels').scrollTop = 0;
}

// ---- moving things on the picture: a text with one finger; the video itself with one finger beside the texts, or with two
let drag = null, justDragged = false, hand = null;
const fingers = new Map();
/** Where the fingers are: their middle as parts of the frame, before the sentence zoom enlarges the picture, and how far apart they are. */
function gripOf(points) {
  const r = $('frame').getBoundingClientRect(), n = points.length, x = points.reduce((s, p) => s + p.x, 0) / n, y = points.reduce((s, p) => s + p.y, 0) / n, z = P.z || 1, focus = S.focus / 100;
  return { x: ((x - r.left) / r.width - 0.5) / z + 0.5, y: ((y - r.top) / r.height - focus) / z + focus, far: n > 1 ? Math.max(20, Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)) : 0 };
}
/** Holds the picture as it is now; moves are counted from here. */
function holdVideo() { Object.assign(hand, { grip: gripOf([...fingers.values()]), at: placed(hand.clip), z: S.views[viewKey(hand.clip)]?.z ?? 1 }); }
/** The first real move: the video stops, and the clip that is seen is the one that moves. */
function takeHold() {
  if (P.playing) { P.stop(); P.show(true); }
  hand.moved = justDragged = true;
  hand.clip = V.clips && clipAt(V.clips, (picture.wanted ?? picture.front.currentTime) + 0.01);
}
/** Places the picture so that the point that was at from is now at to, times as large as it was when held. */
function putPicture(from, to, times) {
  const { clip, at, z: z0 } = hand, key = viewKey(clip), [least, most] = zoomRange(clipView(clip), shapeNow(), S.fill), part = (v) => Math.min(1, Math.max(0, v));
  let z = Math.min(most, Math.max(least, z0 * times));
  if (times !== 1 && Math.abs(z - 1) < 0.03) z = 1;                         // the usual size is easy to find again
  const was = S.views[key], k = z / z0, w = at.w * k, h = at.h * k;
  const share = (a, b, start, long, size, old) => {
    if (Math.abs(1 - size) < 1e-3) return old;                             // it fits exactly, so there is nothing to move
    const v = part((b - (a - start) / long * size) / (1 - size));
    return size < 1 && Math.abs(v - 0.5) * (1 - size) < 0.015 ? 0.5 : v;   // a smaller picture stops in the middle
  };
  const usual = S.fill ? S.move / 100 : 0.5, own = { z, x: share(from.x, to.x, at.x, at.w, w, was?.x ?? usual), y: share(from.y, to.y, at.y, at.h, h, was?.y ?? usual) };
  if (z === (was?.z ?? 1) && own.x === (was?.x ?? usual) && own.y === (was?.y ?? usual)) return false;
  if (!hand.noted) { hand.noted = true; noteUndo(structuredClone(S)); }
  S.views = { ...S.views, [key]: own };
  if (z === 1 && own.x === usual && own.y === usual) delete S.views[key];
  placePicture(); showOver();
  return true;
}
function setDown() { const { noted } = hand; hand = null; if (noted) refresh(); }
function moveVideo() {
  const now = gripOf([...fingers.values()]);
  if (!hand.moved) {
    if (fingers.size < 2 && Math.hypot(...['x', 'y'].map((k) => [...fingers.values()][0][k] - hand.first[k])) < 8) return;   // still a tap
    takeHold(); return holdVideo();
  }
  const { grip } = hand;
  if (!putPicture(grip, now, grip.far ? now.far / grip.far : 1) && !hand.noted && !hand.told && fingers.size < 2) {
    const p = hand.at;
    if (Math.abs(p.w - 1) < 1e-3 && Math.abs(p.h - 1) < 1e-3) { hand.told = true; toast(matchMedia('(pointer: fine)').matches ? 'Scroll on the video to zoom in first. Then drag it to move it.' : 'Pinch with two fingers to zoom in first. Then drag the video to move it.'); }
  }
}
let wheelEnd = 0;
/** The wheel, or two fingers on a touchpad, for a computer without a touch screen. */
function wheelVideo(e) {
  e.preventDefault();
  if (!V || P.ended || drag || fingers.size) return;
  const point = { x: e.clientX, y: e.clientY };
  if (!hand) { hand = {}; const was = justDragged; takeHold(); justDragged = was; }
  const at = gripOf([point]);
  Object.assign(hand, { at: placed(hand.clip), z: S.views[viewKey(hand.clip)]?.z ?? 1 });
  putPicture(at, at, Math.exp(-e.deltaY * (e.deltaMode ? 30 : 1) * (e.ctrlKey ? 0.01 : 0.0015)));
  clearTimeout(wheelEnd); wheelEnd = setTimeout(wheelDone, 400);
}
function wheelDone() { clearTimeout(wheelEnd); wheelEnd = 0; if (hand) setDown(); }
function fingerDown(e) {
  if (e.button > 0) return;
  if (wheelEnd) wheelDone();
  if (e.isPrimary) { fingers.clear(); if (hand) setDown(); }                 // a finger whose end was never told
  if (!V || P.ended || fingers.size > 1) return;
  const point = { x: e.clientX, y: e.clientY };
  if (!fingers.size) {
    startDrag(e);
    if (drag) { Object.assign(drag, { id: e.pointerId, first: point }); fingers.set(e.pointerId, point); return; }
    hand = { first: point };
  } else if (drag) {
    if (drag.far) return;                                                  // a text is on its way: the second finger changes nothing
    S = drag.before; drag = null; planText(); shown = ''; showText();       // both fingers go to the video, also when one began on a text
    hand = {};
  }
  $('text').setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, point);
  if (fingers.size > 1) { if (!hand.moved) takeHold(); holdVideo(); }
}
function fingerMove(e) {
  if (!fingers.has(e.pointerId)) return;
  const point = { x: e.clientX, y: e.clientY };
  fingers.set(e.pointerId, point);
  if (drag) { if (Math.hypot(point.x - drag.first.x, point.y - drag.first.y) > 10) drag.far = true; return moveDrag(e); }
  if (hand) moveVideo();
}
function fingerUp(e) {
  if (!fingers.delete(e.pointerId)) return;
  if (drag) return endDrag();
  if (!hand) return;
  if (fingers.size) holdVideo(); else setDown();                                  // the finger that stays goes on moving it
}

function startDrag(e) {
  justDragged = false;
  const c = $('text'), r = c.getBoundingClientRect(), k = c.width / r.width, x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k, slack = 14 * k;
  const hit = ['punch', 'sub', 'title'].find((n) => boxes[n] && x > boxes[n].x - slack && x < boxes[n].x + boxes[n].w + slack && y > boxes[n].y - slack && y < boxes[n].y + boxes[n].h + slack);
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
  if (hit === 'title') S.title.at = text.title.at = at;
  else if (hit === 'sub') S.subAt = text.subAt = at;
  else if (S.punchEach) S.punchPlaces = { ...S.punchPlaces, [key]: at };
  else { S.punchAt = at; S.punchPlaces = {}; }
  if (hit === 'punch') text.punches = punchPlan(S.script, keep, S.chosen, S.punchPlaces, S.punchAt, S.times, stops);
  shown = ''; showText();
}
function endDrag() {
  if (!drag) return;
  const { moved, before } = drag;
  drag = null; shown = '';
  if (moved) { noteUndo(before); refresh(); } else showText();
}

// ---- the title
/** Goes to where the title can be seen. */
function showTitle() { const it = text.title; if (it && !P.playing && !P.again && !(P.pos >= it.from && P.pos < it.to)) P.seek(Math.min(it.from + 0.1, (it.from + it.to) / 2)); }
function dropTitle() { P.stop(); pick = null; change((s) => { s.title.text = ''; }); }
/** The title's bar on the timeline, or one of its ends, after a drag. */
function moveTitle(part, by) {
  moving ??= { before: structuredClone(S), title: text.title };
  const { from, to } = moving.title, total = D.totalOf(keep), least = Math.min(0.5, to - from), near = 7 / line.pps, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let a = from, b = to;
  if (part === 'move') { a = clamp(from + by, 0, total - (to - from)); b = a + to - from; } else if (part === 'from') a = clamp(from + by, 0, to - least); else b = clamp(to + by, from + least, total);
  if (a < near && part !== 'to') { if (part === 'move') b -= a; a = 0; }
  S.title = { ...S.title, from: a, seconds: b > total - near && part !== 'move' ? null : b - a };
  planText(); shown = ''; showText(); line.draw(); drawPick(); drawTitleTab();
}
function drawTitleTab() {
  const t = S.title, it = text.title, total = D.totalOf(keep), box = $('titleText'), len = it ? it.to - it.from : 0, slide = $('titleSeconds');
  if (document.activeElement !== box) box.value = t.text;
  $('titleBox').hidden = !it;
  if (!it) return;
  slide.max = Math.max(0.5, Math.min(30, total - it.from)); slide.value = len; $('titleSecondsV').textContent = `${len.toFixed(1)} s`;
  const all = len > total - 0.05;
  $('titleWhen').textContent = `${all ? 'It shows during the whole video.' : `It shows from ${clockText(it.from)} to ${clockText(it.to)}.`} On the timeline, drag its bar to move it, or its white ends to change the length.`;
  $('titleWhole').disabled = all;
  choose('titleBack', t.back); $('titleBackBox').hidden = t.back === 'none';
  $('titleSolid').value = t.solid; $('titleSolidV').textContent = `${t.solid}%`; $('titleSize').value = t.size; $('titleSizeV').textContent = `${t.size}%`;
  titleColor(t.color); titleBackColor(t.backColor);
}
const hexOf = (hue, light) => { const l = light / 100, a = 0.85 * Math.min(l, 1 - l); return `#${[0, 8, 4].map((n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }).join('')}`.toUpperCase(); };
/** Ready colours in a row, and a last button to mix any other one. Returns what shows the colour in use. */
function colours(id, set) {
  const box = $(id), name = box.getAttribute('aria-label'), dots = document.createElement('div'), mix = document.createElement('div'), any = document.createElement('button');
  const ready = Object.entries({ White: '#FFFFFF', Black: '#111111', Red: '#E5342B', Yellow: '#FFD84A', Green: '#5CE08A', Blue: '#5CC8FF' });
  let hue = 280, light = 60, fresh = true;
  box.removeAttribute('aria-label'); dots.className = 'swatches'; dots.setAttribute('role', 'radiogroup'); dots.setAttribute('aria-label', name); mix.className = 'mix'; mix.hidden = true;
  const dot = (b, label, fn) => { b.setAttribute('role', 'radio'); b.setAttribute('aria-label', label); b.onclick = fn; dots.append(b); };
  for (const [label, v] of ready) { const b = document.createElement('button'); b.dataset.v = v; b.style.background = v; dot(b, label, () => { mix.hidden = true; set(v, true); }); }
  any.className = 'any'; dot(any, 'Another colour', () => { mix.hidden = false; set(hexOf(hue, light), true); mix.scrollIntoView({ block: 'nearest' }); });
  const slider = (label, max, fn) => {
    const l = document.createElement('label'), s = document.createElement('span'), i = document.createElement('input');
    l.className = 'slide'; s.textContent = label; Object.assign(i, { type: 'range', min: 0, max, step: 1 }); l.append(s, i); mix.append(l);
    i.oninput = () => { fn(Number(i.value)); set(hexOf(hue, light), fresh); fresh = false; }; i.onchange = () => { fresh = true; };
    return i;
  };
  const h = slider('Colour', 359, (v) => { hue = v; }), l = slider('Dark to light', 100, (v) => { light = v; });
  h.style.background = `linear-gradient(90deg, ${[0, 60, 120, 180, 240, 300, 359].map((v) => hexOf(v, 55)).join()})`;
  box.append(dots, mix);
  return (now) => {
    const own = !ready.some(([, v]) => v === now);
    if (own && now !== hexOf(hue, light)) {                                // mixed earlier: find it back
      const [r, g, b] = [1, 3, 5].map((k) => parseInt(now.slice(k, k + 2), 16) / 255), top = Math.max(r, g, b), low = Math.min(r, g, b), d = top - low;
      light = Math.round(50 * (top + low)); if (d) hue = Math.round(60 * (top === r ? ((g - b) / d + 6) % 6 : top === g ? (b - r) / d + 2 : (r - g) / d + 4)) % 360;
    }
    for (const b of dots.children) b.setAttribute('aria-checked', String(b === any ? own : b.dataset.v === now));
    any.style.background = own ? now : ''; h.value = hue; l.value = light;
    l.style.background = `linear-gradient(90deg, #000, ${hexOf(hue, 50)}, #fff)`;
  };
}
const setColour = (key) => (v, undo) => { change((s) => { s.title[key] = v; }, { undo }); showTitle(); };
const titleColor = colours('titleColor', setColour('color')), titleBackColor = colours('titleBackColor', setColour('backColor'));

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
  if (!c.hidden && v.readyState >= 2) drawBackdrop(c.getContext('2d'), c.width, c.height, picturePainter(v), clipView(seenNow()));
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
  P.back = trim ? P.pos : D.srcToOut(t[0], keep);
  P.only = D.joinRanges([[t[0], t[1]], [t[2] ?? 0, t[3] ?? 0]].map(([a, b]) => { const [lo, hi] = bounds(a, b); return [Math.max(lo, a), Math.min(hi, b)]; }));
  if (V.clips) for (const p of P.only) p.free = !talkers().includes(clipAt(V.clips, p[0])); P.buf = null; P.pos = 0;
  P.start();
}

/** Selecting a part on the timeline, in the original video's seconds. */
let own = false, turnOf = 0;                                               // own: cutting a part yourself; turnOf: which repeat is shown
function startSelection(from, to) {
  P.stop();
  const [lo, hi] = bounds(from, to);
  sel = [Math.max(lo, from), Math.min(hi, to)];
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
  const [lo, hi] = bounds(src), part = D.talkAt((sound()?.db || V.db).subarray(Math.round(lo * 50), Math.ceil(hi * 50)), hi - lo, src - lo, S.offsetDb)?.map((t) => t + lo);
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
function setMono(part, on) { change((s) => { if (V.clips) s.mono = on ? D.joinRanges([...s.mono, part]) : D.subtract(s.mono, [part]); else s.mono = on ? D.addPart(s.mono, part, keep) : D.subtract(s.mono, [D.toEdges(part, keep)]); }); }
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
const onChoice = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) fn(b.dataset.v); });
const small = (t) => { const s = document.createElement('small'); s.textContent = t; return s; };
const seen = new Set();                                                    // tools that were opened for this video
function draw() {
  const total = full();
  whole = V.clips ? talkers().map((c) => [c.from, c.to]) : [[0, V.duration]];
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
  const cut = recorded() - D.totalOf(V.speechParts);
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
  choose('ratio', S.shape); choose('fill', S.fill ? 1 : 0); $('move').value = 100 * (S.views[viewKey(seenNow())]?.[moveSide()] ?? S.move / 100);
  $('fitting').hidden = S.shape === 'original' && !V.square; $('moveRow').hidden = !S.fill;
  drawBroll(); drawShelf(); drawScript(); drawTitleTab(); drawTextTabs(); drawEnds();

  choose('size', S.size);
  const [w, h] = outputSize(view(), S.size, S.shape, S.fill);
  $('exportNote').textContent = `${w} × ${h}, ${V.fps} frames per second, ${clockText(total)} long. Keep the app open while it saves.`;
  const done = { noise: S.clean, steady: S.steady.on, pauses: seen.has('pauses'), repeats: seen.has('repeats'), subs: S.subs && S.script.takes.length > 0, title: !!text.title, punch: S.chosen.length > 0, zoom: seen.has('zoom'), mono: S.mono.length > 0, hook: !!hook, outro: !!outro, music: !!S.music.id, broll: S.over.length + S.alone.length > 0 };
  for (const b of $('tools').children) b.classList.toggle('done', !!done[b.dataset.tab]);
  drawPick(); layoutFrame(); line.draw();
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

let editing = null, typed = null;                                          // the line that is being corrected, and what was typed for it
/** Going on without "Save line" keeps what was typed. Only Cancel throws it away. An emptied line stays as it was. */
function keepTyped() {
  const line = editing, value = typed;
  editing = typed = null;
  if (line !== null && value?.trim() && S.script.heard) correct(line, value);
}
function drawHeard() {
  const { lines, takes, notes } = S.script, total = notes.filter((n) => n?.script).length;
  $('scriptNote').textContent = takes.length
    ? `Check the lines and press Edit to correct one. ${total ? `Your script helped with the spelling in ${total} of ${takes.length} lines.` : S.script.made === 'english' && S.script.language !== 'english' ? 'The English is the app\'s own translation and can be wrong, so read every line.' : S.script.text.trim() ? 'None of it sounded like your script, so your script was not used.' : 'Your corrections are remembered for the next video.'}`
    : 'No speech was heard in this video.';
  if (editing !== null && document.activeElement?.closest?.('.edit')) return;   // do not take the line away while typing
  const inOrder = V.clips ? takes.toSorted((a, b) => D.srcToOut(a.from, keep) - D.srcToOut(b.from, keep)) : takes;
  $('scriptList').replaceChildren(...inOrder.map((t) => {
    if (editing === t.line) return editRow(t);
    const li = row(lines[t.line], clockText(D.srcToOut(t.from, keep)), ['Play', '', () => hear(t.from - 0.06, t.to + 0.1)], ['Edit', '', () => editLine(t.line)]);
    const lost = t.words.filter(([, a, b]) => !keep.some(([x, y]) => (a + b) / 2 >= x && (a + b) / 2 < y)).length;
    if (lost) li.querySelector('small').append(lost === t.words.length ? ', cut out of the video' : ', partly cut out of the video');
    const swapped = notes[t.line]?.swapped;
    if (swapped?.length) { const m = document.createElement('mark'); m.textContent = ` From your script. The app heard: ${swapped.join(', ')}`; li.querySelector('small').append(m); }
    return li;
  }));
}
function editLine(line) {
  keepTyped();
  editing = line; draw(); $('scriptList').querySelector('.edit input')?.focus();
}
function editRow(take) {
  const li = document.createElement('li'), input = document.createElement('input'), pair = document.createElement('div');
  li.className = 'edit'; pair.className = 'pair'; input.value = typed ?? S.script.lines[take.line]; input.setAttribute('aria-label', 'Correct this line'); input.enterKeyHint = 'done';
  const button = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.addEventListener('click', fn); pair.append(b); };
  const close = () => { input.blur(); editing = typed = null; };
  const store = () => { const v = input.value; close(); correct(take.line, v); };
  button('Hear it', '', () => hear(take.from - 0.06, take.to + 0.1));
  button('Cancel', '', () => { close(); draw(); });
  button('Save line', 'go', store);
  input.addEventListener('input', () => { typed = input.value; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') store(); });
  li.append(input, pair);
  return li;
}
const shownAs = (line) => wordsOf(line).map(plainWord).filter(Boolean).join(' ');
/** Puts the corrected text in a line. An empty line is taken out of the subtitles. */
function correct(line, value) {
  const now = value.trim().replace(/\s+/g, ' ');
  if (now === S.script.lines[line]) return draw();
  const take = S.script.takes.find((t) => t.line === line), old = wordsOf(S.script.lines[line]);
  const { words, changed } = now ? retype(take.words.map(([k, from, to]) => ({ text: old[k], from, to })), now, keep) : { words: [], changed: [] };
  const raws = S.script.notes[line]?.raws, taught = written() !== 'english' && raws ? teach(raws, now) : learn(changed);
  if (now && S.subPlain && shownAs(now) === shownAs(old.join(' '))) toast('Saved. The video shows small letters without marks. To see them as you wrote them, open “How the subtitles look” and choose “As written”.');
  else if (taught.length) toast(`Learnt for next time: ${taught.map(([from, to]) => `${from} → ${to}`).slice(0, 4).join(', ')}${taught.length > 4 ? ` and ${taught.length - 4} more` : ''}.`);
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
  if (!talk.length) return toast(V.clips && !talkers().length ? 'None of your clips is marked “I talk”.' : 'Everything is cut. Lower a setting or press Undo.');
  const { text, language, into } = S.script, abroad = toEnglish(), edit = talk, mine = V;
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
    const pauses = edit.slice(1).map(([from], k) => ({ at: D.srcToOut(from, edit), length: from > edit[k][1] ? from - edit[k][1] : 1 }));
    const { lines } = await run('transcript', { pcm, heard, script: text, language, abroad, desktop: abroad || language === 'english' ? null : myWords(language), fixes: remembered('spellings')?.[abroad ? 'english' : language] || {}, pauses }, tick);
    // From the edited sound back to the original video, inside the part where the word begins.
    const place = (w) => {
      const mid = D.outToSrc((w.from + w.to) / 2, edit), [a, b] = edit.find(([x, y]) => mid >= x && mid < y) || edit[edit.length - 1];
      const start = D.srcToOut(a, edit), at = (t) => Math.min(b, Math.max(a, a + t - start));
      return [at(w.from), Math.max(at(w.to), at(w.from) + 0.02)];
    };
    editing = typed = null;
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
    const { lines, takes } = await run('match', { pcm: talkPcm(sound().pcm), db: talkDb(sound().db), text, language }, tick);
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
/** Android's gallery gives a number in place of the file's name. Those numbers go up in the order of recording. */
const isNumber = (name) => /^\d+(\.\w+)?$/.test(name);
const today = () => new Date().toLocaleDateString([], { day: 'numeric', month: 'long' });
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
  const text = JSON.stringify({ of: V.of, name: V.name, ...(V.clips && { clips: V.clips.map(({ id, name, size, from, duration }) => ({ id, name, size, from, duration })) }), S, pos: P.only ? P.back : P.pos, seen: [...seen] });
  if (text === keptText) return;
  try {
    keepWork(V.project, text);
    keptText = text; keptEdit = edit;
    keepCard({ ...V.card, id: V.project, of: V.of, clips: V.clips && S.clips.length, duration: recorded(), length: full(), edited: Date.now(), picture: (V.card.picture ||= smallPicture()) });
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
  const s = filled(work.S), { of } = V, lost = [];
  if (V.square && !work.S.whole) for (const c of V.clips) if (s.views[c.id]) s.views[c.id] = ownOfWhole(turned(V, s.turn), turned(c, s.turn), s.shape, s.fill, s.move / 100, s.views[c.id]);
  if (s.clean) {
    const kept = await keptPart(V.project, 'clean', of);
    if (kept?.strength === s.strength && !V.clips) { busy('Getting your work back…'); V.cleaned = { [s.strength]: { pcm: kept.pcm, ...await run('analyse', { pcm: kept.pcm }) } }; }
    else if (!(await ensureClean(s.strength, s, kept))) { s.clean = false; lost.push('the cleaned sound'); }
  }
  if (s.steady.on) {
    V.shake = await keptPart(V.project, 'shake', shakeOf(V));
    if (!(await ensureSteady(s.steady.strength))) { s.steady.on = false; lost.push('Stabilise'); }
  }
  if (s.music.id && !(await ensureSong(s.music))) { s.music.id = null; lost.push('the music'); }
  S = s; for (const name of work.seen || []) seen.add(name);
  P.pos = 0; refresh();
  P.seek(Math.min(work.pos || 0, full()));
  if (lost.length) toast(`Your work is back, but without ${lost.join(' and ')}. You can switch it on again.`);
}

/** The video that was open makes room for another one. */
function letGo() {
  if (!V) return;
  for (const u of [V.url, V.lightUrl]) if (u) URL.revokeObjectURL(u);
  for (const c of V.clips || [V]) c.input.dispose();
}
/** Shows V in the editor, with its kept work if there is some. */
async function begin(work) {
  S = defaults(); song = null; songStop(); overlaid = 'old'; history = []; undone = []; seen.clear(); pick = null; whole = [[0, V.duration]]; line.pps = V.clips ? 26 : 62; line.at = 0; trims.clear(); trim = sliding = carry = null;
  if (V.clips) S.clips = work?.S.clips || V.clips.map(({ id, talk }) => ({ id, talk }));
  S.subSize = usualSize(V);                               // the sample's size; tall videos need larger letters
  await Promise.all([...FONTS, ...HOOK_FONTS].map((f) => document.fonts.load(f, 'Aaअ'))); sel = null; keep = []; alones = []; top = []; stops = []; P.pos = 0; P.original = false;
  for (const n of ['broll', 'clips']) $('tools').querySelector(`[data-tab=${n}]`).hidden = !V.clips;
  $('start').hidden = $('clips').hidden = true; $('editor').hidden = false; $('done').hidden = true;
  $('find').hidden = true; P.whole = null;
  picture.open(V.url);
  openTab(null, true);
  refresh();
  if (V.clips) openTab('clips');
  await V.lay;                                                             // before anything can be played, so it does not slow that down
  if (work) await putBack(work);
  V.ready = true; keepNow();
  drawThumbs(V);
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
    letGo();
    card ??= { id: newProject(), name: isNumber(file.name) ? `Video, ${today()}` : file.name.replace(/\.[^.]*$/, '') };
    phone?.own?.(card.id);
    V = { ...src, of: signature(file), name: file.name, project: card.id, card, raw, db, peaks, lufs, peak, cleaned: {}, repeats: [], thumbs: [], url: URL.createObjectURL(file) };
    V.lay = layOf(V, V.url);
    await begin(work);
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
  const note = $('lightNote'), pause = (ms) => new Promise((ok) => setTimeout(ok, ms)), { of } = mine;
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
    const found = await run('repeats', { pcm: talkPcm(V.raw), db: talkDb(V.db), limit });
    if (V !== mine || S.likeness !== limit) return;
    V.repeats = found;
  } catch (e) { toast(e.message); }
  V.repeatsBusy = false;
  refresh();
  if (tool === 'repeats' && !own && !P.playing) nextRepeat();
}

/** kept: what was cleaned before the app was closed. In a vlog only the talking is cleaned, clip by clip. */
async function ensureClean(strength, s = S, kept = null) {
  const have = V.cleaned[strength], who = V.clips ? talking(s.clips, V.clips) : [];
  if (have && who.every((c) => have.who.includes(c.id))) return true;
  P.stop(); phone?.awake(true);
  busy('Cleaning the sound on your phone…');
  try {
    if (V.clips) {
      const before = have || (kept?.strength === strength ? kept : null), pcm = before ? before.pcm.slice() : V.raw.slice(), done = [...before?.who || []], todo = who.filter((c) => !done.includes(c.id));
      for (const [i, c] of todo.entries()) {
        const a = Math.round(c.from * D.RATE);
        pcm.set((await run('clean', { pcm: V.raw.slice(a, Math.round(c.to * D.RATE)), strength }, (p) => tick((i + p) / todo.length))).pcm, a); done.push(c.id);
      }
      V.cleaned = { [strength]: { ...await run('analyse', { pcm }), pcm, who: done } };
    } else V.cleaned = { [strength]: await run('clean', { pcm: V.raw, strength }, tick) };
    keepPart(V.project, 'clean', V.of, { strength, pcm: V.cleaned[strength].pcm, who: V.cleaned[strength].who });
    return true;
  }
  catch (e) { console.error(e); toast(`The sound could not be cleaned: ${e.message}`); return false; }
  finally { busy(); phone?.awake(false); }
}

// ---------------------------------------------------------------- the vlog: its clips
// board: the clips screen. list: [{id, name, size, file, talk, state, ...what openVideo gives}] in the vlog's order.
let opened = null, naming = null, dropping = null;                         // the project whose video is awaited; the one being renamed; the one to delete
let board = null, claiming = null;                                         // claiming: a kept vlog that waits for its clips
const numberOf = (c) => V.clips.findIndex((x) => x.id === c.id) + 1;
const later = (p) => `${Math.round(p * 100)}%`;
/** Asks for clips. Files picked for a kept vlog go to that vlog. */
const askClips = () => $('clipFiles').click();
const soundOnly = audioScreen(phone, { busy, tick: (p) => tick(p), toast, b64: (x) => b64(x), home: () => { $('start').hidden = false; drawHome(); } });
$('pickAudio').onclick = () => { P.stop(); songStop(); $('startMsg').textContent = ''; $('find').hidden = true; opened = null; soundOnly.open(); };
$('pickVlog').onclick = () => { board = claiming = opened = null; askClips(); };
$('clipFiles').onchange = () => {
  const files = [...$('clipFiles').files]; $('clipFiles').value = '';
  if (!files.length) return;
  if (claiming) return claim(files);
  if (!board) { board = { id: newProject(), list: [], fresh: true }; $('start').hidden = true; $('clips').hidden = false; $('startMsg').textContent = ''; }
  addClips(files);
};
function openBoard() {
  P.stop(); songStop();
  board = { id: V.project, list: S.clips.map(({ id, talk }) => ({ ...V.clips.find((c) => c.id === id), talk, state: 'ready' })) };
  $('editor').hidden = true; $('clips').hidden = false; drawBoard();
}
function addClips(files) {
  const mine = board, known = new Set(mine.list.map(signature)), fresh = files.filter((f) => !known.has(signature(f)));
  if (fresh.length < files.length) toast(files.length - fresh.length === 1 ? 'One clip was in the list already.' : 'Some clips were in the list already.');
  const numbers = fresh.every((f) => isNumber(f.name));
  fresh.sort((a, b) => (numbers ? 0 : a.lastModified - b.lastModified) || byName.compare(a.name, b.name));
  for (const file of fresh) mine.list.push({ id: `c${newProject()}${mine.list.length}`, name: file.name, size: file.size, file, talk: false, state: 'waiting' });
  drawBoard();
  mine.work = (mine.work || Promise.resolve()).then(async () => {          // one after the other, so the phone keeps up
    for (const c of mine.list.filter((x) => x.state === 'waiting')) {
      if (board !== mine || !mine.list.includes(c)) continue;
      c.state = 'reading'; drawBoard();
      try {
        await readClip(c);
        if (!c.asked) c.talk = c.audio ? await run('talks', { pcm: c.pcm }) > 0.3 : false;
        c.state = 'ready';
      } catch (e) { console.error(e); c.state = 'bad'; c.why = e.message; }
      if (board === mine) drawBoard();
    }
  });
}
/** Opens a clip: its picture, its sound and which way up it is. */
async function readClip(c) {
  Object.assign(c, await openVideo(c.file, true));
  const url = URL.createObjectURL(c.file);
  try { c.lay = Promise.resolve(await layOf(c, url)); } finally { URL.revokeObjectURL(url); }
  c.pcm = await readAudio(c, () => {});
  c.picture = await firstPicture(c);
}
function drawBoard() {
  const { list } = board, busyNow = list.some((c) => ['waiting', 'reading'].includes(c.state)), good = list.filter((c) => c.state === 'ready');
  for (const [id, talk] of [['clipsTalk', true], ['clipsBroll', false]]) {
    const mine = list.filter((c) => c.talk === talk);
    $(id).replaceChildren(...mine.map((c) => clipRow(c)));
    if (!mine.length) $(id).append(row('No clips yet', busyNow ? 'The app is still listening to your clips.' : `Tap “${talk ? 'B-roll' : 'I talk'}” on a clip to move it here.`));
  }
  $('clipsNote').textContent = busyNow ? `Listening to your clips, to sort them… ${list.filter((c) => c.state !== 'waiting').length} of ${list.length}` : 'The app sorted your clips by listening. Tap the label of a clip to change it.';
  $('clipsGo').disabled = busyNow || !good.length;
}
function clipRow(c) {
  const li = document.createElement('li'), text = document.createElement('div'), button = (cls, html, label, fn) => { const b = document.createElement('button'); b.className = cls; b.innerHTML = html; if (label) b.setAttribute('aria-label', label); b.onclick = fn; return b; };
  const old = V?.clips && !board.fresh ? V.clips.length : 0, n = (old && numberOf(c)) || board.list.filter((x) => !old || !numberOf(x)).indexOf(c) + 1 + old;
  text.textContent = `Clip ${n}`;
  text.append(small(c.state === 'bad' ? `This clip cannot be used: ${c.why}` : c.duration ? minutes(c.duration) + (c.audio ? '' : ', without sound') : 'Reading…'));
  const grip = button('grip', icon('grip'), `Move clip ${n}`);
  grip.onkeydown = (e) => { const by = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (by) { e.preventDefault(); if (moveClip(c, by)) { drawBoard(); } } };
  grip.onpointerdown = (e) => liftClip(e, c, li);
  li.append(grip, c.picture || document.createElement('i'), text);
  if (c.state !== 'bad') li.append(button(`role${c.talk ? '' : ' over'}`, `${icon(c.talk ? 'talk' : 'broll')}${c.talk ? 'I talk' : 'B-roll'}`, `Clip ${n}: ${c.talk ? 'I talk. Make it B-roll' : 'B-roll. I talk in it'}`, () => { c.talk = !c.talk; c.asked = true; drawBoard(); }));
  li.append(button('round', icon('trash'), `Remove clip ${n}`, () => { board.list = board.list.filter((x) => x !== c); drawBoard(); }));
  return li;
}
/** Moves a clip past the next one of its own kind. */
function moveClip(c, by) {
  const { list } = board, mine = list.filter((x) => x.talk === c.talk), other = mine[mine.indexOf(c) + by];
  if (!other) return false;
  const i = list.indexOf(c), j = list.indexOf(other);
  [list[i], list[j]] = [other, c];
  return true;
}
function liftClip(e, c, li) {
  e.preventDefault();
  let from = e.clientY;
  li.classList.add('lifted');
  const move = (m) => {
    let by = m.clientY - from;
    for (const step of [-1, 1]) {
      const next = step < 0 ? li.previousElementSibling : li.nextElementSibling;
      if (next && by * step > next.offsetHeight / 2 && moveClip(c, step)) { const h = next.offsetHeight * step; if (step < 0) next.before(li); else next.after(li); from += h; by -= h; }
    }
    li.style.transform = `translateY(${by}px)`;
  };
  const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); if (board) drawBoard(); };
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
}
$('clipsAdd').onclick = askClips;
$('clipsBack').onclick = () => {
  const { fresh, list } = board, open = V?.clips || [];
  for (const c of list) if (!open.some((o) => o.id === c.id)) c.input?.dispose();
  board = null; $('clips').hidden = true;
  if (fresh) { $('start').hidden = false; drawHome(); } else { $('editor').hidden = false; openTab(null); }
};
$('clipsGo').onclick = async () => {
  const list = board.list.filter((c) => c.state === 'ready'), order = list.map(({ id, talk }) => ({ id, talk })), fresh = list.filter((c) => !board.fresh && !V.clips.some((o) => o.id === c.id));
  if (board.fresh) return makeVlog(list, { id: board.id, name: `Vlog, ${today()}` }, null);
  const who = (o) => o.filter((x) => x.talk).map((x) => x.id).sort().join(), other = who(order) !== who(S.clips), before = S;
  if (JSON.stringify(order) === JSON.stringify(S.clips)) return $('clipsBack').click();
  /** Without a clip, the B-roll made from it goes too. */
  const apply = (s) => { const has = (b) => order.some((o) => o.id === clipAt([...V.clips], b.src).id); s.clips = order; s.over = s.over.filter(has); s.alone = s.alone.filter(has); };
  if (fresh.length) {
    const work = { S: structuredClone(S), pos: P.pos, seen: [...seen] };
    apply(work.S);
    await makeVlog([...V.clips, ...fresh], V.card, work);
  } else {
    if (S.clean && !(await ensureClean(S.strength, { ...S, clips: order }))) return;
    board = null; $('clips').hidden = true; $('editor').hidden = false; openTab(null);
    change(apply);
    if (other) lookForRepeats();
  }
  if (other && before.script.heard) toast('Transcribe again, so that the subtitles fit your clips.');
};

/** Puts the clips together and opens them in the editor. list: in the order in which they came, talking or not. */
async function makeVlog(list, card, work) {
  phone?.awake(true);
  const stop = { now: false }, cancel = () => { stop.now = true; busy('Stopping…'); };
  try {
    const old = V?.project === card.id ? V : null, first = old || list.find((c) => c.talk) || list[0], { width, height, fps } = first, clips = [];
    if (old) keepNow();
    for (const c of list) { const from = c.from ?? nextFrom([...list, ...clips].filter((x) => x.from !== undefined)); Object.assign(c, { from, to: from + c.duration }); clips.push(c); }
    clips.sort((a, b) => a.from - b.from);
    const size = { width, height }, square = mixed(clips, size) && clips;
    for (const [i, c] of clips.entries()) {
      const of = `${signature(c)}|${square ? 'square' : `${width}x${height}`}`;
      if (c.lightOf === of) continue;
      const say = `Getting clip ${i + 1} of ${clips.length} ready for smooth playback, once for each clip…`;
      busy(say, cancel);
      let light = await keptPart(card.id, `light:${c.id}`, of);
      for (let tries = 0; !light && tries < 4; tries++) {
        try { light = await lightCopy(c, (p) => { $('busyMsg').textContent = `${say} ${later(p)}`; tick((i + p) / clips.length); }, async () => { while (document.hidden && !stop.now) await new Promise((ok) => setTimeout(ok, 300)); return !stop.now; }, size, !!square); }
        catch (e) { console.error(e); if (tries === 3) throw e; await new Promise((ok) => setTimeout(ok, 800)); continue; }
        if (!light && !stop.now) throw new Error('this phone cannot make the small copy for the preview');
        if (light) keepPart(card.id, `light:${c.id}`, of, light);
        if (stop.now) return;
      }
      Object.assign(c, { light, lightOf: of });
    }
    busy('Putting your clips together…');
    const joined = await joinCopies(clips), url = URL.createObjectURL(joined), duration = Math.max(...clips.map((c) => c.to)), raw = new Float32Array(Math.ceil(duration * D.RATE) + 1);
    for (const c of clips) { const a = Math.round(c.from * D.RATE), pcm = c.pcm || old.raw.subarray(a, Math.round(c.to * D.RATE)); raw.set(pcm.subarray(0, raw.length - a), a); }
    const { db, peaks, lufs } = await run('analyse', { pcm: raw });
    let peak = 0;
    for (const v of raw) if (Math.abs(v) > peak) peak = Math.abs(v);
    P.stop();
    if (old) URL.revokeObjectURL(old.url); else { keepNow(); letGo(); }
    for (const c of clips) c.pcm = null;                                   // it is in raw now
    V = { clips, width, height, fps, duration, of: clips.map(signature).join('/'), name: card.name, project: card.id, card: { ...card }, raw, db, peaks, lufs, peak, cleaned: {}, repeats: [], thumbs: [], url, joined, square, lay: Promise.resolve(0) };
    phone?.ownClips?.(card.id, JSON.stringify(clips.map((c) => ({ clip: c.id, of: signature(c) }))));
    board = null;
    await begin(work);
    busy();
    trimParts(projects().map((p) => p.id));
    await lookForRepeats();
  } catch (e) {
    console.error(e); busy();
    toast(`The clips could not be put together: ${e.message}`);
    if ($('editor').hidden && !board) goHome();
  } finally { busy(); phone?.awake(false); }
}

/** Opens a kept vlog. Android hands over the clips it may still read; the others have to be chosen again. */
async function openVlog(p) {
  const work = keptWork(p.id);
  opened = null;
  if (!work?.clips) { $('startMsg').textContent = 'The edits of this project could not be read.'; return; }
  const used = work.clips.filter((c) => work.S.clips.some((o) => o.id === c.id)), how = JSON.parse(phone?.gather?.(p.id, JSON.stringify(used.map((c) => ({ clip: c.id, of: signature(c) })))) || '[]');
  claiming = { p, work, want: used, have: new Map() };
  const mine = claiming;
  busy('Opening your clips…');
  for (const [i, c] of used.entries()) {
    if (how[i] !== 'copy') continue;
    try { const r = await fetch(`/project/${p.id}x${c.id}`); if (r.ok) mine.have.set(c.id, new File([await r.blob()], c.name, { type: 'video/mp4' })); } catch (e) { console.error(e); }
  }
  busy();
  if (how.includes('file')) askClips(); else claim([]);
}
/** Goes on once every clip is there. */
async function claim(files) {
  const mine = claiming, { p, work, want, have } = mine;
  for (const f of files) { const c = want.find((x) => !have.has(x.id) && x.size === f.size); if (c) have.set(c.id, f); }
  const lost = want.filter((c) => !have.has(c.id));
  if (lost.length) {
    $('startMsg').textContent = `${lost.length === want.length ? 'The clips' : lost.length === 1 ? 'One clip' : `${lost.length} clips`} of “${p.name}” could not be opened by ${lost.length === 1 ? 'itself' : 'themselves'}. Choose ${lost.length === 1 ? 'it' : 'them'} once, and your edits come back: ${lost.map((c) => (isNumber(c.name) ? (c.duration ? `the clip of ${minutes(c.duration)}` : `a clip of ${Math.round(c.size / 1e6)} MB`) : c.name)).join(', ')}.`;
    $('find').hidden = false; $('find').onclick = () => { claiming = mine; askClips(); };
    return;
  }
  claiming = null; $('find').hidden = true; $('startMsg').textContent = '';
  phone?.awake(true);
  try {
    const list = [];
    for (const [i, c] of want.entries()) {
      busy(`Opening clip ${i + 1} of ${want.length}…`); tick(i / want.length);
      const item = { ...c, file: have.get(c.id), talk: work.S.clips.find((o) => o.id === c.id).talk };
      await readClip(item); list.push(item);
    }
    await makeVlog(list, { ...p }, work);
  } catch (e) { console.error(e); busy(); $('startMsg').textContent = `A clip could not be opened: ${e.message}`; }
  finally { phone?.awake(false); }
}

// ---------------------------------------------------------------- the vlog: B-roll
let chosenLines = null, placing = null;                                    // the first and last sentence chosen; the B-roll being chosen: {kind, id, a, b, at, most, src, len, sound}
const brollOf = (id) => [...S.over, ...S.alone].find((b) => b.id === id);
const newBroll = () => `b${newProject()}`;
/** What is said, in the vlog's order: [{a, b, text, from, to, clip}], a and b in the original. Without subtitles the parts between the pauses. */
function sayings() {
  const said = S.script.takes.map((t) => ({ a: t.from, b: t.to, text: S.script.lines[t.line] }));
  return (said.length ? said : spans.map((s) => { const [a, b] = partOf(s); return { a, b, text: '' }; }))
    .map((s) => ({ ...s, from: D.srcToOut(s.a, keep), to: D.srcToOut(s.b, keep), clip: clipAt(V.clips, s.a) }))
    .filter((s) => s.to - s.from > 0.15 && talk.some(([a, b]) => s.a < b && s.b > a)).sort((x, y) => x.from - y.from);
}
/** The place before sentence i, as a moment of the original. null: after everything. */
function gapAt(list, i) {
  const s = list[i], last = list[i - 1];
  return !s ? null : last?.clip === s.clip ? (last.b + s.a) / 2 : s.clip.from;
}
function drawBroll() {
  if (tool !== 'broll') return;
  $('brList').hidden = !!placing; $('brEdit').hidden = !placing;
  if (placing) return drawPlacing();
  const list = sayings(), out = [], done = new Set();
  $('brNote').textContent = !V.clips.length ? '' : list.length ? `Tap sentences to put B-roll on top of them, or + to play B-roll between them.${S.script.takes.length ? '' : ' Transcribe first to see your words here.'}` : 'No talking yet. Press + to put B-roll in your vlog.';
  const gap = (i) => {
    const end = list[i]?.from ?? Infinity;
    for (const s of alones) if (!done.has(s.id) && s.to <= end + 0.05) {
      done.add(s.id);
      const li = document.createElement('li'), b = document.createElement('button');
      b.className = 'alone'; b.textContent = `Clip ${numberOf(clipAt(V.clips, s.src))} on its own, ${(s.to - s.from).toFixed(1)} s`; b.onclick = () => editBroll(s.id); li.append(b); out.push(li);
    }
    const li = document.createElement('li'), b = document.createElement('button');
    li.className = 'gap'; b.textContent = '+'; b.setAttribute('aria-label', `Play B-roll on its own ${list[i] ? `before ${list[i].text || clockText(list[i].from)}` : 'at the end'}`);
    b.onclick = () => startPlacing({ kind: 'alone', at: gapAt(list, i), most: Infinity, len: 4, sound: 'full' });
    li.append(b); out.push(li);
  };
  list.forEach((s, i) => {
    gap(i);
    if (list[i - 1]?.clip !== s.clip) { const li = document.createElement('li'); li.className = 'part'; li.textContent = `Clip ${numberOf(s.clip)}`; out.push(li); }
    const li = document.createElement('li'), b = document.createElement('button'), text = document.createElement('span'), on = chosenLines && i >= chosenLines[0] && i <= chosenLines[1];
    b.className = 'say'; b.setAttribute('aria-pressed', String(!!on)); text.textContent = s.text || `${clockText(s.from)} to ${clockText(s.to)}`;
    b.append(small(minutes(s.from)), text);
    const over = [...new Set(top.filter((t) => t.from < s.to - 0.1 && t.to > s.from + 0.1).map((t) => t.id))];
    li.append(b);
    for (const id of over) { const t = document.createElement('button'); t.className = 'over'; t.textContent = `Clip ${numberOf(clipAt(V.clips, brollOf(id).src))}`; t.setAttribute('aria-label', `${t.textContent} lies on top here. Change it`); t.onclick = () => editBroll(id); li.append(t); }
    b.onclick = () => {
      const [x, y] = chosenLines || [i, i];
      chosenLines = !chosenLines ? [i, i] : on ? (x === y ? null : [i, i]) : [Math.min(x, i), Math.max(y, i)];
      if (!P.playing) P.seek(Math.min(s.from + 0.05, s.to)); draw();
    };
    out.push(li);
  });
  gap(list.length);
  const at = $('panels').scrollTop;
  $('brLines').replaceChildren(...out); $('panels').scrollTop = at;
  $('brBar').hidden = !chosenLines;
  if (chosenLines) {
    const [x, y] = chosenLines.map((i) => list[i]);
    if (!x || !y) { chosenLines = null; $('brBar').hidden = true; return; }
    $('brRange').textContent = `${chosenLines[1] - chosenLines[0] + 1} ${chosenLines[0] === chosenLines[1] ? 'sentence' : 'sentences'}, ${(y.to - x.from).toFixed(1)} s`;
  }
}
$('brChoose').onclick = () => {
  const list = sayings(), [i, j] = chosenLines, next = list[j + 1], y = list[j], a = list[i].a;
  // Until the next sentence begins, so your face does not show for a moment in between
  const b = next?.clip === y.clip && next.a - y.b < 1 ? next.a : Math.min(y.b + 0.25, y.clip.to), most = D.srcToOut(b - 1e-3, talk) - D.srcToOut(a, talk);
  startPlacing({ kind: 'over', a, b, most, len: most, sound: 'soft' });
};
/** Opens the choice of the clip and its best part. */
function startPlacing(p) {
  const clips = V.clips.filter((c) => S.clips.some((o) => o.id === c.id && !o.talk));
  if (!clips.length) { toast('Add a clip first, and mark it as B-roll.'); return; }
  P.stop();
  const used = new Set([...S.over, ...S.alone].map((b) => clipAt(V.clips, b.src)));
  placing = { ...p };
  if (p.src === undefined) takeClip(clips.find((c) => !used.has(c)) || clips[0]);
  $('panels').scrollTop = 0; draw(); if (!P.playing) picture.still(placing.src + 0.02);
}
/** The part that shows at first: the middle of the clip, where the camera is steady. */
function takeClip(c) {
  const len = Math.min(placing.kind === 'over' ? placing.most : placing.len || 4, c.duration);
  Object.assign(placing, { len, src: c.from + (c.duration - len) / 2 });
}
function editBroll(id) {
  const b = brollOf(id), over = S.over.includes(b);
  if (tool !== 'broll') openTab('broll');
  if (!over) return startPlacing({ kind: 'alone', ...b, most: Infinity });
  const most = D.srcToOut(b.b - 1e-3, talk) + 1e-3 - D.srcToOut(b.a, talk);
  startPlacing({ kind: 'over', ...b, most, len: Math.min(most, clipAt(V.clips, b.src).to - b.src) });
}
function drawPlacing() {
  const b = placing, now = clipAt(V.clips, b.src), over = b.kind === 'over';
  $('brClips').replaceChildren(...V.clips.filter((c) => S.clips.some((o) => o.id === c.id && !o.talk)).map((c) => {
    const t = document.createElement('button'), pic = document.createElement('canvas'), label = document.createElement('span');
    pic.width = c.picture.width; pic.height = c.picture.height; pic.getContext('2d').drawImage(c.picture, 0, 0);
    t.setAttribute('role', 'radio'); t.setAttribute('aria-checked', String(c === now)); label.textContent = `Clip ${numberOf(c)} `; label.append(small(minutes(c.duration)));
    t.append(pic, label); t.onclick = () => { takeClip(c); drawBroll(); P.stop(); picture.still(placing.src + 0.02); };
    return t;
  }));
  choose('brSound', b.sound);
  $('brDrop').hidden = !b.id; $('brPut').textContent = b.id ? 'Use this part' : over ? 'Put it on top' : 'Play it here';
  drawStrip();
}
/** How long the part may be at most: on top not longer than you go on talking. */
const longest = () => Math.min(clipAt(V.clips, placing.src).duration, placing.kind === 'over' ? Math.max(placing.most, D.totalOf(talk) - D.srcToOut(placing.a, talk)) : Infinity);
/** What the strip shows of the clip: all of a short one, and of a long one the part around the frame, so that the frame is never too small to hold. */
function stripView(old) {
  const { src, len } = placing, clip = clipAt(V.clips, src), span = old?.span ?? Math.min(clip.duration, Math.max(4, len * 2.5));
  let from = old ? old.from : src + len / 2 - span / 2;
  from = Math.min(Math.max(from, src + len - span), src);                  // the frame never leaves the strip
  return { from: Math.max(clip.from, Math.min(clip.to - span, from)), span };
}
const ENDS = 18;                                                           // the ends of the frame stand outside the part, so they never cover it
function drawStrip(view = stripView()) {
  const c = $('brStrip'), w = c.clientWidth, b = placing, clip = clipAt(V.clips, b.src), over = b.kind === 'over', off = b.len - b.most;
  $('brLen').textContent = `${b.len.toFixed(1)} of ${clip.duration.toFixed(1)} s`;
  $('brPlace').disabled = clip.duration - b.len < 0.05; $('brPlace').value = clip.duration - b.len < 0.05 ? 0 : (b.src - clip.from) / (clip.duration - b.len);
  $('brWhat').textContent = !over ? 'Your talking stops here, the clip plays, then your talking goes on.' : off < -0.1 ? `This part is ${(-off).toFixed(1)} s shorter than your sentences, so you show again after it.` : off > 0.1 ? `This part goes on ${off.toFixed(1)} s after your sentences.` : 'This clip covers you while you go on talking.';
  if (w) paintStrip(c, clip, view, b.src, b.len);
}
/** A clip as a row of pictures, with a white frame around the part. head: the moment that is seen. */
function paintStrip(c, clip, view, src, len, head) {
  const k = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (!w) return;
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d'), cell = h * 0.7, wide = w - 2 * ENDS, x = (t) => ENDS + (t - view.from) / view.span * wide;
  g.scale(k, k); g.save(); g.beginPath(); g.roundRect(ENDS, 4, wide, h - 8, 6); g.clip(); g.fillStyle = '#26262a'; g.fillRect(0, 0, w, h);
  const mine = V.thumbs.filter((t) => clipAt(V.clips, t.t) === clip);
  for (let i = 0; i * cell < wide; i++) line.picture(g, { thumbs: mine.length ? mine : [{ t: 0, c: clip.picture }], turn: S.turn }, view.from + (i + 0.5) * cell / wide * view.span, ENDS + i * cell, 4, cell, h - 8, cell + 0.75);
  const a = x(src), e = x(src + len);
  g.fillStyle = 'rgb(11 11 12 / .7)'; g.fillRect(0, 0, a, h); g.fillRect(e, 0, w - e, h); g.restore();
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect(a - ENDS, 0, e - a + 2 * ENDS, h, 9); g.rect(a, 4, e - a, h - 8); g.fill('evenodd');
  g.fillStyle = '#55555c'; for (const m of [a - ENDS / 2, e + ENDS / 2]) { g.beginPath(); g.roundRect(m - 1.5, h / 2 - 10, 3, 20, 1.5); g.fill(); }
  if (head !== undefined) { g.fillStyle = '#7db8ff'; g.fillRect(Math.min(w - ENDS, Math.max(ENDS, x(head))) - 1.5, 0, 3, h); }
}
{
  const c = $('brStrip');
  let hold = null;
  c.onpointerdown = (e) => {
    const r = c.getBoundingClientRect(), view = stripView(), { src, len } = placing, clip = clipAt(V.clips, src), per = view.span / (r.width - 2 * ENDS), at = e.clientX - r.left, a = ENDS + (src - view.from) / per, z = a + len / per;
    c.setPointerCapture(e.pointerId); P.stop();
    const part = at < a + 6 && at > a - ENDS - 14 ? 'from' : at > z - 6 && at < z + ENDS + 14 ? 'to' : 'move';
    if (part === 'move' && (at < a || at > z)) placing.src = Math.min(clip.to - len, Math.max(clip.from, view.from + (at - ENDS) * per - len / 2));
    hold = { x: e.clientX, src: placing.src, len, part, clip, per, view };
    c.onpointermove(e);
  };
  c.onpointermove = (e) => {
    if (!hold || !placing) return;
    const by = (e.clientX - hold.x) * hold.per, { src, len, part, clip } = hold, most = longest();
    if (part === 'move') placing.src = Math.min(clip.to - len, Math.max(clip.from, src + by));
    else if (part === 'from') { const d = Math.max(clip.from - src, len - most, Math.min(len - 0.5, by)); placing.src = src + d; placing.len = len - d; }
    else placing.len = Math.max(Math.min(0.5, len), Math.min(clip.to - src, most, len + by));
    if (placing.len > hold.view.span) hold.view.span = placing.len;
    hold.view = stripView(hold.view); drawStrip(hold.view); picture.still(part === 'to' ? placing.src + placing.len - 0.05 : placing.src + 0.02);
  };
  c.onpointerup = c.onpointercancel = () => { if (hold) { hold = null; if (placing) drawStrip(); } };
  new ResizeObserver(() => { if (placing) drawStrip(); }).observe(c);
  $('brPlace').oninput = (e) => { const clip = clipAt(V.clips, placing.src); P.stop(); placing.src = clip.from + Number(e.target.value) * (clip.duration - placing.len); drawStrip(); picture.still(placing.src + 0.02); };
}
onChoice('brSound', (v) => { placing.sound = v; drawPlacing(); });
$('brHear').onclick = () => hear(placing.src, placing.src + placing.len);
$('brCancel').onclick = () => { P.stop(); placing = null; draw(); P.show(true); };
$('brDrop').onclick = () => { const { id } = placing; placing = null; dropBroll(id); };
/** Makes room on top: other B-roll ends or begins where the new one lies. */
function makeRoom(s, id, a, b) {
  const [from, to] = [D.srcToOut(a, keep), D.srcToOut(b - 1e-3, keep)];
  s.over = s.over.filter((o) => {
    const x = D.srcToOut(o.a, keep), y = D.srcToOut(o.b - 1e-3, keep);
    if (o.id === id || y <= from + 0.05 || x >= to - 0.05) return true;
    if (x < from - 0.1) { o.b = a; return true; }
    if (y > to + 0.1) { o.src += to - x; o.a = b; return clipAt(V.clips, o.src - 0.3).to - o.src > 0.3; }
    return false;
  });
}
$('brPut').onclick = () => {
  const { kind, id = newBroll(), a, at, src, len, most, sound } = placing;
  // As long as the part that was chosen, on top of the talking from the first sentence on
  const b = kind === 'over' && Math.abs(len - most) > 0.1 ? D.outToSrc(Math.min(D.totalOf(talk), D.srcToOut(a, talk) + len) - 1e-3, talk) + 1e-3 : placing.b;
  P.stop(); placing = null; chosenLines = null;
  change((s) => {
    const name = kind === 'over' ? 'over' : 'alone', it = kind === 'over' ? { id, src, a, b, sound } : { id, src, len, at, sound }, k = s[name].findIndex((x) => x.id === id);
    if (kind === 'over') makeRoom(s, id, a, b);
    if (k >= 0) s[name][s[name].findIndex((x) => x.id === id)] = it; else s[name].push(it);
  });
  const mine = listOf(kind).find((x) => x.id === id);
  if (mine) P.seek(mine.from + 0.02);
};
function dropBroll(id) { P.stop(); pick = null; change((s) => { s.over = s.over.filter((b) => b.id !== id); s.alone = s.alone.filter((b) => b.id !== id); }); }

/** B-roll moved on the timeline, or its ends. row: over which row the finger is, so it can go from on top to alone and back. */
function moveBroll({ kind, id, part }, by, row) {
  if (!moving) {
    const list = sayings();
    moving = { before: structuredClone(S), list: listOf(kind).map((x) => ({ ...x })), total: D.totalOf(keep), talk, alones, gaps: [...list, null].map((_, i) => gapAt(list, i)), starts: list.map((x) => x.from) };
  }
  const m = moving, it = m.list.find((x) => x.id === id), clip = clipAt(V.clips, it.src), len = it.to - it.from, whole = D.totalOf(m.talk), clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  S.over = structuredClone(m.before.over); S.alone = structuredClone(m.before.alone);
  const b = brollOf(id), rest = m.list.filter((x) => x.id !== id), prev = rest.findLast((x) => x.from < it.from), next = rest.find((x) => x.from >= it.from);
  const talkOut = (t) => clamp(t - m.alones.reduce((n, s) => n + Math.max(0, Math.min(t, s.to) - s.from), 0), 0, whole);
  const gap = (t) => m.gaps.reduce((best, g) => { const far = (x) => Math.abs((x === null ? whole : D.srcToOut(x, m.talk)) - talkOut(t)); return far(g) < far(best) ? g : best; });
  if (part === 'move' && row !== kind) {
    S.over = S.over.filter((x) => x.id !== id); S.alone = S.alone.filter((x) => x.id !== id);
    if (row === 'alone') S.alone.push({ id, src: it.src, len, at: gap(it.from + by), sound: b.sound === 'soft' ? 'full' : b.sound });
    else if (whole > 0.5) {
      const u = clamp(talkOut(it.from + by), 0, Math.max(0, whole - len)), a = D.outToSrc(u, m.talk), e = D.outToSrc(Math.min(whole, u + len) - 1e-3, m.talk) + 1e-3;
      makeRoom(S, id, a, e); S.over.push({ id, src: it.src, a, b: e, sound: b.sound === 'full' ? 'soft' : b.sound });
    } else S.alone.push(b);
  } else if (kind === 'alone') {
    if (part === 'move') b.at = gap(it.from + by);
    else {
      if (part === 'from') { const d = clamp(by, clip.from - b.src, b.len - 0.3); b.src += d; b.len -= d; } else b.len = clamp(b.len + by, 0.3, clip.to - b.src);
      showEnds(b.src, b.len, part);
    }
  } else {
    let from = it.from, { to } = it;
    const near = (t) => m.starts.reduce((best, s) => (Math.abs(s - t) < Math.abs(best - t) ? s : best), Infinity), stick = (t) => (Math.abs(near(t) - t) * line.pps < 9 ? near(t) : t);   // it sticks to where a sentence starts
    if (part === 'move') { from = clamp(stick(it.from + by), prev?.to ?? 0, Math.max(prev?.to ?? 0, (next?.from ?? m.total) - len)); to = from + len; }
    else if (part === 'from') { from = clamp(stick(it.from + by), Math.max(prev?.to ?? 0, it.from - (it.src - clip.from)), it.to - 0.3); b.src = it.src + from - it.from; }
    else { to = clamp(stick(it.to + by), it.from + 0.3, Math.min(next?.from ?? m.total, it.from + clip.to - it.src)); }
    if (part !== 'move') showEnds(b.src, to - from, part);
    b.a = talkTime(from, m.talk, m.alones); b.b = talkTime(to, m.talk, m.alones, true);
  }
  placeBroll(); planText(); shown = ''; showText(); line.draw(); drawPick();
}
$('pickLoud').onclick = () => change((s) => { const b = [...s.over, ...s.alone].find((x) => x.id === pick.id), all = ['off', 'soft', 'full']; b.sound = all[(all.indexOf(b.sound) + 1) % 3]; });
$('pickSwap').onclick = () => { const { kind, id } = pick; moveBroll({ kind, id, part: 'move' }, 0, kind === 'over' ? 'alone' : 'over'); noteUndo(moving.before); moving = null; refresh(); };

// ---------------------------------------------------------------- the vlog: the shelf of clips under the timeline
// trim: the clip being trimmed before it is placed, {clip, src, len, at}; at is the moment that is seen. sliding: the part while it
// moves inside its clip, {src, len}. carry: a clip under the finger on its way to the timeline. trims: the part chosen of each clip.
const trims = new Map();
let shelfKind = 'broll';                                                      // the kind of clips on the shelf
const BEGIN = 10;                                                          // seconds of a clip that has not been trimmed
const partOfClip = (c) => trims.get(c.id) || { src: c.from, len: Math.min(BEGIN, c.duration) };
const usedClips = () => new Set([...S.over, ...S.alone].map((b) => clipAt(V.clips, b.src).id));
/** The clips and tools at the bottom, or beside the picture when the phone lies sideways. On a wide desktop window New style has its own places. */
function drawHomeBar() {
  const home = !!V?.clips && (tool === 'clips' || (!tool && !!pick)), own = $('hint') && matchMedia('(min-width: 1000px) and (min-aspect-ratio: 13/10)').matches;
  document.body.classList.toggle('home', home); document.body.classList.toggle('rail', home && !own);
  const b = $('tools').querySelector('[data-tab=clips]');
  if (!$('hint')) b.toggleAttribute('aria-current', home);
}
function drawShelf() {
  drawHomeBar();
  if (tool !== 'clips' || carry) return;
  const mine = pick && brollOf(pick.id);
  $('shelf').hidden = !!trim || !!mine; $('trim').hidden = !trim; $('picked').hidden = !mine || !!trim;
  $('peekNote').hidden = !trim;
  if (trim) return drawTrim();
  if (mine) return drawPicked(mine);
  const of = (talk) => S.clips.filter((o) => o.talk === talk).map((o) => V.clips.find((c) => c.id === o.id)), used = usedClips(), talk = shelfKind === 'talk', list = of(talk);
  for (const b of $('shTabs').children) b.textContent = `${b.dataset.v === 'talk' ? 'Talking' : 'B-roll'} ${of(b.dataset.v === 'talk').length}`;
  choose('shTabs', shelfKind);
  const at = $('shTiles').scrollLeft;
  $('shTiles').replaceChildren(...list.map((c) => {
    const b = document.createElement('button'), pic = tilePicture(c), long = document.createElement('b'), name = document.createElement('span');
    b.className = 'tile'; long.textContent = minutes(c.duration); name.textContent = `Clip ${numberOf(c)}`;
    b.append(pic, long, name);
    if (!talk && used.has(c.id)) { b.classList.add('used'); b.setAttribute('aria-label', `Clip ${numberOf(c)}, ${minutes(c.duration)}, used`); }
    b.onclick = () => { if (!talk) openTrim(c); else { const i = keep.findIndex(([a]) => clipAt(V.clips, a) === c); if (i < 0) toast('Everything in this clip is cut.'); else P.seek(D.totalOf(keep.slice(0, i)) + 0.02); } };
    if (!talk) carried(b, () => c);
    return b;
  }));
  $('shTiles').scrollLeft = at;
  $('shOrder').hidden = !talk;
  $('shHint').textContent = !list.length ? (talk ? 'No talking clips. Press + to add some.' : 'No B-roll yet. Press + to add clips.') : talk ? 'They play in this order. Tap a clip to go there.' : 'Hold a clip, then drag it to the timeline. Tap it to trim it first.';
}
function tilePicture(c) { const p = document.createElement('canvas'); p.width = c.picture.width; p.height = c.picture.height; p.getContext('2d').drawImage(c.picture, 0, 0); return p; }
$('shTabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { shelfKind = b.dataset.v; $('shTiles').scrollLeft = 0; draw(); } };
$('shAdd').onclick = () => { openBoard(); askClips(); };
$('shOrder').onclick = openBoard;

// ---- trimming a clip before it is placed
function openTrim(c) {
  P.stop();
  const p = partOfClip(c);
  trim = { clip: c, ...p, at: p.src + 0.02 };
  const pic = $('trPic'); pic.width = c.picture.width; pic.height = c.picture.height; pic.getContext('2d').drawImage(c.picture, 0, 0);
  draw(); P.show(true);
}
function drawTrim() {
  const { clip, src, len, at } = trim;
  $('trName').textContent = `Clip ${numberOf(clip)}`; $('trLen').textContent = `${len.toFixed(1)} of ${clip.duration.toFixed(1)} s`;
  $('peekNote').textContent = `Clip ${numberOf(clip)}, ${clockText(at - clip.from)}`;
  $('trAlone').disabled = false; $('trTop').disabled = D.totalOf(talk) < 0.5;
  paintStrip($('trStrip'), clip, { from: clip.from, span: clip.duration }, src, len, at);
}
/** Keeps the part inside the clip and at least half a second long. */
function setTrim(src, end) {
  const { clip } = trim, least = Math.min(0.5, clip.duration);
  trim.src = Math.max(clip.from, Math.min(src, clip.to - least)); trim.len = Math.max(least, Math.min(clip.to, end) - trim.src);
  trims.set(clip.id, { src: trim.src, len: trim.len });
}
$('trStart').onclick = () => { const end = trim.src + trim.len; setTrim(trim.at, trim.at > end - 0.5 ? trim.clip.to : end); drawTrim(); };
$('trEnd').onclick = () => { const { at } = trim; if (P.playing) P.stop(); setTrim(at < trim.src + 0.5 ? trim.clip.from : trim.src, at); trim.at = at; drawTrim(); P.show(true); };
$('trClose').onclick = () => { P.stop(); trim = null; draw(); P.show(true); };
/** Puts the part at the white line. */
function putTrim(row) {
  const { clip } = trim;
  P.stop(); trim = null;
  carry = { clip, ...partOfClip(clip), id: newBroll(), m: ground() };
  const near = carry.m.list.find((s) => Math.abs(s.from - P.pos) * line.pps < 12);
  layCarry(near ? near.from : Math.max(0, P.pos), row, true); drop();
}
$('trTop').onclick = () => putTrim('over'); $('trAlone').onclick = () => putTrim('alone');
{
  const c = $('trStrip');
  let hold = null;
  c.onpointerdown = (e) => {
    const r = c.getBoundingClientRect(), per = trim.clip.duration / (r.width - 2 * ENDS), at = e.clientX - r.left, a = ENDS + (trim.src - trim.clip.from) / per, z = a + trim.len / per;
    c.setPointerCapture(e.pointerId); P.stop();
    hold = { x: e.clientX, src: trim.src, end: trim.src + trim.len, per, left: r.left, part: at < a + 5 && at > a - ENDS - 14 ? 'from' : at > z - 5 && at < z + ENDS + 14 ? 'to' : 'look' };
    c.onpointermove(e);
  };
  c.onpointermove = (e) => {
    if (!hold || !trim) return;
    const by = (e.clientX - hold.x) * hold.per, { clip } = trim, { part, src, end } = hold;
    if (part === 'from') { setTrim(Math.min(src + by, end - 0.5), end); trim.at = trim.src + 0.02; }
    else if (part === 'to') { setTrim(src, Math.max(end + by, src + 0.5)); trim.at = trim.src + trim.len - 0.05; }
    else trim.at = Math.max(clip.from, Math.min(clip.to - 0.05, clip.from + (e.clientX - hold.left - ENDS) * hold.per));
    drawTrim(); $('now').textContent = clockText(trim.at - clip.from); picture.still(trim.at);
  };
  c.onpointerup = c.onpointercancel = () => { hold = null; };
  new ResizeObserver(() => { if (trim) drawTrim(); }).observe(c);
}

// ---- dragging a clip to the timeline
/** What the timeline looks like before the clip lies on it. */
function ground() {
  placeBroll();
  const list = sayings();
  return { before: structuredClone(S), list, keep, talk, top, alones, whole: D.totalOf(talk), total: D.totalOf(keep), gaps: [...list, null].map((_, i) => gapAt(list, i)) };
}
/** Lays the carried clip at moment t of the vlog as it was. exact: not at the start of the sentence but right there. */
function layCarry(t, row, exact) {
  const { m, id, src, len, clip } = carry;
  if (m.whole < 0.5) row = 'alone';
  let it, key, mark = null, says = '';
  if (row === 'over') {
    const at = Math.max(0, Math.min(t, m.total - (exact ? 0.3 : Math.min(len, 1.5)))), s = m.list.findLast((x) => x.from <= at + 0.01) || m.list[0];
    // To where the sentence under the finger starts. When that is far away, or the words are not known, right under the finger.
    const far = (x) => Math.abs(x.from - at) * line.pps, close = m.list.reduce((best, x) => (!best || far(x) < far(best) ? x : best), null);
    let from = exact || !s ? at : s.text && far(s) < 130 ? s.from : far(close) < 24 ? close.from : at;
    const under = m.top.find((x) => x.from <= from + 0.05 && x.to > from + 0.05);
    if (!exact && under && at >= under.to) from = under.to;                // there is B-roll already: right after it
    const next = m.top.find((x) => x.from > from + 0.3), room = Math.min(m.whole, next?.from ?? Infinity, from + len);
    it = { id, src, a: talkTime(from, m.talk, m.alones), b: talkTime(next && next.from < from + len ? next.from : Math.max(room, from + 0.3), m.talk, m.alones, true), sound: 'soft' };
    if (it.b - it.a < 0.05) it.b = it.a + 0.3;
    key = `over ${from}`; mark = s && from < s.to ? [s.from, s.to] : null; says = mark && from === s.from ? s.text : '';
  } else {
    const talked = Math.max(0, Math.min(m.whole, t - m.alones.reduce((n, s) => n + Math.max(0, Math.min(t, s.to) - s.from), 0)));
    const far = (x) => Math.abs((x === null ? m.whole : D.srcToOut(x, m.talk)) - talked), at = m.gaps.reduce((best, g) => (far(g) < far(best) ? g : best));
    it = { id, src, len, at, sound: 'full' }; key = `alone ${at}`;
  }
  if (key === carry.key) return;
  Object.assign(carry, { key, kind: row === 'over' ? 'over' : 'alone', mark });
  S.over = structuredClone(m.before.over); S.alone = structuredClone(m.before.alone); placeBroll();
  if (row === 'over') { makeRoom(S, id, it.a, it.b); S.over.push(it); } else S.alone.push(it);
  placeBroll(); planText(); line.draw();
  $('peekNote').hidden = false; $('peekNote').textContent = row === 'over' ? 'On top' : 'On its own';
  $('shHint').replaceChildren(...(row !== 'over' ? ['Your talking stops, this plays on its own, then your talking goes on. Let go to put it there.'] : says ? ['It starts with ', Object.assign(document.createElement('strong'), { textContent: says }), '. Let go to put it there.'] : ['It lies on top of your talking. Let go to put it there.']));
}
/** Takes it off the timeline again, while it is still under the finger. */
function liftCarry() {
  if (!carry.key) return;
  S.over = structuredClone(carry.m.before.over); S.alone = structuredClone(carry.m.before.alone);
  Object.assign(carry, { key: null, mark: null }); $('peekNote').hidden = true;
  placeBroll(); planText(); line.draw(); $('shHint').textContent = 'Drag it to the timeline.';
}
/** The finger lets go. */
function drop() {
  const { m, id, key, kind } = carry;
  if (!key) liftCarry();
  carry = null; $('peekNote').hidden = true;
  if (!key) { draw(); P.show(true); return; }
  noteUndo(m.before); trim = null; refresh();
  const it = listOf(kind).find((x) => x.id === id);
  if (!it) { draw(); P.show(true); return toast('There is no room for it here.'); }
  choosePick({ kind, id }); P.seek(it.from + 0.02);
}
/** Lets a small picture of a clip be dragged: hold it for a moment, or pull it straight up or down. The list still slides sideways. */
function carried(el, clipOf) {
  let hold = null;
  const begin = () => {
    clearTimeout(hold.wait); P.stop(); hideEnds();
    const clip = clipOf(), ghost = tilePicture(clip);
    carry = { clip, ...partOfClip(clip), id: newBroll(), m: ground() };
    ghost.id = 'ghost'; document.body.append(ghost); el.classList.add('gone'); hold.ghost = ghost;
    if (trim) { $('trim').hidden = true; $('shelf').hidden = false; trim = null; }
    $('shHint').textContent = 'Drag it to the timeline.'; $('shOrder').hidden = true;
    follow(); P.show(true);
  };
  const follow = () => {
    const { x, y } = hold, r = $('line').getBoundingClientRect(), rows = line.rows(), h = y - r.top;
    hold.ghost.style.transform = `translate(${x}px, ${y}px)`;
    if (x < r.left || x > r.right || h < -24 || h > rows.wave[0] + rows.wave[1] + 34) return liftCarry();
    const lay = () => { if (carry && hold) layCarry(line.at + (hold.x - r.left - line.w / 2) / line.pps, h < rows.pic[0] - 3 ? 'over' : 'alone'); };
    lay(); line.drift(() => (carry && hold && carry.key ? hold.x - r.left : null), lay);
  };
  const end = (ok) => {
    if (!hold) return;
    const { ghost, wait } = hold; hold = null; clearTimeout(wait); el.classList.remove('gone');
    if (!ghost) return;
    ghost.remove(); el.dataset.held = '1'; setTimeout(() => delete el.dataset.held, 80);
    if (!ok) liftCarry();
    drop();
  };
  el.onpointerdown = (e) => { if (!e.isPrimary || hold || carry) return; el.setPointerCapture(e.pointerId); hold = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY }; hold.wait = setTimeout(() => hold && begin(), 260); };
  el.onpointermove = (e) => {
    if (!hold) return;
    hold.x = e.clientX; hold.y = e.clientY;
    if (hold.ghost) return follow();
    const dx = Math.abs(hold.x - hold.x0), dy = Math.abs(hold.y - hold.y0);
    if (dy > 9 || (e.pointerType === 'mouse' && dx > 6)) begin(); else if (dx > 9) clearTimeout(hold.wait);
  };
  el.onpointerup = () => end(true); el.onpointercancel = () => end(false);
  el.oncontextmenu = (e) => e.preventDefault();
  el.addEventListener('touchmove', (e) => { if (hold?.ghost && e.cancelable) e.preventDefault(); }, { passive: false });   // or the list would slide away under it
  el.addEventListener('click', (e) => { if (el.dataset.held) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
}
carried($('trPic'), () => trim.clip);

// ---- the B-roll chosen on the timeline
/** How long it is seen, without the places where other B-roll plays on its own. */
const seenLength = (b) => [...top, ...alones].filter((x) => x.id === b.id).reduce((n, x) => n + x.to - x.from, 0);
function drawPicked(b) {
  const clip = clipAt(V.clips, b.src), over = S.over.includes(b), len = seenLength(b);
  $('pkName').textContent = `Clip ${numberOf(clip)}`; $('pkLen').textContent = `${len.toFixed(1)} of ${clip.duration.toFixed(1)} s`;
  $('pickLoud').lastChild.textContent = `Sound: ${b.sound}`; $('pickSwap').lastChild.textContent = over ? 'Play alone' : 'Put on top';
  $('pickSlide').lastChild.textContent = sliding ? 'Slide done' : 'Slide inside'; $('pickSlide').setAttribute('aria-pressed', String(!!sliding));
  $('pkStrip').hidden = !sliding;
  $('pkNote').textContent = sliding ? 'Drag the white frame to show another part. The length stays.' : 'Drag it to move it, or drag a white end to trim it. Split cuts it at the white line.';
  if (sliding) paintStrip($('pkStrip'), clip, { from: clip.from, span: clip.duration }, sliding.src, sliding.len);
}
$('pickedDone').onclick = () => choosePick(null);
$('pickDrop').onclick = () => dropBroll(pick.id);
$('pickSlide').onclick = () => { const b = brollOf(pick.id); P.stop(); hideEnds(); sliding = sliding ? null : { src: b.src, len: seenLength(b) }; draw(); P.show(true); };
$('pickSplit').onclick = () => {
  const { id } = pick, t = P.pos, over = S.over.some((b) => b.id === id), it = [...top, ...alones].find((x) => x.id === id && t > x.from + 0.25 && t < x.to - 0.25), fresh = newBroll();
  if (!it) return toast('Slide the timeline until the white line is over this clip, then tap Split.');
  P.stop();
  const src = it.src + t - it.from, at = talkTime(t, talk, alones), end = talkTime(t, talk, alones, true);
  change((s) => {
    const list = over ? s.over : s.alone, i = list.findIndex((b) => b.id === id), b = list[i];
    if (over) { list.push({ ...b, id: fresh, src, a: at }); b.b = end; } else { const len = src - b.src; list.splice(i + 1, 0, { ...b, id: fresh, src, len: b.len - len }); b.len = len; }
  });
  choosePick({ kind: over ? 'over' : 'alone', id: fresh });
};
{
  const c = $('pkStrip');
  let hold = null;
  c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); P.stop(); hold = { x: e.clientX, src: sliding.src }; };
  c.onpointermove = (e) => {
    if (!hold || !sliding) return;
    const clip = clipAt(V.clips, hold.src), per = clip.duration / (c.clientWidth - 2 * ENDS);
    sliding.src = Math.max(clip.from, Math.min(clip.to - sliding.len, hold.src + (e.clientX - hold.x) * per));
    drawPicked(brollOf(pick.id)); showEnds(sliding.src, sliding.len, 'from');
  };
  c.onpointerup = c.onpointercancel = () => {
    if (!hold) return;
    const moved = sliding && Math.abs(sliding.src - hold.src) > 0.01; hold = null; hideEnds();
    if (moved) { const { src } = sliding, { id } = pick; change((s) => { [...s.over, ...s.alone].find((b) => b.id === id).src = src; }); }
  };
  new ResizeObserver(() => { if (sliding && pick) draw(); }).observe(c);
}

// ---- the first and the last picture, side by side, while a clip is trimmed
/** part: the end that moves. Its picture comes from the video in front, the other one from the copy behind it. */
function showEnds(src, len, part) {
  const first = src + 0.02, last = src + len - 0.05, moves = part === 'to' ? 1 : 0, box = $('ends');
  if (!ends) {
    const r = ratioOf(view(), S.shape), h = Math.min($('stage').clientHeight - 24, ($('stage').clientWidth / 2 - 14) / r), k = devicePixelRatio || 1;
    box.hidden = false;
    for (const c of box.querySelectorAll('canvas')) { c.style.width = `${h * r}px`; c.style.height = `${h}px`; c.width = Math.round(h * r * k); c.height = Math.round(h * k); }
    picture.back.cue = null; picture.back.pause();
  }
  const fresh = !ends;
  ends = { moves, other: moves ? first : last };
  picture.still(moves ? last : first); seekOther();
  if (fresh) for (const v of [picture.front, picture.back]) paintEnd(v);
}
function seekOther() { const v = picture.back; if (!v.seeking && Math.abs(v.currentTime - ends.other) > 0.01) v.currentTime = ends.other; }
function paintEnd(v) {
  if (v.readyState < 2) return;
  const c = $('ends').querySelectorAll('canvas')[v === picture.front ? ends.moves : 1 - ends.moves], w = c.width, h = c.height, p = placed(V.clips && clipAt(V.clips, v.currentTime + 0.01)), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h); picturePainter(v)(g, p.x * w, p.y * h, p.w * w, p.h * h);
}
for (const v of [$('video'), $('video2')]) v.addEventListener('seeked', () => { if (!ends) return; paintEnd(v); if (v === picture.back) seekOther(); });
function hideEnds() { if (!ends) return; ends = null; $('ends').hidden = true; }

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
      src: V, sound: await soundtrack(), hook, outro, masks: V.masks?.list, steady: steady(), mono: S.mono, keep: shots, plan, zoomStyle: S.zoomStyle, focusY: S.focus / 100, covered: top, short: S.size, shape: S.shape, fill: S.fill, move: S.move / 100, views: S.views, turn: S.turn, text, target, signal: stop.signal,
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
const STEPS = [['noise', 'Audio'], ['steady', 'Stabilise'], ['pauses', 'Pauses'], ['repeats', 'Repeats'], ['subs', 'Subtitles'], ['title', 'Title'], ['punch', 'Punch words'], ['zoom', 'Zoom'], ['mono', 'Black and white'], ['hook', 'Hook'], ['outro', 'Outro'], ['music', 'Music']];
/** A vlog has one step more, after the sentences are known. */
const steps = () => (V?.clips ? STEPS.flatMap((s) => (s[0] === 'title' ? [s, ['broll', 'B-roll']] : [s])) : STEPS);
const TITLES = { ...Object.fromEntries(STEPS), broll: 'B-roll', shape: 'Shape of the video', export: 'Save video' };
/** Opens a tool in place of the tool bar, or goes back to the bar when there is no name. */
function openTab(name, bare) {
  keepTyped();
  if (!name && !bare && V?.clips) name = 'clips';                           // a vlog always shows its clips when no other tool is open
  if (name === 'clips' && !V?.clips) name = null;
  const showed = trim;
  trim = null; sliding = null; hideEnds(); $('peekNote').hidden = true;
  if (P.only) P.stop();
  songStop();
  const closing = tool;
  sel = null; own = greying = false; tool = name; unsteadied = false; chosenLines = null; placing = null;
  if (showed && !$('editor').hidden) P.show(true);
  if (name || closing === 'title') pick = null;
  if (name) $('toast').hidden = true;
  $('sheet').hidden = !name; document.body.classList.toggle('open', !!name); drawHomeBar();
  if (!name) { if (V && keep.length) { here(); draw(); } return; }
  seen.add(name);
  for (const s of document.querySelectorAll('#panels > section')) s.hidden = s.dataset.tab !== name;
  const all = steps(), step = all.findIndex(([n]) => n === name), next = step >= 0 && all[step + 1];
  $('next').hidden = !next; if (next) $('next').textContent = `Next: ${next[1]}`;
  $('sheetTitle').textContent = TITLES[name] || 'Clips'; $('panels').scrollTop = 0;
  if (name === 'subs') $('setup').open = !S.script.takes.length;
  if (name === 'music') findSongs();
  if (name === 'title' && text?.title) pick = { kind: 'title', id: 'title' };   // its ends can be dragged straight away
  here();
  if (name === 'repeats' && repeats.length) { const i = repeats.findIndex((r) => !decided(r)); showRepeat(i < 0 ? 0 : i); } else draw();
}
/** One undo step per drag, however many small moves it has. */
function onSlide(id, fn) {
  let fresh = true;
  $(id).addEventListener('input', () => { change((s) => fn(s, Number($(id).value)), { undo: fresh }); fresh = false; });
  $(id).addEventListener('change', () => { fresh = true; });
}
// The start screen: all projects, and a new one. For a project Android hands over its video without asking for it.
const ago = (t) => {
  const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5), at = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return days <= 0 ? `today, ${at}` : days === 1 ? `yesterday, ${at}` : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};
function drawHome() {
  const list = projects();
  $('intro').hidden = list.length > 0; $('projects').hidden = !list.length; $('newTitle').hidden = !list.length;
  $('projectList').replaceChildren(...list.map((p) => {
    const li = document.createElement('li'), button = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = fn; return b; };
    if (dropping === p.id) {
      const q = document.createElement('p'); q.textContent = `Delete the project “${p.name}”? Your edits are lost. The video itself stays on the phone.`;
      li.append(q, button('Keep it', '', () => { dropping = null; drawHome(); }), button('Delete', 'red', async () => {
        dropping = null;
        if (V?.project === p.id) { V.ready = false; letGo(); V = null; }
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
    text.textContent = p.name; note.textContent = [p.clips ? `Vlog, ${p.clips} clips` : '', p.length ? minutes(p.length) : '', p.edited ? ago(p.edited) : ''].filter(Boolean).join(' · ');
    text.append(note); open.append(pic, text); open.className = 'open'; open.onclick = () => openProject(p);
    li.append(open, button('Rename', 'quiet', () => { naming = p.id; dropping = null; drawHome(); }), button('Delete', 'quiet', () => { dropping = p.id; naming = null; drawHome(); }));
    return li;
  }));
}
/** Back to the projects. The open one stays ready, so going back into it takes no time. */
function goHome() {
  P.stop(); songStop(); P.show(true); keepTyped(); keepNow();
  opened = naming = dropping = null; $('startMsg').textContent = ''; $('editor').hidden = true; $('start').hidden = false; drawHome();
}
function openProject(p) {
  if (V?.project === p.id) { $('start').hidden = true; $('editor').hidden = false; layoutFrame(); P.show(true); return; }
  opened = p; $('startMsg').textContent = ''; $('find').hidden = true;
  if (p.clips) return openVlog(p);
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
  if (work.of.split('|').pop() !== String(f.size)) { opened = mine; $('startMsg').textContent = `This is not the video of “${mine.name}”. ${isNumber(work.name) ? '' : `That one is called ${work.name}. `}Tap the project to choose again.`; return; }
  load(f, { ...mine }, work);
}
$('play').onclick = () => { if (trim && !P.playing) return hear(trim.at > trim.clip.to - 0.2 ? trim.src : trim.at, trim.clip.to); if (P.playing || P.again) { P.stop(); P.show(true); } else { keepTyped(); P.start(); } };
/** Undo and Redo: takes the last state from one list and puts the present one in the other. */
async function goBack(back) {
  keepTyped();                                                             // first, because it makes a new undo step and empties Redo
  const [from, to] = back ? [history, undone] : [undone, history];
  if (!from.length) return draw();
  const last = from[from.length - 1], sens = S.likeness;
  if (last.clean && !(await ensureClean(last.strength, last))) return;
  if (!(await ensureSong(last.music))) return;
  from.pop(); to.push(structuredClone(S));
  S = last; if (!S.clean) P.original = false;
  sel = null; own = greying = false; refresh();
  if (S.likeness !== sens) lookForRepeats(); else if (tool === 'repeats' && repeats.length) showRepeat(turnOf);
}
$('undo').onclick = () => goBack(true);
$('redo').onclick = () => goBack(false);
$('tools').onclick = (e) => { const b = e.target.closest('button'); if (b) openTab(b.dataset.tab); };
$('sheetDone').onclick = () => openTab(null);
$('save').onclick = () => { P.stop(); unsteadied = false; openTab('export'); };
$('full').onclick = () => document.body.classList.toggle('full');
$('pickDone').onclick = () => choosePick(null);
$('pickPlay').onclick = () => { const it = listOf(pick.kind).find((x) => x.id === pick.id); P.stop(); if (pick.kind === 'song') { P.pos = it.from; return P.start(it.to); } P.pos = Math.max(0, it.from - 0.3); P.start(Math.min(D.totalOf(keep), it.to + 0.3)); };
$('pickUsual').onclick = () => change((s) => { s.times = { ...s.times }; delete s.times[pick.id]; });
$('pickOff').onclick = () => {
  if (pick.kind === 'title') return dropTitle();
  const it = text.punches.find((x) => x.id === pick.id), gone = it.keys;
  pick = null; change((s) => { s.chosen = s.chosen.filter((k) => !gone.includes(k)); });
};
$('pickEdit').onclick = () => {
  if (pick.kind === 'title') return openTab('title');
  const it = text.subs.find((x) => x.id === pick.id);
  $('toast').hidden = true; openTab('subs'); editLine(it.line);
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
$('musicTrim').onclick = () => choosePick({ kind: 'song', id: 'song' });
$('songFrom').onclick = () => songCut('from');
$('songTo').onclick = () => songCut('to');
$('songSlip').onclick = () => { slipping = !slipping; drawPick(); if (slipping) toast('Drag the bar to slide the song inside it. The bar stays where it is.'); };
$('songMore').onclick = () => openTab('music');
$('musicOff').onclick = () => { songStop(); change((s) => { s.music = { ...s.music, id: null, start: 0, from: 0, to: null }; }); };
$('musicRepeat').onchange = (e) => change((s) => { s.music.repeat = e.target.checked; });
$('musicFind').oninput = drawSongs;
$('musicFolder').onclick = () => { if (!phone?.musicPick) return toast('Choosing a folder works in the Android app.'); const e = phone.musicPick(); if (e) toast(`The folder could not be chosen: ${e}`); };
$('goSubs').onclick = () => openTab('subs');
$('transcribe').onclick = transcribe;
$('packGet').onclick = () => { const e = phone.packGet(packOf()); toast(e ? `The download could not be opened: ${e}` : 'When the download has finished, come back and press Choose the file.'); };
$('packOpen').onclick = () => { const e = phone.packOpen(packOf()); if (e) toast(`The file could not be chosen: ${e}`); };
$('packRemove').onclick = () => phone.packRemove(packOf());
$('forget').onclick = () => { const all = remembered('spellings') || {}; delete all[written()]; remember('spellings', all); draw(); };
$('next').onclick = () => { const all = steps(); openTab(all[all.findIndex(([name]) => name === tool) + 1][0]); };
for (const id of ['titleSolid', 'titleSize']) onSlide(id, (s, v) => { s.title[id.slice(5).toLowerCase()] = v; });
onSlide('titleSeconds', (s, v) => { const left = D.totalOf(keep) - text.title.from; s.title.seconds = v > left - 0.1 ? null : v; });
for (const id of ['titleSolid', 'titleSize']) $(id).addEventListener('input', showTitle);
onChoice('titleBack', (v) => { change((s) => { s.title.back = v; }); showTitle(); });
$('titleWhole').onclick = () => change((s) => { Object.assign(s.title, { from: 0, seconds: null }); });
$('titlePlay').onclick = () => { const { from, to } = text.title; P.stop(); P.pos = from; P.start(Math.min(D.totalOf(keep), to + 0.5)); };
$('titleOff').onclick = dropTitle;
{
  const box = $('titleText');
  let fresh = true;                                                        // one undo step for each time it is typed in
  box.oninput = () => { const had = !!text.title; change((s) => { s.title.text = box.value; }, { undo: fresh }); fresh = false; if (!had && text.title) { pick = { kind: 'title', id: 'title' }; draw(); } showTitle(); };
  box.onfocus = () => { fresh = true; clearTimeout(typing); document.body.classList.add('typing'); };
  box.onblur = () => { typing = setTimeout(() => document.body.classList.remove('typing'), 300); };
}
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
$('text').onpointerdown = fingerDown; $('text').onpointermove = fingerMove;
$('text').onpointerup = $('text').onpointercancel = fingerUp;
$('text').addEventListener('wheel', wheelVideo, { passive: false });
$('refit').onclick = () => change((s) => { s.views = { ...s.views }; delete s.views[viewKey(seenNow())]; });
$('rotate').onclick = () => change((s) => {
  const usual = s.subSize === usualSize(view());
  s.turn = (s.turn + 1) % 4;
  s.views = Object.fromEntries(Object.entries(s.views).map(([k, v]) => [k, { z: v.z, x: 1 - v.y, y: v.x }]));   // the same part stays in view
  if (usual) s.subSize = usualSize(turned(V, s.turn));
});
$('shape').onclick = () => openTab('shape');
onChoice('ratio', (v) => change((s) => { s.shape = v; }));
onChoice('fill', (v) => change((s) => { if (s.fill !== (v === '1')) s.views = {}; s.fill = v === '1'; }));
/** The side on which the picture has room to move. */
const moveSide = () => { const { width, height } = clipView(seenNow()); return width / height > shapeNow() ? 'x' : 'y'; };
onSlide('move', (s, v) => { const k = viewKey(seenNow()); if (s.views[k]) s.views = { ...s.views, [k]: { ...s.views[k], [moveSide()]: v / 100 } }; else s.move = v; });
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
new ResizeObserver(() => { drawHomeBar(); if (V && $('stage').clientWidth) { layoutFrame(); line.draw(); } }).observe($('stage'));
new ResizeObserver(() => { if (V && $('line').clientWidth) line.draw(); }).observe($('line'));
/** Android could not open the video of a project: it was moved, deleted, or may no longer be read. */
window.onLost = () => {
  const p = opened;
  if (p) $('startMsg').textContent = `The video of “${p.name}” could not be opened by itself. Choose the same video once, and your edits come back.`;
  if (p) { $('find').hidden = false; $('find').onclick = () => { $('find').hidden = true; opened = p; $('file').click(); }; }
};
window.onHide = () => { songStop(); soundOnly.hide(); if (P.playing) { P.stop(); P.show(true); } keepTyped(); keepNow(); };   // also called by Android when the app is left
document.addEventListener('visibilitychange', () => { if (document.hidden) window.onHide(); });
/** Android's Back button: true means the app dealt with it. */
window.onBack = () => {
  if (document.body.classList.contains('typing')) { document.activeElement.blur(); return true; }
  if (!$('busy').hidden) { if (!$('busyCancel').hidden) $('busyCancel').click(); return true; }
  if (P.playing) { P.stop(); return true; }
  if (solo) { songStop(); return true; }
  if (document.body.classList.contains('full')) { document.body.classList.remove('full'); return true; }
  if (soundOnly.back()) return true;
  if (!$('clips').hidden) { $('clipsBack').click(); return true; }
  if (trim) { $('trClose').click(); return true; }
  if (sliding) { $('pickSlide').click(); return true; }
  if (placing) { $('brCancel').click(); return true; }
  if (own) { $('selCancel').click(); return true; }
  if (greying) { $('monoCancel').click(); return true; }
  if (pick) { choosePick(null); return true; }
  if (tool && tool !== 'clips') { openTab(null); return true; }
  if (naming || dropping) { naming = dropping = null; drawHome(); return true; }
  if (!$('editor').hidden) { goHome(); return true; }
  return false;
};
if (!window.VideoEncoder || !window.AudioDecoder || !HTMLScriptElement.supports?.('importmap')) {
  $('pick').disabled = $('pickAudio').disabled = $('pickVlog').disabled = true;
  $('startMsg').textContent = 'This phone needs a newer Android System WebView. Update it in the Play Store, then open this app again.';
}

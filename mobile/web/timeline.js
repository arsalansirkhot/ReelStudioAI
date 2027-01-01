// The timeline: ruler, small pictures, sound, subtitles and punch words under a playhead that stays in the middle.
// It shows a "lane", a list of parts of the original video: the edited video, or the whole one while choosing cuts.
import { outToSrc, srcToOut, totalOf } from './dsp.js';
import { turning } from './frame.js';
import { SHAPE } from './music.js';

const C = { ground: '#0b0b0c', soft: '#b3b1ad', sound: '#5cc4a8', band: '#15302a', gone: '#7a3a35', goneBand: '#241414', red: '#e5342b', sub: '#ece6d8', title: '#b9a5f2', music: '#2f4c78', wave: '#7f9fce', card: '#fdfdfd', subInk: '#2a2519', ink: '#f6f5f3', grip: '#77736c', over: '#1c3450', overInk: '#7db8ff', alone: '#5cc4a8' };
const ICONS = {                                                            // at the left of a vlog's rows: on top, talking, sound, words
  over: 'M8 4h13v10H8zM3 9v11h13', pic: 'M5 5h14v10h-8l-4 4v-4H5z', wave: 'M4 10v4h4l5 4V6L8 10zM16.5 9a4 4 0 0 1 0 6', title: 'M3 5h18v14H3zM8 9h8M12 9v7', sub: 'M3 5h18v14H3zM7 14h5M15 14h2M7 10.5h2M12 10.5h5', punch: 'M5 6V4h14v2M12 4v16M9 20h6', music: 'M10 17V6l10-2v11M4 17a3 3 0 1 0 6 0a3 3 0 1 0-6 0M14 15a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
};
const GRIP = 16;                                                           // width of a handle, drawn outside its box
const SIDE = 30;                                                           // room for the icons

export class Timeline {
  /** data(): {lane, keep, plan, peaks, text, sel, pick, thumbs, turn, tail (seconds of end card), hook (seconds), song (its bar: {id, from, to, text, start, duration, shape}), mono (parts), vlog, and for a vlog top, alones (B-roll) and clips}. on: what to do when something is touched. */
  constructor(canvas, data, on) {
    this.c = canvas; this.data = data; this.on = on; this.at = 0; this.pps = 62; this.fingers = new Map(); this.grip = null;
    canvas.onpointerdown = (e) => this.down(e);
    canvas.onpointermove = (e) => this.move(e);
    canvas.onpointerup = canvas.onpointercancel = (e) => this.up(e);
  }

  get held() { return this.fingers.size > 0 || !!this.fling; }

  /** Heights of the rows. The text rows are only there when there is text. */
  rows() {
    const low = matchMedia('(min-aspect-ratio: 13/10)').matches, { text } = this.data(), pic = low ? 44 : 52, wave = low ? 32 : 42;
    const d = this.data(), up = d.vlog ? 36 : 0, r = { ruler: 20, pic: [22 + up, pic], wave: [26 + up + pic, wave] };
    if (up) r.over = [22, 32];
    let y = 26 + up + pic + wave + 6;
    for (const kind of ['title', 'sub', 'punch']) if (this.list(text, kind)?.length) { r[kind] = [y, 28]; y += 32; }
    if (d.song) { r.song = [y, 28]; y += 32; if (d.pick?.kind === 'song') { r.strip = [y, 34]; y += 38; } }   // the strip is the whole song
    r.height = y;
    return r;
  }
  list(text, kind) { return kind === 'title' ? [text?.title].filter(Boolean) : kind === 'sub' ? text?.subs : kind === 'punch' ? text?.punches : kind === 'song' ? [this.data().song].filter(Boolean) : kind === 'over' ? this.data().top : this.data().alones; }
  nameOf(src) { const { clips } = this.data(); return `Clip ${clips.findLastIndex((c) => src >= c.from - 1e-6) + 1}`; }

  x(laneTime) { return this.w / 2 + (laneTime - this.at) * this.pps; }
  /** A moment of the edited video. ends: the moment closes something, so it belongs to the part before a cut. */
  xOut(t, ends) {
    const { lane, keep } = this.data();
    if (lane === keep) return this.x(t);
    return this.x(ends ? srcToOut(outToSrc(t - 1e-3, keep), lane) + 1e-3 : srcToOut(outToSrc(t, keep), lane));
  }
  xSrc(t) { return this.x(srcToOut(t, this.data().lane)); }
  srcAt(x) { const { lane } = this.data(); return outToSrc(Math.min(totalOf(lane) - 0.02, Math.max(0, this.at + (x - this.w / 2) / this.pps)), lane); }
  center(src) { this.at = srcToOut(src, this.data().lane); }

  limits() { return [Math.min(62, this.w * 0.85 / Math.max(1, this.total)), 420]; }
  get total() { const { lane, tail } = this.data(); return totalOf(lane) + tail; }
  stretch(pps) { const [a, b] = this.limits(); this.pps = Math.min(b, Math.max(a, pps)); this.draw(); }
  /** How far it is stretched, 0 to 1, for the slider. */
  get stretched() { const [a, b] = this.limits(); return Math.log(this.pps / a) / Math.log(b / a); }
  set stretched(v) { const [a, b] = this.limits(); this.stretch(a * (b / a) ** v); }

  draw() {
    const c = this.c, d = this.data(), k = devicePixelRatio || 1, r = this.rows();
    if (c.style.height !== `${r.height}px`) c.style.height = `${r.height}px`;
    const w = this.w = c.clientWidth, h = r.height;
    if (!w || !d.peaks) return;                                            // hidden while typing
    if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
    const g = c.getContext('2d'), len = totalOf(d.lane), total = len + d.tail, whole = d.lane !== d.keep;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.fillStyle = C.ground; g.fillRect(0, 0, w, h);
    const left = Math.max(0, this.x(0)), right = Math.max(left, Math.min(w, this.x(len)));

    // Ruler
    const step = [0.5, 1, 2, 5, 10, 30, 60].find((s) => s * this.pps >= 62) || 60;
    g.font = '500 12px Figtree, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center'; g.fillStyle = C.soft;
    for (let t = Math.max(0, Math.floor((this.at - w / 2 / this.pps) / step) * step); t <= total && this.x(t) < w + 30; t += step) {
      g.fillText(`${Math.floor(t / 60)}:${(t % 60).toFixed(step < 1 ? 1 : 0).padStart(step < 1 ? 4 : 2, '0')}`, this.x(t), 10);
    }

    // Pictures
    const [py, ph] = r.pic, [wy, wh] = r.wave, cell = Math.round(ph * 0.85);
    g.fillStyle = '#232325'; g.fillRect(left, py, right - left, ph);
    if (d.thumbs.length) for (let i = Math.max(0, Math.floor((left - this.x(0)) / cell)); this.x(0) + i * cell < right; i++) {
      const x = this.x(0) + i * cell, cw = Math.min(cell, this.x(len) - x);
      this.picture(g, d, outToSrc((i + 0.5) * cell / this.pps, d.lane), x, py, cell, ph, cw);
    }

    // Parts in black and white lose their colour here too
    g.globalCompositeOperation = 'saturation'; g.fillStyle = '#808080';
    const grey = d.mono.map(([a, b]) => [Math.max(left, this.xSrc(a)), Math.min(right, this.xSrc(b))]).filter(([a, b]) => b > a);
    for (const [a, b] of grey) g.fillRect(a, py, b - a, ph);
    g.globalCompositeOperation = 'source-over'; g.fillStyle = '#d0cec9';
    for (const [a, b] of grey) g.fillRect(a, py + ph - 3, b - a, 3);

    // Sound, as bars that stay with the sound while it moves
    g.fillStyle = C.band; g.fillRect(left, wy, right - left, wh);
    if (this.top?.of !== d.peaks) this.top = { of: d.peaks, db: 20 * Math.log10(d.peaks.reduce((a, b) => Math.max(a, b), 1e-3)) };
    const kept = (t) => !whole || d.keep.some(([a, b]) => t >= a && t < b);
    if (whole) {                                                           // what is cut looks cut
      g.fillStyle = C.goneBand;
      for (const [a, b] of this.gone(d)) g.fillRect(this.x(a), wy, (b - a) * this.pps, wh);
    }
    const pitch = 4 / this.pps;
    g.lineWidth = 2.4; g.lineCap = 'round';
    for (const cut of whole ? [false, true] : [false]) {
      g.beginPath();
      for (let i = Math.max(0, Math.floor((this.at - w / 2 / this.pps) / pitch)); i * pitch < len && this.x(i * pitch) < w; i++) {
        const src = outToSrc((i + 0.5) * pitch, d.lane);
        if (kept(src) === cut) continue;
        let m = 1e-5;
        for (let p = Math.floor((src - pitch / 2) * 200), end = p + Math.max(1, pitch * 200); p < end; p++) if (d.peaks[p] > m) m = d.peaks[p];
        const y = Math.max(0.5, (20 * Math.log10(m) - this.top.db + 45) / 45 * wh * 0.42), x = this.x((i + 0.5) * pitch);
        g.moveTo(x, wy + wh / 2 - y); g.lineTo(x, wy + wh / 2 + y);
      }
      g.strokeStyle = cut ? C.gone : C.sound; g.stroke();
    }
    if (whole) {
      g.fillStyle = 'rgb(11 11 12 / .72)';
      for (const [a, b] of this.gone(d)) g.fillRect(this.x(a), py, (b - a) * this.pps, ph);
    } else {
      let o = 0;
      g.fillStyle = C.ground;
      for (const [a, b] of d.lane.slice(0, -1)) { o += b - a; g.fillRect(this.x(o) - 0.75, py, 1.5, ph); }
      g.fillStyle = C.ink;                                                 // zoomed sentences
      for (const z of d.plan) { g.beginPath(); g.roundRect(this.x(z.from) + 2, py + 3, Math.max(4, (z.to - z.from) * this.pps - 4), 3, 1.5); g.fill(); }
    }

    // The hook, the end card and the music
    if (d.vlog) { this.talkers(g, d, r); this.broll(g, d, r); }
    const label = (text, x, y, ink) => { g.fillStyle = ink; g.font = '600 12px Figtree, sans-serif'; g.textAlign = 'left'; g.fillText(text, x, y); };
    if (d.hook) {
      const b = this.x(d.hook), from = this.x(0);
      g.strokeStyle = C.red; g.lineWidth = 2; g.strokeRect(from + 1, py + 1, Math.max(2, b - from - 2), ph - 2);
      g.fillStyle = C.red; g.beginPath(); g.roundRect(from, py + ph - 18, 40, 18, [0, 6, 0, 0]); g.fill(); label('Hook', from + 7, py + ph - 8.5, '#fff');
    }
    if (d.tail) {
      const a = this.x(len) + 1, tall = wy + wh - py;
      g.save(); g.beginPath(); g.roundRect(a, py, Math.max(3, d.tail * this.pps - 1), tall, 6); g.clip();
      g.fillStyle = C.card; g.fillRect(a, py, d.tail * this.pps, tall); label('Outro', a + 8, py + tall / 2, C.subInk); g.restore();
    }
    if (r.song) this.music(g, d, r, label);

    // Title, subtitles and punch words
    for (const [kind, bg, ink, font] of [['title', C.title, '#1d1433', '700 13px Figtree, sans-serif'], ['sub', C.sub, C.subInk, '500 13px Figtree, sans-serif'], ['punch', C.red, '#fff', '700 13px Figtree, sans-serif']]) {
      if (!r[kind]) continue;
      const [y, tall] = r[kind];
      const chosen = (it) => d.pick?.kind === kind && d.pick.id === it.id, list = this.list(d.text, kind);
      for (const it of [...list.filter((i) => !chosen(i)), ...list.filter(chosen)]) {   // the chosen one on top, with its handles
        const a = this.xOut(it.from), b = this.xOut(it.to, true), on = chosen(it);
        if (b < -GRIP || a > w + GRIP) continue;
        if (on) { g.fillStyle = '#fff'; g.beginPath(); g.roundRect(a - GRIP, y - 1, b - a + 2 * GRIP, tall + 2, 9); g.fill(); g.fillStyle = C.grip; for (const e of [a - GRIP / 2, b + GRIP / 2]) g.fillRect(e - 1, y + 8, 2, tall - 16); }
        g.fillStyle = bg; g.beginPath(); g.roundRect(a + (on ? 0 : 1), y + (on ? 1 : 0), Math.max(2, b - a - (on ? 0 : 2)), tall - (on ? 2 : 0), on ? 2 : 7); g.fill();
        g.save(); g.clip(); g.fillStyle = ink; g.font = font; g.textAlign = 'left';
        g.fillText(it.text.replace(/\s+/g, ' '), Math.max(a, Math.min(0, b - 40)) + 8, y + tall / 2 + 1); g.restore();
        if (kind === 'sub' && d.mark && it.from < d.mark[1] - 0.05 && it.to > d.mark[0] + 0.05) { g.strokeStyle = C.overInk; g.lineWidth = 3; g.beginPath(); g.roundRect(a + 1, y, Math.max(2, b - a - 2), tall, 7); g.stroke(); }
      }
    }

    // The part being chosen for cutting
    if (d.sel) {
      const [a, b] = d.sel.map((t) => this.xSrc(t)), y = py - 3, tall = wy + wh - py + 6;
      g.fillStyle = 'rgb(229 52 43 / .26)'; g.fillRect(a, y, b - a, tall);
      g.fillStyle = C.red; g.beginPath();
      g.roundRect(a - GRIP, y, b - a + 2 * GRIP, tall, 9); g.roundRect(a, y + 3, Math.max(0, b - a), tall - 6, 2); g.fill('evenodd');
      g.fillStyle = '#fff';
      for (const e of [a - GRIP / 2, b + GRIP / 2]) g.fillRect(e - 1.5, y + tall / 2 - 10, 3, 20);
    }
    if (d.vlog) {
      g.fillStyle = C.ground; g.fillRect(0, 20, SIDE, h - 20); g.strokeStyle = C.soft; g.lineWidth = 2; g.lineJoin = 'round';
      for (const [name, path] of Object.entries(ICONS)) if (r[name === 'music' ? 'song' : name]) { g.save(); const row = r[name === 'music' ? 'song' : name]; g.translate(7, row[0] + row[1] / 2 - 8); g.scale(2 / 3, 2 / 3); g.stroke(new Path2D(path)); g.restore(); }
    }
    g.fillStyle = '#fff'; g.beginPath(); g.roundRect(w / 2 - 1, 20, 2, (r.strip ? r.strip[0] - 4 : h) - 20, 1); g.fill();   // the strip has its own time
  }

  /** The song as a bar with its sound. Chosen, it has ends to trim it, and below it the whole song with a frame around the part in use. */
  music(g, d, r, label) {
    const s = d.song, [y, tall] = r.song, a = this.x(s.from), b = this.x(s.to), on = !!r.strip, once = Math.max(0.5, s.duration - s.start);
    const loud = (from, to) => { let m = 0.03; for (let i = Math.floor(from * SHAPE), end = Math.max(i + 1, to * SHAPE); i < end; i++) if (s.shape[i] > m) m = s.shape[i]; return m; };
    if (on) {
      g.fillStyle = '#fff'; g.beginPath(); g.roundRect(a - GRIP, y - 1, b - a + 2 * GRIP, tall + 2, 9); g.fill();
      g.fillStyle = C.grip; for (const e of [a - GRIP / 2, b + GRIP / 2]) g.fillRect(e - 1, y + 8, 2, tall - 16);
    }
    g.save(); g.beginPath(); g.roundRect(a, y + (on ? 1 : 0), Math.max(3, b - a), tall - (on ? 2 : 0), on ? 2 : 7); g.clip();
    g.fillStyle = C.music; g.fillRect(Math.max(0, a), y, this.w, tall);
    if (s.shape) {
      const pitch = 4 / this.pps;
      g.fillStyle = C.wave;
      for (let i = Math.max(0, Math.floor(-a / 4)); i * pitch < s.to - s.from && a + i * 4 < this.w; i++) { const t = s.start + (i * pitch) % once, h = loud(t, t + pitch) * (tall - 6); g.fillRect(a + i * 4 + 0.8, y + (tall - h) / 2, 2.4, h); }
    }
    g.fillStyle = '#fff';                                                  // where it starts again
    for (let t = s.from + once; t < s.to - 0.05; t += once) g.fillRect(this.x(t) - 0.75, y, 1.5, tall);
    const x = Math.max(a, d.vlog ? SIDE : 0) + 8;
    g.font = '600 12px Figtree, sans-serif'; g.fillStyle = 'rgb(20 34 56 / .8)'; g.beginPath(); g.roundRect(x - 4, y + 5, g.measureText(`♪ ${s.text}`).width + 9, tall - 10, 5); g.fill();
    label(`♪ ${s.text}`, x, y + tall / 2 + 1, '#fff'); g.restore();
    if (!on) return;
    const [sy, sh] = r.strip, [from, wide] = this.stripAt(), per = wide / s.duration, p = from + s.start * per, q = Math.min(from + wide, p + (s.to - s.from) * per);
    g.fillStyle = '#17212f'; g.beginPath(); g.roundRect(from, sy + 2, wide, sh - 4, 5); g.fill();
    if (s.shape) for (let i = 0; i * 3 < wide; i++) {
      const h = loud(i * 3 / per, (i + 1) * 3 / per) * (sh - 12), x = from + i * 3;
      g.fillStyle = x + 1 >= p && x + 1 < q ? '#fff' : C.wave; g.fillRect(x + 0.5, sy + (sh - h) / 2, 2, h);
    }
    g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.roundRect(p, sy + 1.5, Math.max(8, q - p), sh - 3, 5); g.stroke();
  }
  /** Left end and width of the strip. */
  stripAt() { const left = this.data().vlog ? SIDE + 4 : 10; return [left, this.w - 10 - left]; }
  /** A finger on the strip: it takes the frame along, and beside the frame the frame comes to it first. */
  strip(x, first) {
    const { song: s } = this.data(), [from, wide] = this.stripAt(), t = (x - from) / wide * s.duration, len = s.to - s.from;
    if (first) this.grip.off = t >= s.start - 8 * s.duration / wide && t <= s.start + len + 8 * s.duration / wide ? t - s.start : len / 2;
    this.on.part(t - this.grip.off);
  }
  /** What is cut out of the lane, in the lane's own time. */
  gone(d) {
    const out = [];
    let o = 0;
    for (const [a, b] of d.lane) {
      let from = a;
      for (const [x, y] of [...d.keep.filter(([x, y]) => y > a && x < b).sort((p, q) => p[0] - q[0]), [b, b]]) { if (x > from) out.push([o + from - a, o + x - a]); from = Math.max(from, y); }
      o += b - a;
    }
    return out;
  }
  /** The name of each talking clip on its pictures. */
  talkers(g, d, r) {
    const y = r.pic[0] + r.pic[1] - 18;
    let o = 0, was = '';
    g.font = '600 12px Figtree, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const [a, b] of d.keep) {
      const name = this.nameOf(a), x = this.x(o), end = this.x(o + b - a), solo = d.alones.some((s) => Math.abs(s.from - o) < 1e-3), wide = g.measureText(name).width + 14;
      if (name !== was && !solo && end > 0 && x < this.w) { g.fillStyle = 'rgb(11 11 12 / .8)'; g.beginPath(); g.roundRect(x + 3, y - 2, wide, 17, 6); g.fill(); g.fillStyle = '#fff'; g.fillText(name, x + 10, y + 7); }
      was = solo ? '' : name; o += b - a;
    }
  }
  /** Blue: B-roll on top of the talking, in its own row. Green: B-roll on its own, in line with the talking. */
  broll(g, d, r) {
    const [oy, oh] = r.over, tall = r.wave[0] + r.wave[1] - r.pic[0];
    g.textBaseline = 'middle'; g.textAlign = 'left';
    if (!d.top.length) {
      const a = Math.max(2, this.x(0)), b = Math.min(this.w - 2, this.x(totalOf(d.lane)));
      g.strokeStyle = C.over; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.beginPath(); g.roundRect(a, oy + 1, Math.max(4, b - a), oh - 2, 7); g.stroke(); g.setLineDash([]);
      if (b - a > 150) { g.fillStyle = C.overInk; g.font = '500 13px Figtree, sans-serif'; g.fillText('Drag B-roll here, on top', a + 10, oy + oh / 2 + 1); }
    }
    for (const [kind, list, y, h] of [['over', d.top, oy, oh], ['alone', d.alones, r.pic[0], tall]]) for (const it of list) {
      const a = this.x(it.from), b = this.x(it.to), on = d.pick?.kind === kind && d.pick.id === it.id, ink = kind === 'over' ? C.overInk : C.alone;
      if (b < -GRIP || a > this.w + GRIP) continue;
      if (on) {
        g.fillStyle = '#fff'; g.beginPath(); g.roundRect(a - GRIP, y - 1, b - a + 2 * GRIP, h + 2, 9); g.roundRect(a, y + 2, b - a, h - 4, 3); g.fill('evenodd');
        g.fillStyle = C.grip; for (const e of [a - GRIP / 2, b + GRIP / 2]) g.fillRect(e - 1, y + h / 2 - 8, 2, 16);
      }
      g.save(); g.beginPath(); g.roundRect(a + 1, y + (on ? 2 : 0), Math.max(2, b - a - 2), h - (on ? 4 : 0), 6); g.clip();
      if (kind === 'over') { g.fillStyle = C.over; g.fillRect(a, y, b - a, h); if (d.thumbs.length) this.picture(g, d, it.src + 0.05, a + 3, y + 3, 22, h - 6, 22.75); }
      g.font = '600 12px Figtree, sans-serif';
      const text = kind === 'over' ? this.nameOf(it.src) : `${this.nameOf(it.src)}, alone`, x = kind === 'over' ? Math.max(a + 32, 8) : Math.max(a, 0) + 6;
      if (kind === 'alone' && d.ghost === it.id) {                           // still under the finger
        g.fillStyle = '#17372f'; g.fillRect(a, y, b - a, h); g.fillStyle = C.alone; g.fillText('Plays on its own', Math.max(a, 0) + 8, y + h / 2); g.restore();
        g.strokeStyle = C.alone; g.lineWidth = 2; g.setLineDash([6, 4]); g.beginPath(); g.roundRect(a + 1.5, y + 1, Math.max(2, b - a - 3), h - 2, 6); g.stroke(); g.setLineDash([]);
        continue;
      }
      if (kind === 'alone') { g.fillStyle = C.ground; g.fillRect(x - 6, r.pic[0] + r.pic[1] - 18, g.measureText(text).width + 14, 18); }
      g.fillStyle = kind === 'over' ? '#fff' : ink; g.fillText(text, x + 1, kind === 'over' ? y + h / 2 + 1 : r.pic[0] + r.pic[1] - 8);
      g.restore();
      if (!on) { g.strokeStyle = ink; g.lineWidth = kind === 'over' ? 1.5 : 2.5; g.beginPath(); g.roundRect(a + 1.5, y + 1, Math.max(2, b - a - 3), h - 2, 6); g.stroke(); }
    }
  }

  picture(g, d, src, x, y, w, h, show) {
    let lo = 0, hi = d.thumbs.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (d.thumbs[m].t <= src) lo = m; else hi = m - 1; }
    const { c } = d.thumbs[lo], [tw, th] = d.turn % 2 ? [c.height, c.width] : [c.width, c.height], k = Math.max(w / tw, h / th);
    g.save(); g.beginPath(); g.rect(x, y, show - 0.75, h); g.clip();
    turning((q, ...r) => q.drawImage(c, ...r), d.turn)(g, x + (w - tw * k) / 2, y + (h - th * k) / 2, tw * k, th * k);
    g.restore();
  }

  // ---- fingers: slide to move along, two to stretch, tap to go there or choose a text, handles to change it
  spot(e) { const r = this.c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  /** The text under the finger: {kind, id, part} where part is from, to or move. */
  textAt(x, y) {
    const d = this.data(), r = this.rows();
    if (d.vlog) r.alone = [r.pic[0] + 6, r.wave[0] + r.wave[1] - r.pic[0] - 12];
    for (const kind of ['title', 'sub', 'punch', 'over', 'alone', 'song']) {
      if (!r[kind] || y < r[kind][0] - 5 || y > r[kind][0] + r[kind][1] + 5) continue;
      const list = this.list(d.text, kind), chosen = d.pick?.kind === kind && list.find((i) => i.id === d.pick.id);
      if (chosen) {
        const a = this.xOut(chosen.from), b = this.xOut(chosen.to, true), into = Math.min(8, (b - a) / 4);
        if (x > a - 30 && x < a + into) return { kind, id: chosen.id, part: 'from' };
        if (x < b + 30 && x > b - into) return { kind, id: chosen.id, part: 'to' };
      }
      const it = list.find((i) => x >= this.xOut(i.from) && x < this.xOut(i.to, true));
      if (it) return { kind, id: it.id, part: 'move', chosen: it === chosen };
    }
    return null;
  }
  down(e) {
    this.c.setPointerCapture(e.pointerId);
    cancelAnimationFrame(this.fling); this.fling = 0; clearTimeout(this.hold);
    const [x, y] = this.spot(e);
    this.fingers.set(e.pointerId, x);
    if (this.fingers.size > 1) {
      if (['text', 'strip'].includes(this.grip?.kind)) this.on.textDone();
      const [a, b] = this.fingers.values();
      this.grip = { kind: 'stretch', apart: Math.max(20, Math.abs(a - b)), pps: this.pps };
      return;
    }
    this.on.touch();
    const { sel } = this.data(), r = this.rows();
    if (sel && y > r.pic[0] - 6 && y < r.wave[0] + r.wave[1] + 6) {
      const far = sel.map((t, i) => Math.abs(this.xSrc(t) + (i ? 1 : -1) * GRIP / 2 - x)), i = far[1] < far[0] ? 1 : 0;
      if (far[i] < 26) { this.grip = { kind: 'handle', i, off: this.xSrc(sel[i]) - x }; return; }
    }
    if (r.strip && y >= r.strip[0] - 2) { this.grip = { kind: 'strip', off: 0 }; this.strip(x, true); return; }
    const hit = this.textAt(x, y);
    if (hit && (hit.part !== 'move' || hit.chosen)) { this.grip = { kind: 'text', x, y, hit, moved: false }; return; }
    this.grip = { kind: 'slide', x, y, at: this.at, hit, moved: false, last: [[e.timeStamp, x]] };
    if (hit) this.hold = setTimeout(() => {                                // hold a text to pick it up straight away
      this.on.pick({ kind: hit.kind, id: hit.id }); this.grip = { kind: 'text', x, y, hit, moved: false };
    }, 350);
  }
  move(e) {
    const q = this.grip;
    if (!q || !this.fingers.has(e.pointerId)) return;
    const [x, y] = this.spot(e);
    this.fingers.set(e.pointerId, x);
    if (q.kind === 'stretch') {
      const [a, b] = this.fingers.values();
      this.stretch(q.pps * Math.max(20, Math.abs(a - b)) / q.apart); this.on.stretched();
    } else if (q.kind === 'handle') this.on.select(q.i, this.srcAt(x + q.off));
    else if (q.kind === 'strip') this.strip(x);
    else if (q.kind === 'text') {
      if (Math.abs(x - q.x) > 4 || (Math.abs(y - q.y) > 14 && this.rows().over)) q.moved = true;
      if (!q.moved) return;
      q.at ??= this.at;
      const go = () => this.on.text(q.hit, (this.fingers.get(e.pointerId) - q.x) / this.pps + this.at - q.at, y < this.rows().pic[0] - 4 ? 'over' : 'alone');
      go();
      if (['song', 'title'].includes(q.hit.kind) || (this.data().vlog && ['over', 'alone'].includes(q.hit.kind))) this.drift(() => (this.grip === q ? this.fingers.get(e.pointerId) : null), go);
    } else if (q.kind === 'slide') {
      if (!q.moved && Math.abs(x - q.x) > 7) { q.moved = true; clearTimeout(this.hold); }
      if (!q.moved) return;
      q.last.push([e.timeStamp, x]); if (q.last.length > 5) q.last.shift();
      this.slide(q.at - (x - q.x) / this.pps);
    }
  }
  up(e) {
    if (!this.fingers.delete(e.pointerId)) return;
    clearTimeout(this.hold);
    const q = this.grip;
    this.grip = null;                                                      // after stretching, the finger that stays does nothing
    if (q?.kind === 'strip') this.on.textDone(); else if (q?.kind === 'text') { if (q.moved) this.on.textDone(); } else if (q?.kind === 'slide' && e.type === 'pointerup') {
      if (!q.moved) {
        if (q.hit) this.on.pick({ kind: q.hit.kind, id: q.hit.id }); else if (this.on.tap(this.srcAt(q.x))) this.on.pick(null); else { this.on.pick(null); this.slide(this.at + (q.x - this.w / 2) / this.pps); }
        return;
      }
      const [t0, x0] = q.last[0], [t1, x1] = q.last[q.last.length - 1];
      let v = t1 > t0 && e.timeStamp - t1 < 60 ? (x1 - x0) / (t1 - t0) : 0, then = performance.now();
      const roll = (now) => {                                              // runs on a little, like any list on the phone
        const dt = Math.min(40, now - then); then = now; v *= 0.996 ** dt;
        if (Math.abs(v) < 0.03) { this.fling = 0; return; }
        this.slide(this.at - v * dt / this.pps);
        this.fling = requestAnimationFrame(roll);
      };
      if (Math.abs(v) > 0.2) this.fling = requestAnimationFrame(roll);
    }
  }
  /** Moves the timeline on while something is held at its left or right edge. where(): the finger, or null when it is gone. */
  drift(where, go) {
    if (this.drifting) return;
    let then = performance.now();
    const step = (now) => {
      const x = where(), dt = Math.min(50, now - then) / 1000, edge = 46; then = now;
      const push = x === null || x === undefined ? 0 : x < edge ? -Math.min(1, (edge - x) / edge) : x > this.w - edge ? Math.min(1, (x - this.w + edge) / edge) : 0;
      if (!push) { this.drifting = 0; return; }
      const at = Math.min(this.total, Math.max(0, this.at + push * dt * 260 / this.pps));
      if (at !== this.at) { this.at = at; go(); this.draw(); }
      this.drifting = requestAnimationFrame(step);
    };
    this.drifting = requestAnimationFrame(step);
  }
  slide(at) {
    const { lane } = this.data();
    this.at = Math.min(this.total, Math.max(0, at));
    this.on.slide(outToSrc(Math.min(this.at, totalOf(lane) - 0.02), lane), this.at);
  }
}

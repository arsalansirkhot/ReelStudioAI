// Subtitles and punch words: which words show when, and how they are drawn. The preview and the saved video both
// call drawText, so what is placed in the preview is what gets saved. Positions are parts of the frame, 0 to 1.
import { srcToOut, totalOf } from './dsp.js';

export const FONTS = ['500 40px PoppinsReel', '800 40px PoppinsReel', '400 40px AntonReel'];
const SUB_FONT = '500 {}px PoppinsReel, sans-serif', PUNCH_FONT = '400 {}px AntonReel, PoppinsReel, sans-serif', PUNCH_HINDI = '800 {}px PoppinsReel, sans-serif';
export const wordsOf = (line) => line.split(/\s+/).filter(Boolean);
/** Names one word, for punch words. Transcribed lines can be corrected, so they go by number and not by their text. */
export const wordKey = (script, line, k) => `${script.heard ? `#${line}` : script.lines[line]}|${k}`;
const bare = (w) => w.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

/** A word the way "small letters, no marks" shows it. */
export const plainWord = (w) => bare(w).toLowerCase();

/** Every spoken script word that is still in the edit: {text, key, from, to} in the edited video's seconds. */
export function spoken(script, keep) {
  const out = [];
  script.takes.forEach((take, group) => {
    const line = script.lines[take.line], words = wordsOf(line);
    take.words.forEach(([k, a, b]) => {
      const mid = (a + b) / 2, from = srcToOut(a, keep), to = srcToOut(b, keep);
      if (!bare(words[k]) || !keep.some(([x, y]) => mid >= x && mid < y)) return;
      out.push({ line: take.line, text: words[k], key: wordKey(script, take.line, k), k, group, at: a, from, to });
    });
  });
  return out.sort((a, b) => a.from - b.from);
}

// Times set by hand on the timeline are kept per text, in the original video's seconds, so later cuts do not shift them.
// A text goes by when its first and last word are said.
const nameOf = (first, last) => `${Math.round(first.at * 100)}-${Math.round(last.at * 100)}`;
function byHand(list, times, keep) {
  const out = list.map((x) => (times[x.id] ? { ...x, from: srcToOut(times[x.id][0], keep), to: srcToOut(times[x.id][1], keep) } : x))
    .sort((a, b) => a.from - b.from);
  out.forEach((x, i) => { if (out[i + 1] && x.to > out[i + 1].from) x.to = out[i + 1].from; });
  return out.filter((x) => x.to - x.from > 0.04);
}
/**
 * Moves one text ("move") or one of its ends ("from", "to") by some seconds. The texts next to it make room, down to
 * 0.2 s each. Returns the texts that changed: {id: [from, to]}.
 */
export function shift(list, id, part, by, total) {
  const i = list.findIndex((x) => x.id === id), { from, to } = list[i], prev = list[i - 1], next = list[i + 1], least = 0.2;
  const low = Math.min(from, prev ? prev.from + least : 0), high = Math.max(to, next ? next.to - least : total);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let a = from, b = to;
  if (part === 'move') { const d = clamp(by, low - from, high - to); a += d; b += d; }
  else if (part === 'from') a = clamp(from + by, low, Math.max(from, to - least));
  else b = clamp(to + by, Math.min(to, from + least), high);
  const out = { [id]: [a, b] };
  if (prev && prev.to > a) out[prev.id] = [prev.from, a];
  if (next && next.from < b) out[next.id] = [b, next.to];
  return out;
}

/** stops: moments where something else begins, such as B-roll on its own. No text runs over one. */
const stopAfter = (stops, t) => stops.find((s) => s > t + 0.02) ?? Infinity;
/** Subtitles of a few words each, never running over from one sentence into the next. */
export function subtitlePlan(script, keep, { count, plain, times = {}, stops = [] }) {
  const groups = [];
  for (const w of spoken(script, keep)) {
    const g = groups[groups.length - 1];
    if (g && g.group === w.group && g.words.length < count && w.from < stopAfter(stops, g.words[0].from)) g.words.push(w); else groups.push({ group: w.group, words: [w] });
  }
  return byHand(groups.map((g, i) => {
    const from = g.words[0].from, end = g.words[g.words.length - 1].to + 0.25, next = groups[i + 1]?.words[0].from ?? totalOf(keep);
    const text = g.words.map((w) => (plain ? plainWord(w.text) : w.text)).join(' ');
    return { id: nameOf(g.words[0], g.words[g.words.length - 1]), line: g.words[0].line, text, said: g.words.map((w) => [w.from, w.to]), from, to: Math.min(next - end < 0.6 ? next : end, stopAfter(stops, from)) };
  }), times, keep);
}

/** Chosen words that follow each other become one punch text, up to about 20 letters. */
export function punchPlan(script, keep, chosen, places, home, times = {}, stops = []) {
  const out = [];
  for (const w of spoken(script, keep)) {
    if (!chosen.includes(w.key)) continue;
    const p = out[out.length - 1], text = bare(w.text).toUpperCase();
    if (p && p.group === w.group && p.last === w.k - 1 && w.from < stopAfter(stops, p.from) && p.text.length + text.length < 20) { p.text += ` ${text}`; p.last = w.k; p.end = w.to; p.id = nameOf(p.first, w); p.keys.push(w.key); }
    else out.push({ key: w.key, keys: [w.key], first: w, id: nameOf(w, w), group: w.group, last: w.k, text, from: w.from, end: w.to });
  }
  return byHand(out.map((p, i) => ({
    id: p.id, key: p.key, keys: p.keys, text: p.text, from: p.from, at: places[p.key] || home,
    to: Math.min(Math.max(p.end + 0.2, p.from + 0.6), out[i + 1]?.from ?? Infinity, totalOf(keep), stopAfter(stops, p.from)),
  })), times, keep);
}

export const current = (list, t) => list.find((x) => t >= x.from && t < x.to);

const fontAt = (font, px) => font.replace('{}', px.toFixed(2));
function wrap(ctx, text, max) {
  const lines = [''];
  for (const w of text.split(' ')) {
    const last = lines[lines.length - 1], joined = last ? `${last} ${w}` : w;
    if (last && ctx.measureText(joined).width > max) lines.push(w); else lines[lines.length - 1] = joined;
  }
  return lines;
}

/** Which word of a subtitle is being said: the last one that has begun, until shortly after it ends. -1 for none. */
export function saidAt(sub, t) {
  const k = sub.said.findLastIndex(([from]) => t >= from);
  return k >= 0 && t < sub.said[k][1] + 0.3 ? k : -1;
}
const bright = (hex) => { const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)); return 0.3 * r + 0.59 * g + 0.11 * b > 140; };

/** Draws one text around its place and returns its box, or nothing when there is no text. */
function block(ctx, w, h, text, at, { font, px, max, color, shadow, gap, oneLine, hot }) {
  ctx.font = fontAt(font, px);
  const lines = oneLine ? [text] : wrap(ctx, text, max);
  let wide = Math.max(...lines.map((l) => ctx.measureText(l).width));
  if (wide > max) { px *= max / wide; wide = max; ctx.font = fontAt(font, px); }
  const m = ctx.measureText('HO'), step = px * gap, tall = m.actualBoundingBoxAscent;
  const bw = wide / 2, bh = (tall + step * (lines.length - 1)) / 2;
  const x = Math.min(w - bw, Math.max(bw, at.x * w)), y = Math.min(h - bh - px * 0.3, Math.max(bh + px * 0.3, at.y * h));   // stays inside the frame
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = shadow; ctx.shadowBlur = px * 0.14; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = px * 0.05;
  ctx.fillStyle = color;
  let seen = 0;
  lines.forEach((l, i) => {
    const base = y - bh + tall + i * step, words = l.split(' '), k = hot ? hot.k - seen : -1;
    seen += words.length;
    if (!words[k]) return ctx.fillText(l, x, base);
    // The word that is being said: in its own colour, or on a coloured box
    const from = x - ctx.measureText(l).width / 2, before = words.slice(0, k).join(' ') + (k ? ' ' : ''), at = from + ctx.measureText(before).width, wide = ctx.measureText(words[k]).width;
    if (hot.style === 'box') {
      const pad = px * 0.16;
      ctx.fillStyle = hot.color; ctx.beginPath(); ctx.roundRect(at - pad, base - px * 0.86, wide + 2 * pad, px * 1.18, px * 0.22); ctx.fill();
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = color; ctx.fillText(before, from, base); ctx.fillText(words.slice(k + 1).join(' '), at + ctx.measureText(`${words[k]} `).width, base);
    if (hot.style === 'box') ctx.shadowColor = 'transparent';
    ctx.fillStyle = hot.style === 'box' ? (bright(hot.color) ? '#111' : '#fff') : hot.color; ctx.fillText(words[k], at, base);
    ctx.textAlign = 'center'; ctx.fillStyle = color; ctx.shadowColor = shadow;
  });
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  return { x: x - bw, y: y - bh, w: bw * 2, h: bh * 2 };
}

/** The title as it shows: from when to when, in the edited video's seconds. seconds: null for until the end. Null without words. */
export function titlePlan(title, total) {
  const words = title.text.trim();
  if (!words || total <= 0) return null;
  const from = Math.max(0, Math.min(title.from, total - 0.5)), to = Math.min(total, from + (title.seconds ?? Infinity));
  return { ...title, id: 'title', text: words, from, to };
}

/** Draws the title with its background and returns the box around its words. */
function drawTitle(ctx, w, h, { text, back, color, backColor, solid, size, at }) {
  const max = w * 0.84, rows = text.split('\n').map((l) => l.trim().replace(/\s+/g, ' '));
  let px = w * (w > h ? 5 : 7.6) / 100 * size / 100, lines, wide;
  const measure = () => { ctx.font = `800 ${px.toFixed(2)}px PoppinsReel, sans-serif`; lines = rows.flatMap((l) => wrap(ctx, l, max)); wide = Math.max(...lines.map((l) => ctx.measureText(l).width)); };
  const room = () => Math.min(max / wide, h * 0.88 / (px * 1.3 * lines.length));
  measure();
  for (let k = 0; k < 8 && room() < 0.999; k++) { px *= Math.max(0.6, room()); measure(); }   // a long word or a long text gets smaller letters
  const padX = px * 0.42, padY = px * 0.2, step = px * 1.3, bw = wide / 2 + padX, bh = step * lines.length / 2 + padY;
  const x = Math.min(w - bw, Math.max(bw, at.x * w)), y = Math.min(h - bh, Math.max(bh, at.y * h)), top = y - bh + padY;
  if (back !== 'none') {
    ctx.globalAlpha = solid / 100; ctx.fillStyle = backColor; ctx.beginPath();   // one shape, so see-through strips are not darker where they meet
    if (back === 'box') ctx.roundRect(x - bw, y - bh, bw * 2, bh * 2, px * 0.3);
    else if (back === 'band') ctx.rect(0, y - bh, w, bh * 2);
    else lines.forEach((l, i) => { const half = ctx.measureText(l).width / 2; if (half) ctx.roundRect(x - half - padX, top + i * step - px * 0.04, 2 * (half + padX), step + px * 0.08, px * 0.22); });
    ctx.fill(); ctx.globalAlpha = 1;
  } else { ctx.shadowColor = 'rgb(0 0 0 / .6)'; ctx.shadowBlur = px * 0.14; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = px * 0.05; }
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  lines.forEach((l, i) => ctx.fillText(l, x, top + i * step + px));
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  return { x: x - bw, y: y - bh, w: bw * 2, h: bh * 2 };
}

/**
 * text: {title (see titlePlan), subs, punches, subAt, subSize, punchSize, hot: {style, color} for the word being said, or null}; sizes are percent of the frame's width.
 * intro: the opening words are showing, so only the title joins them. Returns the boxes that were drawn, for dragging: {title, sub, punch}.
 */
export function drawText(ctx, w, h, t, text, intro = false) {
  const sub = !intro && current(text.subs, t), punch = !intro && current(text.punches, t), boxes = {};
  if (text.title && current([text.title], t)) boxes.title = drawTitle(ctx, w, h, text.title);
  if (sub) boxes.sub = block(ctx, w, h, sub.text, text.subAt, { font: SUB_FONT, px: w * text.subSize / 100, max: w * 0.9, color: '#fff', shadow: 'rgb(0 0 0 / .75)', gap: 1.3, hot: text.hot && { ...text.hot, k: saidAt(sub, t) } });
  if (punch) {
    const hindi = /\p{Script=Devanagari}/u.test(punch.text);
    boxes.punch = { ...block(ctx, w, h, punch.text, punch.at, { font: hindi ? PUNCH_HINDI : PUNCH_FONT, px: w * text.punchSize / 100, max: w * 0.72, color: '#d31b20', shadow: 'rgb(0 0 0 / .45)', gap: 1.1, oneLine: true }), key: punch.key };
  }
  return boxes;
}

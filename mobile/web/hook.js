// The opening effect and the end card, as in the desktop app's Visual hook and Outro pages. The preview and the saved
// video both draw with these functions.
export const HAND = [                                                      // handwritten fonts the outro flips through: name, size against the others
  ['Caveat', 1.25], ['Permanent Marker', 0.92], ['Reenie Beanie', 1.45], ['Homemade Apple', 0.85], ['Dancing Script', 1.12], ['Rock Salt', 0.72], ['Covered By Your Grace', 1.2], ['Nothing You Could Do', 0.98],
];
export const HOOK_FONTS = ['400 40px AntonReel', '700 40px Figtree', ...HAND.map(([name]) => `400 40px "${name}"`)];
const clamp = (v) => Math.max(0, Math.min(1, v));

/** The first words said, 2 or 3 at a time, each shown until the next. words: [{text, from, group}]; edits: {start: other text}. */
export function introPhrases(words, seconds, edits = {}) {
  const groups = [];
  for (const w of words.filter((x) => x.from < seconds - 0.15)) {
    const g = groups[groups.length - 1];
    if (g && g[0].group === w.group && g.length < 3 && [...g, w].map((x) => x.text).join(' ').length <= 14) g.push(w); else groups.push([w]);
  }
  return groups.map((g, i) => {
    const key = (g[0].at ?? g[0].from).toFixed(2), said = g.map((x) => x.text).join(' ').replace(/[.,!?;:।"]+/g, '');
    return { key, said, text: edits[key] ?? said, from: i ? g[0].from : 0, to: groups[i + 1]?.[0].from ?? seconds };
  }).filter((p) => p.to > p.from);
}
/** Words typed by hand share out the time of the intro. */
export function typedPhrases(text, seconds) {
  const words = text.split(/\s+/).filter(Boolean), all = words.join('').length;
  let n = 0;
  return introPhrases(words.map((t) => { const from = n / all * (seconds - 0.2); n += t.length; return { text: t, from, group: 0 }; }), seconds);
}

/** How long the hook changes the picture. */
export const hookLength = (hook) => (!hook ? 0 : hook.style === 'intro' ? hook.seconds : FLASH.length / 30 * hook.speed);
/** When its sound starts: on the flash, or at the very start. */
export const hookSoundAt = (hook) => (hook.style === 'flash' ? hook.speed / 30 : 0);
// Frame by frame at 30 a second: [how bright the picture is, how much warm white lies over it]. The first one is black.
const FLASH = [[0, 0], [3, 0.94], [2.6, 0.5], [1.9, 0.28], [1.5, 0.14], [1.2, 0.05]];
/** How bright the picture is at this moment, 1 for as it was recorded. */
export function brightAt(hook, t) {
  return hook?.style === 'flash' ? FLASH[Math.floor(t * 30 / hook.speed + 1e-6)]?.[0] ?? 1 : 1;
}

/** Draws what lies over the picture. person(ctx) draws the person cut out of it, to stand in front of the words. */
export function drawHook(ctx, w, h, t, hook, person) {
  if (!hook || t >= hookLength(hook)) return;
  if (hook.style === 'flash') {
    const [, white] = FLASH[Math.floor(t * 30 / hook.speed + 1e-6)];
    ctx.fillStyle = `rgb(255 236 205 / ${white})`; ctx.fillRect(0, 0, w, h);
    return;
  }
  const p = hook.phrases.find((x) => t >= x.from && t < x.to), y = h * hook.line;
  if (p?.text) {
    const text = p.text.toUpperCase(), hindi = /\p{Script=Devanagari}/u.test(text), font = (px) => (hindi ? `800 ${px}px PoppinsReel, sans-serif` : `400 ${px}px AntonReel, PoppinsReel, sans-serif`);
    ctx.font = font(100);
    const m = ctx.measureText(text), px = Math.min(w * 0.94 / m.width * 100, w * 0.46, h * 0.34);
    ctx.font = font(px); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = hook.color;
    ctx.fillText(text, w / 2, y + ctx.measureText('H').actualBoundingBoxAscent / 2);
    person?.(ctx);
  }
  const open = 1 - (1 - clamp(t / Math.min(0.75 * hook.speed, hook.seconds * 0.8))) ** 3;   // opens fast, settles slowly
  if (open < 1) {
    const top = (y - h * 0.03) * (1 - open), bottom = y + h * 0.03 + (h - y - h * 0.03) * open;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, top); ctx.fillRect(0, bottom, w, h - bottom);
  }
}

/** The end card: a steady word, and one that changes its handwriting 15 times a second. t: seconds since it started. */
export function drawOutro(ctx, w, h, t, { text1, text2, size, dark }) {
  ctx.fillStyle = dark ? '#111' : '#fdfdfd'; ctx.fillRect(0, 0, w, h);
  let px = Math.min(w, h) * 0.066 * size;
  const steady = (s) => `700 ${s}px Figtree, PoppinsReel, sans-serif`, hand = ([name, k], s) => `400 ${s * k * 1.15}px "${name}", PoppinsReel, sans-serif`;
  const measure = () => {
    const gap = text1 && text2 ? px * 0.32 : 0, wide = (font, text) => { ctx.font = font; return text ? ctx.measureText(text).width : 0; };
    const a = wide(steady(px), text1), b = Math.max(...HAND.map((f) => wide(hand(f, px), text2)));
    return { a, b, gap, all: a + gap + b };
  };
  let m = measure();
  if (m.all > w * 0.88) { px *= w * 0.88 / m.all; m = measure(); }
  const x = (w - m.all) / 2, y = h / 2 + px * 0.3;
  ctx.fillStyle = dark ? '#f7f7f7' : '#111'; ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left'; ctx.font = steady(px); ctx.fillText(text1, x, y);
  ctx.font = hand(HAND[Math.floor(t * 15 + 1e-6) % HAND.length], px);
  if (text1) ctx.fillText(text2, x + m.a + m.gap, y); else { ctx.textAlign = 'center'; ctx.fillText(text2, w / 2, y); }
}

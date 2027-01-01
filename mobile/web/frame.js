// Where the picture sits in the chosen shape. The preview and the saved video both use this, so they match.
export const SHAPES = { original: 0, '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1, '16:9': 16 / 9 };
/** The video's size after turning it. turn: quarter turns clockwise, 0 to 3. */
export const turned = (src, turn) => (turn % 2 ? { width: src.height, height: src.width } : { width: src.width, height: src.height });
/** Makes draw(g, x, y, w, h) put the turned picture exactly into that box. */
export const turning = (draw, turn) => (g, x, y, w, h) => {
  const [a, b] = turn % 2 ? [h, w] : [w, h];
  g.save();
  g.translate(x + w / 2, y + h / 2); g.rotate(turn * Math.PI / 2);
  draw(g, -a / 2, -b / 2, a, b);
  g.restore();
};

/** The filter for a frame: parts in black and white, and how bright the hook makes it. mono: [[from, to]] and t in the original video's seconds. */
export const filterAt = (mono, t, bright = 1) => [mono.some(([a, b]) => t >= a && t < b) && 'grayscale(1) contrast(1.08)', bright !== 1 && `brightness(${bright})`].filter(Boolean).join(' ');

/** Width over height of the frame. shape: one of SHAPES, or the number itself. */
export const ratioOf = (src, shape) => (typeof shape === 'number' ? shape : SHAPES[shape] || src.width / src.height);

/**
 * When the clips of a vlog have different shapes, the preview's copy is this square, with each clip whole in its middle,
 * so that none of it is lost. inSquare: the part of the square that a clip takes, [width, height].
 */
export const SQUARE = 1280;
export const mixed = (clips, to) => clips.some((c) => Math.abs(c.width / c.height / (to.width / to.height) - 1) > 0.004);
export const inSquare = ({ width, height }) => [Math.min(1, width / height), Math.min(1, height / width)];

/** How far the picture can be pinched: from where all of it shows to five times the size that fills the frame. */
export function zoomRange(src, shape, fill) {
  const k = src.width / src.height / ratioOf(src, shape), most = Math.max(k, 1 / k);
  return fill ? [1 / most, 5] : [1, 5 * most];
}
/**
 * Picture position as parts of the frame: {x, y, w, h}. move (0 to 1) picks which side of the extra picture shows.
 * own: {z, x, y}, set with the fingers: z times as large, and x and y (0 to 1) share out the room that is over or missing.
 */
export function place(src, shape, fill, move, own) {
  if (own) {
    const { w, h } = place(src, shape, fill, move), [least, most] = zoomRange(src, shape, fill), z = Math.min(most, Math.max(least, own.z));
    return { x: (1 - w * z) * own.x, y: (1 - h * z) * own.y, w: w * z, h: h * z };
  }
  const k = src.width / src.height / ratioOf(src, shape);                  // over 1: the picture is wider than the frame
  if (fill) {
    const w = Math.max(1, k), h = Math.max(1, 1 / k);
    return { x: (1 - w) * move, y: (1 - h) * move, w, h };
  }
  const w = Math.min(1, k), h = Math.min(1, 1 / k);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/**
 * Before 3.8 a clip was first cropped to the vlog's shape, and own was counted on what was left. Gives the own with which
 * the whole clip shows the same. view: the vlog's size, clip: the clip's size, both as turned.
 */
export function ownOfWhole(view, clip, shape, fill, move, own) {
  const ratio = ratioOf(view, shape), old = place(view, ratio, fill, move, own), k = clip.width / clip.height / (view.width / view.height), whole = place(clip, ratio, fill, move);
  const w = old.w * Math.max(1, k), h = old.h * Math.max(1, 1 / k), share = (start, size, cut) => (Math.abs(1 - size) < 1e-3 ? 0.5 : Math.min(1, Math.max(0, (start - (size - cut) / 2) / (1 - size))));
  return { z: w / whole.w, x: share(old.x, w, old.w), y: share(old.y, h, old.h) };
}

/** Saved size. short: pixels on the shorter side, 0 for as large as the original gives. Never enlarges a cropped picture. */
export function outputSize(src, short, shape = 'original', fill = true) {
  const p = place(src, shape, fill, 0.5), w = src.width / p.w, h = src.height / p.h;
  const k = short ? Math.min(1, short / Math.min(w, h)) : 1, even = (v) => Math.round(v * k / 2) * 2;
  return [even(w), even(h)];
}

let small;
/** Soft, darkened copy of the picture that covers the frame behind a picture that does not fill it. */
export function drawBackdrop(ctx, w, h, draw, src) {
  small ??= new OffscreenCanvas(1, 1);
  const s = 90 / Math.max(w, h), sw = small.width = Math.max(2, Math.round(w * s)), sh = small.height = Math.max(2, Math.round(h * s));
  const g = small.getContext('2d'), k = Math.max(sw / src.width, sh / src.height), dw = src.width * k, dh = src.height * k;
  g.filter = 'blur(4px) brightness(0.6)';
  draw(g, (sw - dw) / 2 - 6, (sh - dh) / 2 - 6, dw + 12, dh + 12);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, w, h);
}

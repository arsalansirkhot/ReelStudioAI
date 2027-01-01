// Takes the shake out of handheld video. Tracker measures how the camera moved from each frame to the next; steadyPath
// finds a smooth way through that movement that needs no more than a chosen amount of cropping.
// A movement is [x, y, turn, size]: q = p * e^size, turned, then moved. Points are counted from the middle of the picture.
const LEVELS = 3, R = 7;                                                   // sizes of the picture that are used, and half the patch that is followed
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Brightness of a picture in RGBA, and the same at half and a quarter of the size. */
function shrink(pixels, w, h) {
  const first = new Float32Array(w * h), out = [{ d: first, w, h }];
  for (let i = 0; i < first.length; i++) first[i] = 0.299 * pixels[4 * i] + 0.587 * pixels[4 * i + 1] + 0.114 * pixels[4 * i + 2];
  for (let l = 1; l < LEVELS; l++) {
    const a = out[l - 1], b = { w: a.w >> 1, h: a.h >> 1 };
    b.d = new Float32Array(b.w * b.h);
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) { const i = 2 * y * a.w + 2 * x; b.d[y * b.w + x] = (a.d[i] + a.d[i + 1] + a.d[i + a.w] + a.d[i + a.w + 1]) / 4; }
    out.push(b);
  }
  return out;
}

const SIDE = 2 * R + 1, patch = new Float32Array(SIDE * SIDE), gx = new Float32Array(SIDE * SIDE), gy = new Float32Array(SIDE * SIDE);
/** Follows one point from picture a to picture b (Lucas-Kanade). Returns its new place, or null when it is lost. */
function follow(a, b, px, py) {
  let dx = 0, dy = 0, off = 0;
  for (let l = LEVELS - 1; l >= 0; l--) {
    const A = a[l], B = b[l], k = 1 / (1 << l), x = (px + 0.5) * k - 0.5, y = (py + 0.5) * k - 0.5, w = A.w;
    dx *= 2; dy *= 2;
    if (x < R + 2 || y < R + 2 || x > w - R - 4 || y > A.h - R - 4) { if (l) continue; return null; }
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, c00 = (1 - fx) * (1 - fy), c10 = fx * (1 - fy), c01 = (1 - fx) * fy, c11 = fx * fy;
    const at = (i) => c00 * A.d[i] + c10 * A.d[i + 1] + c01 * A.d[i + w] + c11 * A.d[i + w + 1];
    let xx = 0, xy = 0, yy = 0;
    for (let v = -R, n = 0; v <= R; v++) for (let u = -R; u <= R; u++, n++) {
      const i = (iy + v) * w + ix + u;
      patch[n] = at(i);
      const p = gx[n] = (at(i + 1) - at(i - 1)) / 2, q = gy[n] = (at(i + w) - at(i - w)) / 2;
      xx += p * p; xy += p * q; yy += q * q;
    }
    const det = xx * yy - xy * xy;
    if (det < 1e-3 * (xx + yy) ** 2 || xx + yy < 200) { if (l) continue; return null; }
    for (let step = 0; step < 12; step++) {
      const nx = x + dx, ny = y + dy;
      if (nx < R + 1 || ny < R + 1 || nx > w - R - 3 || ny > A.h - R - 3) return null;
      const jx = Math.floor(nx), jy = Math.floor(ny), ex = nx - jx, ey = ny - jy, d00 = (1 - ex) * (1 - ey), d10 = ex * (1 - ey), d01 = (1 - ex) * ey, d11 = ex * ey;
      let bx = 0, by = 0;
      off = 0;
      for (let v = -R, n = 0; v <= R; v++) for (let i = (jy + v) * w + jx - R, end = i + SIDE; i < end; i++, n++) {
        const e = patch[n] - (d00 * B.d[i] + d10 * B.d[i + 1] + d01 * B.d[i + w] + d11 * B.d[i + w + 1]);
        bx += e * gx[n]; by += e * gy[n]; off += Math.abs(e);
      }
      const mx = (yy * bx - xy * by) / det, my = (xx * by - xy * bx) / det;
      dx += mx; dy += my;
      if (mx * mx + my * my < 4e-5) break;
    }
  }
  return off / patch.length < 14 ? [px + dx, py + dy] : null;
}

/** The movement that fits pairs {x, y, u, v} best, each counting for its weight. */
function fit(pairs, weights) {
  let s = 0, x = 0, y = 0, u = 0, v = 0;
  pairs.forEach((p, i) => { const w = weights[i]; s += w; x += w * p.x; y += w * p.y; u += w * p.u; v += w * p.v; });
  if (!(s > 0)) return null;
  x /= s; y /= s; u /= s; v /= s;
  let re = 0, im = 0, n = 0;
  pairs.forEach((p, i) => { const w = weights[i], a = p.x - x, b = p.y - y, c = p.u - u, d = p.v - v; re += w * (a * c + b * d); im += w * (a * d - b * c); n += w * (a * a + b * b); });
  if (n < 1e-6) return null;
  re /= n; im /= n;
  return { re, im, tx: u - re * x + im * y, ty: v - im * x - re * y };
}
const miss = (m, p) => Math.hypot(m.re * p.x - m.im * p.y + m.tx - p.u, m.im * p.x + m.re * p.y + m.ty - p.v);

export class Tracker {
  constructor(w, h) { this.w = w; this.h = h; this.points = []; this.cell = Math.max(w, h) / 16; this.seed = 1; }

  /**
   * Movement since the frame before: {move, cut, sure}. cut: this frame starts another shot, or a sudden zoom in an edited
   * video. sure is how much of the picture moved that way, 0 to 1.
   */
  next(pixels) {
    const now = shrink(pixels, this.w, this.h), before = this.before, mx = this.w / 2, my = this.h / 2;
    let out = { move: [0, 0, 0, 0], cut: false, sure: 0 };
    if (before) {
      const pairs = [];
      for (const p of this.points) { const q = follow(before, now, p.x, p.y); if (q) pairs.push({ x: p.x - mx, y: p.y - my, u: q[0] - mx, v: q[1] - my, trust: p.trust }); }
      const found = this.agree(pairs);
      const lost = this.points.length > 20 && pairs.length < 0.3 * this.points.length;
      if (found) out = { move: [found.m.tx, found.m.ty, Math.atan2(found.m.im, found.m.re), Math.log(Math.hypot(found.m.re, found.m.im))], sure: found.sure };
      out.cut = lost || Math.abs(out.move[2]) > 0.08 || Math.abs(out.move[3]) > 0.05;   // no hand does this within one frame
      out.kept = pairs.length / this.points.length;
      // A point that keeps moving with the rest is believed more. So it does not switch between the background and a moving person.
      this.points = pairs.map((p) => ({ x: p.u + mx, y: p.v + my, trust: found ? p.trust * 0.9 + (miss(found.m, p) < 0.8 ? 0.1 : 0) : p.trust }));
    }
    this.fill(now[0]);
    this.before = now;
    return out;
  }

  agree(pairs) {
    if (pairs.length < 12) return null;
    const random = () => { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }, all = pairs.reduce((s, p) => s + p.trust, 0);
    let best = null, top = 0;
    for (let k = 0; k < 80; k++) {
      const a = pairs[Math.floor(random() * pairs.length)], b = pairs[Math.floor(random() * pairs.length)];
      if (Math.hypot(a.x - b.x, a.y - b.y) < this.cell * 2) continue;
      const m = fit([a, b], [1, 1]);
      if (!m || Math.abs(Math.hypot(m.re, m.im) - 1) > 0.15 || Math.abs(m.im) > 0.2) continue;
      let score = 0;
      for (const p of pairs) { const d = miss(m, p); if (d < 1) score += p.trust * (1 - d * d); }
      if (score > top) { top = score; best = m; }
    }
    if (!best) return null;
    for (let k = 0; k < 6; k++) {
      const wide = k < 3 ? 1.2 : 0.8;
      best = fit(pairs, pairs.map((p) => { const d = miss(best, p) / wide; return d < 1 ? p.trust * (1 - d * d) ** 2 : 0; })) || best;
    }
    return { m: best, sure: pairs.reduce((s, p) => s + (miss(best, p) < 1 ? p.trust : 0), 0) / all };
  }

  /** New points where the picture has none, on spots that are easy to follow. */
  fill({ d, w, h }) {
    const c = this.cell, across = Math.floor(w / c), down = Math.floor(h / c), taken = new Set(), edge = R + 5;
    this.points = this.points.filter((p) => {
      const key = Math.min(across - 1, Math.floor(p.x / c)) + across * Math.min(down - 1, Math.floor(p.y / c));
      return p.x > edge && p.y > edge && p.x < w - edge && p.y < h - edge && !taken.has(key) && taken.add(key);
    });
    for (let k = 0; k < across * down; k++) {
      if (taken.has(k)) continue;
      const x0 = Math.max(edge, Math.round((k % across) * c)), y0 = Math.max(edge, Math.round(Math.floor(k / across) * c));
      let top = 60, spot = null;
      for (let y = y0; y < Math.min(h - edge, y0 + c); y += 3) for (let x = x0; x < Math.min(w - edge, x0 + c); x += 3) {
        let xx = 0, xy = 0, yy = 0;
        for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) { const i = (y + v) * w + x + u, p = (d[i + 1] - d[i - 1]) / 2, q = (d[i + w] - d[i - w]) / 2; xx += p * p; xy += p * q; yy += q * q; }
        const low = (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2;
        if (low > top) { top = low; spot = { x, y, trust: 0.5 }; }
      }
      if (spot) this.points.push(spot);
    }
  }
}

// ---------------------------------------------------------------- the smooth way
export const STRENGTHS = { least: { crop: 0.04, calm: 0.6 }, balanced: { crop: 0.09, calm: 1.2 }, most: { crop: 0.16, calm: 2.5 } };   // most of each side to give up; seconds that are evened out

const smooth = (x, sigma) => {                                             // three running means come very close to a bell curve
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)), n = x.length;
  let a = Float64Array.from(x);
  for (let k = 0; k < 3; k++) {
    const b = new Float64Array(n), at = (i) => (i < 0 ? 2 * a[0] - a[Math.min(n - 1, -i)] : i >= n ? 2 * a[n - 1] - a[Math.max(0, 2 * n - 2 - i)] : a[i]);
    let s = 0;
    for (let i = -r; i <= r; i++) s += at(i);
    for (let i = 0; i < n; i++) { b[i] = s / (2 * r + 1); s += at(i + r + 1) - at(i - r); }
    a = b;
  }
  return a;
};
/** Does the picture still cover the frame, moved by c and enlarged by zoom? */
export function covers([x, y, turn, size], zoom, w, h) {
  const k = Math.exp(-size), cos = Math.cos(turn) * k, sin = Math.sin(turn) * k;
  for (const [cx, cy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const u = cx * w / 2 / zoom - x, v = cy * h / 2 / zoom - y;
    if (Math.abs(cos * u + sin * v) > w / 2 + 1e-6 || Math.abs(cos * v - sin * u) > h / 2 + 1e-6) return false;
  }
  return true;
}
/**
 * moves: [{t, move, cut}] for every frame, in a picture of w by h, or of the move's own w and h (clips of a vlog). Returns {t, fix, zoom}: fix has x, y (parts of the
 * width), turn and size for each frame, and zoom is what the whole video is enlarged by so that no edge shows.
 */
export function steadyPath(moves, W, H, strength) {
  const sizeAt = (i) => [moves[i].w || W, moves[i].h || H];
  const { crop, calm } = STRENGTHS[strength], n = moves.length, most = 1 / (1 - crop), fix = new Float64Array(4 * n);
  const fps = (n - 1) / Math.max(1e-3, moves[n - 1].t - moves[0].t) || 30, starts = moves.flatMap((m, i) => (!i || m.cut ? [i] : []));
  starts.forEach((from, k) => {                                            // a new shot starts afresh
    const to = starts[k + 1] ?? n, len = to - from;
    if (len < 3) return;
    const [w, h] = sizeAt(from);
    const path = [0, 1, 2, 3].map((c) => { const p = new Float64Array(len); for (let i = 1; i < len; i++) p[i] = p[i - 1] + moves[from + i].move[c]; return p; });
    let calmer = path.map((p) => smooth(p, calm * fps));
    const inside = () => {                                                 // no further from the real path than the crop allows
      for (let i = 0; i < len; i++) {
        const c = path.map((p, j) => calmer[j][i] - p[i]);
        if (covers(c, most, w, h)) continue;
        let lo = 0, hi = 1;
        for (let s = 0; s < 12; s++) { const m = (lo + hi) / 2; if (covers(c.map((v) => v * m), most, w, h)) lo = m; else hi = m; }
        path.forEach((p, j) => { calmer[j][i] = p[i] + c[j] * lo; });
      }
    };
    inside();
    for (let s = 0; s < 40; s++) { calmer = calmer.map((p) => smooth(p, 0.25 * calm * fps * (1 - s / 45))); inside(); }
    for (let i = 0; i < len; i++) for (let j = 0; j < 4; j++) fix[4 * (from + i) + j] = calmer[j][i] - path[j][i];
  });
  let lo = 1, hi = most;
  const all = (zoom) => { for (let i = 0; i < n; i++) if (!covers(fix.subarray(4 * i, 4 * i + 4), zoom, ...sizeAt(i))) return false; return true; };
  for (let s = 0; s < 12; s++) { const m = (lo + hi) / 2; if (all(m)) hi = m; else lo = m; }
  for (let i = 0; i < n; i++) { const [w] = sizeAt(i); fix[4 * i] /= w; fix[4 * i + 1] /= w; }
  return { t: Float64Array.from(moves, (m) => m.t), fix, zoom: hi };
}

/** Makes draw(g, x, y, w, h) draw the steadied picture for moment t of the original video into that box. */
export const steadied = (draw, steady, t) => (!steady ? draw : (g, x, y, w, h) => {
  let lo = 0, hi = steady.t.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (steady.t[m] <= t) lo = m; else hi = m; }
  const i = Math.abs(steady.t[hi] - t) < Math.abs(steady.t[lo] - t) ? hi : lo, [a, b, turn, size] = steady.fix.subarray(4 * i, 4 * i + 4), k = steady.zoom;
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.translate(x + w / 2 + a * w * k, y + h / 2 + b * w * k); g.rotate(turn); g.scale(k * Math.exp(size), k * Math.exp(size));
  draw(g, -w / 2, -h / 2, w, h);
  g.restore();
});

// Reads the original file straight from the phone and writes the edited MP4. Nothing is uploaded.
import * as MB from './vendor/mediabunny.min.mjs';
import { RATE, toMono, zoomAt } from './dsp.js';
import { drawText } from './text.js';
import { steadied } from './steady.js';
import { SHAPE, evenOut } from './music.js';
import { brightAt, drawHook, drawOutro, hookLength } from './hook.js';
import { clipAt } from './vlog.js';
import { SQUARE, drawBackdrop, filterAt, inSquare, outputSize, place, ratioOf, turned, turning } from './frame.js';

/** mute: a clip without sound is fine too, as B-roll. */
export async function openVideo(file, mute = false) {
  const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  if (!video) throw new Error('This file has no picture. Choose a video.');
  if (!audio && !mute) throw new Error('This video has no sound, so there is nothing to find pauses in.');
  if (!(await video.canDecode())) throw new Error(`This phone cannot read this video format (${await video.getCodec()}).`);
  if (audio && !(await audio.canDecode())) throw new Error(`This phone cannot read this sound format (${await audio.getCodec()}).`);
  const stats = await video.computePacketStats(200);
  // Phones record at an uneven rate; the edit uses the nearest normal rate.
  const fps = [24, 25, 30, 50, 60].reduce((a, b) => (Math.abs(b - stats.averagePacketRate) < Math.abs(a - stats.averagePacketRate) ? b : a));
  return { input, video, audio, fps, duration: await video.computeDuration(), width: await video.getDisplayWidth(), height: await video.getDisplayHeight() };
}

/** Whole soundtrack as 48 kHz mono, placed by its timestamps so it stays lined up with the picture. */
export async function readAudio(src, onProgress) {
  if (!src.audio) return new Float32Array(Math.ceil(src.duration * RATE));
  const rate = await src.audio.getSampleRate(), size = Math.ceil(src.duration * rate) + 1;
  const sides = [new Float32Array(size), null];
  for await (const { buffer, timestamp } of new MB.AudioBufferSink(src.audio).buffers()) {
    const at = Math.round(timestamp * rate), skip = Math.max(0, -at);
    for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
      sides[c] ??= new Float32Array(size);
      if (at < size) sides[c].set(buffer.getChannelData(c).subarray(skip, skip + size - Math.max(0, at)), Math.max(0, at));
    }
    onProgress(timestamp / src.duration);
  }
  const pcm = sides[1] ? toMono(sides[0], sides[1]) : sides[0];
  if (rate === RATE) return pcm;
  return (await resample([pcm], rate, Math.ceil(src.duration * RATE)))[0];
}
async function resample(sides, rate, length) {
  const ctx = new OfflineAudioContext(sides.length, length, RATE), node = ctx.createBufferSource(), buf = ctx.createBuffer(sides.length, sides[0].length, rate);
  sides.forEach((x, c) => buf.copyToChannel(x, c));
  node.buffer = buf; node.connect(ctx.destination); node.start();
  const out = await ctx.startRendering();
  return sides.map((_, c) => out.getChannelData(c));
}

/** Opens a song. read(start, most) gives its evened-out sound from that second on, left and right. */
export async function openSong(blob) {
  const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS }), track = await input.getPrimaryAudioTrack().catch(() => null);
  if (!track || !(await track.canDecode())) { input.dispose(); throw new Error('this phone cannot read this kind of audio file'); }
  const duration = await track.computeDuration(), rate = await track.getSampleRate();
  return {
    duration, close: () => input.dispose(),
    async read(start, most) {
      const size = Math.ceil(Math.min(most, duration - start) * rate), sides = [];
      if (size < rate / 2) throw new Error('it is already over at that start time');
      for await (const { buffer, timestamp } of new MB.AudioBufferSink(track).buffers(start, start + size / rate)) {
        const at = Math.round((timestamp - start) * rate), skip = Math.max(0, -at), to = Math.max(0, at);
        for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
          sides[c] ??= new Float32Array(size);
          if (to < size && skip < buffer.length) sides[c].set(buffer.getChannelData(c).subarray(skip, skip + size - to), to);
        }
      }
      if (!sides.length) throw new Error('no sound was found in it');
      return evenOut(rate === RATE ? sides : await resample(sides, rate, Math.round(size / rate * RATE)));
    },
  };
}

/** How loud the whole song is over time, 0 to 1, to draw it. It opens the file on its own, so the song can be changed meanwhile. */
export async function songShape(blob) {
  const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack(), out = new Float32Array(Math.ceil(await track.computeDuration() * SHAPE) + 1);
    let top = 1e-3;
    for await (const { buffer, timestamp } of new MB.AudioBufferSink(track).buffers()) {
      const x = buffer.getChannelData(0), per = SHAPE / buffer.sampleRate;
      for (let j = 0; j < x.length; j += 4) { const i = Math.floor(timestamp * SHAPE + j * per), v = Math.abs(x[j]); if (v > out[i]) { out[i] = v; if (v > top) top = v; } }
    }
    return out.map((v) => v / top);
  } finally { input.dispose(); }
}

// Every frame comes as {timestamp, width, height, paint(g, x, y, w, h), close()}, whether the source is one video or the
// clips of a vlog. The clips stand one after another in time (from, to). Each keeps its own shape: place() puts it in the frame.
const shown = (frame, lay, src, from) => frame && { timestamp: frame.timestamp + from, width: src.width, height: src.height, paint: painter(frame, lay), close: () => frame.close() };
/** The frames at these moments, in this order. */
async function* framesAt(src, times) {
  if (!src.clips) { const lay = await src.lay; for await (const f of new MB.VideoSampleSink(src.video).samplesAtTimestamps(times)) yield shown(f, lay, src, 0); return; }
  for (let i = 0; i < times.length;) {
    const c = clipAt(src.clips, times[i]), lay = await c.lay;
    let j = i + 1;
    while (j < times.length && times[j] > times[j - 1] && clipAt(src.clips, times[j]) === c) j++;
    for await (const f of new MB.VideoSampleSink(c.video).samplesAtTimestamps(times.slice(i, j).map((t) => Math.min(t - c.from, c.duration - 1e-3)))) yield shown(f, lay, c, c.from);
    i = j;
  }
}
async function* allFrames(src) {
  for (const c of src.clips || [src]) {
    const lay = await c.lay;
    for await (const f of new MB.VideoSampleSink(c.video).samples()) yield shown(f, lay, c, src.clips ? c.from : 0);
  }
}

/** Small pictures for the timeline, one at a time. Where it can, it reads only full frames, which is quick on any phone. */
export async function thumbnails(src, onPicture, ready) {
  if (src.joined) {                                                        // a vlog's come from its small copy: that is quick, and leaves the phone's video hardware to the player
    const input = new MB.Input({ source: new MB.BlobSource(src.joined), formats: MB.ALL_FORMATS });
    try { const video = await input.getPrimaryVideoTrack(); return await thumbnails({ video, duration: src.duration, lay: Promise.resolve(0), width: await video.getDisplayWidth(), height: await video.getDisplayHeight(), square: src.square }, onPicture, ready); } finally { input.dispose(); }
  }
  const step = Math.max(0.7, src.duration / 150), times = [];
  for (const c of src.clips || [src]) {
    const packets = new MB.EncodedPacketSink(c.video), from = src.clips ? c.from : 0;
    for (let t = 0; t < c.duration; t += step) {
      const k = await packets.getKeyPacket(t, { metadataOnly: true });
      const at = from + (k && t - k.timestamp < 1.5 ? Math.max(0, k.timestamp) : t);   // some edited videos have a full frame only every few seconds
      if (at > (times[times.length - 1] ?? -1)) times.push(at);
      if (!(await ready())) return;
    }
  }
  const h = 160;
  for await (const frame of framesAt(src, times)) {
    if (frame) {
      const clip = src.square ? clipAt(src.square, frame.timestamp + 0.01) : src, w = Math.round(h * clip.width / clip.height), [a, b] = src.square ? inSquare(clip) : [1, 1];
      const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { alpha: false });
      g.imageSmoothingQuality = 'high';
      frame.paint(g, w * (1 - 1 / a) / 2, h * (1 - 1 / b) / 2, w / a, h / b);   // only the clip, out of the square
      onPicture({ t: Math.max(0, frame.timestamp), c });
      frame.close();
    }
    if (!(await ready())) return;
  }
}

/** Draws a decoded frame into a box, after a number of quarter turns. */
const painter = (frame, lay) => turning((g, x, y, w, h) => {
  if (!frame.flip) { const f = frame.toVideoFrame(); g.drawImage(f, x, y, w, h); f.close(); return; }
  frame.setRotation(0); frame.draw(g, x, y, w, h);
}, lay);
/**
 * How many quarter turns a decoded frame needs. The file says so, but some phones already turn the frames they decode
 * and others do not. So a frame is compared with the same moment in the phone's own video player, which is always right.
 */
export async function layOf(src, url) {
  const said = (await src.video.getRotation()) / 90, v = document.createElement('video'), N = 24;
  const look = (draw) => {
    const c = new OffscreenCanvas(N, N), g = c.getContext('2d', { willReadFrequently: true });
    draw(g);
    const d = g.getImageData(0, 0, N, N).data;
    return Float32Array.from({ length: N * N }, (_, i) => d[4 * i] + d[4 * i + 1] + d[4 * i + 2]);
  };
  const event = (name) => new Promise((ok, no) => { v.addEventListener(name, ok, { once: true }); v.addEventListener('error', no, { once: true }); setTimeout(no, 5000); });
  try {
    v.muted = true; v.preload = 'auto'; v.src = url;
    await event('loadeddata');
    for (const part of [0.4, 0.7, 0.15]) {
      const seeked = event('seeked');
      v.currentTime = src.duration * part; await seeked;
      const frame = await new MB.VideoSampleSink(src.video).getSample(v.currentTime);
      if (!frame) continue;
      const shown = look((g) => g.drawImage(v, 0, 0, N, N));
      const off = [0, 1, 2, 3].map((k) => { const mine = look((g) => painter(frame, k)(g, 0, 0, N, N)); return mine.reduce((s, x, i) => s + Math.abs(x - shown[i]), 0) / mine.length; });
      frame.close();
      const order = [0, 1, 2, 3].sort((a, b) => off[a] - off[b]);
      if (off[order[0]] < 0.5 * off[order[1]] && off[order[1]] > 12) return order[0];   // a clear answer, not a black or plain picture
    }
  } catch (e) { console.warn('The frames could not be compared', e); } finally { v.removeAttribute('src'); v.load(); }
  return said;
}

/** One small picture of a clip, for lists. */
export async function firstPicture(clip) {
  const frame = await new MB.VideoSampleSink(clip.video).getSample(clip.duration / 3), k = 200 / Math.min(clip.width, clip.height), c = document.createElement('canvas');
  c.width = Math.round(clip.width * k); c.height = Math.round(clip.height * k);
  if (frame) { painter(frame, await clip.lay)(c.getContext('2d'), 0, 0, c.width, c.height); frame.close(); }
  return c;
}

/** Does the preview need a lighter copy? Two players on a 4K or 60-picture recording are more than a phone shows smoothly. */
export const isHeavy = (src) => Math.max(src.width, src.height) > 1300 || src.fps > 30;
/**
 * A small copy of the picture for the preview only, with every frame at the same moment as in the original. Jumping to
 * a cut is quick in it, because a full picture comes twice a second. ready() waits as long as other work goes first and
 * says whether to go on. Returns null when stopped.
 */
/** to: the vlog this clip belongs to, whose shape and size its copy gets. square: its clips have different shapes (see SQUARE). */
export async function lightCopy(src, onProgress, ready, to = src, square = false) {
  const lay = await src.lay, k = Math.min(1, 720 / Math.min(to.width, to.height)), even = (v) => Math.round(v * k / 2) * 2, w = square ? SQUARE : even(to.width), h = square ? SQUARE : even(to.height);
  const [a, b] = square ? inSquare(src).map((v) => Math.round(v * SQUARE / 4) * 4) : [w, h], box = [(w - a) / 2, (h - b) / 2, a, b];
  const canvas = new OffscreenCanvas(w, h), g = canvas.getContext('2d', { alpha: false }), bitrate = 5e6, target = new MB.BufferTarget();
  g.imageSmoothingQuality = 'high';
  if (!(await MB.canEncodeVideo('avc', { width: w, height: h, bitrate }))) return null;
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target }), pic = new MB.CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 0.5 });
  output.addVideoTrack(pic);
  await output.start();
  const gap = src.fps > 30 ? 0.75 * 2 / src.fps : 0;                       // of 50 or 60 pictures a second every other one is enough
  let last = -1, n = 0;
  try {
    for await (const frame of new MB.VideoSampleSink(src.video).samples()) {
      const t = frame.timestamp;
      if (t < 0 || (last >= 0 && t - last < gap)) { frame.close(); continue; }
      const paint = painter(frame, lay);
      if (square) paint(g, box[0] - 8, box[1] - 8, a + 16, b + 16);          // the edge must not mix with the black beside it
      paint(g, ...box);
      frame.close();
      await pic.add(t, gap ? 2 / src.fps : 1 / src.fps);
      last = t;
      if (++n % 10 === 0) { onProgress(t / src.duration); if (!(await ready())) { await output.cancel(); return null; } }
    }
    await output.finalize();
    return new Blob([target.buffer], { type: 'video/mp4' });
  } catch (e) { await output.cancel().catch(() => {}); throw e; }
}

/**
 * The light copies of a vlog's clips as one video, each at its own time. They are only put together, not made again,
 * unless this phone made them in different ways. clips: [{light, from}].
 */
export async function joinCopies(clips) {
  const parts = [], opened = [], target = new MB.BufferTarget(), output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  try {
    for (const { light, from } of clips) {
      const input = new MB.Input({ source: new MB.BlobSource(light), formats: MB.ALL_FORMATS }), video = await input.getPrimaryVideoTrack();
      opened.push(input); parts.push({ from, video, config: await video.getDecoderConfig() });
    }
    const like = (c) => `${c.codec}|${new Uint8Array(c.description?.buffer || c.description || 0).join()}`, same = parts.every((p) => like(p.config) === like(parts[0].config));
    if (same) {
      const all = new MB.EncodedVideoPacketSource('avc');
      output.addVideoTrack(all); await output.start();
      for (const { from, video, config } of parts) for await (const p of new MB.EncodedPacketSink(video).packets()) await all.add(p.clone({ timestamp: p.timestamp + from }), { decoderConfig: config });
    } else {
      const { codedWidth: w, codedHeight: h } = parts[0].config, canvas = new OffscreenCanvas(w, h), g = canvas.getContext('2d', { alpha: false }), all = new MB.CanvasSource(canvas, { codec: 'avc', bitrate: 5e6, keyFrameInterval: 0.5 });
      output.addVideoTrack(all); await output.start();
      for (const { from, video } of parts) for await (const f of new MB.VideoSampleSink(video).samples()) { f.draw(g, 0, 0, w, h); const { timestamp, duration } = f; f.close(); await all.add(timestamp + from, duration); }
    }
    await output.finalize();
    return new Blob([target.buffer], { type: 'video/mp4' });
  } finally { for (const i of opened) i.dispose(); }
}

/**
 * Cuts the person out of these moments of the original video. ask(picture) gives the cut-out of one picture. Returns
 * [{t, c}]: small see-through pictures of where the person is, as the video is shown after turning.
 */
export async function cutOut(src, turn, times, ask, onPicture, ready) {
  const small = new OffscreenCanvas(1, 1), g = small.getContext('2d', { willReadFrequently: false }), out = [];
  for await (const frame of framesAt(src, times)) {
    if (!frame) continue;
    const view = turned(frame, turn), k = 768 / Math.max(view.width, view.height), even = (v) => Math.max(64, Math.round(v * k / 32) * 32), w = even(view.width), h = even(view.height);
    const first = !out.length || small.width !== w || small.height !== h;   // a clip of another shape starts afresh
    if (first) { small.width = w; small.height = h; }
    turning(frame.paint, turn)(g, 0, 0, w, h);
    const t = frame.timestamp;
    frame.close();
    const alpha = await ask({ first, w, h, pixels: g.getImageData(0, 0, w, h).data }), pic = new ImageData(w, h);
    for (let i = 0; i < alpha.length; i++) pic.data[4 * i + 3] = alpha[i];
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d').putImageData(pic, 0, 0);
    out.push({ t, c });
    onPicture(out.length / times.length);
    if (!(await ready())) return null;
  }
  return out;
}

/**
 * Measures the camera's movement through the whole video. ask({first, w, h, pixels}) answers for one frame. Returns
 * {w, h, moves}, see steady.js.
 */
export async function measureShake(src, ask, onProgress, signal) {
  const sizeOf = (c) => { const k = 360 / Math.max(c.width, c.height); return [Math.round(c.width * k / 4) * 4, Math.round(c.height * k / 4) * 4]; };
  const small = new OffscreenCanvas(1, 1), g = small.getContext('2d', { alpha: false, willReadFrequently: false }), moves = [], waiting = [];   // the graphics chip makes the picture small
  const take = async () => { const { t, first, w, h, answer } = waiting.shift(), m = await answer; moves.push({ t, w, h, ...m, cut: first || m.cut }); };
  let clip = null, seen = 0;
  for await (const frame of allFrames(src)) {
    if (signal.aborted) { frame.close(); throw new DOMException('Cancelled', 'AbortError'); }
    const [w, h] = sizeOf(frame);
    if (small.width !== w || small.height !== h) { small.width = w; small.height = h; g.imageSmoothingQuality = 'high'; }
    frame.paint(g, 0, 0, w, h);
    const t = frame.timestamp, now = src.clips ? clipAt(src.clips, t) : src, first = now !== clip;   // every clip starts afresh
    clip = now; seen++;
    frame.close();
    waiting.push({ t, first, w, h, answer: ask({ first, w, h, pixels: g.getImageData(0, 0, w, h).data }) });
    if (waiting.length > 3) await take();                                  // the next frame is read while the last ones are measured
    if (seen % 10 === 0) onProgress(t / src.duration);
  }
  while (waiting.length) await take();
  const [w, h] = sizeOf(src);
  return { w, h, moves };
}

let layer;
/** Draws only the person, enlarged by zoom {z, x, y} and with the picture's filter: the picture, kept where the cut-out nearest to moment t says so. draw(g) draws the picture
 * and only(g, c) the cut-out c, at the same place. */
export function drawPerson(ctx, w, h, masks, t, zoom, filter, draw, only) {
  const near = masks.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  layer ??= new OffscreenCanvas(1, 1);
  if (layer.width !== w || layer.height !== h) { layer.width = w; layer.height = h; }
  const g = layer.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, w, h);
  g.imageSmoothingQuality = 'high';
  g.setTransform(zoom.z, 0, 0, zoom.z, zoom.x, zoom.y);
  g.filter = filter || 'none'; draw(g); g.filter = 'none';
  g.globalCompositeOperation = 'destination-in';
  only(g, near.c);
  ctx.drawImage(layer, 0, 0);
}

/** The cut-out was made from the picture as recorded, so it is steadied in the same way. c is already turned. */
export const cutOutPainter = (c, steady, t, turn) => turning(steadied(turning((g, ...r) => g.drawImage(c, ...r), (4 - turn) % 4), steady, t), turn);

/** views: how the picture was placed with the fingers, for each clip (see place). keep: the parts to show, in their order. covered: moments where B-roll lies on top, which the zoom leaves alone. */
export async function exportVideo({ src, sound, hook, outro, masks, steady, mono, keep, covered = [], plan, zoomStyle, focusY, short, shape, fill, move, views = {}, turn, text, target, signal, onProgress }) {
  const { fps } = src, view = turned(src, turn), ratio = ratioOf(view, shape);
  const [w, h] = outputSize(view, short, shape, fill);
  const bitrate = Math.round(Math.min(50e6, Math.max(3e6, w * h * fps * 0.19)));
  if (!(await MB.canEncodeVideo('avc', { width: w, height: h, bitrate }))) throw new Error('This phone cannot save at this size. Choose 720p.');
  if (!(await MB.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE, bitrate: 192000 }))) {
    (await import('./vendor/mediabunny-aac-encoder.min.mjs')).registerAacEncoder();
  }
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: false }), target });
  const pic = new MB.CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 1 });
  const snd = new MB.AudioBufferSource({ codec: 'aac', bitrate: 192000 });
  output.addVideoTrack(pic, { frameRate: fps });
  output.addAudioTrack(snd);
  await output.start();

  const times = [];
  for (const [a, b] of keep) for (let i = Math.round(a * fps); i < Math.round(b * fps); i++) times.push((i + 0.5) / fps);
  const addSound = async (i) => {                                          // one second at a time, next to its picture
    const parts = sound.map((x) => x.subarray(i * RATE, (i + 1) * RATE)), { length } = parts[0];
    if (!length) return;
    const buf = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: RATE });
    parts.forEach((x, c) => buf.copyToChannel(x, c));
    await snd.add(buf);
  };
  const ending = outro ? Math.round(outro.seconds * fps) : 0, all = times.length + ending;
  let n = 0, second = 0;
  try {
    for await (const frame of framesAt(src, times)) {
      if (signal.aborted) { frame?.close(); throw new DOMException('Cancelled', 'AbortError'); }
      const t = n / fps;
      if (t >= second) await addSound(second++);
      if (frame) {
        const z = covered.some((c) => t >= c.from && t < c.to) ? 1 : zoomAt(plan, t, zoomStyle), zoom = { z, x: w * (1 - z) * 0.5, y: h * (1 - z) * focusY }, filter = filterAt(mono, times[n], brightAt(hook, t)) || 'none';
        ctx.setTransform(z, 0, 0, z, zoom.x, zoom.y);
        ctx.filter = filter;
        const paint = turning(steadied(frame.paint, steady, frame.timestamp), turn), own = turned(frame, turn), at = place(own, ratio, fill, move, views[src.clips ? clipAt(src.clips, times[n]).id : 'all']), box = [at.x * w, at.y * h, at.w * w, at.h * h];
        if (at.w < 0.999 || at.h < 0.999) drawBackdrop(ctx, w, h, paint, own);
        paint(ctx, ...box);
        ctx.setTransform(1, 0, 0, 1, 0, 0);                                // the text stays still while the picture zooms
        ctx.filter = 'none';
        drawHook(ctx, w, h, t, hook, masks?.length ? () => drawPerson(ctx, w, h, masks, frame.timestamp, zoom, filter, (g) => paint(g, ...box), (g, c) => cutOutPainter(c, steady, frame.timestamp, turn)(g, ...box)) : null);
        drawText(ctx, w, h, t, text, hook?.style === 'intro' && t < hookLength(hook));   // the intro has its own words
        frame.close();
      }
      await pic.add(t, 1 / fps);
      if (++n % 5 === 0) onProgress(n / all);
    }
    for (let k = 0; k < ending; k++, n++) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (n / fps >= second) await addSound(second++);
      drawOutro(ctx, w, h, k / fps, outro);
      await pic.add(n / fps, 1 / fps);
      if (n % 5 === 0) onProgress(n / all);
    }
    while (second * RATE < sound[0].length) await addSound(second++);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return { width: w, height: h };
}
export const { BufferTarget, StreamTarget } = MB;

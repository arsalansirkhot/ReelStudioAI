// Reads the original file straight from the phone and writes the edited MP4. Nothing is uploaded.
import * as MB from './vendor/mediabunny.min.mjs';
import { RATE, cutAudio, toMono, zoomAt } from './dsp.js';
import { drawText } from './text.js';
import { drawBackdrop, outputSize, place, turned, turning } from './frame.js';

export async function openVideo(file) {
  const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  if (!video) throw new Error('This file has no picture. Choose a video.');
  if (!audio) throw new Error('This video has no sound, so there is nothing to find pauses in.');
  if (!(await video.canDecode())) throw new Error(`This phone cannot read this video format (${await video.getCodec()}).`);
  if (!(await audio.canDecode())) throw new Error(`This phone cannot read this sound format (${await audio.getCodec()}).`);
  const stats = await video.computePacketStats(200);
  // Phones record at an uneven rate; the edit uses the nearest normal rate.
  const fps = [24, 25, 30, 50, 60].reduce((a, b) => (Math.abs(b - stats.averagePacketRate) < Math.abs(a - stats.averagePacketRate) ? b : a));
  return { input, video, audio, fps, duration: await video.computeDuration(), width: await video.getDisplayWidth(), height: await video.getDisplayHeight() };
}

/** Whole soundtrack as 48 kHz mono, placed by its timestamps so it stays lined up with the picture. */
export async function readAudio(src, onProgress) {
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
  const ctx = new OfflineAudioContext(1, Math.ceil(src.duration * RATE), RATE), node = ctx.createBufferSource();
  const buf = ctx.createBuffer(1, pcm.length, rate);
  buf.copyToChannel(pcm, 0);
  node.buffer = buf; node.connect(ctx.destination); node.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Small pictures for the timeline, one at a time. Where it can, it reads only full frames, which is quick on any phone. */
export async function thumbnails(src, onPicture, ready) {
  const packets = new MB.EncodedPacketSink(src.video), step = Math.max(0.7, src.duration / 150), times = [];
  for (let t = 0; t < src.duration; t += step) {
    const k = await packets.getKeyPacket(t, { metadataOnly: true });
    const at = k && t - k.timestamp < 1.5 ? k.timestamp : t;                // some edited videos have a full frame only every few seconds
    if (at > (times[times.length - 1] ?? -1)) times.push(at);
    if (!(await ready())) return;
  }
  const lay = await src.lay, h = 160, w = Math.round(h * src.width / src.height);
  for await (const frame of new MB.VideoSampleSink(src.video).samplesAtTimestamps(times)) {
    if (frame) {
      const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { alpha: false });
      g.imageSmoothingQuality = 'high';
      painter(frame, lay)(g, 0, 0, w, h);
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

export async function exportVideo({ src, pcm, keep, plan, zoomStyle, focusY, short, shape, fill, move, turn, text, target, signal, onProgress }) {
  const { fps } = src, lay = await src.lay, view = turned(src, turn);
  const [w, h] = outputSize(view, short, shape, fill), at = place(view, shape, fill, move);
  const bare = at.w < 0.999 || at.h < 0.999;                               // the picture does not cover the frame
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

  const sound = cutAudio(pcm, keep), times = [];
  for (const [a, b] of keep) for (let i = Math.round(a * fps); i < Math.round(b * fps); i++) times.push((i + 0.5) / fps);
  const addSound = async (i) => {                                          // one second at a time, next to its picture
    const part = sound.subarray(i * RATE, (i + 1) * RATE);
    if (!part.length) return;
    const buf = new AudioBuffer({ length: part.length, numberOfChannels: 2, sampleRate: RATE });
    buf.copyToChannel(part, 0); buf.copyToChannel(part, 1);
    await snd.add(buf);
  };
  let n = 0, second = 0;
  try {
    for await (const frame of new MB.VideoSampleSink(src.video).samplesAtTimestamps(times)) {
      if (signal.aborted) { frame?.close(); throw new DOMException('Cancelled', 'AbortError'); }
      const t = n / fps;
      if (t >= second) await addSound(second++);
      if (frame) {
        const z = zoomAt(plan, t, zoomStyle);
        ctx.setTransform(z, 0, 0, z, w * (1 - z) * 0.5, h * (1 - z) * focusY);
        const paint = turning(painter(frame, lay), turn);
        if (bare) drawBackdrop(ctx, w, h, paint, view);
        paint(ctx, at.x * w, at.y * h, at.w * w, at.h * h);
        ctx.setTransform(1, 0, 0, 1, 0, 0);                                // the text stays still while the picture zooms
        drawText(ctx, w, h, t, text);
        frame.close();
      }
      await pic.add(t, 1 / fps);
      if (++n % 5 === 0) onProgress(n / times.length);
    }
    while (second * RATE < sound.length) await addSound(second++);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return { width: w, height: h };
}
export const { BufferTarget, StreamTarget } = MB;

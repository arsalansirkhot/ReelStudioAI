import { levels, findRepeats, denoise, finishVoice, loudness } from './dsp.js';
import { DeepFilter } from './vendor/deepfilter.mjs';

const jobs = {
  analyse: ({ pcm }) => ({ db: levels(pcm), lufs: loudness(pcm) }),
  repeats: ({ pcm, db, limit }, tick) => findRepeats(pcm, db, { limit, onProgress: tick }),
  async clean({ pcm, limit }, tick) {
    const engine = await DeepFilter.create({ attenuationLimit: limit });
    try {
      const out = finishVoice(denoise(pcm, engine, tick));
      return { pcm: out, db: levels(out) };
    } finally {
      engine.destroy();
    }
  },
};
onmessage = async ({ data: { id, job, args } }) => {
  try {
    const result = await jobs[job](args, (p) => postMessage({ id, progress: p }));
    postMessage({ id, result }, result.pcm ? [result.pcm.buffer] : []);
  } catch (e) {
    postMessage({ id, error: String(e?.message || e) });
  }
};

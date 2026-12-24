import { CLEANING, peaks, levels, findRepeats, denoise, finishVoice, loudness } from './dsp.js';
import { createVoice, matchScript, readAloud, sentences } from './script.js';
import { DeepFilter } from './vendor/deepfilter.mjs';

let voice;
const jobs = {
  async match({ pcm, db, text, language }, tick) {
    const lines = sentences(text);
    if (!lines.length) throw new Error('The script has no words yet.');
    voice ??= await createVoice(async () => (await import('./vendor/espeak-ng.js')).default());
    const takes = matchScript(pcm, db, readAloud(lines, language, voice), tick);
    return { lines, takes };
  },
  analyse: ({ pcm }) => ({ db: levels(pcm), peaks: peaks(pcm), lufs: loudness(pcm) }),
  repeats: ({ pcm, db, limit }, tick) => findRepeats(pcm, db, { limit, onProgress: tick }),
  async clean({ pcm, strength }, tick) {
    const engine = await DeepFilter.create({ attenuationLimit: CLEANING[strength].engine });
    try {
      const out = finishVoice(denoise(pcm, engine, CLEANING[strength], tick));
      return { pcm: out, db: levels(out), peaks: peaks(out) };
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

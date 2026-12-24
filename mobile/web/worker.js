import { CLEANING, RATE, peaks, pieces, to16k, levels, findRepeats, denoise, finishVoice, loudness } from './dsp.js';
import { createVoice, matchScript, readAloud, sentences, timeWords } from './script.js';
import { followScript, roman, splitLines, unstick } from './transcript.js';
import { wordsOf } from './text.js';
import { DeepFilter } from './vendor/deepfilter.mjs';

let voice;
const speaker = async () => (voice ??= await createVoice(async () => (await import('./vendor/espeak-ng.js')).default()));
const jobs = {
  async match({ pcm, db, text, language }, tick) {
    const lines = sentences(text);
    if (!lines.length) throw new Error('The script has no words yet.');
    const takes = matchScript(pcm, db, readAloud(lines, language, await speaker()), tick);
    return { lines, takes };
  },
  /** The edited sound in pieces for the speech engine. */
  cutUp: ({ pcm }) => ({ parts: pieces(levels(pcm), pcm.length / RATE).map(([from, to]) => ({ from, to, data: to16k(pcm.subarray(from * RATE, to * RATE)) })) }),
  /** heard: [{from, to, text, lang}] for each piece. Gives lines of words with their times in the edited sound. */
  async transcript({ pcm, heard, script, language, fixes, pauses }, tick) {
    const say = await speaker(), wanted = wordsOf(script).map((w) => (language === 'english' ? w : roman(w))), lines = [];
    heard.forEach((part, n) => {
      tick(n / heard.length);
      const sound = pcm.slice(part.from * RATE, part.to * RATE), db = levels(sound), said = sentences(unstick(part.text));
      if (!said.length) return;
      const long = pauses.filter((p) => p.length > 0.3 && p.at > part.from && p.at < part.to);
      const time = (text) => timeWords(sound, db, readAloud([text], part.lang === 'en' ? 'english' : language, say)[0], long.map((p) => p.at - part.from));
      const texts = said.flatMap(wordsOf), times = time(texts.join(' '));
      let k = 0;
      for (const line of said) {
        let words = wordsOf(line).map((text) => { const [from, to] = times[k++] || [0, 0]; return { text: language === 'english' ? text : roman(text), from: part.from + from, to: part.from + to }; });
        const script = wanted.length ? followScript(words, wanted) : { words, used: false };
        words = script.words.map((w) => ({ ...w, text: w.script ? w.text : w.text.replace(/[\p{L}\p{M}\p{N}'’-]+/u, (bare) => fixes[bare.toLowerCase()] || bare) }));
        for (const piece of splitLines(words, pauses)) lines.push({ words: piece, script: piece.some((w) => w.script), swapped: piece.map((w) => w.was).filter(Boolean) });
      }
    });
    return { lines };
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

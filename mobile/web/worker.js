import { CLEANING, FRAME, RATE, peaks, pieces, to16k, levels, speechThreshold, findRepeats, denoise, engineOutput, finishVoice, loudness } from './dsp.js';
import { createVoice, matchScript, readAloud, sentences, timeWords } from './script.js';
import { isEnglish, roman, spellFromScript, splitLines, unstick } from './transcript.js';
import { wordsOf } from './text.js';
import { englishIn, mySpelling, tidy, useFixes } from './words.js';
import { DeepFilter } from './vendor/deepfilter.mjs';

let voice;
/** Words that are not in the sound themselves share out the time in which someone speaks. */
function spread(words, db) {
  const limit = speechThreshold(db), loud = [], all = words.reduce((s, w) => s + w.length + 1, 0);
  for (let i = 0; i < db.length; i++) if (db[i] >= limit) loud.push(i);
  if (!loud.length) return [];
  let at = 0;
  const when = (letters) => loud[Math.min(loud.length - 1, Math.floor(letters / all * loud.length))] * FRAME;
  return words.map((w) => { const from = when(at); at += w.length + 1; return [from, Math.max(from + 0.04, when(at - 0.01))]; });
}
/** The engine for Kokni and Hindi says itself when each word begins. tokens: pieces of words, where a space begins a new word. */
function fromTokens(tokens, times, length) {
  const words = [];
  tokens.forEach((t, i) => {
    if (/^[ \u2581]/.test(t) || !words.length) words.push({ text: '', from: times[i], last: times[i] });
    const w = words[words.length - 1];
    w.text += t.replace(/[ \u2581]/g, ''); w.last = times[i];
  });
  const real = words.map((w) => ({ ...w, text: tidy(w.text) })).filter((w) => w.text);
  return real.map((w, i) => ({ text: w.text, from: Math.max(0, w.from - 0.06), to: Math.max(w.from + 0.04, Math.min(real[i + 1] ? real[i + 1].from - 0.06 : length, w.last + 0.22)) }));
}
const speaker = async () => (voice ??= await createVoice(async () => (await import('./vendor/espeak-ng.js')).default()));
const jobs = {
  async match({ pcm, db, text, language }, tick) {
    const lines = sentences(text);
    if (!lines.length) throw new Error('The script has no words yet.');
    const takes = matchScript(pcm, db, readAloud(lines, language, await speaker()), tick);
    return { lines, takes };
  },
  /** The edited sound in pieces for the speech engine. */
  cutUp: ({ pcm, most }) => ({ parts: pieces(levels(pcm), pcm.length / RATE, most).map(([from, to]) => ({ from, to, data: to16k(pcm.subarray(from * RATE, to * RATE)) })) }),
  /** heard: [{from, to, text, lang}] for each piece. Gives lines of words with their times in the edited sound. */
  async transcript({ pcm, heard, script, language, abroad, fixes, desktop, pauses }, tick) {
    // English made from Kokni or Hindi: only a script in English can help with it, and its words are not in the sound.
    if (abroad) { language = 'english'; if (!isEnglish(script)) script = ''; }
    const say = await speaker(), wanted = wordsOf(script).map((w) => (language === 'english' ? w : roman(w))), all = [];
    heard.forEach((part, n) => {
      tick(n / heard.length);
      const sound = pcm.slice(part.from * RATE, part.to * RATE), db = levels(sound), timed = part.tokens?.length ? fromTokens(part.tokens, part.times, part.to - part.from) : null, said = timed ? (timed.length ? [timed.map((w) => w.text).join(' ')] : []) : sentences(unstick(part.text));
      if (!said.length) return;
      const long = pauses.filter((p) => p.length > 0.3 && p.at > part.from && p.at < part.to);
      const time = (text) => (abroad ? spread(wordsOf(text), db) : timeWords(sound, db, readAloud([text], part.lang === 'en' ? 'english' : language, say)[0], long.map((p) => p.at - part.from)));
      const texts = said.flatMap(wordsOf), times = timed ? timed.map((w) => [w.from, w.to]) : time(texts.join(' '));
      let k = 0;
      for (const line of said) {
        const inLine = wordsOf(line), english = language === 'english' ? [] : englishIn(inLine);
        let words = inLine.map((text, i) => { const [from, to] = times[k++] || [0, 0]; return { text: language === 'english' ? text : mySpelling(text, desktop?.usual, english[i]), raw: text, from: part.from + from, to: part.from + to }; });
        words = spellFromScript(desktop ? useFixes(words, desktop.fixes) : words, wanted);
        words = words.map((w) => ({ ...w, text: w.script ? w.text : w.text.replace(/[\p{L}\p{M}\p{N}'’-]+/u, (bare) => fixes[bare.toLowerCase()] || bare) }));
        words[words.length - 1].last = true;
        all.push(...words);
      }
    });
    const lines = [];
    for (let from = 0, k = 0; k < all.length; k++) {
      if (!all[k].last && k < all.length - 1) continue;
      for (const piece of splitLines(all.slice(from, k + 1), pauses)) lines.push({ words: piece, raws: piece.filter((w) => w.raw !== '').map((w) => (w.script ? null : w.raw ?? null)), script: piece.some((w) => w.script), swapped: piece.map((w) => w.was).filter(Boolean) });
      from = k + 1;
    }
    return { lines };
  },
  /** How much of the sound someone talks, 0 to 1: the noise engine keeps a voice and takes the sea, wind and traffic away. */
  async talks({ pcm }) {
    const most = 6 * RATE, step = 3 * RATE, places = [];
    for (let a = 0; !a || a + most <= pcm.length; a += step) { let s = 0; for (let i = a; i < Math.min(pcm.length, a + most); i += 7) s += pcm[i] * pcm[i]; places.push([a, s]); }
    const picked = places.sort((x, y) => y[1] - x[1]).filter(([a], i, all) => !all.slice(0, i).some(([b]) => Math.abs(a - b) < most)).slice(0, 2), engine = await DeepFilter.create({ attenuationLimit: 100 });
    try {
      let best = 0;
      for (const [a] of picked) {
        const x = pcm.slice(a, a + most), was = levels(x), is = levels(engineOutput(x, engine));
        let n = 0;
        for (let i = 0; i < is.length; i++) if (is[i] > -48 && is[i] > was[i] - 6) n++;
        best = Math.max(best, n / Math.max(150, is.length));
      }
      return best;
    } finally { engine.destroy(); }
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

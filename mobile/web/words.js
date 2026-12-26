// The words learnt in the desktop app (its my_spellings.json), brought over by the person. They stay on the phone.
import { ENGLISH, NOT_ENGLISH, SMALL } from './english.js';
import { alike, roman, skeleton } from './transcript.js';

const bare = (t) => t.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '').normalize('NFC');
const top = (counts) => Object.entries(counts).reduce((a, b) => (b[1] > a[1] ? b : a));

/**
 * Reads that file. Returns {kokni, hindi}, each {fixes: {heard: spelling}, usual: {sound: spelling}, reels}: what is put
 * in place of what was heard, and how the person spells a word that sounds like this. The rules are the desktop app's.
 * A file made for this app already has that shape.
 */
export function readDesktop(text) {
  const data = JSON.parse(text), profiles = data?.profiles;
  if (data?.app === 'MobileReelStudio' && data.kokni && data.hindi) return { kokni: data.kokni, hindi: data.hindi };   // made for this app's own engine
  if (!profiles?.Kokni && !profiles?.Hindi) throw new Error('this is not the my_spellings.json of the desktop app');
  const out = {};
  for (const name of ['Kokni', 'Hindi']) {
    const base = profiles[name] || {}, reels = Object.values(base.projects || {}), changed = {}, kept = {}, uses = {}, sounds = {}, fixes = {};
    for (const reel of reels) {
      for (const t of (reel.text || '').split(/\s+/)) {
        const w = bare(t), key = w.toLowerCase();
        if (!w) continue;
        uses[key] = (uses[key] || 0) + 1;
        if (!/^[a-z]+$/i.test(w)) continue;
        const sound = skeleton(w);
        if (sound.length > 1) { (sounds[sound] ??= {})[key] = (sounds[sound][key] || 0) + 1; }
      }
      for (const [pair, n] of Object.entries(reel.pairs || {})) {
        const [heard, final] = pair.split('\t');
        if (!heard || !final) continue;
        if (heard === final.toLowerCase()) kept[heard] = (kept[heard] || 0) + n; else { changed[heard] ??= {}; changed[heard][final] = (changed[heard][final] || 0) + n; }
      }
    }
    const blocked = new Set(base.blocked_keys || []);
    for (const [heard, finals] of Object.entries(changed)) {
      const [to, n] = top(finals);
      if (!blocked.has(heard) && n > (kept[heard] || 0) && 2 * n > (uses[heard] || 0)) fixes[heard] = to;
    }
    Object.assign(fixes, base.manual || {});
    for (const w of (base.extra_words || '').split(/[,\s]+/).map(bare)) if (skeleton(w).length > 1) (sounds[skeleton(w)] ??= {})[w] = 1000;
    out[name.toLowerCase()] = { fixes, usual: Object.fromEntries(Object.entries(sounds).map(([s, counts]) => [s, top(counts)[0]])), reels: reels.length };
  }
  return out;
}

/** Takes out the stray signs that the engine for Kokni and Hindi sometimes writes twice. */
export const tidy = (text) => text.normalize('NFC').replace(/([\u093e-\u094c\u0945\u0949])[\u093e-\u094d]+/gu, '$1').replace(/([\u0901\u0902])[\u0901\u0902\u093e-\u094d]+/gu, '$1').replace(/\u094d+/gu, '\u094d').replace(/\u094d(?=\s|$)/gu, '');

/** A newer file from the desktop app adds to the words, but does not take away the corrections that were made for this app's own engine. */
export const joinWords = (old, fresh) => Object.fromEntries(['kokni', 'hindi'].map((k) => [k, !fresh[k].taught && old?.[k]?.taught
  ? { ...old[k], usual: { ...old[k].usual, ...fresh[k].usual }, fixes: { ...fresh[k].fixes, ...old[k].fixes } } : fresh[k]]));

let sounds = null, others, little;
/** For a sentence of words in Hindi letters: the English word each one stands for, or undefined. */
export function englishIn(words) {
  if (!sounds) {
    sounds = new Map(ENGLISH.split(',').flatMap((e) => { const [w, ...list] = e.split(' '); return list.map((s) => [s, w]); }));
    others = new Set(NOT_ENGLISH.split(' '));
    little = new Map(SMALL.split(' ').flatMap((e) => { const [w, list] = e.split('='); return list.split(',').map((h) => [h, w]); }));
  }
  const bares = words.map(bare), dev = bares.map((w) => /\p{Script=Devanagari}/u.test(w)), sure = bares.map((w, i) => dev[i] && !others.has(w) && sounds.get(skeleton(w)));
  return bares.map((w, i) => {
    if (sure[i]) return sure[i];
    if (!dev[i]) return undefined;
    // A word that is Hindi as well counts as English when most of the two words on each side are English.
    let near = 0, all = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(bares.length - 1, i + 2); k++) if (k !== i) { all++; near += sure[k] || little.has(bares[k]) ? 1 : 0; }
    return all && near / all > 0.7 ? little.get(w) || sounds.get(skeleton(w)) : undefined;
  });
}

/** One heard word in English letters, spelled the way the person does when it is a word they use. english: the English word it stands for. */
export function mySpelling(token, usual, english) {
  const plain = roman(token);
  if (plain === token) return plain;                                       // it was in English letters already
  const w = bare(plain), sound = skeleton(w), mine = (sound.length > 1 && usual?.[sound]) || english;
  return mine ? plain.replace(w, () => mine) : plain;
}

/**
 * Which words became which corrected ones, each up to three words long, and where each pair begins: [[heard, corrected, i, j]].
 * Both are lists of words.
 */
export function pairUp(heard, right) {
  const H = heard.map(skeleton), R = right.map(skeleton), n = H.length, m = R.length, at = (i, j) => i * (m + 1) + j;
  const score = new Float64Array((n + 1) * (m + 1)).fill(-1e9), step = new Uint8Array(score.length), moves = [[0, 0], [1, 1], [1, 0], [0, 1], [1, 2], [2, 1], [1, 3], [3, 1], [2, 2]];
  const like = (i, a, j, b) => alike(H.slice(i - a, i).join(''), R.slice(j - b, j).join(''));
  score[0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) for (let k = 1; k < moves.length; k++) {
    const [a, b] = moves[k];
    if (a > i || b > j || (a > 1 && H.slice(i - a, i).includes('')) || (b > 1 && R.slice(j - b, j).includes(''))) continue;
    const v = score[at(i - a, j - b)] + (a && b ? (like(i, a, j, b) * 2 - 1) * Math.max(a, b) - (a + b > 2 ? 0.35 : 0) : -0.45);
    if (v > score[at(i, j)]) { score[at(i, j)] = v; step[at(i, j)] = k; }
  }
  const out = [];
  for (let i = n, j = m; i || j;) {
    const [a, b] = moves[step[at(i, j)]];
    if (a && b) out.unshift([heard.slice(i - a, i).join(' '), right.slice(j - b, j).join(' '), i - a, j - b]);
    i -= a; j -= b;
  }
  return out;
}

/**
 * What a corrected line teaches: {heard: spelling}. raws: the words of that line as the engine wrote them, null for words
 * that came from the script. Words that would be spelled right anyway teach nothing.
 */
export function lessons(raws, text, words) {
  const right = text.split(/\s+/).map(bare).filter(Boolean).map((w, i) => (i ? w : w.toLowerCase())), out = {};
  const heard = raws.flatMap((r) => (r === null ? ['\u2022'] : r.split(' ').map(bare).filter(Boolean))), english = englishIn(heard);
  // What the app writes for these words now, and which of the heard ones each written word stands for
  const shown = [];
  for (const w of useFixes(heard.map((h, i) => ({ text: h === '\u2022' ? h : mySpelling(h, words?.usual, english[i]), raw: h, from: 0, to: 0 })), words?.fixes || {})) {
    if (w.raw) shown.push({ raw: w.raw, texts: [w.text] }); else shown.at(-1)?.texts.push(w.text);
  }
  const old = shown.flatMap((g) => g.texts), group = shown.flatMap((g, k) => g.texts.map(() => k)), mine = old.map(() => []);
  // Pair the written words with the corrected ones; words left over on both sides at one place belong together too
  let a = 0, b = 0;
  const join = shown.map((_, k) => k), gap = (toA, toB) => { if (toA - a === toB - b) for (; a < toA; a++, b++) mine[a].push(b); a = toA; b = toB; };
  for (const [from, to, i, j] of pairUp(old, right)) {
    gap(i, j);
    a = i + from.split(' ').length; b = j + to.split(' ').length;
    for (let k = j; k < b; k++) mine[i].push(k);
    for (let k = i + 1; k < a; k++) for (let g = group[k], to0 = join[group[i]]; g > to0 && join[g] !== to0; g--) join[g] = to0;
  }
  gap(old.length, right.length);
  shown.forEach((_, k) => {
    if (join[k] !== k) return;
    const parts = shown.filter((_, g) => join[g] === k), at = mine.flatMap((m, i) => (join[group[i]] === k ? m : []));
    const said = parts.map((g) => g.raw).join(' '), now = parts.flatMap((g) => g.texts).join(' ');
    if (!at.length || said.includes('\u2022') || said.split(' ').length > 3) return;
    const final = right.slice(Math.min(...at), Math.max(...at) + 1).join(' ');
    if (now.toLowerCase() !== final.toLowerCase() && alike(skeleton(said.replaceAll(' ', '')), skeleton(final.replaceAll(' ', ''))) >= 0.4) out[said.toLowerCase()] = final;
  });
  return out;
}

/** Puts the desktop app's corrections in. words: [{text, raw, from, to}]; a correction can cover up to three words. Words from the script stay. */
export function useFixes(words, fixes) {
  const out = [], key = (w, raw) => bare((raw && w.raw) || w.text).toLowerCase();
  for (let i = 0; i < words.length;) {
    let done = 0;
    for (let n = Math.min(3, words.length - i); n && !done; n--) {
      const group = words.slice(i, i + n);
      if (group.some((w) => w.script)) continue;
      const to = [true, false].map((raw) => group.map((w) => key(w, raw)).join(' ')).filter((k) => Object.hasOwn(fixes, k)).map((k) => fixes[k])[0];
      if (!to) continue;
      const first = group[0], last = group[n - 1], list = to.split(/\s+/).filter(Boolean), all = list.join('').length;
      let at = first.from;
      list.forEach((text, k) => {
        const end = k === list.length - 1 ? last.to : at + (last.to - first.from) * text.length / all;
        out.push({ ...first, raw: k ? '' : group.map((w) => bare(w.raw || w.text)).join(' '), text: (k ? '' : first.text.match(/^[^\p{L}\p{M}\p{N}]*/u)[0]) + text + (k === list.length - 1 ? last.text.match(/[^\p{L}\p{M}\p{N}]*$/u)[0] : ''), from: at, to: end });
        at = end;
      });
      done = n;
    }
    if (!done) out.push(words[i]);
    i += done || 1;
  }
  return out;
}

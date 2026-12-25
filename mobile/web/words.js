// The words learnt in the desktop app (its my_spellings.json), brought over by the person. They stay on the phone.
import { roman, skeleton } from './transcript.js';

const bare = (t) => t.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '').normalize('NFC');
const top = (counts) => Object.entries(counts).reduce((a, b) => (b[1] > a[1] ? b : a));

/**
 * Reads that file. Returns {kokni, hindi}, each {fixes: {heard: spelling}, usual: {sound: spelling}, reels}: what is put
 * in place of what was heard, and how the person spells a word that sounds like this. The rules are the desktop app's.
 */
export function readDesktop(text) {
  const profiles = JSON.parse(text)?.profiles;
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

/** One heard word in English letters, spelled the way the person does when it is a word they use. */
export function mySpelling(token, usual) {
  const plain = roman(token);
  if (plain === token || !usual) return plain;                             // it was in English letters already
  const w = bare(plain), mine = usual[skeleton(w)];
  return mine && skeleton(w).length > 1 ? plain.replace(w, () => mine) : plain;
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
        out.push({ ...first, raw: undefined, text: (k ? '' : first.text.match(/^[^\p{L}\p{M}\p{N}]*/u)[0]) + text + (k === list.length - 1 ? last.text.match(/[^\p{L}\p{M}\p{N}]*$/u)[0] : ''), from: at, to: end });
        at = end;
      });
      done = n;
    }
    if (!done) out.push(words[i]);
    i += done || 1;
  }
  return out;
}

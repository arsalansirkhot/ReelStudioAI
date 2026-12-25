// From what the speech engine heard to the words on the screen: English letters for Kokni and Hindi, the script's
// own spelling where the script says the same, spellings learned from corrections, and edits that keep their timing.
import { wordsOf } from './text.js';

// This word list and the spelling rules are the desktop app's (app.py), so both apps spell the same way.
const USUAL = {
  'है': 'hai', 'हैं': 'hain', 'में': 'mein', 'मैं': 'main', 'नहीं': 'nahi', 'नही': 'nahi', 'हूँ': 'hu', 'हूं': 'hu', 'हो': 'ho', 'तो': 'to',
  'क्या': 'kya', 'कि': 'ki', 'की': 'ki', 'के': 'ke', 'का': 'ka', 'को': 'ko', 'से': 'se', 'पे': 'pe', 'पर': 'par', 'और': 'aur', 'भी': 'bhi',
  'यह': 'yeh', 'ये': 'ye', 'वो': 'wo', 'वह': 'woh', 'कुछ': 'kuch', 'बहुत': 'bahut', 'अपना': 'apna', 'अपने': 'apne', 'अपनी': 'apni', 'थोड़ा': 'thoda',
  'थोड़ी': 'thodi', 'थोड़े': 'thode', 'तोड़ा': 'thoda', 'सा': 'sa', 'सी': 'si', 'था': 'tha', 'थी': 'thi', 'थे': 'the', 'एक': 'ek', 'मेरे': 'mere',
  'मेरा': 'mera', 'मेरी': 'meri', 'मुझे': 'mujhe', 'मुझको': 'mujhko', 'तुम': 'tum', 'आप': 'aap', 'हम': 'hum', 'क्यों': 'kyu', 'क्यूँ': 'kyu',
  'कैसे': 'kaise', 'कैसा': 'kaisa', 'जब': 'jab', 'तब': 'tab', 'अब': 'ab', 'सब': 'sab', 'लोग': 'log', 'बात': 'baat', 'कर': 'kar', 'करके': 'karke',
  'करना': 'karna', 'करते': 'karte', 'करता': 'karta', 'जाता': 'jata', 'जाती': 'jati', 'जाते': 'jate', 'होता': 'hota', 'होती': 'hoti', 'होते': 'hote',
  'वक्त': 'waqt', 'वक़्त': 'waqt', 'समय': 'samay', 'लिए': 'liye', 'साथ': 'saath', 'फिर': 'phir', 'यार': 'yaar', 'चलो': 'chalo', 'अच्छा': 'accha',
  'ना': 'na', 'हाँ': 'haan', 'हां': 'haan', 'मतलब': 'matlab', 'लेकिन': 'lekin', 'बस': 'bas', 'ही': 'hi', 'जो': 'jo', 'वाला': 'wala', 'वाली': 'wali',
  'वाले': 'wale', 'रहा': 'raha', 'रही': 'rahi', 'रहे': 'rahe', 'गया': 'gaya', 'गई': 'gayi', 'दिया': 'diya', 'लिया': 'liya', 'कामों': 'kaamo',
  'काम': 'kaam', 'रिफ्रेश': 'refresh', 'वीडियो': 'video', 'वीडियोज': 'videos', 'क्रिएटिव': 'creative', 'क्रेटिफ': 'creative',
};
const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh',
  'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l',
  'ळ': 'l', 'ऱ': 'r', 'ऩ': 'n', 'ऴ': 'l', 'व': 'w', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
};
const NUKTA = {
  'क': 'q', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'd', 'ढ': 'dh', 'फ': 'f',
};
const VOWELS = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ॲ': 'a', 'ऍ': 'e',
};
const SIGNS = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e', 'ॆ': 'e', 'ॊ': 'o',
};
Object.assign(USUAL, {                                                      // often said in reels, and not spelled well by the rules
  'लाइक': 'like', 'शेयर': 'share', 'सब्सक्राइब': 'subscribe', 'चैनल': 'channel', 'फॉलो': 'follow', 'कमेंट': 'comment', 'इंस्टाग्राम': 'instagram', 'यूट्यूब': 'youtube',
  'फोन': 'phone', 'फ़ोन': 'phone', 'मोबाइल': 'mobile', 'अच्छी': 'acchi', 'अच्छे': 'acche', 'दोस्तों': 'doston', 'दोस्तो': 'doston', 'गाँव': 'gaon', 'गांव': 'gaon', 'गाव': 'gaon', 'हज़रत': 'hazrat', 'हजरत': 'hazrat',
  'अल्लाह': 'allah', 'इंशाअल्लाह': 'inshallah', 'इंशाल्लाह': 'inshallah', 'अलहम्दुलिल्लाह': 'alhamdulillah', 'सुभानअल्लाह': 'subhanallah', 'अस्सलामु': 'assalamu', 'असलामु': 'assalamu', 'असलामो': 'assalamu', 'अलैकुम': 'alaikum', 'अलेकुम': 'alaikum',
});
const DEV = /\p{Script=Devanagari}/u;
const shell = (w) => w.match(/^([^\p{L}\p{M}\p{N}]*)(.*?)([^\p{L}\p{M}\p{N}]*)$/su).slice(1);   // marks before, word, marks after

function spell(word) {
  const units = [];                                                        // [consonant, vowel, vowel is only implied, nasal]
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (CONS[ch]) {
      let c = CONS[ch];
      if (word[i + 1] === '़') { c = NUKTA[ch] || c; i++; }
      const next = word[i + 1];
      if (SIGNS[next]) { units.push([c, SIGNS[next], false]); i++; }
      else if (next === '्') { units.push([c, '', false]); i++; }
      else units.push([c, 'a', true]);
    } else if (VOWELS[ch] || SIGNS[ch]) units.push(['', VOWELS[ch] || SIGNS[ch], false]);
    else if (ch === 'ं' || ch === 'ँ') { if (units.length) units[units.length - 1][3] = true; else units.push(['', '', false, true]); }
    else if (ch === 'ः') units.push(['', 'h', false]);
    else if (!'़\u200c\u200d'.includes(ch)) units.push([ch, '', false]);
  }
  const last = units.length - 1;
  if (last < 0) return '';
  // The implied "a" is not said at the end of a word, nor between two sounded syllables (apana is apna).
  if (last && units[last][2] && !units[last][3]) units[last][1] = '';
  for (let k = 1; k < last; k++) if (units[k][2] && !units[k][3] && units[k - 1][1] && units[k + 1][0] && units[k + 1][1]) units[k][1] = '';
  const s = units.map(([c, v, , nasal], k) => {
    if (c === 'w' && /^[ie]/.test(v)) c = 'v';
    if (k === last) v = { aa: 'a', ee: 'i', oo: 'u' }[v] || v; else if (k && v === 'aa') v = 'a'; else if (v === 'oo') v = 'u';
    if (nasal) v += /^[pb]/.test(units[k + 1]?.[0] || '') ? 'm' : k === last && /^[uo]$/.test(v) ? '' : 'n';
    return c + v;
  }).join('');
  return s.replace(/ph$/, 'f');
}
/** One word in English letters. Words that already are stay as they are. */
export function roman(token) {
  const [a, w, b] = shell(token), digits = (s) => s.replace(/[०-९]/g, (d) => '०१२३४५६७८९'.indexOf(d)).replace(/[।॥]/g, '.');
  return digits(a) + (DEV.test(w) ? USUAL[w] || digits(w).split(/(\d+)/).map((p) => (DEV.test(p) ? spell(p) : p)).join('') : w) + digits(b);
}

/** How a word sounds, roughly, so that "sallalahu" and "sallallahu" count as the same. */
export function skeleton(token) {
  return roman(token).toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '')
    .replace(/aa/g, 'a').replace(/ee|y$/g, 'i').replace(/oo/g, 'u').replace(/ph/g, 'f').replace(/w/g, 'v').replace(/z/g, 'j').replace(/q/g, 'k')
    .replace(/c(?!h)/g, 'k').replace(/([bcdgjkt])h/g, '$1').replace(/(.)\1+/g, '$1').replace(/(?<=.)[ah]$/, '');
}
/** 1 for the same sound, 0 for nothing in common. */
export function alike(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let k = 1; k <= b.length; k++) next[k] = Math.min(row[k] + 1, next[k - 1] + 1, row[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

/**
 * Compares one heard sentence with the script and takes over the script's words where both say the same.
 * heard: [{text, from, to}]. script: every word of the script. Words said differently stay as they were heard.
 * Words taken from the script are marked, with `was` telling what was heard when that did not sound the same.
 */
export function followScript(heard, script) {
  const n = heard.length, m = script.length, H = heard.map((w) => skeleton(w.text)), W = script.map(skeleton);
  const at = (i, j) => i * (m + 1) + j, score = new Float64Array((n + 1) * (m + 1)), step = new Uint8Array(score.length);
  const MISS = -0.45, moves = [[0, 0], [1, 1], [1, 0], [0, 1], [1, 2], [2, 1], [1, 3], [3, 1]];
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      let best = -1e9, how = 0;
      for (let s = 1; s < moves.length; s++) {
        const [a, b] = moves[s];
        if (a > i || b > j) continue;
        let v = MISS;
        if (a && b) {
          const like = alike(H.slice(i - a, i).join(''), W.slice(j - b, j).join(''));
          if (a + b > 2 && like < 0.8) continue;                          // words joined or split must really sound the same
          v = (like * 2 - 1.1) * Math.max(a, b);
        }
        if (score[at(i - a, j - b)] + v > best) { best = score[at(i - a, j - b)] + v; how = s; }
      }
      score[at(i, j)] = best; step[at(i, j)] = how;
    }
  }
  let end = 0;
  for (let j = 1; j <= m; j++) if (score[at(n, j)] > score[at(n, end)]) end = j;
  const path = [];
  for (let i = n, j = end; i > 0;) { const [a, b] = moves[step[at(i, j)]]; path.unshift({ i: i - a, a, j: j - b, b, like: a && b ? alike(H.slice(i - a, i).join(''), W.slice(j - b, j).join('')) : 0 }); i -= a; j -= b; }
  const sure = path.map((p) => p.a && p.b && p.like >= 0.6), agreed = path.reduce((s, p, k) => s + (sure[k] ? p.a : 0), 0);
  const longest = sure.reduce(([best, run], yes) => (yes ? [Math.max(best, run + 1), run + 1] : [best, 0]), [0, 0])[0];
  if (longest < 5 && agreed < Math.max(2, n * 0.5)) return { words: heard, used: false };   // this sentence is not from the script
  const between = (k) => sure.slice(0, k).includes(true) && sure.slice(k + 1).includes(true);
  const words = [], letters = heard.reduce((s, w) => s + w.text.length, 0);
  const pace = (heard[n - 1].to - heard[0].from) / letters;                // seconds for a letter
  const place = (list, from, to, was) => {
    const all = list.reduce((s, t) => s + t.length, 0);
    let at = from;
    for (const t of list) { const len = (to - from) * t.length / all; words.push({ text: t, from: at, to: at + len, script: true, was }); at += len; }
  };
  path.forEach((p, k) => {
    const mine = heard.slice(p.i, p.i + p.a), theirs = script.slice(p.j, p.j + p.b);
    if (!p.a) {                                                            // in the script but not heard: only if there was time to say it
      const prev = words[words.length - 1], next = heard[p.i];
      const said = (step) => { let q = k + step; while (path[q] && !path[q].a) q += step; return sure[q]; };
      if (!prev || !next || !said(-1) || !said(1)) return;                 // both words next to it must be from the script
      const spare = next.to - prev.from - (prev.text.length + next.text.length) * pace;
      if (spare > theirs[0].length * pace * 0.7) {
        const len = theirs[0].length * pace, cut = Math.max(prev.from + prev.text.length * pace * 0.8, next.from - len);
        prev.to = Math.min(prev.to, cut); words.push({ text: theirs[0], from: cut, to: Math.max(cut + 0.04, next.from), script: true });
      }
      return;
    }
    const long = Math.max(...mine.map((w) => w.text.length)) > 3;
    if (!p.b || !(p.like >= 0.6 || (between(k) && p.like >= 0.3 && long))) return words.push(...mine);
    place(theirs, mine[0].from, mine[p.a - 1].to, p.like < 0.6 ? mine.map((w) => w.text).join(' ') : undefined);
  });
  return { words, used: true };
}

/**
 * words: everything that was heard, changed in place. takes: where each script line fits the sound (matchScript).
 * A line replaces the words heard in its place when they sound like it.
 */
export function takeOver(words, takes, lines) {
  for (const t of takes) {
    if (t.part < 0.8) continue;
    const inside = (w) => { const mid = (w.from + w.to) / 2; return mid > t.from - 0.05 && mid < t.to + 0.05; };
    let from = words.findIndex(inside), to = words.findLastIndex(inside) + 1;
    if (from < 0) continue;
    const said = wordsOf(lines[t.line]), wanted = said.map(skeleton).join(''), like = (a, b) => alike(words.slice(a, b).map((w) => skeleton(w.text)).join(''), wanted);
    let best = like(from, to);
    for (const [a, b] of [[-1, 0], [1, 0], [0, 1], [0, -1]]) {              // the edges can be a word or two off
      for (let n = 0; n < 2; n++) {
        const x = from + a, y = to + b;
        if (x < 0 || y > words.length || x >= y || like(x, y) <= best) break;
        from = x; to = y; best = like(x, y);
      }
    }
    const old = words.slice(from, to);
    if (best < 0.55 || old.map((w) => w.text).join(' ') === said.join(' ')) continue;
    const start = old[0].from, end = Math.max(old[old.length - 1].to, start + 0.05 * said.length), times = new Map(t.words.map(([k, a, b]) => [k, [a, b]]));
    let at = start;
    const fresh = said.map((text, k) => {
      const [a, b] = times.get(k) || [at, at + 0.05], f = Math.min(end - 0.04, Math.max(at, k ? a : start)), e = Math.min(end, Math.max(f + 0.04, b));
      at = e;
      return { text, from: f, to: k === said.length - 1 ? end : e, script: true };
    });
    if (from && !words[from - 1].last) words[from - 1].last = true;
    fresh[fresh.length - 1].last = true;
    words.splice(from, to - from, ...fresh);
  }
}

/** Puts a corrected line in place of a line. Words that stay keep their timing; new ones share the time in between. */
export function retype(old, text) {
  const next = wordsOf(text), n = old.length, m = next.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = old[i].text === next[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const same = [];                                                         // [old word, new word] pairs that did not change
  for (let i = 0, j = 0; i < n && j < m;) if (old[i].text === next[j]) same.push([i++, j++]); else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  const words = [], changed = [], left = old.map((w) => ({ ...w }));
  let i = 0, j = 0;
  for (const [a, b] of [...same, [n, m]]) {
    const gone = left.slice(i, a), fresh = next.slice(j, b);
    if (gone.length === fresh.length) gone.forEach((w, k) => { words.push({ ...w, text: fresh[k], was: i + k }); changed.push([w.text, fresh[k]]); });
    else if (fresh.length) {
      const prev = words[words.length - 1], after = left[a], all = fresh.join('').length;
      let from = gone[0]?.from ?? prev?.to ?? left[0].from, to = gone[gone.length - 1]?.to ?? after?.from ?? left[n - 1].to;
      if (to - from < 0.1 * fresh.length) {                                // no gap here: share the time of a word next to it
        if (prev) { from = prev.from + (to - prev.from) * prev.text.length / (prev.text.length + all); prev.to = from; }
        else if (after) { to = after.from + (after.to - after.from) * all / (after.text.length + all); after.from = to; }
      }
      let at = from;
      for (const t of fresh) { const len = (to - from) * t.length / all; words.push({ text: t, from: at, to: at + len, was: -1 }); at += len; }
    }
    if (a < n) words.push({ ...left[a], was: a });
    i = a + 1; j = b + 1;
  }
  return { words, changed };
}

const PLAIN = new Set('and is of you that this for with was it have not my your they we what from by will if can so but there when all'.split(' '));
/** Is this text English, and not Kokni or Hindi in English letters? */
export function isEnglish(text) {
  const words = text.toLowerCase().match(/[a-z']+/g) || [];
  return words.length > 0 && words.filter((w) => PLAIN.has(w)).length / words.length > 0.12;
}

/** The engine can get stuck saying one thing over and over; that is not speech, so only the first one stays. Nor are notes like [Music]. */
export function unstick(text) {
  return text.replace(/[[(*♪][^\])*♪]*[\])*♪]?/gu, ' ').replace(/(?<!\S)(\S+(?:\s+\S+){0,3}?)(?:\s+\1){3,}(?!\S)/gu, '$1');
}

/** pauses: [{at, length}], where pauses were cut out of the sound. How long was the silence before word k? */
const silence = (words, k, pauses) => pauses.reduce((s, p) => (p.at > (words[k - 1].from + words[k - 1].to) / 2 && p.at < (words[k].from + words[k].to) / 2 ? Math.max(s, p.length) : s), words[k].from - words[k - 1].to);
/** One line for each sentence. Where nothing marks the end of a sentence, a pause of over half a second does. Those longer than about 16 words are split at their longest pauses, so they stay easy to read and correct. */
export function splitLines(words, pauses = [], most = 16) {
  const end = words.findIndex((w, k) => k > 0 && k < words.length - 1 && /[.?!]['"”’)]*$/.test(w.text));   // the script may bring full stops along
  if (end >= 0) return [...splitLines(words.slice(0, end + 1), pauses, most), ...splitLines(words.slice(end + 1), pauses, most)];
  let cut = words.length >> 1, best = -1, longest = 0;
  for (let k = 3; k <= words.length - 3; k++) {
    const quiet = silence(words, k, pauses), gap = Math.min(1, quiet) + (/[,;:]$/.test(words[k - 1].text) ? 0.3 : 0) - Math.abs(k - words.length / 2) * 0.01;
    if (gap > best) { best = gap; cut = k; longest = quiet; }
  }
  if (words.length <= most && (longest < 0.55 || words.some((w) => /[.?!]$/.test(w.text)))) return [words];
  return [...splitLines(words.slice(0, cut), pauses, most), ...splitLines(words.slice(cut), pauses, most)];
}

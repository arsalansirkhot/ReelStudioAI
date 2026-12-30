// node mobile/tests/dsp.test.mjs
import assert from 'node:assert/strict';
import * as D from '../web/dsp.js';
import * as F from '../web/frame.js';
import * as S from '../web/script.js';
import * as W from '../web/transcript.js';
const turnedSize = F.turned({ width: 1920, height: 1080 }, 1);
assert.deepEqual(turnedSize, { width: 1080, height: 1920 }); assert.deepEqual(F.outputSize(turnedSize, 720), [720, 1280]);
const R = D.RATE, near = (a, b, e = 0.05) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
const tone = (sec, amp, f = 300) => Float32Array.from({ length: sec * R }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / R));
const cat = (...p) => { const o = new Float32Array(p.reduce((s, x) => s + x.length, 0)); let k = 0; for (const x of p) { o.set(x, k); k += x.length; } return o; };

const x = cat(tone(1, 0.3), tone(1, 0.0005), tone(2, 0.3), tone(0.2, 0.0005), tone(1, 0.3));
const keep = D.computeKeep(D.levels(x), 5.2, D.CUT_PRESETS.Tight);
assert.equal(keep.length, 2); near(keep[0][1], 1.08); near(keep[1][0], 1.92); near(keep[1][1], 5.2);
const s = D.snapKeep(keep, 30, 5.2);
for (const [a, b] of s) { near(a * 30, Math.round(a * 30), 1e-6); near(b * 30, Math.round(b * 30), 1e-6); }
assert.equal(D.cutAudio(x, s).length, Math.round(D.totalOf(s) * R));
near(D.srcToOut(D.outToSrc(2.5, s), s), 2.5, 1e-9); near(D.srcToOut(1.5, s), s[0][1], 1e-9);
assert.deepEqual(D.subtract([[0, 10]], [[2, 3], [9, 12]]), [[0, 2], [3, 9]]);
assert.deepEqual(D.addPart([[1, 2], [8, 9]], [2.2, 3], [[0, 10]]), [[1, 3], [8, 9]]); assert.deepEqual(D.addPart([], [1.2, 9.8], [[1, 10]]), [[1, 10]]); assert.deepEqual(D.addPart([[1, 2]], [6, 7], [[0, 2.1], [5.9, 10]]), [[1, 7]]);
assert.equal(F.filterAt([[1, 2]], 1.5), 'grayscale(1) contrast(1.08)'); assert.equal(F.filterAt([[1, 2]], 2), '');
assert.equal(D.sentenceSpans([[0, 3], [3.3, 5], [7, 10]]).length, 2);
assert.equal(D.sentenceSpans([[0, 6], [6.3, 12], [12.5, 18]]).length, 3);
const plan = [{ from: 1, to: 3, amount: 0.2 }];
assert.equal(D.zoomAt(plan, 0.5, 'slow'), 1); near(D.zoomAt(plan, 2, 'smooth'), 1.2, 1e-9); near(D.zoomAt(plan, 1, 'smooth'), 1, 1e-9); near(D.zoomAt(plan, 1, 'instant'), 1.2, 1e-9);
near(D.zoomAt(plan, 1, 'slow'), 1, 1e-9); near(D.zoomAt(plan, 2, 'slow'), 1.1, 1e-9); near(D.zoomAt(plan, 2.9999, 'slow'), 1.2, 1e-3);
near(D.loudness(tone(5, 0.1, 997)), -20, 0.2);           // BS.1770: a stereo 997 Hz sine at -20 dBFS peak reads -20 LUFS
near(D.loudness(D.finishVoice(tone(5, 0.02))), -14, 0.5);
assert.deepEqual(S.sentences('Hello there. How are you?\n\n1.\nयहाँ खाना अच्छा है। चलो जाते हैं'), ['Hello there.', 'How are you?', '1.', 'यहाँ खाना अच्छा है।', 'चलो जाते हैं']);
assert.equal(S.toDevanagari('khana accha hai, bhai'), 'खना अच्छा है, भै');
for (const shape of ['9:16', '4:5', '1:1', '16:9']) for (const fill of [true, false]) {
  const src = { width: 1080, height: 1920 }, [w, h] = F.outputSize(src, 1080, shape, fill), p = F.place(src, shape, fill, 0.5);
  near(w / h, F.SHAPES[shape], 0.01); near((p.w * w) / (p.h * h), 1080 / 1920, 0.01);   // right shape, picture not stretched
}
console.log('ok');
{
  const T = await import('../web/text.js');
  const script = { lines: ["Horse's legs sank into the sand."], takes: [{ line: 0, from: 1, to: 4, words: [[0, 1, 1.5], [1, 1.5, 2], [2, 2, 2.5], [3, 2.5, 3], [4, 3, 3.4], [5, 3.4, 4]] }] };
  const kept = [[0.9, 2.6], [2.9, 4.1]], key = (k) => T.wordKey(script, 0, k);
  const subs = T.subtitlePlan(script, kept, { count: 3, plain: true });
  assert.deepEqual(subs.map((s) => s.text), ["horse's legs sank", 'the sand']);      // "into" was cut out of the video
  near(subs[0].from, 0.1); near(subs[1].from, 1.8);
  const p = T.punchPlan(script, kept, [key(0), key(1), key(2), key(5)], { [key(5)]: { x: 0.2, y: 0.2 } }, { x: 0.5, y: 0.33 });
  assert.deepEqual(p.map((q) => q.text), ["HORSE'S LEGS SANK", 'SAND']);
  assert.deepEqual(p.map((q) => q.at.x), [0.5, 0.2]);
  // Moved and stretched by hand on the timeline
  const total = 2.9, one = subs[1], hold = (changed) => Object.fromEntries(Object.entries(changed).map(([id, [a, b]]) => [id, [D.outToSrc(a, kept), D.outToSrc(b - 1e-3, kept) + 1e-3]]));
  const again = (times) => T.subtitlePlan(script, kept, { count: 3, plain: true, times });
  const early = again(hold(T.shift(subs, one.id, 'from', -0.5, total)));             // the one before makes room
  near(early[1].from, 1.3); near(early[0].to, 1.3); near(early[1].to, one.to);
  const far = again(hold(T.shift(subs, one.id, 'move', -9, total)));                 // but never disappears
  near(far[0].to - far[0].from, 0.2); near(far[1].to - far[1].from, one.to - one.from);
  const long = again(hold(T.shift(subs, subs[0].id, 'to', 9, total)));
  assert.equal(long.length, 2); near(long[1].to - long[1].from, 0.2);
  const less = again(hold(T.shift(subs, one.id, 'to', -9, total)));
  near(less[1].to - less[1].from, 0.2); near(less[0].to, subs[0].to);
  const cutLater = T.subtitlePlan(script, [[0.9, 1.6], [1.7, 2.6], [2.9, 4.1]], { count: 3, plain: true, times: hold(T.shift(subs, one.id, 'from', -0.5, total)) });
  near(cutLater.at(-1).from, 1.2);                                                   // later cuts do not shift it against the picture
  const title = { text: ' Hello ', from: 0, seconds: 3 }, when = (t, all) => { const p = T.titlePlan({ ...title, ...t }, all); return p && [p.from, p.to]; };
  assert.deepEqual([when({}, 10), when({ seconds: null }, 10), when({}, 2), when({ from: 9 }, 5), when({ text: ' \n' }, 10)], [[0, 3], [0, 10], [0, 2], [4.5, 5], null]);   // it stays inside the video
}
console.log('text ok');
{
  const a = Float32Array.from({ length: 2 * R }, () => Math.random() - 0.5), late = new Float32Array(a.length);
  const soft = a.map((v, i) => 0.6 * v + 0.4 * (a[i - 1] || 0));
  late.set(soft.subarray(0, -20), 20);
  const part = a.map((v, i) => 0.7 * v + 0.3 * (a[i - 9] || 0));
  assert.ok([a, part].includes(D.toMono(a, part)));                        // alike but not the same: one microphone
  near(D.toMono(a, a)[100], a[100], 1e-6); near(D.toMono(a, new Float32Array(a.length))[100], a[100] / 2, 1e-6);
  assert.equal(D.peaks(a).length, 400);
  // With an engine that changes nothing, cleaning must give the recording back.
  let q = [new Float32Array(480), new Float32Array(480), new Float32Array(480)];
  const same = { frameLength: 480, process: (f) => { q.push(Float32Array.from(f)); return q.shift(); } };
  const x = tone(2, 0.2, 440), y = D.denoise(x, same, D.CLEANING.natural), ref = D.highpass(D.highpass(Float32Array.from(x), 65), 65);
  let worst = 0;
  for (let i = R / 2; i < R * 1.5; i++) worst = Math.max(worst, Math.abs(y[i] - ref[i]));
  assert.ok(worst < 1e-3, `cleaning changed the sound by ${worst}`);
}
{ // tap to select: talking at 1 to 3 s and 3.4 to 5 s, then 12 s that only dips a little at 12 s
  const db = new Float32Array(50 * 20).fill(-70), talk = (a, b) => db.fill(-20, a * 50, b * 50);
  talk(1, 3); talk(3.4, 5); talk(6, 18); db.fill(-36, 12 * 50, 12 * 50 + 10);
  const at = (t) => D.talkAt(db, 20, t)?.map((x) => +x.toFixed(2));
  assert.deepEqual(at(2), [0.95, 3.05]); assert.deepEqual(at(4), [3.35, 5.05]); assert.equal(at(5.6), undefined); assert.equal(D.talkAt(db, 20, 19), null);
  assert.deepEqual(at(8), [5.95, 12.05]); assert.deepEqual(at(14), [12.15, 18.05]);
}
console.log('cleaning ok');

{
  assert.equal('अपना काम करना है, नहीं तो वीडियो गिरता है।'.split(' ').map(W.roman).join(' '), 'apna kaam karna hai, nahi to video girta hai.');
  assert.equal(W.unstick('haan bas ek ek baat baat baat baat baat hai'), 'haan bas ek ek baat hai');
  const said = (t, d = 0.3) => t.split(' ').map((text, k) => ({ text, from: k * d, to: (k + 1) * d })), txt = (ws) => ws.map((w) => w.text).join(' ');
  const script = "Good evening. Hazrat Suraqa bin Malik radiallahu anhu chased the Prophet sallallahu alaihi wasallam, greedy for the reward. Then he left.".split(' ');
  let r = W.followScript(said('Hazrat Suraka bin Malik radi allahu anhu quickly chased the Prophet sallallahu alayhi wa sallam greedy for big reward'), script);
  assert.equal(txt(r.words), 'Hazrat Suraqa bin Malik radiallahu anhu quickly chased the Prophet sallallahu alaihi wasallam, greedy for big reward.');
  assert.ok(r.words.every((w, k) => w.to > w.from && (!k || w.from >= r.words[k - 1].from)));
  r = W.followScript(said('something else that nobody wrote down before'), script); assert.equal(r.used, false);
  const old = said('kal hum gao gaye the');
  let e = W.retype(old, 'kal hum gaon gaye the'); assert.deepEqual(e.changed, [['gao', 'gaon']]); near(e.words[2].from, 0.6);
  e = W.retype(old, 'kal hum sab gaon gaye'); assert.equal(txt(e.words), 'kal hum sab gaon gaye'); near(e.words[4].from, 0.9);
  assert.deepEqual(e.words.map((w) => w.was), [0, 1, -1, -1, 3]);
  e = W.retype(old, 'kal hum bhi gao gaye the'); assert.ok(e.words.every((w, k) => w.to > w.from && (!k || w.from >= e.words[k - 1].to - 1e-9)));
  // New words never land in a part that was cut out, where they would not be shown
  const keep = [[0, 0.62], [2, 3]], gap = [{ text: 'kal', from: 0, to: 0.3 }, { text: 'hum', from: 0.3, to: 0.6 }, { text: 'gele', from: 2.1, to: 2.4 }], lies = (w, k) => k.some(([a, b]) => w.from >= a - 1e-9 && w.to <= b + 1e-9 && w.to > w.from);
  for (const t of ['kal hum sagle jan gele', 'kal hum sagle gele', 'sagle kal hum gele', 'kal hum gele sagle jan', 'kal amhi sagle ithe tithe gele', 'nava']) {
    e = W.retype(gap, t, keep); assert.equal(txt(e.words), t);
    assert.ok(e.words.every((w, k) => lies(w, keep) && (!k || w.from >= e.words[k - 1].to - 1e-9)), `${t}: ${JSON.stringify(e.words)}`);
  }
  e = W.retype(gap, 'kal hum sagle gele', [[10, 11]]); assert.equal(txt(e.words), 'kal hum sagle gele');   // the whole line is cut out
  assert.equal(W.splitLines(said('a b c d e f g h i j k l m n o p q r s t')).flat().length, 20);
  const db = new Float32Array(50 * 60).fill(-20); for (let k = 0; k < 12; k++) db.fill(-60, k * 250 + 200, k * 250 + 225);
  const ps = D.pieces(db, 60); assert.ok(ps.every(([a, b]) => b - a <= 20 && b > a) && ps[ps.length - 1][1] === 60);
  assert.ok(ps.slice(0, -1).every(([, b]) => db[Math.round(b * 50)] === -60));
  assert.equal(D.to16k(tone(1, 0.5, 440)).length, 16000); assert.ok(Math.max(...D.to16k(tone(1, 0.5, 440)).slice(100, 900)) > 15500); assert.ok(Math.max(...D.to16k(tone(1, 0.5, 12000)).slice(100, 900)) < 200);
  assert.ok(W.isEnglish('If you have a position, the team should work with you.'));
  assert.ok(!W.isEnglish('Khara leader to zo kaamaat sagiyaanchya barobar asta, pan to kay bolat nahi.'));
  assert.equal(W.unstick('[Music] share share share share share it').trim(), 'share it');
  // The script helps with the spelling only. What was said more, said twice or left out stays as it was said
  const lines2 = 'Amcha gaon darya chya kinari ahe. Tithe khup nariyal ani aambe miltat.'.split(' ');
  const spelled = (t) => { const h = said(t), r = W.spellFromScript(h, lines2); assert.ok(r.every((w, k) => w.to > w.from && (!k || w.from >= r[k - 1].from))); return txt(r); };
  assert.equal(spelled('aamcha gaon daryachya kinari aahe'), 'Amcha gaon darya chya kinari ahe.');
  assert.equal(spelled('aamcha gaon mothya daryachya kinari aahe bagha mitrano'), 'Amcha gaon mothya darya chya kinari ahe. bagha mitrano');
  assert.equal(spelled('aamcha gaon daryachya kinari aahe aamcha gaon daryachya kinari aahe').toLowerCase().replace(' aamcha', ' amcha'), 'amcha gaon darya chya kinari ahe. amcha gaon darya chya kinari ahe.');
  assert.equal(spelled('tithe nariyal miltat'), 'Tithe nariyal miltat.');
  assert.equal(spelled('aaj mala khup bhuk laagli mhanun jevlo'), 'aaj mala khup bhuk laagli mhanun jevlo');
}
{
  const M = await import('../web/words.js');
  const file = { profiles: { Kokni: { projects: { a: { text: 'Aamchya gaavan khoop zaada hayt. gaavan', pairs: { 'gaon\tgaavan': 2, 'main\tmi': 1, 'main\tmain': 3, 'rajwada\tJannat manda': 1 } } }, manual: { 'आहे': 'haay' }, blocked_keys: [], extra_words: 'Dapoli' }, Hindi: {} } };
  const { kokni, hindi } = M.readDesktop(JSON.stringify(file));
  assert.deepEqual(kokni.fixes, { gaon: 'gaavan', rajwada: 'Jannat manda', 'आहे': 'haay' }); assert.equal(hindi.reels, 0);
  assert.equal(M.mySpelling('खूप,', kokni.usual), 'khoop,'); assert.equal(M.mySpelling('डापोली', kokni.usual), 'Dapoli'); assert.equal(M.mySpelling('video', kokni.usual), 'video');
  const fixed = M.useFixes([{ text: 'aahe', raw: 'आहे', from: 0, to: 1 }, { text: 'rajwada.', from: 1, to: 2 }, { text: 'gaon', script: true, from: 2, to: 3 }, { text: 'mi', from: 3, to: 4 }], kokni.fixes);
  assert.deepEqual(fixed.map((w) => w.text), ['haay', 'Jannat', 'manda.', 'gaon', 'mi']); near(fixed[2].to, 2);
  assert.throws(() => M.readDesktop('{}'));
  // What a corrected line teaches comes back the next time the engine writes the same words
  const heard = ['तुम्हाला', 'टेबल', 'पाणी', 'राज', 'वाडा', null], none = { usual: {}, fixes: {} };
  const taught = M.lessons(heard, 'Tumalaa table paani rajwada gaon.', none);
  assert.deepEqual(taught, { 'तुम्हाला': 'tumalaa', 'राज वाडा': 'rajwada' });
  const again = heard.slice(0, 5), eng = M.englishIn(again);
  assert.equal(M.useFixes(again.map((t, i) => ({ text: M.mySpelling(t, {}, eng[i]), raw: t, from: i, to: i + 1 })), taught).map((w) => w.text).join(' '), 'tumalaa table paani rajwada');
  assert.deepEqual(M.lessons(['ताईचा', 'हो', 'टेबल'], 'tai chhay ho table', { usual: {}, fixes: { 'ताईचा': 'tai cha' } }), { 'ताईचा': 'tai chhay' });
  assert.deepEqual(M.lessons(['हो', null, 'गाव'], 'ho mazha gaav', none), { 'गाव': 'gaav' });
  assert.equal(M.mySpelling('सुऱ्या', {}), 'surya');
  assert.deepEqual(M.lessons(again, 'tumalaa table paani rajwada', { usual: {}, fixes: taught }), {});
  assert.deepEqual(M.englishIn('दिस इज द टाइम'.split(' ')), ['this', 'is', 'the', 'time']); assert.equal(M.englishIn(['इज', 'गाव', 'मदी'])[0], undefined);
  assert.equal(M.tidy('गोोल हिं्मत'), 'गोल हिंमत');
  const file2 = { app: 'MobileReelStudio', kokni: { taught: true, fixes: { a: 'b' }, usual: { x: 'y' }, reels: 1 }, hindi: { taught: true, fixes: {}, usual: {}, reels: 1 } };
  assert.equal(M.joinWords(M.readDesktop(JSON.stringify(file2)), M.readDesktop(JSON.stringify(file))).kokni.fixes.a, 'b');
  const X = await import('../web/text.js'), sub = X.subtitlePlan({ heard: true, lines: ['ek don teen'], takes: [{ line: 0, words: [[0, 1, 1.4], [1, 1.5, 2], [2, 2, 2.5]] }] }, [[0, 5]], { count: 4, plain: true })[0];
  assert.deepEqual([0.5, 1.2, 1.7, 2.1, 3].map((t) => X.saidAt(sub, t)), [-1, 0, 1, 2, -1]);
}
console.log('transcript ok');
{
  const M = await import('../web/music.js'), H = await import('../web/hook.js');
  // Voice for 3 s, a 3 s pause, voice again, then 2 s of outro
  const voice = cat(tone(3, 0.2, 400), tone(3, 0), tone(3, 0.2, 400)), song = () => M.evenOut([tone(4, 0.5, 700), tone(4, 0.5, 700)]);
  const rms = (a, from, to) => D.loudness(a.slice(from * R, to * R)), only = (out) => out.map((v, i) => v - (voice[i] || 0));
  for (const [level, under] of Object.entries(M.LEVELS)) {
    const [l] = M.mix(voice, 12, { sides: song(), level, repeat: true }, null), bed = only(l);
    assert.equal(l.length, 12 * R);
    near(rms(voice, 0, 9) - rms(bed, 0.8, 2.4), under, 1.5); near(rms(bed, 4, 5.4) - rms(bed, 0.8, 2.4), 7, 0.8);     // under the voice; up in the pause
    near(rms(bed, 10, 11.2) - rms(bed, 0.8, 2.4), 7, 0.8); assert.ok(Math.abs(bed[bed.length - 1]) < 0.001);           // and on the outro, with a soft end
  }
  assert.ok(Math.max(...only(M.mix(voice, 9, { sides: song(), level: 'soft', repeat: false }, null)[0]).slice(4.1 * R, 6 * R)) < 1e-6);   // not repeated
  const part = only(M.mix(voice, 12, { sides: song(), level: 'soft', repeat: true, from: 2, to: 9 }, null)[0]), top = (x, y) => part.slice(x * R, y * R).reduce((m, v) => Math.max(m, Math.abs(v)), 0);   // trimmed: heard only in its part, with soft ends
  assert.ok(top(0, 2) < 1e-6 && top(9.001, 12) < 1e-6 && top(2.5, 8) > 0.01 && Math.abs(part[2 * R + 5]) < 1e-3 && Math.abs(part[9 * R - 5]) < 1e-3);
  assert.deepEqual(M.mix(voice, 12, { sides: song(), level: 'soft', repeat: true, from: 0, to: 12 }, null)[0], M.mix(voice, 12, { sides: song(), level: 'soft', repeat: true }, null)[0]);
  const plain = M.mix(voice, 9, null, null); assert.deepEqual(plain[0], voice); assert.equal(plain[0], plain[1]);
  const alone = M.mix(tone(5, 0), 5, { sides: song(), level: 'soft', repeat: true }, null)[0]; near(D.loudness(alone), -16, 1);
  M.useShutter(Buffer.from(new Int16Array([16384, -16384, 0, 8192]).buffer).toString('base64'));
  assert.deepEqual(M.hookSound('shutter').map((x) => [...x]), [[0.5, 0], [-0.5, 0.25]]);                                  // the desktop's own one, as it is
  assert.deepEqual(M.mix(new Float32Array(4), 0, null, { sides: M.hookSound('shutter'), at: 0, volume: 0.5 }).map((x) => [...x]), [[0.25, 0, 0, 0], [-0.25, 0.125, 0, 0]]);
  const loud = M.mix(tone(1, 0.97), 1, null, { sides: M.hookSound('shutter'), at: 0.1, volume: 1 })[0]; assert.ok(loud.every((v) => Math.abs(v) <= 0.9801));
  const said = 'asa zala ki mi gavat gelo hoto tevha'.split(' ').map((text, k) => ({ text, from: 0.2 + k * 0.3, at: 5.2 + k * 0.3, group: 0 }));
  const phrases = H.introPhrases(said, 2.5, { '5.20': 'ek' });
  assert.deepEqual(phrases.map((p) => p.text), ['ek', 'mi gavat gelo', 'hoto tevha']); assert.equal(phrases[0].from, 0); assert.equal(phrases.at(-1).to, 2.5);
  assert.equal(H.typedPhrases('one two three four', 2).map((p) => p.text).join(' '), 'one two three four'); assert.deepEqual(H.typedPhrases('', 2), []);
  assert.equal(H.brightAt({ style: 'flash', speed: 1 }, 0), 0); assert.equal(H.brightAt({ style: 'flash', speed: 1 }, 0.3), 1);
}
console.log('hook, outro and music ok');
{
  const Y = await import('../web/steady.js'), w = 200, h = 120, n = 60;
  // A picture with detail, moved by a known shake: the tracker must find it, and the smooth way must stay inside the crop
  const seen = (x, y) => 128 + 50 * Math.sin(x / 7 + Math.sin(y / 11) * 2) + 50 * Math.cos(y / 6 + Math.sin(x / 13) * 2), at = (i) => [3 * Math.sin(i * 1.9) + i * 0.2, 2 * Math.cos(i * 2.3), 0.01 * Math.sin(i * 1.3)];
  const T = new Y.Tracker(w, h), moves = [];
  for (let i = 0; i < n; i++) {
    const [dx, dy, turn] = at(i), px = new Uint8ClampedArray(w * h * 4), c = Math.cos(turn), s = Math.sin(turn);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = x - w / 2 - dx, b = y - h / 2 - dy; px.fill(seen(c * a + s * b, c * b - s * a), 4 * (y * w + x), 4 * (y * w + x) + 3); }
    moves.push({ t: i / 30, ...T.next(px) });
  }
  let error = 0;
  for (let i = 1; i < n; i++) { assert.ok(!moves[i].cut); error += Math.abs(moves[i].move[2] - (at(i)[2] - at(i - 1)[2])) / (n - 1); }
  assert.ok(error < 0.0006, `turn off by ${error}`);
  const jump = (list) => list.slice(2).reduce((s, v, i) => s + Math.abs(v - 2 * list[i + 1] + list[i]), 0);
  for (const strength of Object.keys(Y.STRENGTHS)) {
    const p = Y.steadyPath(moves, w, h, strength), real = [], calm = [];
    let x = 0;
    moves.forEach((m, i) => { x += m.move[0]; real.push(x); calm.push(x + p.fix[4 * i] * w); assert.ok(Y.covers([p.fix[4 * i] * w, p.fix[4 * i + 1] * w, p.fix[4 * i + 2], p.fix[4 * i + 3]], p.zoom, w, h)); });
    assert.ok(jump(calm) < jump(real) * 0.1, `${strength}: ${jump(calm)} of ${jump(real)}`); assert.ok(p.zoom <= 1 / (1 - Y.STRENGTHS[strength].crop) + 1e-9);
  }
  const blank = new Y.Tracker(w, h); blank.next(new Uint8ClampedArray(w * h * 4)); assert.deepEqual(blank.next(new Uint8ClampedArray(w * h * 4)).move, [0, 0, 0, 0]);
  console.log('steady ok');
}

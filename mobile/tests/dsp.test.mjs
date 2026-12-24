// node mobile/tests/dsp.test.mjs
import assert from 'node:assert/strict';
import * as D from '../web/dsp.js';
import * as F from '../web/frame.js';
import * as S from '../web/script.js';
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
  const kept = [[0.9, 2.6], [2.9, 4.1]], key = (k) => T.wordKey(script.lines[0], k);
  const subs = T.subtitlePlan(script, kept, { count: 3, plain: true });
  assert.deepEqual(subs.map((s) => s.text), ["horse's legs sank", 'the sand']);      // "into" was cut out of the video
  near(subs[0].from, 0.1); near(subs[1].from, 1.8);
  const p = T.punchPlan(script, kept, [key(0), key(1), key(2), key(5)], { [key(5)]: { x: 0.2, y: 0.2 } }, { x: 0.5, y: 0.33 });
  assert.deepEqual(p.map((q) => q.text), ["HORSE'S LEGS SANK", 'SAND']);
  assert.deepEqual(p.map((q) => q.at.x), [0.5, 0.2]);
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
console.log('cleaning ok');

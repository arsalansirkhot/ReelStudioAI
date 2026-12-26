// node mobile/tests/vlog.test.mjs
import assert from 'node:assert/strict';
import { RATE, totalOf } from '../web/dsp.js';
import * as G from '../web/vlog.js';
const near = (a, b, e = 0.02) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`), parts = (list) => list.map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)]);

// Two talking clips and two with B-roll, on one line of time
const clips = [];
for (const [id, len] of [['one', 10], ['two', 7.5], ['sea', 8], ['sky', 3]]) { const from = G.nextFrom(clips); clips.push({ id, from, to: from + len }); }
assert.deepEqual(clips.map((c) => c.from), [0, 11, 20, 29]);
assert.equal(G.clipAt(clips, 12).id, 'two');

// The second clip first
const order = G.talking([{ id: 'two', talk: true }, { id: 'one', talk: true }, { id: 'sea', talk: false }], clips);
const talk = G.arrange([[0, 4], [5, 10], [11, 18.5]], order);
assert.deepEqual(talk, [[11, 18.5], [0, 4], [5, 10]]);

// B-roll on its own: before the first clip, inside a pause, and at the end
const alone = [{ id: 'a', src: 21, len: 2, at: 11 }, { id: 'b', src: 29, len: 1, at: 4.5 }, { id: 'c', src: 24, len: 2, at: null }];
const { keep, solo } = G.insertAlone(talk, alone, clips, order, 30);
assert.deepEqual(parts(keep), [[21, 23], [11, 18.5], [0, 4], [29, 30], [5, 10], [24, 26]]);
assert.deepEqual(solo.map((s) => [s.id, +s.from.toFixed(3), +s.to.toFixed(3)]), [['a', 0, 2], ['b', 13.5, 14.5], ['c', 19.5, 21.5]]);

// B-roll on top of the first clip's talking stops for the one on its own and goes on after it
const top = G.placeOver([{ id: 'o', src: 20, a: 3, b: 6 }], keep, solo, clips, 30);
assert.deepEqual(top.map((t) => [t.from, t.to, t.src].map((x) => +x.toFixed(2))), [[12.5, 13.5, 20], [14.5, 15.5, 21]]);
const shots = G.shotsOf(keep, top);
near(totalOf(shots), totalOf(keep), 1e-6);
assert.deepEqual(parts(shots), [[21, 23], [11, 18.5], [0, 3], [20, 21], [29, 30], [21, 22], [6, 10], [24, 26]]);
// It ends where its clip ends
near(G.placeOver([{ id: 'o', src: 30, a: 5, b: 10 }], talk, [], clips, 30)[0].to, 11.5 + 2);

// Its sound: alone at full, on top added to the talking
const pcm = new Float32Array(33 * RATE).fill(0.1).fill(0.4, 20 * RATE);
const out = G.vlogSound(pcm, pcm, keep, solo.map((s) => ({ ...s, gain: 1 })), top.map((t) => ({ ...t, gain: 0.25 }))), at = (t) => out[Math.round(t * RATE)];
near(at(1), 0.4, 1e-3); near(at(5), 0.1, 1e-3); near(at(13), 0.2, 1e-3); near(at(20), 0.4, 1e-3);
// Sentences for the zoom never run into B-roll or into another clip
for (const [a, b] of G.vlogSpans(G.runsOf(keep, solo, clips))) for (const edge of [2, 9.5, 13.5, 14.5, 19.5]) assert.ok(b <= edge + 1e-6 || a >= edge - 1e-6);
console.log('vlog ok');

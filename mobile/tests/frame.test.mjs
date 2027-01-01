// node mobile/tests/frame.test.mjs
import assert from 'node:assert/strict';
import { place, zoomRange } from '../web/frame.js';
const is = (p, x, y, w, h) => [p.x - x, p.y - y, p.w - w, p.h - h].forEach((d) => assert.ok(Math.abs(d) < 1e-9, JSON.stringify(p)));
const wide = { width: 1920, height: 1080 }, tall = { width: 1080, height: 1920 };

is(place(tall, 'original', true, 0.5), 0, 0, 1, 1);
is(place(tall, 'original', true, 0.5, { z: 2, x: 0, y: 1 }), 0, -1, 2, 2);
is(place(tall, 'original', true, 0.5, { z: 0.4, x: 0, y: 1 }), 0, 0, 1, 1);  // never smaller than the frame when the shape is the same
is(place(wide, '1:1', true, 0.5, { z: 1, x: 0.5, y: 0.5 }), ...Object.values(place(wide, '1:1', true, 0.5)));
is(place(wide, '1:1', true, 0.5, { z: 0.01, x: 0.5, y: 0 }), 0, 0, 1, 9 / 16);   // pinched small: all of it shows, here at the top
is(place(wide, '1:1', false, 0.5, { z: 16 / 9, x: 0, y: 0.5 }), 0, 0, 16 / 9, 1);
assert.deepEqual(zoomRange(tall, 'original', true), [1, 5]);
console.log('frame: ok');

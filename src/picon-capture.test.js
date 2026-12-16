import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapture, lightOf, sizeFor } from './picon-capture.js';
import { createPicons, keyOf } from './picons.js';

const tick = () => new Promise(r => setTimeout(r, 0));
function rig (light = 0.5) {
  const timers = []; const taken = [];
  const picons = createPicons({ backing: null });
  const cap = createCapture({ picons, take: async h => { taken.push(h.name); return { blob: 'b', picture: 'pic ' + h.name + taken.length, w: 4, h: 2, light: typeof light === 'function' ? light() : light }; }, setTimer: (fn, ms) => { const t = { fn, ms, on: true }; timers.push(t); return t; }, clearTimer: t => { t.on = false; } });
  const run = async ms => { for (const t of timers.filter(x => x.on && x.ms === ms)) { t.on = false; t.fn(); } await tick(); await tick(); };
  return { picons, cap, timers, taken, run };
}

test('how light a frame is, and the size a picture is kept at', () => {
  assert.equal(lightOf(new Uint8ClampedArray(64)), 0);
  assert.equal(lightOf(new Uint8ClampedArray(64).fill(255)), 1);
  assert.deepEqual([sizeFor(1920, 1080), sizeFor(1000, 1000), sizeFor(0, 0), sizeFor(4000, 100)], [[192, 108], [192, 192], [192, 108], [192, 48]]);
});

test('a sketch that comes up is pictured early, then settled, and then no more', async () => {
  const r = rig(); const h = { name: 'A' };
  const key = r.cap.shown(h, 'osc(10).out()');
  assert.equal(key, keyOf('osc(10).out()')); assert.deepEqual(r.timers.map(t => t.ms), [400, 2000]);
  await r.run(400); assert.equal(r.picons.get(key), 'pic A1'); assert.equal(r.picons.has(key, true), false);
  await r.run(2000); assert.equal(r.picons.get(key), 'pic A2'); assert.equal(r.picons.has(key, true), true);
  r.cap.shown(h, 'osc(10).out()'); assert.equal(r.timers.length, 2, 'it has its picture: nothing is set going');
});

test('another sketch on the same Hydra calls off what the one before was waiting for; another Hydra does not', async () => {
  const r = rig(); const a = { name: 'A' }; const b = { name: 'B' };
  const k1 = r.cap.shown(a, 'one'); await r.run(400);
  const k2 = r.cap.shown(a, 'two');                   // before one had settled
  const k3 = r.cap.shown(b, 'three');
  await r.run(400); await r.run(2000);
  assert.equal(r.picons.has(k1), true); assert.equal(r.picons.has(k1, true), false);   // one keeps its early picture
  assert.equal(r.picons.has(k2, true), true); assert.equal(r.picons.has(k3, true), true);
  assert.deepEqual(r.taken, ['A', 'A', 'B', 'A', 'B']);
});

test('a black frame is no picture; parmed code and nothing at all are not pictured', async () => {
  let light = 0; const r = rig(() => light); const h = { name: 'A' };
  const key = r.cap.shown(h, 'solid().out()');
  await r.run(400); assert.equal(r.picons.has(key), false);
  light = 0.4; await r.run(2000); assert.equal(r.picons.has(key, true), true);
  assert.equal(r.cap.shown(h, 'parm.begin()\nosc(parm(0, "f", 10, 0, 20)).out()'), null);
  assert.equal(r.cap.shown(h, '   '), null); assert.equal(r.cap.shown(null, 'osc().out()'), null);
  assert.equal(r.timers.filter(t => t.on).length, 0);
});

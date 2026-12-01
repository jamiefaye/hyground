import { test } from 'node:test';
import assert from 'node:assert/strict';
import arrayUtils from '../../hyv/src/lib/array-utils.js';
import { parmSketch } from './Parm.js';
import { arrayValue, bakeSketch, findUses, formatBlock, hashOf, ingest, makeGesture, parseBlock, remembers, resample, splitBaked } from './gesture.js';

arrayUtils.init();
const hydra = (arr, time, bpm) => arrayUtils.getValue(arr)({ time, bpm });
// a capture of f(beat) at 60 frames a second, starting at Hydra time t0
const capture = (f, { t0 = 0, bpm = 30, beats = 4 } = {}) => {
  const samples = [];
  for (let t = t0; (t - t0) * bpm / 60 <= beats; t += 1 / 60) samples.push({ beat: t * bpm / 60, value: f(t * bpm / 60) });
  return { samples, beats, int: false, bpm };
};
const valueText = c => String(c.value);

test('arrayValue is Hydra\'s own reader, stepped and smooth, across the wrap', () => {
  const v = [1, 5, 2, 9, 4, 4, 0, 3];
  for (const bpm of [30, 97]) for (let t = 0.01; t < 40; t += 0.137) {
    assert.ok(Math.abs(arrayValue(v, 8, true, t, bpm) - hydra([...v].fast(8).smooth(), t, bpm)) < 1e-9);
    assert.equal(arrayValue(v, 4, false, t, bpm), hydra([...v].fast(4), t, bpm));
  }
});

test('a capture started anywhere plays back in phase: the baked array follows the gesture on Hydra\'s beat grid', () => {
  const f = beat => 10 + 5 * Math.sin(beat * Math.PI / 2);   // 4 beat period, so the loop closes
  for (const t0 of [0, 3.21, 17.9]) {
    const g = makeGesture(capture(f, { t0, bpm: 30 }), { steps: 8 });
    assert.equal(g.values.length, 32); assert.equal(g.smooth, true);
    const arr = [...g.values].fast(8).smooth();
    for (let t = 20; t < 60; t += 0.31) assert.ok(Math.abs(hydra(arr, t, 30) - f(t * 30 / 60)) < 0.06, `t0 ${t0} t ${t}`);
    // bpm changes: stored in beats, so it speeds up with the tempo and stays on the grid
    for (let t = 20; t < 40; t += 0.31) assert.ok(Math.abs(hydra(arr, t, 60) - f(t * 60 / 60)) < 0.06);
  }
});

test('resample: step middles, four digits, whole numbers held, a short capture closed round the loop', () => {
  // (a capture a whole loop long has the loop point twice: the later sample stands, the seam is a step there)
  const ramp = []; for (let i = 0; i <= 1000; i++) ramp.push({ beat: 5 + i / 1000, value: i * 0.00123456 });
  assert.deepEqual(resample(ramp, { beats: 1, steps: 4 }), [0.1543, 0.4630, 0.7716, 1.08]);
  const ints = [{ beat: 0, value: 3 }, { beat: 0.4, value: 5 }, { beat: 0.9, value: 2 }];
  assert.deepEqual(resample(ints, { beats: 1, steps: 4, int: true }), [3, 3, 5, 5]);
  // one beat captured of two: the second beat is the line back from 1 to 0
  assert.deepEqual(resample([{ beat: 0, value: 0 }, { beat: 1, value: 1 }], { beats: 2, steps: 2 }), [0.25, 0.75, 0.75, 0.25]);
  // longer than the loop: the last L beats count
  const long = []; for (let b = 0; b <= 3; b += 0.05) long.push({ beat: b, value: b < 1 ? 100 : 7 });
  assert.ok(resample(long, { beats: 2, steps: 4 }).every(v => v === 7));
  assert.deepEqual(resample([], { beats: 1, steps: 4 }), []);
});

test('the block: markers, hash of the body, found again, a hand edit shows', () => {
  const b = formatBlock(['gest.osc_frequency = [1, 2, 3]']);
  assert.match(b.text, /^\/\/=== hyg baked gestures v1 ===\n\/\/ loops[^\n]*\nglobalThis\.gest \?\?= \{\}\ngest\.osc_frequency = \[1, 2, 3\]\n\/\/=== end baked #[0-9a-f]{6} ===$/);
  const s = splitBaked(b.text + '\n\nosc(1).out()');
  assert.equal(s.edited, false); assert.equal(s.hash, b.hash); assert.equal(s.rest, 'osc(1).out()'); assert.equal(hashOf(s.body), b.hash);
  assert.deepEqual(parseBlock(s.body).map(e => [e.name, e.values]), [['osc_frequency', [1, 2, 3]]]);
  assert.equal(splitBaked(b.text.replace('2, 3', '2.5, 3') + '\nosc(1).out()').edited, true);
  assert.equal(splitBaked('osc(1).out()'), null);
  assert.equal(hashOf(''), 'c9dc5'.padStart(6, '1'));   // FNV offset basis 811c9dc5, low 24 bits
});

test('uses: fast and smooth in either order, dressed otherwise is not ours', () => {
  const u = findUses('osc(gest.a.fast(8).smooth(), gest.b.fast(4), gest.c).rotate(gest.d.smooth().fast(2), gest.e.fast(8).offset(0.2)).scale(() => gest.f[0])\ngest.g = [1]');
  assert.deepEqual(u.map(x => [x.name, x.steps, x.smooth]), [['a', 8, true], ['b', 4, false], ['c', 1, false], ['d', 2, true]]);
});

test('bake, back in, bake again: the same text; names kept; no gestures bakes as before', () => {
  const source = 'osc(10, 0.1, 0.8)\n  .rotate(0, 0.1).kaleid(4)\n  .out()';
  const r = parmSketch(source);
  assert.ok(r.controls.every(c => c.gest));
  assert.equal(bakeSketch(source, r.controls, valueText, () => undefined).text, source);
  const gs = new Map([
    [1, makeGesture(capture(b => 10 + b, { t0: 1.3 }), { steps: 8 })],
    [6, makeGesture({ samples: [{ beat: 0, value: 3 }, { beat: 0.5, value: 6 }], beats: 1, int: true }, { steps: 4 })],
  ]);
  const baked = bakeSketch(source, r.controls, valueText, c => gs.get(c.slot));
  assert.match(baked.text, /\n\nosc\(gest\.osc_frequency\.fast\(8\)\.smooth\(\), 0\.1, 0\.8\)\n {2}\.rotate\(0, 0\.1\)\.kaleid\(gest\.kaleid_nSides\.fast\(4\)\)\n {2}\.out\(\)$/);
  assert.match(baked.text, /gest\.kaleid_nSides = \[3, 3, 6, 6\]/);
  assert.ok(remembers(baked.hash));
  // stock Hydra's part: the block is plain script and runs again and again
  const block = baked.text.slice(0, baked.text.indexOf('\n\nosc'));
  for (let i = 0; i < 10; i++) new Function(block)();
  assert.equal(globalThis.gest.osc_frequency.length, 32);

  const back = ingest(baked.text, s => parmSketch(s));
  assert.equal(back.edited, false); assert.equal(back.orphans.length, 0);
  assert.deepEqual([...back.gestures.keys()], [1, 6]);
  assert.equal(back.gestures.get(1).steps, 8); assert.equal(back.gestures.get(1).values.length, 32); assert.ok(back.gestures.get(1).raw, 'this page baked it: the raw capture comes back');
  assert.equal(back.gestures.get(6).smooth, false);
  assert.equal(back.source.includes('gest'), false);
  const again = bakeSketch(back.source, back.parmed.controls, c => (c.gest && back.gestures.has(c.slot) ? undefined : valueText(c)), c => back.gestures.get(c.slot));
  assert.equal(again.text, baked.text); assert.equal(again.hash, baked.hash);
});

test('hand edits, orphans, a use parm cannot knob', () => {
  const source = 'osc(10, 0.1).out()';
  const r = parmSketch(source);
  const g = makeGesture(capture(b => 10 + b), { steps: 4 });
  const baked = bakeSketch(source, r.controls, valueText, c => (c.slot === 1 ? g : undefined));
  const hand = baked.text.replace(`[${g.values[0]},`, '[99,');
  assert.notEqual(hand, baked.text);
  const keep = ingest(hand, s => parmSketch(s));
  assert.equal(keep.edited, true); assert.equal(keep.gestures.get(1).values[0], 99); assert.equal(keep.gestures.get(1).raw, undefined);
  const over = ingest(hand, s => parmSketch(s), { prefer: 'memory' });
  assert.equal(over.gestures.get(1).values[0], g.values[0]);
  assert.equal(bakeSketch(over.source, over.parmed.controls, valueText, c => over.gestures.get(c.slot)).text, baked.text);

  // an array nothing uses, and one used where no knob can go: both stay word for word
  const b = formatBlock(['gest.spare = [1, 2]', 'gest.deep = [3, 4]', 'gest.osc_frequency = [5, 6, 7, 8]']);
  const text = `${b.text}\n\nosc(gest.osc_frequency.fast(4).smooth(), () => gest.deep[0] * 0.1).out()`;
  const ing = ingest(text, s => parmSketch(s));
  assert.deepEqual(ing.orphans.map(o => o.name), ['spare', 'deep']);
  assert.equal(ing.source, 'osc(5, () => gest.deep[0] * 0.1).out()');
  const out = bakeSketch(ing.source, ing.parmed.controls, valueText, c => ing.gestures.get(c.slot), ing.orphans);
  assert.match(out.text, /gest\.osc_frequency = \[5, 6, 7, 8\]\ngest\.spare = \[1, 2\]\ngest\.deep = \[3, 4\]\n/);
  assert.ok(out.text.endsWith('osc(gest.osc_frequency.fast(4).smooth(), () => gest.deep[0] * 0.1).out()'));

  // a number inside an expression, or a vertex transform's, carries no gesture
  const v = parmSketch('osc(10, () => time * 0.1).out(o0, sphere(0.5).rotateY(0.2))');
  assert.deepEqual(v.controls.map(c => c.gest), [true, false, false, false]);
});

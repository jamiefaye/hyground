import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bakeTakes, createRecorder, cueOptions, cuesInText, firstFree, formatPoints, ingestTakes, measure, paramText, parseTakes, splitTakes } from './takes.js';
import { parmSketch } from './Parm.js';

test('the armed cue: the first free one, wrapping; itself when all are taken', () => {
  assert.equal(firstFree(new Set()), 1);
  assert.equal(firstFree(new Set([1, 2, 4])), 3);
  assert.equal(firstFree(new Set([3, 4]), 3), 5);
  assert.equal(firstFree(new Set([9, 10]), 9), 1);
  assert.equal(firstFree(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 4), 4);
});

test('a recorder keeps the knobs that moved, as gaps from where each stood', () => {
  const r = createRecorder();
  r.start(100, new Map([['osc1', 10], ['rot1', 0.5], ['kal1', 4]]));
  r.sample(100.5, 'osc1', 10);              // not moved yet
  r.sample(100.8, 'osc1', 14);
  r.sample(100.81, 'osc1', 14.5);           // 10 ms later: its own point (the first move is never folded away)
  r.sample(100.82, 'osc1', 15);             // 10 ms after that: folded into the last point
  r.sample(101.0, 'osc1', 15);              // unchanged
  r.sample(101.2, 'osc1', 16);
  r.sample(102, 'rot1', 0.9);
  r.sample(102, 'nope', 3);                 // not a knob it was started with
  r.sample(102, 'kal1', NaN);
  assert.equal(r.moved('osc1'), true); assert.equal(r.moved('kal1'), false);
  const take = r.end(103);
  assert.equal(take.dur, 3);
  assert.deepEqual(take.parts.map(p => p.key), ['osc1', 'rot1']);
  assert.equal(formatPoints(take.parts[0].points), '0, 10, 0.8, 14, 0.01, 15, 0.39, 16');
  assert.equal(formatPoints(take.parts[1].points), '0, 0.5, 2, 0.9');
  assert.deepEqual(measure(take.parts[1].points), { dur: 2, count: 2 });
  assert.equal(formatPoints([0, 3.4, 0.12345, 4.6], true), '0, 3, 0.123, 5');
  assert.deepEqual(createRecorder().end(5).parts, []);
});

const SKETCH = 'osc(10, 0.1, 0.8).rotate(0.5).out()';
const parm = s => parmSketch(s);

test('bake: a param for each knob, a series for each movement, a cue that plays them', () => {
  const takes = new Map([
    [2, { parts: [{ key: 'osc1', points: [0, 10, 0.8, 14] }] }],
    [1, { parts: [{ key: 'osc1', points: [0, 12, 1, 20] }, { key: 'rot1', points: [0, 0.5, 2, 0.9] }] }],
    [5, { parts: [] }],
  ]);
  const b = bakeTakes(takes, key => ({ osc1: '11', rot1: '0.6' })[key], SKETCH);
  assert.deepEqual([...b.paramOf], [['osc1', 'p_osc1'], ['rot1', 'p_rot1']]);
  assert.equal(b.block, [
    '//=== hyg takes v1 ===',
    '// Option+n fires cue n: a recorded knob movement, played into its param',
    'const p_osc1 = param(11)',
    'const p_rot1 = param(0.6)',
    'const t1_osc1 = series([0, 12, 1, 20])',
    'const t1_rot1 = series([0, 0.5, 2, 0.9])',
    'const t2_osc1 = series([0, 10, 0.8, 14])',
    'cue(1, () => { play(t1_osc1, p_osc1); play(t1_rot1, p_rot1) })',
    'cue(2, () => { play(t2_osc1, p_osc1) })',
    '//=== end takes ===',
  ].join('\n'));
  assert.equal(bakeTakes(new Map(), () => '1', SKETCH), null);
  // a name the sketch already uses is stepped round
  const c = bakeTakes(new Map([[1, { parts: [{ key: 'osc1', points: [0, 1, 1, 2] }] }]]), () => '1', 'let p_osc1 = 3; osc(10).out()');
  assert.equal(c.paramOf.get('osc1'), 'p_osc1_2');
});

test('split and parse; a block a hand has changed is not parsed', () => {
  const b = bakeTakes(new Map([[3, { parts: [{ key: 'osc1', points: [0, 10, 0.8, -14] }] }]]), () => '10', SKETCH);
  const text = `// mine\n${b.block}\n\nosc(p_osc1, 0.1, 0.8).rotate(0.5).out()`;
  const s = splitTakes(text);
  assert.equal(s.rest, '// mine\nosc(p_osc1, 0.1, 0.8).rotate(0.5).out()');
  assert.equal(text.slice(0, s.start) + text.slice(s.end), s.rest);
  const p = parseTakes(s.body);
  assert.deepEqual([...p.params], [['p_osc1', { value: 10, raw: '10' }]]);
  assert.deepEqual(p.series.get('t3_osc1'), [0, 10, 0.8, -14]);
  assert.deepEqual(p.cues, [{ n: 3, plays: [{ series: 't3_osc1', param: 'p_osc1' }] }]);
  assert.equal(splitTakes(SKETCH), null);
  assert.equal(parseTakes(s.body.replace('play(t3_osc1, p_osc1)', 'play(t3_osc1, p_osc1).loop()')), null);
  assert.equal(parseTakes(s.body + '\nconsole.log(1)'), null);
  assert.equal(parseTakes(s.body.replace('p_osc1) })', 'p_gone) })')), null);
  assert.equal(parseTakes('const x = series([0, 1, 2])'), null);
});

test('round trip: bake, then back into parm mode with the takes on their knobs', () => {
  const r = parm(SKETCH);
  const osc1 = r.controls.find(c => c.key === 'osc1'); const rot1 = r.controls.find(c => c.key === 'rot1');
  const takes = new Map([[4, { parts: [{ key: 'osc1', points: [0, 10, 0.8, 14] }, { key: 'rot1', points: [0, 0.5, 2, 0.9] }] }]]);
  const b = bakeTakes(takes, key => (key === 'osc1' ? '12.5' : '0.5'), SKETCH);
  let out = SKETCH;
  for (const c of [rot1, osc1]) out = out.slice(0, c.start) + b.paramOf.get(c.key) + out.slice(c.end);
  const baked = `${b.block}\n\n${out}`;
  assert.equal(out, 'osc(p_osc1, 0.1, 0.8).rotate(p_rot1).out()');

  const ing = ingestTakes(baked, parm);
  assert.equal(ing.taken, true);
  assert.equal(ing.source, 'osc(12.5, 0.1, 0.8).rotate(0.5).out()');
  const take = ing.takes.get(4);
  assert.deepEqual(take.parts.map(p => [p.key, p.points]), [['osc1', [0, 10, 0.8, 14]], ['rot1', [0, 0.5, 2, 0.9]]]);
  assert.equal(ing.parmed.controls.find(c => c.slot === take.parts[0].slot).raw, '12.5');
  // positions in the baked text land on the same things in the new source
  assert.equal(ing.source.slice(ing.mapPos(baked.indexOf('0.1')), ing.mapPos(baked.indexOf('0.1')) + 3), '0.1');
  assert.equal(ing.source.slice(ing.mapPos(baked.indexOf('.out')), ing.mapPos(baked.indexOf('.out')) + 4), '.out');
  // and again: the same block comes out
  const again = bakeTakes(ing.takes, key => (key === 'osc1' ? '12.5' : '0.5'), ing.source);
  assert.equal(again.block, b.block);
});

test('all or nothing: a param read twice, or where no live knob can be, leaves the sketch whole', () => {
  const block = bakeTakes(new Map([[1, { parts: [{ key: 'osc1', points: [0, 10, 1, 20] }] }]]), () => '10', '').block;
  for (const body of ['osc(p_osc1).rotate(p_osc1).out()', 'osc(10).out()', 'const k = p_osc1\nosc(10).out()', 'sphere(p_osc1).out()', 'osc(10).out({ p_osc1 })']) {
    const text = `${block}\n\n${body}`;
    const ing = ingestTakes(text, parm);
    assert.equal(ing.taken, false, body);
    assert.equal(ing.source, text);
    assert.equal(ing.takes.size, 0);
  }
  assert.equal(ingestTakes(SKETCH, parm).taken, false);
  // inside an expression is a live knob too
  const ing = ingestTakes(`${block}\n\nosc(() => p_osc1() * 2).out()`, parm);
  assert.equal(ing.taken, true);
  assert.equal(ing.source, 'osc(() => 10 * 2).out()');
  const c = ing.parmed.controls.find(k => k.slot === ing.takes.get(1).parts[0].slot);
  assert.equal(c.direct, false);
  assert.equal(paramText('p_osc1', c), 'p_osc1()');
  assert.equal(paramText('p_osc1', parm(SKETCH).controls[0]), 'p_osc1');
});

test('cues a sketch registers itself', () => {
  assert.deepEqual([...cuesInText('cue(1, wob); cue( 12 , () => 1)\nyield cue(3)')], [1, 12]);
});

test('a cue\'s loop, beats and quant are baked as its options and come back', () => {
  const takes = new Map([
    [1, { parts: [{ key: 'osc1', points: [0, 12, 1, 20] }], loop: true, beats: 4, quant: 4 }],
    [2, { parts: [{ key: 'rot1', points: [0, 0.5, 2, 0.9] }], quant: 1 }],
    [4, { parts: [{ key: 'rot1', points: [0, 0.5, 2, 0.9] }], loop: true, quant: 'song' }],
    [6, { parts: [{ key: 'rot1', points: [0, 0.5, 2, 0.9] }], note: 36, channel: 10 }],
    [3, { parts: [{ key: 'osc1', points: [0, 1, 1, 2] }], loop: false, beats: 0, quant: 0 }],
  ]);
  const b = bakeTakes(takes, key => ({ osc1: '11', rot1: '0.6' })[key], SKETCH);
  assert.match(b.block, /cue\(1, \(\) => \{ play\(t1_osc1, p_osc1\) \}, \{ loop: true, beats: 4, quant: 4 \}\)/);
  assert.match(b.block, /cue\(2, \(\) => \{ play\(t2_rot1, p_rot1\) \}, \{ quant: 1 \}\)/);
  assert.match(b.block, /cue\(3, \(\) => \{ play\(t3_osc1, p_osc1\) \}\)\n/);
  const parsed = parseTakes(splitTakes(b.block + '\nosc(p_osc1).out()').body);
  assert.deepEqual(parsed.cues.map(c => cueOptions(c)), [{ loop: true, beats: 4, quant: 4 }, { quant: 1 }, {}, { loop: true, quant: 'song' }, { note: 36, channel: 10 }]);
  assert.match(b.block, /cue\(6, .*\{ note: 36, channel: 10 \}\)/);
  assert.match(b.block, /\{ loop: true, quant: 'song' \}\)/);
  assert.equal(parseTakes('const p = param(1)\nconst s = series([0, 1, 1, 2])\ncue(1, () => { play(s, p) }, { loop: maybe })'), null, 'options a hand has changed: left as text');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crunch, crunchSeries, sameShape } from './crunch.js';

const run = () => [
  { dur: 4, key: true, sketch: 'osc(10, 0.1, 1).kaleid(4).out()', cues: [{ n: 1, at: 1 }] },
  { dur: 2, sketch: 'osc(14, 0.1, 1).kaleid(4).out()', cues: [] },
  { dur: 0, sketch: 'osc(14, 0.1, 1).kaleid(4).out()', cues: [] },                 // evaluated again as it was
  { dur: 6, mark: true, sketch: 'osc(20, 0.1, 1).kaleid(6).out()', cues: [{ n: 2, at: 0.5 }, { n: 3, at: 99 }] },
];

test('the same sketch with other numbers, or not', () => {
  assert.equal(sameShape('osc(10).out()', 'osc(  10).out()'), false);        // spacing is text: not the same
  assert.equal(sameShape('osc(10).out()', 'osc(22.5).out()'), true);
  assert.equal(sameShape('osc(10).out()', 'osc(10).kaleid(3).out()'), false);
  assert.equal(sameShape('osc(10).out(o0)', 'osc(10).out(o1)'), false);
  assert.equal(sameShape('osc(() => time * 2).out()', 'osc(() => time * 3).out()'), true);
  assert.equal(sameShape('not a (sketch', 'not a (sketch'), true);
  assert.equal(sameShape('not a (sketch', 'nor a (sketch'), false);
});

test('crunch: the last version, the whole time, the cues where they were', () => {
  const { scene } = crunch(run(), 2);
  assert.equal(scene.sketch, 'osc(20, 0.1, 1).kaleid(6).out()');
  assert.equal(scene.dur, 14);
  assert.deepEqual([scene.key, scene.mark], [true, true]);
  assert.deepEqual(scene.cues, [{ n: 1, at: 1 }, { n: 2, at: 8.5 }]);      // the cue past its scene's end was never played
});

test('a run with another sketch in it is not crunched', () => {
  const mixed = [...run(), { dur: 3, sketch: 'noise(3).out()' }];
  assert.match(crunch(mixed).why, /scene 5 of the 5 is a different sketch/);
  assert.match(crunchSeries(mixed).why, /different sketch/);
  assert.match(crunch(run().slice(0, 1)).why, /two scenes or more/);
});

test('crunch to series: the first version, the numbers that changed as series', () => {
  const { scene, moved } = crunchSeries(run(), 2);
  assert.equal(moved, 2);
  assert.equal(scene.dur, 14);
  assert.deepEqual(scene.sketch.split('\n'), [
    '// crunched: 4 evaluations as one, 2 numbers played as the series of what they were set to',
    'const p_osc1 = param(10)',
    'const c_osc1 = series([0, 10, 4, 14, 4, 20])',
    'play(c_osc1, p_osc1)',
    'const p_kal1 = param(4)',
    'const c_kal1 = series([0, 4, 8, 6])',
    'play(c_kal1, p_kal1)',
    '',
    'osc(p_osc1, 0.1, 1).kaleid(p_kal1).out()',
  ]);
});

test('crunch to series: a number inside an expression is read by calling its param; nothing moved is plain crunch', () => {
  const r = crunchSeries([{ dur: 3, sketch: 'osc(() => time * 2).out()' }, { dur: 3, sketch: 'osc(() => time * 5).out()' }]);
  assert.match(r.scene.sketch, /osc\(\(\) => time \* p_\w+\(\)\)\.out\(\)$/);
  const same = crunchSeries([{ dur: 3, sketch: 'osc(7).out()' }, { dur: 1, sketch: 'osc(7).out()' }]);
  assert.deepEqual([same.moved, same.scene.sketch, same.scene.dur], [0, 'osc(7).out()', 4]);
});

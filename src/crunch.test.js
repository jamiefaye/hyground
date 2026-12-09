import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crunch, crunchRun, crunchSeries, sameShape } from './crunch.js';

const run = () => [
  { dur: 4, key: true, sketch: 'osc(10, 0.1, 1).kaleid(4).out()', cues: [{ n: 1, at: 1 }] },
  { dur: 2, sketch: 'osc(14, 0.1, 1).kaleid(4).out()', cues: [] },
  { dur: 0, sketch: 'osc(14, 0.1, 1).kaleid(4).out()', cues: [] },                 // evaluated again as it was
  { dur: 6, mark: true, sketch: 'osc(20, 0.1, 1).kaleid(6).out()', cues: [{ n: 2, at: 0.5 }, { n: 3, at: 99 }] },
];

test('the same sketch with other numbers, or not', () => {
  assert.equal(sameShape('osc(10).out()', 'osc(  10).out()'), true);         // layout is no difference (the dice write a sketch out again whole)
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

test('a run of dice throws: the sketch as typed, then the Mutator\'s rewritten ones, is one sketch', () => {
  const typed = '//a title\n\nosc(10,0.1)\n.rotate( 0.5 )\n.scale(()=>1+(Math.sin(time*2)*0.05))\n\t.out()\n';
  const thrown = v => `// a title\nosc(${v}, 0.1).rotate(0.5).scale(() => 1 + Math.sin(time * 2) * 0.05).out();\n`;
  const run = [{ sketch: typed, dur: 3 }, { sketch: thrown(14), dur: 3 }, { sketch: thrown(22), dur: 3 }];
  assert.equal(sameShape(typed, thrown(14)), true);
  const r = crunchSeries(run, 2);
  assert.equal(r.why, undefined); assert.equal(r.moved, 1);
  assert.match(r.scene.sketch, /series\(\[0, 10, 3, 14, 3, 22\]\)/);
  assert.match(r.scene.sketch, /\.rotate\( 0\.5 \)/);            // the first version's text is kept as typed
  assert.equal(crunch(run, 2).scene.sketch, thrown(22));
  assert.equal(sameShape(typed, thrown(14).replace('rotate', 'kaleid')), false);
});

test('a run that changes sketch on the way: one scene for each sketch', () => {
  const sc = (sketch, dur = 2, more = {}) => ({ sketch, dur, cues: [], ...more });
  const mixed = [sc('osc(10).out()', 2, { key: true }), sc('osc(12).out()'), sc('osc(12).kaleid(3).out()'), sc('osc(12).kaleid(5).out()'), sc('osc(30).kaleid(5).out()', 4), sc('noise(3).out()')];
  const last = crunchRun(mixed, 2);
  assert.deepEqual(last.scenes.map(s => [s.sketch, s.dur]), [['osc(12).out()', 4], ['osc(30).kaleid(5).out()', 8], ['noise(3).out()', 2]]);
  assert.equal(last.scenes[0].key, true); assert.equal(last.scenes[1].key, false);
  assert.equal(last.scenes[2], mixed[5]);                       // a stretch of one is left as it is
  const ser = crunchRun(mixed, 2, true);
  assert.equal(ser.scenes.length, 3); assert.equal(ser.moved, 3);
  assert.match(ser.scenes[1].sketch, /series\(\[0, 12, 4, 30\]\)/);
  assert.match(ser.scenes[1].sketch, /series\(\[0, 3, 2, 5\]\)/);
  assert.match(crunchRun([sc('osc(1).out()'), sc('noise(1).out()')], 2).why, /different sketch/);
  assert.equal(crunchRun(mixed.slice(0, 2), 2).scenes.length, 1);
});

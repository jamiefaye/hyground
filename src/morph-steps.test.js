import { test } from 'node:test';
import assert from 'node:assert/strict';
import { morphSteps } from './morph-steps.js';
import { parseSketch } from './sketch-parse.js';

const parses = t => { try { parseSketch(t); return true; } catch { return false; } };

test('one sketch with other numbers glides whole: every chain and comment at every step', () => {
  const from = '// two outputs\nosc(10, 0.1, 1.2).rotate(1).out(o0)\nnoise(3).out(o1)\nrender(o0)';
  const to = '// two outputs\nosc(40, 0.1, 0).rotate(2).out(o0)\nnoise(5).out(o1)\nrender(o0)';
  const m = morphSteps(from, to, 10);
  assert.equal(m.how, 'numbers');
  assert.equal(m.steps.length, 9);
  for (const s of m.steps) { assert.ok(parses(s)); assert.match(s, /^\/\/ two outputs\nosc\([\d.]+, 0\.1, [\d.]+\)\.rotate\([\d.]+\)\.out\(o0\)\nnoise\([\d.]+\)\.out\(o1\)\nrender\(o0\)$/); }
  assert.match(m.steps[4], /osc\(25, 0\.1, 0\.6\)\.rotate\(1\.5\)\.out\(o0\)\nnoise\(4\)/);   // halfway
  const firsts = m.steps.map(s => Number(/osc\(([\d.]+)/.exec(s)[1]));
  assert.ok(firsts.every((v, i) => v > 10 && v < 40 && (i === 0 || v > firsts[i - 1])));       // on its way, never there
  assert.ok(m.steps.every(s => /out\(o0\)/.test(s) && !/out\(o[\d.]*\.\d/.test(s)));              // an output is not a number
});

test('two single chains are lined up: the same function slides, another takes its place at the midpoint', () => {
  const m = morphSteps('osc(10, 0.1, 1.2).rotate(1).out()', 'noise(4).kaleid(6).out()', 10);
  assert.equal(m.how, 'chains');
  assert.ok(m.steps.length > 0 && m.steps.every(parses));
  assert.match(m.steps[0], /^osc\(.*\.rotate\(/);
  assert.match(m.steps[m.steps.length - 1], /^noise\(.*\.kaleid\(/);
  assert.ok(morphSteps('osc().out()', 'noise().out()', 4).steps.every(s => /^(osc|noise)\(\)\.out\(\)$/.test(s)));
});

test('anything else is a cut, with the reason', () => {
  assert.equal(morphSteps('osc(1).out(o0)\nnoise(2).out(o1)', 'voronoi(3).out()', 10).how, 'cut');
  assert.equal(morphSteps('osc(1).out()', 'osc(1).out()').how, 'cut');
  assert.equal(morphSteps('', 'osc(1).out()').how, 'cut');
  assert.equal(morphSteps('osc(1).out()', 'osc((.out(').how, 'cut');
  assert.equal(morphSteps('osc(1).out()', '// said\nosc(1).out()').why, 'no number differs');
  assert.ok(morphSteps('osc(1).out(o0)\nnoise(2).out(o1)', 'voronoi(3).out()').why);
});

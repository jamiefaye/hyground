import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBlocks, headKind } from './baked-blocks.js';
import { bakeTakes } from './takes.js';
import { formatBlock } from './gesture.js';

test('the takes block and the gestures block are found, head line left showing', () => {
  const takes = bakeTakes(new Map([
    [1, { parts: [{ key: 'osc1', points: [0, 10, 1, 20] }, { key: 'rot1', points: [0, 0, 1, 1] }] }],
    [3, { parts: [{ key: 'osc1', points: [0, 10, 1, 5] }] }],
  ]), () => '10', '').block;
  const gest = formatBlock(['gest.osc_frequency = [1, 2, 3]', 'gest.rotate_angle = [0, 1]']).text;
  const text = `// a sketch\n${takes}\n\n${gest}\n\nosc(p_osc1).out()`;
  const blocks = findBlocks(text);
  assert.deepEqual(blocks.map(b => [b.kind, b.summary]), [['takes', 'cues 1, 3 · 3 series'], ['gestures', '2 gestures']]);
  const [t, g] = blocks;
  assert.equal(text.slice(0, t.from), '// a sketch\n//=== hyg takes v1 ===');
  assert.equal(text.slice(t.to, t.to + 2), '\n\n');
  assert.equal(text.slice(t.to - 19, t.to), '//=== end takes ===');
  assert.match(text.slice(g.from, g.to), /^\n\/\/ loops on Hydra/);
  assert.match(text.slice(g.to - 25, g.to), /end baked #[0-9a-f]{6} ===$/);
});

test('one cue, one series; no end marker is no block; plain sketches have none', () => {
  const one = bakeTakes(new Map([[2, { parts: [{ key: 'osc1', points: [0, 1, 1, 2] }] }]]), () => '1', '').block;
  assert.equal(findBlocks(one)[0].summary, 'cue 2 · 1 series');
  assert.deepEqual(findBlocks(one.replace('//=== end takes ===', '')), []);
  assert.deepEqual(findBlocks('osc(10).out()'), []);
  assert.equal(findBlocks(one.replace(/\n/g, '\r\n')).length, 1);
  assert.equal(headKind('//=== hyg takes v1 ==='), 'takes');
  assert.equal(headKind('//=== hyg baked gestures v1 ===  '), 'gestures');
  assert.equal(headKind('// === hyg takes v1 ==='), null);
});

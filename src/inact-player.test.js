import test from 'node:test';
import assert from 'node:assert/strict';
import { createInActPlayer } from './inact-player.js';

const FILE = '//+ 1\nosc(1).out()\n\n\n\n//+ 1\nosc(2).out()\n\n\n\n//+ 1\nosc(3).out()\n';
const make = () => { const shown = []; const p = createInActPlayer({ update: s => shown.push(s), source: 'test' }); return { p, shown }; };

test('an edit is one undo step, and the views other than its maker are told', () => {
  const { p } = make();
  p.state.loadPlayer(FILE);
  const a = { edited: l => { a.got = l; } }; const b = { edited: l => { b.got = l; } };
  p.watch(a); p.watch(b);
  const was = p.state.playA;
  p.edit(was.slice(0, 2), a);
  assert.equal(p.state.playA.length, 2);
  assert.equal(a.got, undefined);
  assert.equal(b.got.length, 2);
  assert.equal(p.info.canUndo, true);
  const snap = p.undo(b);
  assert.equal(snap.list.length, 3);
  assert.equal(p.state.playA.length, 3);
  assert.equal(a.got.length, 3);
  assert.equal(p.info.canRedo, true);
  assert.equal(p.redo().list.length, 2);
  p.dispose();
});

test('another show in its place is a step undo takes back, and every view is told', () => {
  const { p } = make();
  p.state.loadPlayer(FILE);
  let told = 0;
  p.watch({ replaced: () => { told++; } });
  p.state.newShow();
  assert.equal(told, 1);
  assert.equal(p.state.playA.length, 0);
  assert.equal(p.undo().list.length, 3);
  assert.equal(p.state.playA.length, 3);
  p.dispose();
});

test('a view that has gone is not told, and a throwing one does not stop the rest', () => {
  const { p } = make();
  p.state.loadPlayer(FILE);
  let gone = 0; let heard = 0;
  const off = p.watch({ edited: () => { gone++; } });
  p.watch({ edited: () => { throw new Error('a view fell over'); } });
  p.watch({ edited: () => { heard++; } });
  off();
  const warn = console.warn; console.warn = () => {};
  p.edit(p.state.playA.slice(1));
  console.warn = warn;
  assert.equal(gone, 0);
  assert.equal(heard, 1);
  p.dispose();
});

test('a disposed player shows nothing more', async () => {
  const { p, shown } = make();
  p.info.defaultDur = 0.05;
  p.state.loadPlayer('//+ 0.05\nosc(1).out()\n\n\n\n//+ 0.05\nosc(2).out()\n\n\n\n//+ 0.05\nosc(3).out()\n');
  p.state.doPlay({});
  assert.equal(shown.length, 1);
  p.dispose();
  assert.equal(p.info.playing, false);
  await new Promise(r => setTimeout(r, 200));
  assert.equal(shown.length, 1);
});

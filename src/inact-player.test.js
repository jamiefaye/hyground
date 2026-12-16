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

test('armed, the show goes with the song: Start from the top, Stop pauses, Continue carries on; not armed, nothing', async () => {
  const { p, shown } = make();
  const fns = new Set(); const clock = { on: fn => { fns.add(fn); return () => fns.delete(fn); } };
  const song = type => { for (const fn of [...fns]) fn({ type, source: 'test' }); };
  const q = createInActPlayer({ update: s => shown.push(s), source: 'test', songClock: () => clock });
  p.dispose();
  q.state.loadPlayer(FILE);
  song('start'); assert.deepEqual(shown, []);                 // nobody is listening
  assert.equal(await q.arm(true), true);
  assert.equal(q.info.armed, true); assert.equal(fns.size, 1);
  song('tempo'); assert.deepEqual(shown, []);
  song('start'); assert.deepEqual(shown, ['osc(1).out()']); assert.equal(q.info.playing, true);
  q.state.doStepForward(); assert.equal(shown.length, 2);
  song('stop'); assert.equal(q.info.playing, false);
  song('stop'); assert.equal(q.info.playing, false);          // already paused: nothing
  song('continue'); assert.equal(q.info.playing, true); assert.equal(shown.length, 2);   // where it was
  song('start'); assert.equal(shown[2], 'osc(1).out()');      // from the top again
  q.state.doPlay(); assert.equal(q.info.playing, false); assert.equal(q.info.armed, true);   // by hand, still armed
  await q.arm(false); assert.equal(fns.size, 0);
  song('start'); assert.equal(shown.length, 3);
  // an empty show has nothing to start; no clock to hear is said, and it stays armed
  const none = createInActPlayer({ update: () => {}, source: 'test', songClock: () => null });
  assert.equal(await none.arm(true), false); assert.equal(none.info.armed, true);
  await q.arm(true); q.dispose(); assert.equal(fns.size, 0);
  none.dispose();
});

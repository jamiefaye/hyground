import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { beatCount, InActorState } from './InActorState.js';

const load = text => { const st = new InActorState(() => {}, {}); st.loadPlayer(text); return st.playA; };

test('a //+ line is for the sketch below it: its duration, mark and key', () => {
  const a = load('//+ 10\nosc(1).out()\n\n\n\n//+ 20 mark\nosc(2).out()\n\n\n\n//+ dur=30 key\n// a comment first\nosc(3).out()\n');
  assert.deepEqual(a.map(p => p.dur), [10, 20, 30]);
  assert.deepEqual(a.map(p => p.mark), [false, true, false]);
  assert.deepEqual(a.map(p => p.key), [false, false, true]);
  assert.equal(a[2].sketch, '// a comment first\nosc(3).out()');
});

test('a sketch with no //+ line has no duration (the player uses the default), whatever came before', () => {
  const a = load('osc(1).out()\n\n\n\n//+ 7 mark\nosc(2).out()\n\n\n\nosc(3).out()\n');
  assert.deepEqual(a.map(p => p.dur), [0, 7, 0]);
  assert.deepEqual(a.map(p => p.mark), [false, true, false]);
});

test('a recording written out and loaded back keeps each sketch with its own time', () => {
  const st = new InActorState(() => {}, {});
  st.recordA = [{ timeStamp: 1000, sketch: 'osc(1).out()' }, { timeStamp: 6000, sketch: 'osc(2).out()' }, { timeStamp: 8500, sketch: 'osc(3).out()' }];
  st.loadPlayer(st.recordingToText());
  assert.deepEqual(st.playA.map(p => [p.sketch, p.dur]), [['osc(1).out()', 5], ['osc(2).out()', 2.5], ['osc(3).out()', 0]]);
});

test('the countdown: a step restarts it at the new sketch\'s time; pause holds what is left and play carries on', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 5_000_000 });
  const shown = []; const info = { defaultDur: 2, maxDur: 0, holdDur: 0 };
  const st = new InActorState(s => shown.push(s), info);
  st.loadPlayer('//+ 10\nA\n\n\n\n//+ 20\nB\n\n\n\n//+ 30\nC\n\n\n\nD\n');
  st.doPlay();
  const tick = ms => mock.timers.tick(ms);
  tick(4000); assert.equal(info.countdown, '-6.0');
  st.doStepForward(); tick(100);                      // a step while playing: B, 20 s from now
  assert.deepEqual(shown, ['A', 'B']); assert.equal(info.countdown, '-19.9');
  tick(9000); assert.deepEqual(shown, ['A', 'B']);    // A's old 10 s mark passes: nothing

  st.doPlay();                                        // pause with 10.9 s of B left
  assert.equal(info.playing, false); assert.equal(info.countdown, '-10.9');
  tick(60000); assert.deepEqual(shown, ['A', 'B']); assert.equal(info.countdown, '-10.9');   // it stands
  st.doPlay(); tick(100);                             // play: B carries on, nothing new is loaded
  assert.deepEqual(shown, ['A', 'B']); assert.equal(info.countdown, '-10.8');
  tick(10700); assert.deepEqual(shown, ['A', 'B']);
  tick(200); assert.deepEqual(shown, ['A', 'B', 'C']);   // B's time is up: on to C

  st.doPlay();                                        // pause, then step: the new sketch's whole time waits
  st.doStepForward();
  assert.equal(shown.at(-1), 'D'); assert.equal(info.countdown, '-2.0');   // D has no time of its own: the default
  st.doStepBackward(); assert.equal(shown.at(-1), 'C'); assert.equal(info.countdown, '-30.0');
  tick(60000); assert.equal(shown.at(-1), 'C');
  st.doPlay(); tick(29900); assert.equal(shown.at(-1), 'C');
  tick(200); assert.equal(shown.at(-1), 'D');
  mock.timers.reset();
});

test('pause and play with a hold: a touch while paused still holds the sketch once play resumes', async () => {
  const { touchParm } = await import('./Parm.js');
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 9_000_000 });
  const shown = []; const info = { defaultDur: 2, maxDur: 0, holdDur: 5 };
  const st = new InActorState(s => shown.push(s), info);
  st.loadPlayer('A\n\n\n\nB\n');
  st.doPlay();
  const tick = ms => mock.timers.tick(ms);
  tick(1000); st.doPlay();                            // pause with 1 s left
  assert.equal(info.countdown, '-1.0'); assert.equal(info.holding, false);
  tick(20000); touchParm(); tick(1000);               // someone turns a knob while it is paused
  st.doPlay(); tick(1100);                            // play: the 1 s runs out, but the touch was 2.1 s ago
  assert.deepEqual(shown, ['A']); assert.equal(info.holding, true);
  tick(3000); assert.deepEqual(shown, ['A', 'B']);    // 5 s after the touch
  mock.timers.reset();
});

test('a loaded file starts on its first sketch: play, or a step forward; a step back goes to the last', () => {
  const file = 'A\n\n\n\nB\n\n\n\nC\n';
  const fresh = () => { const shown = []; const st = new InActorState(s => shown.push(s), { defaultDur: 2 }); st.loadPlayer(file); return { st, shown }; };
  let { st, shown } = fresh();
  st.doStepForward(); st.doStepForward(); assert.deepEqual(shown, ['A', 'B']);
  ({ st, shown } = fresh());
  st.doStepBackward(); st.doStepForward(); assert.deepEqual(shown, ['C', 'A']);
  ({ st, shown } = fresh());
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 12_000_000 });
  st.doPlay(); mock.timers.tick(2050); mock.timers.tick(2050); st.doPlay();   // one timer a tick: the mock clock runs a tick's timers at its end
  mock.timers.reset();
  assert.deepEqual(shown, ['A', 'B', 'C']);
  st.loadPlayer(file); st.doStepForward();            // a file loaded again starts again
  assert.equal(shown.at(-1), 'A');
});

test('cues pressed while recording are written with their sketch and pressed again on playback', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 9_000_000 });
  const rec = new InActorState(() => {}, {});
  rec.cueDone(9);                                   // nothing recorded yet: belongs to nothing
  rec.pushSketch('osc(p).out()');
  mock.timers.tick(1500); rec.cueDone(1);
  mock.timers.tick(2000); rec.cueDone(2);
  mock.timers.tick(1500); rec.pushSketch('noise().out()');
  mock.timers.tick(250); rec.cueDone(1);
  const text = rec.recordingToText();
  assert.match(text, /\/\/\+ 5 0 .*\n\/\/@ cue 1 at 1\.5\n\/\/@ cue 2 at 3\.5\nosc\(p\)\.out\(\)/);

  const shown = []; const pressed = [];
  const st = new InActorState(s => shown.push(s), { defaultDur: 2, maxDur: 0, holdDur: 0 });
  st.pressCue = n => pressed.push([n, shown.length]);
  st.loadPlayer(text);
  assert.deepEqual(st.playA.map(p => p.cues.length), [2, 1]);
  st.doPlay();                                      // the first sketch comes up
  assert.equal(shown[0], 'osc(p).out()', 'the cue lines are not in the sketch');
  mock.timers.tick(1499); assert.deepEqual(pressed, []);
  mock.timers.tick(1); assert.deepEqual(pressed, [[1, 1]]);
  mock.timers.tick(2000); assert.deepEqual(pressed, [[1, 1], [2, 1]]);
  mock.timers.tick(1500); assert.equal(shown.length, 2);          // the second sketch, at 5 s
  mock.timers.tick(250); assert.deepEqual(pressed.at(-1), [1, 2]);
  // stepping on before a cue's time calls it off
  st.doPlay(); st.playerIndex = -1; st.doStepForward(); const n = pressed.length;
  st.doStepForward(); mock.timers.tick(200); assert.equal(pressed.length, n, 'the first sketch\'s cues do not fire under the second');
  mock.timers.reset();
});

test('the film strip: where the player is, a jump, and an edited list', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 5_000_000 });
  const shown = []; const info = { defaultDur: 2, maxDur: 0, holdDur: 0 };
  const st = new InActorState(s => shown.push(s), info);
  let told = 0; st.onList = () => told++;
  st.loadPlayer('//+ 10\nA\n\n\n\n//+ 20\nB\n\n\n\n//+ 30\nC\n\n\n\nD\n');
  assert.equal(told, 1);
  assert.equal(st.position(), null);
  st.doPlay(); mock.timers.tick(4000);
  assert.deepEqual(st.position(), { index: 0, at: 4 });
  st.jumpTo(null, 2); mock.timers.tick(1000);
  assert.deepEqual(shown, ['A', 'C']); assert.deepEqual(st.position(), { index: 2, at: 1 });

  // C moved to the front: it stays up, and the index follows it
  const [a, b, c, d] = st.playA;
  st.setList([c, a, b, d]);
  assert.equal(st.playerIndex, 0); assert.deepEqual(shown, ['A', 'C']);
  // C made shorter while it is up: it goes when the new time is over (5 s, 1 gone), then A
  st.setList([{ ...c, dur: 5 }, a, b, d]);
  mock.timers.tick(3900); assert.deepEqual(shown, ['A', 'C']);
  mock.timers.tick(200); assert.deepEqual(shown, ['A', 'C', 'A']);
  // A taken out while it is up: the next step is what now stands after its place
  st.setList([st.playA[0], b, d]);
  assert.equal(st.playerIndex, 0);
  st.doStepForward(); assert.equal(shown[shown.length - 1], 'B');
  assert.equal(st.playerToText().split('//+').length - 1, 3);
  st.doPlay();
  mock.timers.reset();
});

test('the show as a document: a new or loaded show hands over the one before, and edits mark it changed', () => {
  const info = { defaultDur: 2 };
  const st = new InActorState(() => {}, info);
  const seen = []; st.onList = (list, before) => seen.push([list.length, before.list.length, before.filename]);
  st.loadPlayer('A\n\n\n\nB\n', { handle: { name: 'show.txt' }, name: 'show.txt' });
  assert.deepEqual([info.filename, info.dirty, info.hasplay], ['show.txt', false, true]);
  st.setList(st.playA.slice(0, 1));
  assert.equal(info.dirty, true);
  const snap = st.snapshot();
  st.newShow();
  assert.deepEqual([st.playA.length, info.filename, info.dirty, info.hasplay], [0, '', false, false]);
  assert.deepEqual(seen, [[2, 0, ''], [0, 1, 'show.txt']]);
  st.restore(snap);
  assert.deepEqual([st.playA.length, info.filename, info.dirty, st.fileHandle.name], [1, 'show.txt', true, 'show.txt']);
  // a recording loaded is a show with no file, not yet saved
  st.recordA = [{ timeStamp: 1000, sketch: 'C' }];
  st.doLoad();
  assert.deepEqual([info.filename, info.dirty], ['', true]);
});

test('the show\'s rate: scenes and cues keep their place in show time, whatever the clock on the wall says', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 5_000_000 });
  const shown = []; const pressed = []; const rates = []; const info = { defaultDur: 2, maxDur: 0, holdDur: 0 };
  const st = new InActorState(s => shown.push(s), info);
  st.pressCue = n => pressed.push(n);
  st.onRate = r => rates.push(r);
  st.loadPlayer('//+ 10\n//@ cue 1 at 4\n//@ cue 2 at 8\nA\n\n\n\n//+ 10\nB\n');
  const tick = ms => mock.timers.tick(ms);
  st.setRate(2);                                       // twice as fast: A's 10 s are 5 on the wall
  assert.deepEqual(rates, [2]); assert.equal(info.rate, 2);
  st.doPlay();
  tick(1900); assert.deepEqual(pressed, []);
  tick(200); assert.deepEqual(pressed, [1]);           // cue 1, at 4 s of the show, after 2
  assert.ok(Math.abs(st.position().at - 4.2) < 1e-9);  // where the player is, in show seconds
  assert.equal(info.countdown, '-2.9');                // the wait as the wall clock will have it

  st.setRate(0.5);                                     // half rate with 5.8 s of show left: 11.6 on the wall
  tick(7500); assert.deepEqual(pressed, [1]);          // cue 2 is at 8 s: 3.8 s of show on, 7.6 on the wall
  tick(200); assert.deepEqual(pressed, [1, 2]);
  tick(3800); assert.deepEqual(shown, ['A']);
  tick(100); assert.deepEqual(shown, ['A', 'B']);      // (a tick that ends on the moment: the mocked Date is the tick's end)
  tick(100);

  st.setRate(0);                                       // still: nothing comes due
  tick(600000); assert.deepEqual(shown, ['A', 'B']);
  assert.ok(Math.abs(st.position().at - 0.05) < 1e-9);
  st.setRate(1); tick(9900); assert.deepEqual(shown, ['A', 'B']);
  tick(100); assert.deepEqual(shown, ['A', 'B', 'A']);
  st.dispose();
  mock.timers.reset();
});

test('live shows a parm session as the sketch it came to, with the cues pressed under it; playCues presses them again', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 5_000_000 });
  const pressed = []; let told = 0;
  const st = new InActorState(() => {}, {});
  st.pressCue = n => pressed.push(n);
  st.onLive = () => { told++; };
  st.pushSketch('osc(1).out()');
  st.pushSketch("parm.begin('a')\nosc(parm(0, 'osc1', 10, 1, 100)).out()");
  mock.timers.tick(1500); st.cueDone(1);
  st.pushSketch('noise().out()');
  const before = told;
  assert.equal(st.rewriteLive("parm.begin('a')\nosc(parm(0, 'osc1', 10, 1, 100)).out()", 'const p = param(10)\ncue(1, () => {})\nosc(p).out()'), 1);
  assert.equal(told, before + 1);
  assert.deepEqual(st.recordA.map(e => e.sketch.split('\n')[0]), ['osc(1).out()', 'const p = param(10)', 'noise().out()']);
  assert.deepEqual(st.recordA[1].cues, [{ n: 1, at: 1.5 }]);
  assert.equal(st.rewriteLive('not there', 'x'), 0);

  st.playCues(st.recordA[1]);                           // the scene brought up again: its cue at its time
  mock.timers.tick(1400); assert.deepEqual(pressed, []);
  mock.timers.tick(100); assert.deepEqual(pressed, [1]);
  st.playCues(st.recordA[1]); st.playCues(null);        // called off
  mock.timers.tick(5000); assert.deepEqual(pressed, [1]);
  st.dispose();
  mock.timers.reset();
});

test('live: an edited sketch takes the presses of the one it was', () => {
  const st = new InActorState(() => {}, {});
  st.pushSketch('a'); st.recordA[0].cues = [{ n: 0, at: 0.05 }, { n: 3, at: 2 }];
  assert.equal(st.carryCues('a', 'b', [0]), 1);                      // cue 3 is not in the edit
  st.pushSketch('b');
  assert.deepEqual(st.recordA[1].cues, [{ n: 0, at: 0.05 }]);
  assert.deepEqual(st.recordA[0].cues.length, 2);                    // live is not edited
  st.pushSketch('b'); assert.equal(st.recordA[2].cues, undefined);   // once only
  st.carryCues('a', 'b'); st.pushSketch('c'); st.pushSketch('b');    // something else came up first: nothing carried
  assert.equal(st.recordA[4].cues, undefined);
  assert.equal(st.carryCues('nope', 'b'), 0);
});

test('live keeps how a scene came in: key, and the transition the stage ran', () => {
  const st = new InActorState(() => {}, {});
  st.pushSketch('a');
  st.pushSketch('b', { key: true });
  st.pushSketch('c', { key: true, fx: { name: 'dissolve', dur: 2 } });
  st.pushSketch('d', { fx: { name: 'dissolve' } });          // not key: no transition can have run
  st.evalDone({}, 'e', 0, { key: true, fx: { name: 'cut' } });
  assert.deepEqual(st.recordA.map(e => [e.sketch, e.key, e.fx]), [['a', undefined, undefined], ['b', true, undefined], ['c', true, { name: 'dissolve', dur: 2 }], ['d', undefined, undefined], ['e', true, { name: 'cut' }]]);
});

test('times in beats: scenes, cues and a transition go by the tempo, and follow it when it changes', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 7_000_000 });
  const shown = []; const pressed = []; const info = { defaultDur: 2, maxDur: 0, holdDur: 0 };
  const st = new InActorState((s, i) => shown.push([s, i.fx ? i.fx.dur : null]), info);
  let bpm = 120;
  st.clock = () => ({ bpm });
  st.pressCue = n => pressed.push(n);
  st.loadPlayer('//+ 8b key\n//@ fx dissolve 2b\n//@ cue 1 at 2b\n//@ cue 2 at 0.5\nA\n\n\n\n//+ 4b\nB\n\n\n\n//+ 3\nC\n');
  assert.deepEqual(st.playA.map(p => [p.dur, p.unit]), [[8, 'b'], [4, 'b'], [3, undefined]]);
  const tick = ms => mock.timers.tick(ms);
  assert.equal(st.durOf(st.playA[0]), 4);             // 8 beats at 120
  st.doPlay();
  assert.deepEqual(shown, [['A', 1]]);                // the dissolve's 2 beats are a second by now
  tick(600); assert.deepEqual(pressed, [2]);          // the cue in seconds
  tick(500); assert.deepEqual(pressed, [2, 1]);       // 2 beats in
  assert.ok(Math.abs(st.position().at - 1.1) < 0.05, String(st.position().at));
  tick(2800); assert.equal(shown.length, 1);
  tick(200); assert.deepEqual(shown.map(s => s[0]), ['A', 'B']);   // 8 beats: 4 s
  tick(1000);                                         // 2 of B's 4 beats gone
  bpm = 60;                                           // the other two take two seconds now
  tick(1700); assert.equal(shown.length, 2);
  tick(600); assert.deepEqual(shown.map(s => s[0]), ['A', 'B', 'C']);
  tick(3100); assert.deepEqual(shown.map(s => s[0]), ['A', 'B', 'C', 'A']);   // C is seconds, as ever

  // pause holds the beats left; play carries on with them
  bpm = 120;
  tick(1000); st.doPlay();                            // paused with 6 of A's 8 beats left
  tick(60000); assert.equal(shown.length, 4);
  const left = -parseFloat(info.countdown) * 0.5;     // beats, in seconds at 120: about 6 beats, less what it takes A to end on a beat
  assert.ok(left > 2.5 && left < 3.5, info.countdown);
  st.doPlay(); tick(left * 1000 - 300); assert.equal(shown.length, 4);
  tick(600); assert.equal(shown.length, 5);

  // the maximum is seconds: a scene in beats that would outstay it is cut to it
  info.maxDur = 1; st.jumpTo(null, 0); tick(900); assert.equal(shown.length, 6); tick(200); assert.equal(shown.length, 7);
  st.dispose();
  mock.timers.reset();
});

test('times in beats: a song\'s beat is the count, whole beats end on a beat, and a song starting does not lose the place', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 9_000_000 });
  const shown = []; const info = { defaultDur: 2, maxDur: 0, holdDur: 0 };
  const st = new InActorState(s => shown.push(s), info);
  let song = true; let base = 3.4; const t0 = Date.now();
  const songBeat = () => base + (Date.now() - t0) / 1000;     // 60 bpm
  st.clock = () => ({ bpm: 60, beat: songBeat(), song });
  st.loadPlayer('//+ 4b\nA\n\n\n\n//+ 4b\nB\n\n\n\n//+ 4b\nC\n');
  const tick = ms => mock.timers.tick(ms);
  st.doPlay();                                        // A comes up at beat 3.4: it ends on beat 7, not at 7.4
  tick(3500); assert.deepEqual(shown, ['A']);
  tick(200); assert.deepEqual(shown, ['A', 'B']);     // beat 7.1
  tick(3900); assert.deepEqual(shown, ['A', 'B', 'C']);   // beat 11: B had its four beats, on the beat
  tick(1000);                                         // beat 12, C has three to go
  base -= 12;                                         // the song is started again: its beat is 0
  tick(2800); assert.equal(shown.length, 3);
  tick(400); assert.equal(shown.length, 4);
  // an edit to the scene that is up: its new length counts from where it came up
  tick(1000); st.setList([{ ...st.playA[0], dur: 2 }, st.playA[1], st.playA[2]]);
  tick(600); assert.equal(shown.length, 4);
  tick(400); assert.equal(shown.length, 5);           // on the beat two after the one it began on
  st.dispose();
  mock.timers.reset();
});

test('a scene in beats counts down in beats, by sixteenths; one in seconds in tenths as ever', () => {
  assert.deepEqual([3.5, 3.25, 3.0, 2.75, 0.3, 0.25, 0.01, 0, -1].map(beatCount), ['-3.50b', '-3.25b', '-3.00b', '-2.75b', '-0.50b', '-0.25b', '-0.25b', ' 0.00b', ' 0.00b']);
  assert.equal(beatCount(16), '-16.00b');
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 3_000_000 });
  const info = { defaultDur: 2, maxDur: 0, holdDur: 0 };
  const st = new InActorState(() => {}, info);
  st.clock = () => ({ bpm: 60, beat: (Date.now() - 3_000_000) / 1000, song: true });
  st.loadPlayer('//+ 4b\nA\n\n\n\n//+ 3\nB\n');
  st.doPlay();
  const tick = ms => mock.timers.tick(ms);
  tick(100); assert.equal(info.countdown, '-4.00b'); assert.equal(info.countBeats, true);
  tick(500); assert.equal(info.countdown, '-3.50b');
  tick(300); assert.equal(info.countdown, '-3.25b');
  tick(200); assert.equal(info.countdown, '-3.00b');
  st.doPlay(); assert.equal(info.countdown, '-3.00b');           // paused: it stands, still in beats
  st.doPlay(); tick(2800); assert.equal(info.countdown, '-0.25b');
  for (let i = 0; i < 6; i++) tick(100);
  assert.equal(info.countBeats, false); assert.match(info.countdown, /^-2\.[5-7]$/);   // B: seconds and tenths
  st.dispose();
  mock.timers.reset();
});

import { getFileHandle, getNewFileHandle, readFile, verifyPermission, writeFile } from './fs-helpers.js';
import { beeper } from './Beeper.js';
import { lastParmTouch } from './Parm.js';
import { BEATS, inSeconds, parseInAct, scheduleCues, writeInAct } from 'hydra-synth/extensions/inact/inact-format.js';
import { createBeatWaits, onGrid } from 'hydra-synth/extensions/inact/inact-beats.js';

const beepsEnabled = false;

function beep ()
{
  if (beepsEnabled) {
    beeper(0.5, 220, 0.1)
  }
}


/**
 * Beats left as a countdown, in decimal as a time in beats is typed (`2.5b`), stepping by
 * sixteenths: -3.50b -3.25b -3.00b -2.75b ... -0.25b, then ` 0.00b`. A sixteenth begun counts.
 * The b says it is beats (a scene in seconds counts in seconds and tenths, with none).
 */
export function beatCount (beats)
{
  const n = Math.ceil(Math.max(0, beats) * 4 - 1e-6)     // sixteenths to go
  return (n > 0 ? '-' : ' ') + (n / 4).toFixed(2) + 'b'
}


class InActorState {
  constructor (updateText, statusObj) {
    this.playA = []
    this.recordA = []
    this.playerIndex = -1
    this.defaultDuration = 2.0
    this.maxDuration = 0;
    this.fastForwardDuration = 15
    this.realTimePlayback = false
    this.updateText = updateText;

    if (statusObj) {this.statusObj = statusObj} else {this.statusObj = {}}

    // Show time: the wall clock run at the show's rate (showNow, in ms). Everything the show
    // schedules goes by it: how long a scene stays, when its cues are pressed.
    this.rate = 1
    this.clockT = 0
    this.clockAt = Date.now()
    this.showTimers = new Set()
    this.blastOffTime = 0

    // Beats: a time written in beats (`//+ 16b`, a cue `at 4b`) is counted on the tempo there is,
    // a song's while a MIDI clock is followed. Outside show time: the rate does not touch it.
    this.beatC = 0
    this.beatAt = Date.now()
    this.beats = createBeatWaits({ beat: () => this.beatNow(), bpm: () => this.tempo() })
    this.activeBeats = null

    this.boundTimerHandler = this.timerHandler.bind(this)
    this.updateCountDownClock = this.updateCountDownClock.bind(this)
  }


  // how: the way it came in, when the host knows: { key } for one that began from a cleared slate,
  // and { key, fx: { name, dur } } for the transition the stage's Fx ran (or { name: 'cut' })
  pushSketch (code, how)
  {
    const snapshot = {
      timeStamp: Date.now(),
      sketch:    code,
    }
    if (how && how.key) {
      snapshot.key = true
      if (how.fx && how.fx.name) snapshot.fx = { name: String(how.fx.name), ...(how.fx.dur >= 0 ? { dur: how.fx.dur } : {}) }
    }
    // an edit of a sketch that was up, made away from the keys (the graph): its presses come along
    const carry = this.carried; this.carried = null
    if (carry && (code === carry.to || code.endsWith(carry.to)) && carry.cues.length) snapshot.cues = carry.cues.map(c => ({ ...c }))
    this.recordA.push(snapshot)
    this.statusObj.hasrecord = true;
    this.liveChanged()
    beep()
  }

  // The live log (recordA: every sketch that came up, with its time and cues) has grown:
  // whoever keeps it (onLive is theirs) is told
  liveChanged ()
  {
    if (this.onLive) { try { this.onLive(this.recordA) } catch (err) { console.warn('[inact] onLive', err) } }
  }


  evalDone (hydraRenderer, text, timeB4, how) {
    const outA = []
    // activeFromBefore is a custom hyv feature for recording - optional
    if (hydraRenderer.activeFromBefore) {
      const preamble = hydraRenderer.activeFromBefore(timeB4 + performance.timeOrigin);
      if (preamble !== '') {
        outA.push('/*\n');
        outA.push(preamble);
        outA.push('*/\n');
      }
    }
    outA.push(text);
    const code = outA.join('');
    this.pushSketch(code, how);
    // a sketch is up on a Hydra: whoever wants to know (its picture is taken: picon-capture.js)
    if (this.onShown) { try { this.onShown(hydraRenderer, text, code) } catch (err) { console.warn('[inact] onShown', err) } }
  }

  doClear (e)
  {
    this.recordA = [];
    this.statusObj.hasrecord = false;
  }


  doFileImport (e)
  {
    this.openFile(e);
  }


  doFileExport (e)
  {
    this.saveFile(e)
  }


  doLoad (e)
  {
    const asText = this.recordingToText();
    this.loadPlayer(asText);   // a show with no file yet

  }


  doFastBackward (e)
  {
    this.moveFast(e, -1)
  }


  doStepBackward (e)
  {
    this.moveUp(e)
  }


  // ---- show time ----
  // Two scales (hydrastuff/CLAUDE.md, 'Sketch time and show time'). Show time is the wall clock at
  // the show's rate; sketch time is show time at the sketch's own `speed`, and is Hydra's: the host
  // is told the rate (onRate) and gives it to its Hydras (hydra.rate), so a show played at half
  // rate has scenes twice as long, cues at the same place in the picture, and the picture at half pace.
  // Rate 0 stands the show still. A hold while someone is on the knobs is theirs: wall time.
  showNow ()
  {
    const now = Date.now()
    this.clockT += (now - this.clockAt) * this.rate
    this.clockAt = now
    return this.clockT
  }


  // fn after ms of show time; the handle is cancel()'s
  after (ms, fn)
  {
    const t = { due: this.showNow() + ms, fn, id: null }
    this.showTimers.add(t)
    this.arm(t)
    return t
  }


  arm (t)
  {
    if (t.id !== null) clearTimeout(t.id)
    t.id = null
    if (!(this.rate > 0)) return   // standing still: armed again when the rate is
    t.id = setTimeout(() => { t.id = null; this.showTimers.delete(t); t.fn() }, Math.max(0, (t.due - this.showNow()) / this.rate))
  }


  cancel (t)
  {
    if (!t) return
    if (t.id !== null) clearTimeout(t.id)
    t.id = null
    this.showTimers.delete(t)
  }


  // The show's rate: 1 as recorded, 0.5 half as fast, 0 still. What is waiting keeps its place in show time.
  setRate (r)
  {
    r = Number(r)
    if (!isFinite(r) || r < 0) r = 1
    this.showNow()
    this.rate = r
    this.statusObj.rate = r
    for (const t of this.showTimers) this.arm(t)
    if (this.onRate) { try { this.onRate(r) } catch (err) { console.warn('[inact] onRate', err) } }
    this.updateCountDownClock()
  }


  // ---- beats ----
  // What the tempo and the beat are is the host's to say (`clock`: { bpm, beat, song }, `song`
  // true while a MIDI clock is followed and `beat` is the song's); with none it is the page's
  // parm clock, and with no tempo anywhere 120.
  readClock ()
  {
    try {
      if (this.clock) return this.clock() || {}
      if (typeof window !== 'undefined' && window.parm && window.parm.clock) return window.parm.clock() || {}
    } catch (err) { /* a clock that cannot be read is no clock */ }
    return {}
  }


  tempo ()
  {
    const bpm = Number(this.readClock().bpm)
    return bpm > 0 ? bpm : 120
  }


  // The beat it is: the song's while one runs, and counted on from there at the tempo when not
  // (so the count only ever jumps when a song starts or is moved, which the waits allow for)
  beatNow ()
  {
    const c = this.readClock()
    const now = Date.now()
    const bpm = Number(c.bpm) > 0 ? Number(c.bpm) : 120
    if (c.song && isFinite(c.beat)) this.beatC = c.beat
    else this.beatC += Math.max(0, now - this.beatAt) * bpm / 60000
    this.beatAt = now
    return this.beatC
  }


  // How long an entry stays, in what it is counted in: { v, unit } (unit BEATS, or none: seconds).
  // The maximum is seconds: a scene in beats that would outstay it is cut to it, in seconds.
  stay (entry)
  {
    if (entry && entry.unit === BEATS && entry.dur > 0) {
      const max = Number(this.statusObj.maxDur) || 0
      return max && inSeconds(entry.dur, BEATS, this.tempo()) > max ? { v: max } : { v: entry.dur, unit: BEATS }
    }
    return { v: this.durOf(entry) }
  }


  clearTimer ()
  {
    if (this.activeTimer)
    {
      this.cancel(this.activeTimer)
      this.activeTimer = null
    }
    if (this.activeBeats)
    {
      this.beats.cancel(this.activeBeats)
      this.activeBeats = null
    }
  }


  // What made the player is going (a panel, a window): nothing of it runs on. Without this the
  // timer went on pushing sketches from a player nothing showed.
  dispose ()
  {
    this.clearTimer()
    if (this.cuesOff) this.cuesOff()
    for (const t of [...this.showTimers]) this.cancel(t)
    if (this.countDownIntervalObject !== undefined)
    {
      clearInterval(this.countDownIntervalObject)
      this.countDownIntervalObject = undefined
    }
    this.realTimePlayback = false
    this.statusObj.playing = false
  }


  // unit BEATS: `dur` beats, ending on a beat when `snap` (by default: when it is whole beats)
  startTimer (dur, unit, snap)
  {
    this.clearTimer()
    if (unit === BEATS)
    {
      this.activeBeats = this.beats.after(dur, () => { this.activeBeats = null; this.boundTimerHandler() }, snap === undefined ? {} : { snap })
      return
    }
    const durMS = dur * 1000
    this.blastOffTime = this.showNow() + durMS
    this.activeTimer = this.after(durMS, this.boundTimerHandler)
  }


  // Show time the sketch that is up has left while it plays, in ms (a scene in beats: its beats at the tempo)
  leftMs ()
  {
    if (this.activeBeats) return this.beats.left(this.activeBeats) * 60000 / this.tempo() * (this.rate > 0 ? this.rate : 1)
    return this.blastOffTime - this.showNow()
  }


  // Seconds this sketch has yet to stay because someone is adjusting it: statusObj.holdDur after
  // the last touch of a parm control (0 = the option is off). A touch from before the sketch came
  // up does not count.
  holdRemaining ()
  {
    const hold = Number(this.statusObj.holdDur) || 0
    const touched = lastParmTouch()
    if (hold <= 0 || touched < (this.shownAt || 0)) return 0
    return Math.max(0, (touched + hold * 1000 - Date.now()) / 1000)
  }


  timerHandler (e)
  {
    this.activeTimer = null
    if(this.realTimePlayback)
    {
      // Someone is on the knobs: stay, and look again when their hold runs out
      const wait = this.holdRemaining()
      if (wait > 0)
      {
        this.holding = true
        this.startTimer(wait * this.rate)   // the hold is wall time
        return
      }
      this.moveDown(e, 'play');
    }
  }


  updateCountDownClock ()
  {
    // the countdown is the wait as the clock on the wall will have it: show time left, at the rate
    // (standing still, rate 0, it shows the show time left)
    const wall = ms => (this.rate > 0 ? ms / this.rate : ms)
    let tMinus
    let beatsLeft        // a scene counted in beats counts down in beats (and not during a hold, which is seconds)
    if (this.realTimePlayback)
    {
      // a hold in force shows in the countdown before the timer comes round to it
      const left = wall(this.leftMs())
      const held = this.holdRemaining() * 1000
      this.statusObj.holding = this.holding === true || held > left
      tMinus = -Math.max(left, held)
      if (this.activeBeats && !(held > left)) beatsLeft = this.beats.left(this.activeBeats)
    } else {
      // paused: the time the sketch has left, standing still (0.0 with no sketch of the player's up)
      this.statusObj.holding = false
      tMinus = -wall(this.pausedLeft || 0)
      if (this.pausedLeft !== undefined && this.pausedBeats !== undefined) beatsLeft = this.pausedBeats
    }
    this.statusObj.countBeats = beatsLeft !== undefined
    if (beatsLeft !== undefined) { this.statusObj.countdown = beatCount(beatsLeft); return }
    if (tMinus > 0) tMinus = 0;
    const tPlus = Math.abs(tMinus);
    let timeAsString = '';
    const secs = Math.trunc(tPlus / 1000).toString();
    const tenths = (Math.trunc(tPlus / 100) % 10).toString();
    const sign = tMinus < 0 ? '-' : ' ';
    timeAsString = sign + secs + '.' + tenths;
    this.statusObj.countdown = timeAsString;
    //console.log(timeAsString);
  }


  startCountdownClock ()
  {
    if (this.countDownIntervalObject === undefined)
    {
      this.countDownIntervalObject = setInterval(this.updateCountDownClock, 50)   // a sixteenth at 120 bpm is 125 ms
    }
  }


  doPlay (e)
  {
    this.realTimePlayback = !this.realTimePlayback

    if (this.realTimePlayback)
    {
      this.statusObj.playing = true;
      // Released: the sketch that is up carries on with the time it had left (a step forward is
      // the way to move on at once). With none up yet, play starts by stepping.
      if (this.pausedLeft !== undefined)
      {
        if (this.pausedBeats !== undefined) this.startTimer(this.pausedBeats, BEATS, this.pausedSnap)
        else this.startTimer(this.pausedLeft / 1000)
        this.pausedLeft = undefined
        this.pausedBeats = undefined
      } else {
        this.moveDown(e, 'play')
      }
      this.startCountdownClock()
      this.statusObj.playing = true;
    } else {
      // Paused: the sketch stays, and the clock stands at the time it had left
      this.pausedBeats = this.activeBeats ? this.beats.left(this.activeBeats) : undefined
      this.pausedSnap = this.activeBeats ? this.activeBeats.snap : undefined
      this.pausedLeft = Math.max(0, this.leftMs())
      this.clearTimer();
      this.statusObj.playing = false;
      this.holding = false
      this.updateCountDownClock()
    }
  }


  // ---- started by the song ----
  // Armed (a long press on Play), the show goes with the song: a MIDI Start begins it from the
  // top, a Stop pauses it where it is, a Continue carries on. Play and pause by hand work as ever
  // and leave it armed. Not armed, a song is nothing to the player (a show timed in beats still
  // counts on its beat). Returns whether anything was done.
  setArmed (on)
  {
    this.statusObj.armed = !!on
    return this.statusObj.armed
  }


  songEvent (type, e)
  {
    if (!this.statusObj.armed || this.playA.length === 0) return false
    if (type === 'start')
    {
      this.clearTimer()
      this.playerIndex = -1
      this.pausedLeft = undefined; this.pausedBeats = undefined; this.holding = false
      this.realTimePlayback = true
      this.statusObj.playing = true
      this.moveDown(e, 'play')
      this.startCountdownClock()
      return true
    }
    if (type === 'stop' && this.realTimePlayback) { this.doPlay(e); return true }
    if (type === 'continue' && !this.realTimePlayback) { this.doPlay(e); return true }
    return false
  }


  doStepForward (e)
  {
    this.moveDown(e, 'step');
  }


  doFastForward (e)
  {
    this.moveFast(e, 1)
  }


  doMark (e)
  {
    this.mark()
  }


  // Saves a recording to disk.
  // (e is the click: its window is where the file picker may open, the editors popup or this page)
  async saveFile (e)
  {
    let fileHandle;
    try {
      fileHandle = await getNewFileHandle((e && e.view) || window);
    } catch (ex) {
      if (ex.name === 'AbortError') {
        return;
      }
      const msg = 'An error occured trying to open the file.';
      console.error(msg, ex);
      alert(msg);
      return;
    }
    try {
      const text = this.recordingToText()
      await writeFile(fileHandle, text);
      // recordingA = [];

    } catch (ex) {
      const msg = 'Unable to save file.';
      console.error(msg, ex);
      alert(msg);
      return;
    }
  }

  async openFile (e)
  {
    let fhand;
    try {
      fhand = await getFileHandle((e && e.view) || window);
    } catch (ex) {
      if (ex.name !== 'AbortError') console.error('InAct: could not open the file picker', ex);
      return;
    }
    const file = await fhand.getFile();
    const text = await readFile(file);

    this.loadPlayer(text, { handle: fhand, name: file.name });
  }


  // The recording as an InAct file (the format is hyv's: extensions/inact/inact-format.js)
  recordingToText ()
  {
    return writeInAct(this.recordA)
  }


  // A cue started, or was stopped by a press, while the last recorded sketch was up: it is noted
  // with that sketch, so playing the recording back presses it again at the same moment.
  cueDone (n)
  {
    const last = this.recordA[this.recordA.length - 1]
    if (!last || !last.timeStamp) return
    if (!last.cues) last.cues = []
    last.cues.push({ n, at: Math.max(0, (Date.now() - last.timeStamp) / 1000) })
    this.liveChanged()
  }


  // A parm session has ended (hyg's editor): what live kept of it is the parmed code, which is no
  // sketch to come back to (its constants are calls for knobs, and its takes are not in it). The
  // entries holding that code get the sketch the session came to, baked, in its place; their
  // times and the cues pressed under them stay. So live shows a parm session as its result.
  // `each(entry)`, when given, is called for every entry rewritten (the host may have something to
  // say about its cues: a pass that came with the session is cue 0, pressed as the sketch comes up).
  // The next sketch to come up, if it is `to`, is `from` edited: it gets the cue presses live has
  // for `from` (those of the cues in `keep`, which the edit still has), at their times. Live is
  // never edited, so the edit is a new entry; without this it would sit still when taken into a show.
  carryCues (from, to, keep)
  {
    this.carried = null
    if (!from || typeof to !== 'string' || from === to) return 0
    for (let i = this.recordA.length - 1; i >= 0; i--) {
      const ent = this.recordA[i]
      if (ent.sketch !== from && !ent.sketch.endsWith(from)) continue
      const cues = (ent.cues || []).filter(c => !keep || keep.includes(c.n))
      this.carried = { to, cues }
      return cues.length
    }
    return 0
  }

  rewriteLive (from, to, each)
  {
    if (!from || typeof to !== 'string' || from === to) return 0
    let n = 0
    for (const ent of this.recordA) if (ent.sketch === from || ent.sketch.endsWith(from)) { ent.sketch = to; if (each) each(ent); n++ }
    if (n) this.liveChanged()
    return n
  }


  // The cues recorded with an entry, pressed again at their times (show time) from now. Those of
  // the entry before are called off. pressCue is the host's: it knows the Hydra.
  playCues (entry)
  {
    if (this.cuesOff) this.cuesOff()
    const from = this.beatNow()   // a cue in beats counts from where its sketch came up
    this.cuesOff = scheduleCues(entry, n => { if (this.pressCue) this.pressCue(n) }, {
      setTimer: (fn, ms) => this.after(ms, fn), clearTimer: t => this.cancel(t),
      setBeatTimer: (fn, beats) => this.beats.after(beats, fn, { from }), clearBeatTimer: h => this.beats.cancel(h),
    })
  }


  loadPlayer (text, file = null) {

    const before = this.snapshot()
    this.fileHandle = file ? file.handle : null
    this.statusObj.filename = file ? file.name : ''
    this.playA = [];
    // None of the new file's sketches is up yet: the first play or step forward shows the first one
    // (the index stood at 0, so they went to the second and the first waited for the loop to come round)
    this.playerIndex = -1;
    this.pausedLeft = undefined; this.pausedBeats = undefined;
    const textA = text.split(/\r\n|\n/)
    const aSize = textA.length
    if (aSize > 0 && textA[0].startsWith('{"code":'))
    {
      return this.loadJSONBase64(textA, before)
    }
    this.playA = parseInAct(text)
    this.statusObj.hasplay = this.playA.length > 0;
    this.statusObj.dirty = !file && this.playA.length > 0
    this.listChanged(before)
  }


  // ---- the show as a document: the list, the file it came from, whether it has changed since ----

  snapshot ()
  {
    return { list: this.playA, handle: this.fileHandle || null, filename: this.statusObj.filename || '', dirty: !!this.statusObj.dirty }
  }


  // A snapshot put back (an undo): the list, and the file it belonged to
  restore (snap)
  {
    this.setList(snap.list)
    this.fileHandle = snap.handle
    this.statusObj.filename = snap.filename
    this.statusObj.dirty = snap.dirty
  }


  // An empty show with no file. What is on screen stays; the player stops.
  newShow ()
  {
    const before = this.snapshot()
    this.clearTimer()
    if (this.cuesOff) this.cuesOff()
    this.realTimePlayback = false; this.statusObj.playing = false
    this.pausedLeft = undefined; this.pausedBeats = undefined; this.holding = false
    this.playA = []; this.playerIndex = -1
    this.fileHandle = null
    this.statusObj.filename = ''; this.statusObj.dirty = false
    this.statusObj.hasplay = false; this.statusObj.playerIndex = ''
    this.updateCountDownClock()
    this.listChanged(before)
  }


  // Save: back to the file the show came from or was last saved to; with none, Save As
  async save (e)
  {
    if (!this.fileHandle) return this.savePlayer(e)
    try {
      if (!(await verifyPermission(this.fileHandle, true))) return
      await writeFile(this.fileHandle, this.playerToText())
      this.statusObj.dirty = false
    } catch (ex) {
      console.error('InAct: unable to save the file', ex)
    }
  }


  // ---- the player's list seen and changed from outside (the film strip) ----

  // The list is another one: whoever shows it (onList is theirs) is told
  // (`before` is the snapshot of the show it takes the place of: theirs to keep for an undo)
  listChanged (before)
  {
    if (this.onList) { try { this.onList(this.playA, before) } catch (err) { console.warn('[inact] onList', err) } }
  }


  // How long an entry stays when played, in seconds: its own time (one in beats, at the tempo
  // there is now), the default without one, never past the maximum
  durOf (entry)
  {
    let dur = entry && entry.dur
    if (dur > 0 && entry.unit === BEATS) dur = inSeconds(dur, BEATS, this.tempo())
    if (!(dur > 0)) dur = Number(this.statusObj.defaultDur) || this.defaultDuration
    if (this.statusObj.maxDur && dur > this.statusObj.maxDur) dur = this.statusObj.maxDur
    return dur
  }


  // Where the player is: { index, at } with `at` seconds into the sketch that is up (it stands
  // still while paused, and at the sketch's end during a hold). null with none of the list up.
  position ()
  {
    const entry = this.playA[this.playerIndex]
    if (!entry) return null
    const dur = this.durOf(entry)
    const left = this.realTimePlayback ? this.leftMs() / 1000 : (this.pausedLeft || 0) / 1000
    return { index: this.playerIndex, at: Math.max(0, Math.min(dur, dur - left)) }
  }


  // Straight to entry i, as a step does
  jumpTo (e, i)
  {
    if (!this.playA[i]) return
    this.playerIndex = i
    this.loadAtIndex(e, 'step')
  }


  // The list after an edit (entries moved, taken out, put in, retimed). The sketch that is up
  // stays up and the index follows it to wherever it now stands; if it was taken out, the index
  // is the entry before its place, so the next step shows what now stands there. A change to how
  // long the sketch that is up stays takes effect at once.
  setList (list)
  {
    const before = this.playA
    const cur = before[this.playerIndex]
    const elapsed = cur ? this.position().at : 0
    this.playA = list.slice()
    if (cur) {
      const at = this.playA.indexOf(cur)
      const there = this.playA[this.playerIndex]
      if (at >= 0) this.playerIndex = at
      else if (there && (there.sketch === cur.sketch || this.playA.length === before.length)) {
        // changed where it stands (retimed, a cue moved, split, another sketch kept in its place): a new time counts from now on
        const now = this.stay(there); const was = this.stay(cur)
        if (now.v !== was.v || now.unit !== was.unit) {
          if (now.unit === BEATS) {
            const left = Math.max(0.05, now.v - elapsed * this.tempo() / 60)
            if (this.realTimePlayback) this.startTimer(left, BEATS, onGrid(now.v))
            else { this.pausedBeats = left; this.pausedSnap = onGrid(now.v); this.pausedLeft = inSeconds(left, BEATS, this.tempo()) * 1000 }
          } else {
            const left = Math.max(0.05, now.v - elapsed)
            if (this.realTimePlayback) this.startTimer(left); else { this.pausedLeft = left * 1000; this.pausedBeats = undefined }
          }
        }
      } else this.playerIndex = Math.min(this.playerIndex, this.playA.length) - 1 // taken out: the one before its place
    }
    this.statusObj.hasplay = this.playA.length > 0
    this.statusObj.dirty = true
    this.statusObj.playerIndex = this.playerIndex >= 0 ? this.playerIndex.toString() : ''
  }


  // The show as an InAct file
  playerToText ()
  {
    return writeInAct(this.playA)
  }


  // Save As: a file of the user's choosing, which becomes the show's file
  async savePlayer (e)
  {
    let fileHandle
    try {
      fileHandle = await getNewFileHandle((e && e.view) || window)
    } catch (ex) {
      if (ex.name !== 'AbortError') console.error('InAct: could not open the file picker', ex)
      return
    }
    try {
      await writeFile(fileHandle, this.playerToText())
      this.fileHandle = fileHandle
      this.statusObj.filename = fileHandle.name
      this.statusObj.dirty = false
    } catch (ex) {
      console.error('InAct: unable to save the file', ex)
    }
  }


  // Load a file in the JSON, base64 encoded scheme Olivia sent me for the archive.
  loadJSONBase64 (textA, before)
  {
    for (let ix = 0; ix < textA.length; ++ix) {
      let aLine
      try {
        aLine = JSON.parse(textA[ix]);
      } catch (err) {
        console.log('Parse error in loadJSONBase64: ' + err);
      }
      if (aLine !== undefined && aLine.code !== undefined)
      {
        try {
          const aSketch = decodeURIComponent(atob(aLine.code))
          if (aSketch.indexOf('initScreen') < 0) {
            this.playA.push({ sketch: aSketch, dur: 2 })
          } else {
            console.log('Skipped sketch with initScreen at line ' + ix);
          }
        } catch (exs) {
          console.log('Error decoding URI Component in loadJSONBase64: ' + exs);
        }
      }
    }
    this.playerIndex = -1
    this.statusObj.hasplay = this.playA.length > 0;
    this.statusObj.dirty = false
    this.listChanged(before)
    //	this.recordA = this.playA; // Used to export compressed hydra to uncompressed hydra.

  }


  loadAtIndex (e, what)
  {
    if (this.playA.length === 0) return;
    console.log('Load at X: ' + this.playerIndex);
    const entry = this.playA[this.playerIndex];
    if (!entry) return;

    const sketchInfo = {};
    sketchInfo.key = entry.key === true;
    // how it arrives (its //@ fx line): the stage's to act on. A length in beats is seconds by now, at this tempo
    if (entry.fx) {
      const { unit, ...fx } = entry.fx
      sketchInfo.fx = unit === BEATS && fx.dur >= 0 ? { ...fx, dur: Math.round(inSeconds(fx.dur, BEATS, this.tempo()) * 1000) / 1000 } : fx
    }
    sketchInfo.mark = entry.mark === true;
    sketchInfo.dur = entry.unit === BEATS ? this.durOf(entry) : entry.dur;
    this.updateText(entry.sketch, sketchInfo, e, what);
    // the cues pressed while this sketch was recorded, pressed again
    this.playCues(entry)
    this.shownAt = Date.now()
    this.holding = false
    const dur = this.durOf(entry)
    const stay = this.stay(entry)
    if (this.realTimePlayback)
    {
      this.clearTimer()
      this.startTimer(stay.v, stay.unit)
    } else {
      // stepped to while paused: its whole time waits for play
      this.pausedLeft = (Number(dur) || 0) * 1000
      this.pausedBeats = stay.unit === BEATS ? stay.v : undefined
      this.pausedSnap = undefined
    }
    const xStr = this.playerIndex.toString();
    this.statusObj.playerIndex = xStr;
    this.updateCountDownClock()
  }


  moveUp (e)
  {
    if (this.playA.length === 0) return;
    this.playerIndex--;
    if (this.playerIndex < 0) {
      this.playerIndex = this.playA.length - 1
    }
    this.loadAtIndex(e, 'step');
  }


  moveDown (e, what)
  {
    if (this.playA.length === 0) return;
    this.playerIndex++;
    if (this.playerIndex >= this.playA.length) this.playerIndex = 0
    this.loadAtIndex(e, what);
  }


  moveFast (e, dir)
  {
    if(this.playA.length === 0) return
    let loopMax = this.playA.length
    const playerXWas = this.playerIndex;
    while (loopMax > 0) {
      this.playerIndex += dir
      if (this.playerIndex < 0)
      {
        this.playerIndex = this.playA.length - 1
      }
      if (this.playerIndex >= this.playA.length)
      {
        this.playerIndex = 0
      }
      const ent = this.playA[this.playerIndex]
      if ((ent.mark !== undefined && ent.mark )
					|| (ent.dur !== undefined && this.durOf(ent) >= this.fastForwardDuration && ent.dur > 0))
      {
        this.loadAtIndex(e, 'fast');
        return
      }
      loopMax--;
    }
    // No mark or long-enough. Instead do a classic fastforw or fastrev.
    // (soon).
    this.playerIndex = playerXWas;
    let jump = 16
    if (this.playA.length <= jump)
    {
      jump = 4;
    }
    // Stop at 0 if jumping backward
    if (dir < 0 && playerXWas > 0 && jump > playerXWas) this.playerIndex = 0;
    else
      this.playerIndex += jump * dir;

    if (this.playerIndex < 0)
    {
      this.playerIndex = this.playA.length - 1
    } else if (this.playerIndex >= this.playA.length)
    {
      this.playerIndex = 0
    }
    this.loadAtIndex(e, 'fast');
  }


  mark (e) {
    if (this.recordA.length === 0) return;
    this.recordA[this.recordA.length - 1].mark = true;
    // Hack until a better UI gets made:
  }


  openSettings (e) {
    this.maxDuration = 1;
  }

} // end of InActorState class.


export { InActorState }

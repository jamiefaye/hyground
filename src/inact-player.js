// One InAct player and what goes with it, whoever is showing it: the state that plays the show
// (InActorState), the status it reports, the show's undo and the live log. It is made by what
// plays (a stage, an editor with a monitor) and outlives the panels that show it: a panel made
// its own once, so closing the live editor or going fullscreen left a player running with no
// controls and the next panel began another with an empty show.
//
// Several panels may show one player (the stage's row and the live editor over the picture).
// Each is a view: `watch({ replaced, edited, live })` and it is told of what another did.
// No Vue here: hand in `info` already reactive and the panels follow it.
import { InActorState } from './InActorState.js'
import { openLiveLog } from './live-log.js'
import { pageCapture } from './picon-capture.js'

// holdDur: while playing, a sketch stays this long after the last touch of a parm control (0 = off)
export const newInfo = () => ({
  countdown: ' 0.0', playerIndex: '', defaultDur: 2.0, maxDur: 0.0, holdDur: 0.0, holding: false,
  filename: '', dirty: false, hasplay: false, hasrecord: false, playing: false,
  canUndo: false, canRedo: false,
  rate: 1,   // the show's rate (state.setRate): 1 as recorded
  armed: false,   // a long press on Play: the show starts with the song (a MIDI Start)
})

// songClock: where a song's start and stop are heard, `() => clock` with `clock.on(fn)` giving the
// way to stop listening (the midi extension's clock follower, once the page has MIDI), asked for
// when the player is first armed. It may return a promise.
const pageClock = async (win) => {
  if (!win) return null
  if (!win.midi) { try { const { installParm } = await import('./Parm.js'); await installParm() } catch (err) { console.warn('[inact] no MIDI to hear a song start by', err) } }
  return win.midi && win.midi.clock ? win.midi.clock : null
}

export function createInActPlayer ({ update, source = 'page', info = newInfo(), liveLog = openLiveLog({ source }), limit = 50, win = (typeof window === 'undefined' ? null : window), songClock = () => pageClock(win) } = {}) {
  const state = new InActorState(update, info)
  const undoA = []; const redoA = []
  const views = new Set()
  const stacks = () => { info.canUndo = undoA.length > 0; info.canRedo = redoA.length > 0 }
  const push = (stack, snap) => { stack.push(snap); if (stack.length > limit) stack.shift() }
  const tell = (what, arg, but) => {
    for (const v of views) {
      if (v === but || !v[what]) continue
      try { v[what](arg) } catch (err) { console.warn('[inact] a view of the player', err) }
    }
  }

  // What the stacks hold is the show as it stood (state.snapshot(): the list and its file), so
  // another show taking this one's place (new, open, a recording loaded) is a step like any other
  // and undo brings the old one back: nothing asks "discard changes?" in the middle of a set.
  state.onList = (list, before) => {
    if (before && before.list.length) { push(undoA, before); redoA.length = 0 }
    stacks()
    tell('replaced', list)
  }
  state.onLive = entries => { liveLog.write(entries); tell('live', entries) }

  // every sketch that comes up is pictured, a moment later, for the frames that show it (picons.js).
  // By its text as evaluated and as live keeps it (the two differ only when hyv hands over a preamble)
  if (win) state.onShown = (hydra, text, code) => { const cap = pageCapture(); cap.shown(hydra, text); if (code !== text) cap.shown(hydra, code) }

  liveLog.prune()
  const saveLive = () => { liveLog.flush() }
  if (win) win.addEventListener('pagehide', saveLive)

  // armed: the show starts with the song. The clock is listened to only while armed.
  let unhear = null; let hearing = 0
  const heard = (ev) => {
    if (!ev || ev.type === 'tempo') return
    if (state.songEvent(ev.type)) console.log(`inact: song ${ev.type}${ev.source ? ' from ' + ev.source : ''}: the show ${ev.type === 'start' ? 'starts from the top' : ev.type === 'stop' ? 'is paused' : 'carries on'}`)
  }
  const arm = async (on) => {
    state.setArmed(on)
    const mine = ++hearing
    if (unhear) { unhear(); unhear = null }
    if (!on) return false
    let clock = null
    try { clock = await songClock() } catch (err) { console.warn('[inact] song clock', err) }
    if (mine !== hearing) return info.armed              // armed and let go again meanwhile
    if (clock && clock.on) unhear = clock.on(heard)
    return !!unhear
  }

  const step = (from, to, by) => {
    if (!from.length) return null
    to.push(state.snapshot())
    const snap = from.pop()
    state.restore(snap)
    stacks()
    tell('edited', snap.list, by)
    return snap
  }

  return {
    state, info, liveLog, source,
    // a view: { replaced(list), edited(list), live(entries) }, each optional; returns its way out
    watch (view) { views.add(view); return () => { views.delete(view) } },
    // the show after an edit, as one undo step; `by` is the view that made it (it is not told)
    edit (list, by) {
      push(undoA, state.snapshot()); redoA.length = 0
      state.setList(list)
      stacks()
      tell('edited', state.playA, by)
    },
    undo (by) { return step(undoA, redoA, by) },
    redo (by) { return step(redoA, undoA, by) },
    // armed (true) the show starts with the song; resolves to whether there is a clock to hear it by
    arm,
    // what made it is going: nothing of it runs on
    dispose () {
      hearing++; if (unhear) { unhear(); unhear = null }
      state.dispose()
      liveLog.flush()
      if (win) win.removeEventListener('pagehide', saveLive)
      views.clear()
    },
  }
}

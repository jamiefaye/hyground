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

// holdDur: while playing, a sketch stays this long after the last touch of a parm control (0 = off)
export const newInfo = () => ({
  countdown: ' 0.0', playerIndex: '', defaultDur: 2.0, maxDur: 0.0, holdDur: 0.0, holding: false,
  filename: '', dirty: false, hasplay: false, hasrecord: false, playing: false,
  canUndo: false, canRedo: false,
  rate: 1,   // the show's rate (state.setRate): 1 as recorded
})

export function createInActPlayer ({ update, source = 'page', info = newInfo(), liveLog = openLiveLog({ source }), limit = 50, win = (typeof window === 'undefined' ? null : window) } = {}) {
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

  liveLog.prune()
  const saveLive = () => { liveLog.flush() }
  if (win) win.addEventListener('pagehide', saveLive)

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
    // what made it is going: nothing of it runs on
    dispose () {
      state.dispose()
      liveLog.flush()
      if (win) win.removeEventListener('pagehide', saveLive)
      views.clear()
    },
  }
}

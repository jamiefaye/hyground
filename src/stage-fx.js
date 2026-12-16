// The stage's compositor: transitions between scenes (STAGE-FX-PLAN.md).
//
// Three Hydras on one GPU device. Two take scenes and put nothing on a canvas; the third, the
// compositor, owns the canvas: it shows the scene Hydra that is on screen directly, or, while a
// transition is in flight, a transition's sketch over both, given to it as the names A (the scene
// going), B (the scene coming), M (an output of its own, for a mask) and p (progress, 0 to 1).
//
// The rule: a show is runs of scenes, each run starting at a `key` scene, and transitions happen
// only between runs.
//   - a scene that is not key goes to the Hydra on screen and plays over what is running there, as
//     a live-coded change does. Nothing here is involved.
//   - a key scene that arrives by a transition goes to the other Hydra, the spare, which is clean.
//     When the transition is complete the two swap names: nothing is copied, the Hydra that was B is
//     from then on the one on screen with everything it had, and the old one is reset.
//   - a key scene with no transition is a cut: hush() and evaluate in the Hydra on screen.
//
// Who is on screen, who is the spare and whether a transition is in flight is the small state
// below, changed only by the functions beside it and tested with no GPU. Everything else in hyg
// sees "a scene arrives, this way" and `current()`, the Hydra the newest scene runs in.

// ---- the state, pure

/** on: which of the two scene Hydras (0 | 1) is on screen. flight: null, or the transition in
 *  flight: { to, phase } with phase 'eval' (the scene coming is being evaluated), 'warm' (the
 *  transition's sketch runs unseen until its chains are in) or 'run' (shown, p moving). */
export function fxState () {
  return { on: 0, flight: null }
}

/** What a scene arriving does: { how, where, finish }.
 *  how: 'over' (plays over what runs), 'cut' (hush, then the scene) or 'transition'.
 *  where: the scene Hydra it is evaluated in. finish: a transition in flight ends first. */
export function plan (st, { key = false, fx = false } = {}) {
  if (!key) return { how: 'over', where: st.flight ? st.flight.to : st.on, finish: false }
  const on = st.flight ? st.flight.to : st.on // where the picture is once the flight has ended
  if (!fx) return { how: 'cut', where: on, finish: !!st.flight }
  return { how: 'transition', where: 1 - on, finish: !!st.flight }
}

export function begin (st) { st.flight = { to: 1 - st.on, phase: 'eval' }; return st.flight }
/** The transition is complete: B is on screen. Returns the Hydra that was on screen, to be reset. */
export function done (st) { const old = st.on; st.on = st.flight.to; st.flight = null; return old }
/** The transition is given up: A stays. Returns the Hydra that was to come, to be reset. */
export function abandon (st) { const to = st.flight.to; st.flight = null; return to }
/** The scene Hydras that are ticked: the one on screen, and the one coming while a transition is in flight. */
export function ticked (st) { return st.flight ? [st.on, st.flight.to] : [st.on] }
/** The Hydra the newest scene runs in: where a cue, a knob or a live-coded change belongs. */
export function newest (st) { return st.flight ? st.flight.to : st.on }
export function describe (st) {
  const name = i => 'ab'[i]
  if (!st.flight) return `on screen: ${name(st.on)}, shown directly; spare: ${name(1 - st.on)}, not ticked`
  const how = { eval: 'the scene coming is being evaluated, A shown directly', warm: 'the transition is warming up unseen, A shown directly', run: 'combined' }[st.flight.phase]
  return `in flight: A = ${name(st.on)}, B = ${name(st.flight.to)}; ${how}`
}

// ---- the built-in transitions (step 3 of the plan adds the rest; these are the text a show could carry)

export const DISSOLVE = { name: 'dissolve', dur: 0.5, text: 'src(A).blend(B, p).out()' }

// A matte in M (white where B shows), then A and B mixed by it. M is read a frame late, as any
// output reads another, which the warm-up before a transition is shown allows for. A chain that
// adds ends in opaque(): add() sums alpha too, and a float stage would show the sum as light.
const byMatte = matte => `${matte}.opaque().out(M)\nsrc(A).mult(src(M).invert()).add(src(B).mult(src(M))).opaque().out()`

/** dip: A down to black, then B up from it. */
export const DIP = { name: 'dip', dur: 1, text: 'src(A).blend(B, () => (p < 0.5 ? 0 : 1)).color(() => Math.abs(1 - 2 * p), () => Math.abs(1 - 2 * p), () => Math.abs(1 - 2 * p)).out()' }
/** wipe: B comes across from the left behind a soft edge. */
export const WIPE = { name: 'wipe', dur: 0.7, text: byMatte('gradient(0).r().invert().thresh(() => 1.04 - p * 1.08, 0.02)') }
/** iris: B opens from the middle in a circle (round on any screen shape). */
export const IRIS = { name: 'iris', dur: 0.8, text: byMatte('shape(64, () => p * 2.2, 0.03).scale(1, () => height / width)') }
/** push: B comes in from the right and pushes A out to the left. (p is given as it is: `() => p` would
 *  hand back the param and not its number; `() => p - 1` is a number because the sum asks for one.) */
export const PUSH = { name: 'push', dur: 0.6, text: 'srcb(A).offset(p, 0).add(srcb(B).offset(() => p - 1, 0)).opaque().out()' }
/** luma: B comes through A's brightest parts first, the dark ones last. */
export const LUMA = { name: 'luma', dur: 1, text: byMatte('src(A).thresh(() => 1.05 - p * 1.1, 0.05)') }

export const TRANSITIONS = { dissolve: DISSOLVE, dip: DIP, wipe: WIPE, iris: IRIS, push: PUSH, luma: LUMA }
/** The names a scene can be given, in the order a list shows them: a cut, then the transitions. */
export const transitionNames = () => ['cut', ...Object.keys(TRANSITIONS)]

/**
 * What a key scene's `fx` ({ name, dur? }, from its `//@ fx` line, or nothing) comes to:
 * null for a cut, or the transition { name, dur, text } with the scene's own length when it gives one.
 * With nothing set it is `fallback` (a name: the host's default). A name nobody knows is the fallback
 * too, and said once (show must go on).
 */
const unknownSaid = new Set()
export function transitionFor (fx, fallback = 'cut', warn = console.warn) {
  let name = fx && fx.name ? String(fx.name) : fallback
  if (name !== 'cut' && !TRANSITIONS[name]) {
    if (!unknownSaid.has(name)) { unknownSaid.add(name); try { warn(`fx: no transition called '${name}': the default instead`) } catch { /* */ } }
    name = fallback
  }
  const t = TRANSITIONS[name]
  if (!t) return null
  const dur = fx && fx.name === name && fx.dur >= 0 ? fx.dur : t.dur
  return { name: t.name, dur, text: t.text }
}
/**
 * What live keeps of how a scene came in, from what the compositor told (`told` of fx.scene):
 * { key, fx } for a key scene, the transition that ran or a cut; nothing for one that played over
 * what was running.
 */
export function arrival (told) {
  if (!told || (told.how !== 'cut' && told.how !== 'transition')) return null
  return { key: true, fx: told.how === 'transition' && told.fx ? { name: told.fx.name, dur: told.fx.dur } : { name: 'cut' } }
}
/** A scene's fx as a few words for a label: 'dissolve 0.5', 'cut', or '' when nothing is set. */
export function fxLabel (fx) {
  if (!fx || !fx.name) return ''
  return fx.dur >= 0 && fx.name !== 'cut' ? `${fx.name} ${Math.round(fx.dur * 100) / 100}${fx.unit === 'b' ? 'b' : ''}` : fx.name
}

// ---- the compositor

/**
 * createStageFx({ comp, makeScene, ... }) -> the compositor, once both scene Hydras are made.
 *   comp        the Hydra that owns the canvas (createHydra, WebGPU): needs present(), reset(), building()
 *   makeScene   async (i) => a scene Hydra on comp's device, made with { present: false }
 *   hushFor     (text, last) => true when a scene that plays over must hush first (hyg: a new parmed sketch)
 *   onCurrent   (hydra) => told when the Hydra the newest scene runs in changes
 *   log         a line for each change, 'fx: ...'
 *   warmFrames  frames with nothing building before a transition is shown (2: an output reads another a frame late)
 *   warmLimit   seconds after which it is shown anyway (show must go on)
 */
export async function createStageFx ({ comp, makeScene, hushFor = () => false, onCurrent = () => {}, log = console.log, warmFrames = 2, warmLimit = 2 }) {
  const scenes = [await makeScene(0), await makeScene(1)]
  const st = fxState()
  const last = [null, null] // the text last evaluated in each scene Hydra
  let queue = Promise.resolve() // scenes arrive one at a time: an eval is awaited
  let disposed = false
  let current = null
  const say = what => { try { log(`fx: ${what}  [${describe(st)}]`) } catch { /* a log never stops the show */ } }

  // A scene's picture is the output it chose with render(o1), o0 unless it said; read each frame, so it follows
  const shown = h => h.output || h.o[0]
  // all src() asks of its argument, and isOutput so it is read as an output is: on WebGPU those are read
  // with y turned over, and without the mark A and B stood on their heads for the length of every transition
  const picture = i => ({ isOutput: true, getTexture: () => shown(scenes[i]).getTexture() })
  const building = h => !!(h.building && h.building())
  const safely = (what, fn) => { try { return fn() } catch (err) { console.warn(`fx: ${what}:`, err) } }
  const tellCurrent = () => { const h = scenes[newest(st)]; if (h !== current) { current = h; safely('onCurrent', () => onCurrent(h)) } }

  // the compositor starts clean, showing the scene on screen
  safely('reset', () => comp.reset())
  comp.present(shown(scenes[st.on]))
  tellCurrent()
  say('ready')

  function finish (why) {
    const old = done(st)
    comp.present(shown(scenes[st.on])) // the new A, directly, before anything else
    safely('reset', () => comp.reset()) // the transition's sketch is over, M cleared
    safely('reset', () => scenes[old].reset()) // the old A is the spare, clean for the next scene
    last[old] = null
    say(`complete (${why})`)
    tellCurrent()
  }

  function giveUp (why) {
    const to = abandon(st)
    comp.present(shown(scenes[st.on]))
    safely('reset', () => comp.reset())
    safely('reset', () => scenes[to].reset())
    last[to] = null
    say(`given up (${why}): the scene on screen stays`)
    tellCurrent()
  }

  // `told`, the caller's, is filled with how the scene came in, once it has: how ('over', 'cut',
  // 'transition') and for a transition its name and length (what live records)
  async function arrive (text, info, fx, told) {
    if (disposed) return null
    const d = plan(st, { key: !!(info && info.key), fx: !!fx })
    if (d.finish) finish('another scene arrived')
    const h = scenes[d.where]
    if (told) told.how = d.how
    if (d.how !== 'transition') {
      if (d.how === 'cut' || hushFor(text, last[d.where])) h.hush()
      last[d.where] = text
      await h.eval(text) // a throw is the caller's to report; the picture stays
      if (d.how === 'cut') say('cut')
      return h
    }
    // by a transition: the scene goes to the spare, which is clean, and is ticked from now on
    const flight = begin(st)
    flight.fx = fx; flight.t = 0; flight.clear = 0; flight.waited = 0
    tellCurrent()
    try {
      last[d.where] = text
      await h.eval(text)
    } catch (err) {
      if (st.flight === flight) giveUp('the scene did not run')
      throw err
    }
    if (st.flight !== flight || disposed) return h // overtaken while it was evaluated
    // The transition's sketch, evaluated afresh: its names set first, and A still on the canvas
    // while its chains come in (present(..., { run: true })): nothing half-built is ever shown
    const s = comp.synth
    s.A = picture(st.on); s.B = picture(flight.to); s.M = comp.o[3]
    flight.p = s.p = s.param(0)
    comp.present(shown(scenes[st.on]), { run: true })
    try {
      await comp.eval(fx.text)
    } catch (err) {
      console.warn(`fx: the transition '${fx.name}' did not run; a cut instead:`, err)
      if (st.flight === flight) finish('the transition did not run')
      if (told) told.how = 'cut'
      return h
    }
    if (st.flight === flight) { flight.phase = 'warm'; say(`'${fx.name}' ${fx.dur} s, warming up`) }
    if (told) told.fx = { name: fx.name, dur: Math.max(0, Number(fx.dur) || 0) }
    return h
  }

  /** One frame. dt in ms, as Hydra's tick. */
  function tick (dt) {
    if (disposed) return
    let f = st.flight
    if (f && f.phase === 'run' && f.t >= f.dur) { finish('by the clock'); f = null }
    for (const i of ticked(st)) safely('a scene\'s frame', () => scenes[i].tick(dt))
    if (f && f.phase === 'warm') {
      f.clear = (building(comp) || building(scenes[f.to])) ? 0 : f.clear + 1
      f.waited += dt
      if (f.clear > warmFrames || f.waited > warmLimit * 1000) {
        comp.present(null) // the transition's own output from this frame on
        f.phase = 'run'; f.t = 0; f.dur = Math.max(0, Number(f.fx.dur) || 0)
        say(`'${f.fx.name}' shown after ${Math.round(f.waited)} ms`)
      } else comp.present(shown(scenes[st.on]), { run: true })
    } else if (f && f.phase === 'run') {
      f.t += dt * 0.001 * (comp.rate ?? 1) // show time: the show's rate stretches a transition
      f.p.set(f.dur > 0 ? Math.min(1, f.t / f.dur) : 1)
    } else comp.present(shown(scenes[st.on])) // direct; follows a render(o1) in the scene
    safely('the compositor\'s frame', () => comp.tick(dt))
  }

  return {
    /** A scene arrives. fx: null (as its key flag says: over, or a cut) or a transition { name, dur, text };
     *  a transition is only taken by a key scene. `told`, an object of the caller's, is given `how`
     *  ('over', 'cut', 'transition') and for a transition `fx: { name, dur }`: what happened. Resolves to the Hydra it runs in; rejects if it did not run. */
    scene (text, info = {}, fx = null, told = null) {
      const job = queue.then(() => arrive(text, info, fx, told))
      queue = job.catch(() => {})
      return job
    },
    tick,
    /** The Hydra the newest scene runs in. */
    current: () => scenes[newest(st)],
    /** Both scene Hydras (for the rate, a halt, a resize). */
    hydras: () => scenes.slice(),
    state: () => describe(st),
    raw: () => {
      const f = st.flight
      return { on: st.on, flight: f ? { to: f.to, phase: f.phase, t: f.t, name: f.fx ? f.fx.name : '', dur: f.phase === 'run' ? f.dur : (f.fx ? f.fx.dur : 0), p: f.p ? Number(f.p.value) : 0, waited: f.waited } : null }
    },
    resize (w, h) { for (const s of scenes) safely('resize', () => s.setResolution && s.setResolution(w, h)) },
    /** The canvas goes back to the compositor's own Hydra; the scene Hydras are destroyed. */
    dispose () {
      if (disposed) return
      disposed = true
      st.flight = null
      safely('present', () => comp.present(null))
      safely('reset', () => comp.reset())
      for (const k of ['A', 'B', 'M', 'p']) delete comp.synth[k]
      for (const s of scenes) safely('destroy', () => s._destroy && s._destroy())
      say('off')
    },
  }
}

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abandon, begin, createStageFx, describe, DISSOLVE, done, fxLabel, fxState, newest, plan, ticked, transitionFor, transitionNames } from './stage-fx.js'

// ---- the state

test('a scene that is not key plays over the Hydra on screen', () => {
  const st = fxState()
  assert.deepEqual(plan(st, {}), { how: 'over', where: 0, finish: false })
  assert.deepEqual(plan(st, { fx: true }), { how: 'over', where: 0, finish: false }) // a transition is a key scene's
})

test('a key scene cuts in the Hydra on screen, or goes to the spare by a transition', () => {
  const st = fxState()
  assert.deepEqual(plan(st, { key: true }), { how: 'cut', where: 0, finish: false })
  assert.deepEqual(plan(st, { key: true, fx: true }), { how: 'transition', where: 1, finish: false })
})

test('done swaps the names and gives the old one back to be reset; abandon keeps A', () => {
  const st = fxState()
  begin(st)
  assert.deepEqual(ticked(st), [0, 1])
  assert.equal(newest(st), 1)
  assert.equal(done(st), 0)
  assert.equal(st.on, 1); assert.equal(st.flight, null)
  assert.deepEqual(ticked(st), [1])
  begin(st)
  assert.equal(st.flight.to, 0)
  assert.equal(abandon(st), 0)
  assert.equal(st.on, 1)
  assert.match(describe(st), /on screen: b/)
})

test('in flight: a scene that is not key goes to the one coming; a key scene ends the flight first', () => {
  const st = fxState()
  begin(st)
  assert.deepEqual(plan(st, {}), { how: 'over', where: 1, finish: false })
  assert.deepEqual(plan(st, { key: true }), { how: 'cut', where: 1, finish: true })
  assert.deepEqual(plan(st, { key: true, fx: true }), { how: 'transition', where: 0, finish: true })
})

// ---- the compositor, over Hydras that only keep notes

const fake = (name, notes) => {
  const h = {
    name, ticks: 0, texts: [], shows: [], pending: 0, rate: 1,
    o: [0, 1, 2, 3].map(i => ({ id: `${name}.o${i}`, getTexture: () => `${name}.o${i}@${h.ticks}` })),
    synth: { param: v => { const p = () => p.value; p.value = v; p.set = x => { p.value = x; return p }; return p } },
    eval: async text => { if (/BAD/.test(text)) throw new Error('bad sketch'); h.texts.push(text); notes.push(`${name} eval ${text}`) },
    tick: () => { h.ticks++; if (h.pending > 0) h.pending-- },
    hush: () => notes.push(`${name} hush`),
    reset: () => notes.push(`${name} reset`),
    present: (out, opt) => h.shows.push(out ? out.id + (opt && opt.run ? ' (running unseen)' : '') : 'own'),
    building: () => h.pending > 0,
    setResolution: (w, ht) => notes.push(`${name} ${w}x${ht}`),
    _destroy: () => notes.push(`${name} destroyed`),
  }
  h.output = h.o[0]
  return h
}
const rig = async (opts = {}) => {
  const notes = [], said = [], currents = []
  const comp = fake('comp', notes), a = fake('a', notes), b = fake('b', notes)
  const fx = await createStageFx({ comp, makeScene: async i => [a, b][i], log: t => said.push(t), onCurrent: h => currents.push(h.name), ...opts })
  const frames = (n, dt = 100) => { for (let i = 0; i < n; i++) fx.tick(dt) }
  const showing = () => comp.shows[comp.shows.length - 1]
  return { fx, comp, a, b, notes, said, currents, frames, showing }
}

test('it starts with a on screen, shown directly, and only a ticked', async () => {
  const { fx, comp, a, b, frames, showing, currents } = await rig()
  frames(3)
  assert.equal(showing(), 'a.o0')
  assert.equal(a.ticks, 3); assert.equal(b.ticks, 0); assert.equal(comp.ticks, 3)
  assert.equal(fx.current(), a)
  assert.deepEqual(currents, ['a'])
})

test('scenes that are not key all go to the Hydra on screen; nothing is hushed, the spare never ticked', async () => {
  const { fx, a, b, notes, frames } = await rig()
  await fx.scene('one'); frames(2); await fx.scene('two', {}, DISSOLVE); frames(2)
  assert.deepEqual(a.texts, ['one', 'two'])
  assert.equal(b.ticks, 0)
  assert.ok(!notes.includes('a hush') && !notes.includes('a reset'))
  assert.equal(fx.raw().flight, null)
})

test('a key scene with no transition is a cut: hush and evaluate, same Hydra', async () => {
  const { fx, a, notes } = await rig()
  await fx.scene('one'); notes.length = 0
  await fx.scene('two', { key: true })
  assert.deepEqual(notes, ['a hush', 'a eval two'])
  assert.equal(fx.current(), a)
})

test('a key scene by a transition: warmed up unseen, shown, then the names swap and the old one is reset', async () => {
  const { fx, comp, a, b, notes, frames, showing, currents } = await rig()
  await fx.scene('one'); frames(2)
  comp.pending = 3 // the transition's chains take three frames to come in
  const h = await fx.scene('two', { key: true }, DISSOLVE)
  assert.equal(h, b)
  assert.equal(fx.current(), b) // cues and knobs belong to the scene coming
  assert.equal(fx.raw().flight.phase, 'warm')
  assert.equal(comp.synth.A.getTexture(), 'a.o0@2'); assert.equal(comp.synth.B.getTexture(), 'b.o0@0')
  assert.equal(comp.synth.M, comp.o[3])
  frames(3)
  assert.equal(showing(), 'a.o0 (running unseen)') // still building: A stays on the canvas
  assert.equal(fx.raw().flight.phase, 'warm')
  frames(3) // two clear frames, then shown
  assert.equal(fx.raw().flight.phase, 'run')
  assert.equal(showing(), 'own')
  assert.equal(comp.synth.p(), 0)
  frames(2) // 100 ms a frame, 0.5 s long
  assert.ok(Math.abs(comp.synth.p() - 0.4) < 1e-9)
  assert.equal(a.ticks, b.ticks + 2) // both ticked every frame of the flight, one tick each
  frames(4)
  assert.equal(comp.synth.p(), 1)
  assert.equal(fx.raw().flight, null)
  assert.equal(fx.raw().on, 1)
  assert.equal(showing(), 'b.o0')
  assert.deepEqual(notes.slice(-2), ['comp reset', 'a reset'])
  const ticksA = a.ticks; frames(3)
  assert.equal(a.ticks, ticksA) // the spare is not ticked
  assert.deepEqual(currents, ['a', 'b'])
  // and the next run's scenes play over b
  await fx.scene('three')
  assert.deepEqual(b.texts, ['two', 'three'])
})

test('the show\'s rate stretches a transition; rate 0 stands it still', async () => {
  const { fx, comp, frames } = await rig()
  await fx.scene('two', { key: true }, DISSOLVE)
  frames(3) // warmed and shown
  assert.equal(fx.raw().flight.phase, 'run')
  comp.rate = 0.5; frames(2)
  assert.ok(Math.abs(comp.synth.p() - 0.2) < 1e-9)
  comp.rate = 0; frames(5)
  assert.ok(Math.abs(comp.synth.p() - 0.2) < 1e-9)
  assert.equal(fx.raw().flight.phase, 'run')
})

test('a transition that never finishes building is shown anyway after the limit', async () => {
  const { fx, comp, frames } = await rig({ warmLimit: 0.5 })
  comp.pending = 1e9
  await fx.scene('two', { key: true }, DISSOLVE)
  frames(5); assert.equal(fx.raw().flight.phase, 'warm')
  frames(1); assert.equal(fx.raw().flight.phase, 'run')
})

test('a key scene arriving in flight ends the flight at once and starts from there', async () => {
  const { fx, a, notes, frames } = await rig()
  await fx.scene('two', { key: true }, DISSOLVE); frames(4)
  notes.length = 0
  const h = await fx.scene('three', { key: true }, DISSOLVE)
  assert.equal(h, a) // b is on screen now, a was reset and takes the new scene
  assert.deepEqual(notes.slice(0, 3), ['comp reset', 'a reset', 'a eval three'])
  assert.equal(fx.raw().on, 1); assert.equal(fx.raw().flight.to, 0)
})

test('a scene that is not key arriving in flight goes to the scene coming, and the flight goes on', async () => {
  const { fx, b, frames } = await rig()
  await fx.scene('two', { key: true }, DISSOLVE); frames(4)
  await fx.scene('two and a bit')
  assert.deepEqual(b.texts, ['two', 'two and a bit'])
  assert.equal(fx.raw().flight.phase, 'run')
})

test('a scene that does not run: the one on screen stays and the spare is reset', async () => {
  const { fx, a, notes, frames, showing } = await rig()
  await fx.scene('one'); frames(1); notes.length = 0
  await assert.rejects(fx.scene('BAD', { key: true }, DISSOLVE))
  assert.equal(fx.raw().flight, null); assert.equal(fx.raw().on, 0)
  assert.ok(notes.includes('b reset'))
  frames(1); assert.equal(showing(), 'a.o0')
  assert.equal(fx.current(), a)
  await fx.scene('after') // and the queue goes on
  assert.deepEqual(a.texts, ['one', 'after'])
})

test('a transition that does not run is a cut to the new scene', async () => {
  const { fx, b, frames, showing } = await rig()
  await fx.scene('two', { key: true }, { name: 'broken', dur: 1, text: 'BAD' })
  assert.equal(fx.raw().flight, null); assert.equal(fx.raw().on, 1)
  frames(1); assert.equal(showing(), 'b.o0')
  assert.equal(fx.current(), b)
})

test('a scene that plays over hushes first when the host says so (a new parmed sketch)', async () => {
  const { fx, notes } = await rig({ hushFor: (text, last) => /parm/.test(text) && text !== last })
  await fx.scene('parm 1'); await fx.scene('parm 1'); await fx.scene('plain')
  assert.deepEqual(notes.filter(n => /^a /.test(n)), ['a hush', 'a eval parm 1', 'a eval parm 1', 'a eval plain'])
})

test('the picture follows the output a scene chose with render()', async () => {
  const { a, frames, showing } = await rig()
  a.output = a.o[1]; frames(1)
  assert.equal(showing(), 'a.o1')
})

test('dispose gives the canvas back and destroys the scene Hydras', async () => {
  const { fx, comp, notes, showing } = await rig()
  await fx.scene('two', { key: true }, DISSOLVE)
  fx.dispose()
  assert.equal(showing(), 'own')
  assert.ok(notes.includes('a destroyed') && notes.includes('b destroyed'))
  assert.equal(comp.synth.A, undefined)
  fx.tick(16) // and a late frame does nothing
})

test('a scene\'s fx comes to a cut or a transition; nothing set is the default; an unknown name too', () => {
  const said = []
  assert.equal(transitionFor({ name: 'cut' }, 'dissolve'), null)
  assert.deepEqual(transitionFor({ name: 'dissolve' }, 'cut'), { name: 'dissolve', dur: 0.5, text: DISSOLVE.text })
  assert.equal(transitionFor({ name: 'dissolve', dur: 3 }, 'cut').dur, 3)
  assert.equal(transitionFor({ name: 'dissolve', dur: 0 }, 'cut').dur, 0)
  assert.equal(transitionFor(null, 'cut'), null)
  assert.equal(transitionFor(undefined, 'dissolve').name, 'dissolve')
  assert.equal(transitionFor({ name: 'sparkle', dur: 9 }, 'dissolve', t => said.push(t)).dur, 0.5)   // the default's own length
  assert.equal(transitionFor({ name: 'sparkle' }, 'cut', t => said.push(t)), null)
  assert.equal(said.length, 1)                                                                          // said once
  assert.deepEqual(transitionNames(), ['cut', 'dissolve', 'dip', 'wipe', 'iris', 'push', 'luma'])
  for (const n of transitionNames().slice(1)) {   // each is a whole transition: its own name, a length, a sketch that ends on the compositor's o0
    const t = transitionFor({ name: n }, 'cut')
    assert.equal(t.name, n); assert.ok(t.dur > 0); assert.match(t.text, /\.out\(\)$/)
  }
  assert.equal(fxLabel({ name: 'dissolve', dur: 0.5 }), 'dissolve 0.5')
  assert.equal(fxLabel({ name: 'dissolve' }), 'dissolve')
  assert.equal(fxLabel({ name: 'cut' }), 'cut')
  assert.equal(fxLabel(null), '')
})

test('the compositor tells how a scene came in, and live keeps a key scene\'s transition', async () => {
  const { arrival } = await import('./stage-fx.js')
  const { fx } = await rig()
  const a = {}; await fx.scene('one', {}, null, a)
  assert.equal(a.how, 'over'); assert.equal(arrival(a), null)
  const b = {}; await fx.scene('two', { key: true }, null, b)
  assert.deepEqual(arrival(b), { key: true, fx: { name: 'cut' } })
  const c = {}; await fx.scene('three', { key: true }, { ...DISSOLVE, dur: 2 }, c)
  assert.deepEqual(arrival(c), { key: true, fx: { name: 'dissolve', dur: 2 } })
  assert.equal(arrival(null), null); assert.equal(arrival({}), null)
})

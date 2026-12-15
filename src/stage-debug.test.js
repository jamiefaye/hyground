import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytesText, createLogTap, createMeter, cueWords, fxFacts, hydraFacts, parmFacts, showFacts, stageFacts } from './stage-debug.js'

// a Hydra as the readings see one
function fakeHydra ({ gpu = true, float = false, code = '', levels = [[0], [], [], []] } = {}) {
  const o = levels.map(ls => ({
    sprites: new Map(ls.map(l => [l, { enabled: l !== 2 }])),
    isSpriteEnabled (l) { return this.sprites.get(l).enabled !== false },
    depth: 2, pendingOwners: new Map(),
  }))
  const cues = new Map([[1, { presses: 2, opts: { loop: true, beats: 4, quant: 4 }, owner: 3 }]])
  const h = {
    synth: { time: 12.5, speed: 2, bpm: 120 }, rate: 0.5, width: 100, height: 50, o, output: o[0], lastCode: code,
    presenting: false, building: () => false,
    playLib: { players: new Set([{ value: 0.25, dest: { isParam: true }, how: true, owner: 3 }]), cues, state: n => (n === 1 ? 'playing' : false), owner: () => 3 },
  }
  if (gpu) h.wgslHydra = { outputFormat: float ? 'rgba16float' : 'bgra8unorm', device: {} }
  return h
}

test('a Hydra read as facts', () => {
  const f = hydraFacts(fakeHydra({ float: true, code: '{\n// hello\nosc(10).out()\n}', levels: [[0, 1, 2], [], [], []] }), 'a')
  assert.equal(f.role, 'a')
  assert.equal(f.backend, 'WebGPU')
  assert.equal(f.float, true)
  assert.deepEqual([f.time, f.speed, f.rate, f.bpm], [12.5, 2, 0.5, 120])
  assert.equal(f.presenting, false)
  assert.equal(f.shown, 0)
  assert.equal(f.code, '// hello')
  assert.equal(f.codeLines, 2)
  assert.deepEqual(f.outputs[0].levels, [{ level: 0, on: true }, { level: 1, on: true }, { level: 2, on: false }])
  assert.deepEqual(f.outputs[1].levels, [])
  assert.equal(f.bytes, 4 * 2 * 100 * 50 * 8) // four outputs, two frames each, half float
  assert.deepEqual(f.players, [{ value: 0.25, into: 'param', loop: 'loop', owner: 3 }])
  assert.deepEqual(f.cues, [{ n: 1, state: 'playing', presses: 2, words: 'loop · 4 beats · on bar', owner: 3 }])
  assert.equal(hydraFacts(null), null)
})

test('a Hydra that cannot be read is still read', () => {
  const f = hydraFacts({ get o () { throw new Error('no') }, playLib: { get players () { throw new Error('no') }, cues: null } }, 'stage')
  assert.equal(f.backend, 'WebGL')
  assert.deepEqual(f.outputs, [])
  assert.deepEqual(f.players, [])
  assert.deepEqual(f.cues, [])
})

test('cue words', () => {
  assert.equal(cueWords({}), '')
  assert.equal(cueWords({ loop: 'bounce', quant: 1, note: 40 }), 'loop bounce · on beat · note 40')
  assert.equal(cueWords({ quant: 'song' }), 'on song')
})

test('the compositor named', () => {
  assert.deepEqual(fxFacts({ on: 1, flight: null }, 'w'), { on: 'b', spare: 'a', words: 'w', flight: null })
  const f = fxFacts({ on: 0, flight: { to: 1, phase: 'run', t: 1, dur: 2, name: 'dissolve', p: 0.5, waited: 40 } })
  assert.equal(f.on, 'a'); assert.equal(f.spare, '')
  assert.deepEqual(f.flight, { to: 'b', phase: 'run', name: 'dissolve', dur: 2, t: 1, p: 0.5, waited: 40 })
  assert.equal(fxFacts(null), null)
})

test('the show, the parm and the whole stage', () => {
  const player = {
    info: { playing: true, filename: 'x.txt', dirty: true },
    state: { playA: [{ key: true, fx: { name: 'cut' } }, {}], playerIndex: 0, rate: 2, position: () => ({ index: 0, at: 1.5 }), durOf: () => 4, showNow: () => 9000 },
  }
  const s = showFacts(player)
  assert.deepEqual([s.scenes, s.index, s.at, s.dur, s.key, s.playing, s.rate, s.now, s.file, s.changed], [2, 0, 1.5, 4, true, true, 2, 9, 'x.txt', true])
  assert.deepEqual(s.fx, { name: 'cut' })
  assert.equal(showFacts(null), null)

  const parm = { slots: new Map([['osc1', { label: 'freq', fn: () => 12, min: 0, max: 24, device: { name: 'EC4' } }], ['x', { fn: () => { throw new Error('no') } }]]), clock: () => ({ bpm: 120, beat: 3.5, song: true, live: true }) }
  assert.deepEqual(parmFacts(parm), [{ slot: 'osc1', label: 'freq', value: 12, min: 0, max: 24, device: 'EC4' }, { slot: 'x', label: '', value: null, min: null, max: null, device: '' }])

  const a = fakeHydra(); const b = fakeHydra(); const comp = fakeHydra()
  const fx = { hydras: () => [a, b], raw: () => ({ on: 0, flight: null }), state: () => 'on screen: a' }
  const all = stageFacts({ fx, canvas: comp, player, parm, meter: createMeter(), now: 5 })
  assert.deepEqual(all.hydras.map(h => h.role), ['compositor', 'a', 'b'])
  assert.equal(all.fx.words, 'on screen: a')
  assert.equal(all.clock.bpm, 120)
  assert.equal(all.bytes, 3 * all.hydras[0].bytes)
  assert.equal(all.frame, null) // no frame counted yet
  JSON.stringify(all) // plain: nothing of a Hydra in it

  const one = stageFacts({ canvas: comp })
  assert.deepEqual(one.hydras.map(h => h.role), ['stage'])
  assert.equal(one.fx, null)
  assert.deepEqual(stageFacts().hydras, [])
})

test('the meter', () => {
  const m = createMeter(4)
  assert.equal(m.read(), null)
  for (const dt of [100, 10, 10, 10, 40]) m.frame(dt, dt / 10) // the first falls out of the window
  const r = m.read()
  assert.equal(r.of, 4)
  assert.equal(r.dt, 17.5)
  assert.equal(r.worst, 40)
  assert.equal(r.late, 1)
  assert.equal(r.costWorst, 4)
  m.frame(16) // no cost given: the cost stays what it was
  assert.equal(m.read().costWorst, 4)
  m.reset(); assert.equal(m.read(), null)
})

test('the console tap keeps tagged lines, warnings and errors, and gives the console back', () => {
  const out = []
  const con = { log: (...a) => out.push(['log', ...a]), warn: (...a) => out.push(['warn', ...a]), error: (...a) => out.push(['error', ...a]) }
  const log = con.log
  const tap = createLogTap(con, { limit: 3, now: () => 7, skip: /^hydra-/ })
  con.log('fx: ready')
  con.log('[hydra-vertex] installed')   // a tag the caller does not want
  con.log('Stage evalDone 12')          // not tagged: the console's only
  con.log('the cat: sat')               // a sentence, not a tag
  con.log('[play] a thing', { a: 1 })
  con.warn('careful', new Error('boom'))
  con.error('bad')
  assert.equal(out.length, 7)           // the console got every line
  assert.deepEqual(tap.lines.map(l => [l.level, l.tag, l.text]), [['log', 'play', '[play] a thing {"a":1}'], ['warn', '', 'careful boom'], ['error', '', 'bad']])
  assert.equal(tap.lines[0].t, 7)
  tap.stop()
  assert.equal(con.log, log)
  // wrapped again by something else since: left alone
  const tap2 = createLogTap(con); const theirs = con.warn = () => {}
  tap2.stop()
  assert.equal(con.warn, theirs); assert.equal(con.log, log)
})

test('bytes as words', () => {
  assert.equal(bytesText(0), '0')
  assert.equal(bytesText(2048), '2 KB')
  assert.equal(bytesText(49 * (1 << 20)), '49 MB')
  assert.equal(bytesText(1.2 * (1 << 30)), '1.20 GB')
})

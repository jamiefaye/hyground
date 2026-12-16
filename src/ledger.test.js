import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLedger, ledgerText, periodOf } from './ledger.js'

test('the period is the usual short gap, not the mean with its late frames', () => {
  assert.equal(periodOf([16.7, 16.6, 16.7, 33.4, 16.7, 50, 16.6, 16.7, 16.7, 16.6]), 16.6)
  assert.ok(Math.abs(periodOf([]) - 1000 / 60) < 1e-9)
})

test('cpu adds up within a frame, gpu keeps its longest, and a frame closes them', () => {
  const led = createLedger()
  led.start()
  led.add('monitors', 1); led.add('monitors', 2)
  led.add('stage gpu', 3, 'gpu'); led.add('stage gpu', 5, 'gpu'); led.add('stage gpu', 4, 'gpu')
  led.frame(16)
  led.add('monitors', 1)
  led.frame(16)
  const r = led.read()
  const mon = r.rows.find(x => x.name === 'monitors'); const gpu = r.rows.find(x => x.name === 'stage gpu')
  assert.deepEqual(mon.hist, [3, 1]); assert.equal(mon.mean, 2); assert.equal(mon.worst, 3)
  assert.deepEqual(gpu.hist, [5, 0]); assert.equal(gpu.group, 'stage')
  assert.equal(r.frames, 2); assert.equal(r.cpu, 2); assert.equal(r.head, 14)
})

test('the stage is first, gpu waits are not in the main thread sum, a row that came late lines up', () => {
  const led = createLedger()
  led.start()
  led.add('monitors', 6); led.frame(16)
  led.add('monitors', 6); led.add('stage', 2); led.add('stage gpu', 9, 'gpu'); led.frame(16)
  const r = led.read()
  assert.deepEqual(r.rows.map(x => x.name), ['stage', 'stage gpu', 'monitors'])
  assert.deepEqual(r.rows[0].hist, [0, 2])
  assert.equal(r.cpu, 7)
})

test('only the last frames are kept, and nothing is kept until counting starts', () => {
  const led = createLedger({ size: 3 })
  led.add('x', 100); led.frame(16)
  assert.equal(led.read().frames, 0)
  led.start()
  for (let i = 1; i <= 5; i++) { led.add('x', i); led.frame(16) }
  assert.deepEqual(led.read().rows[0].hist, [3, 4, 5])
  assert.equal(led.read().dts.length, 3)
})

test('time and tick count a call, and a WebGPU frame reports the rest itself', () => {
  let t = 0
  const led = createLedger({ now: () => t })
  led.start()
  assert.equal(led.time('strip', () => { t += 2; return 7 }), 7)
  const hydra = { wgslHydra: {}, tick () { t += 3 } }
  led.tick(hydra, 'stage', 16)
  hydra.wgslHydra.onTiming({ cpu: 4, late: 1.5, gpu: 6 })
  hydra.wgslHydra.onTiming({ cpu: 4, late: 0, gpu: null })     // the wait switched off: no gpu number
  assert.throws(() => led.tick({ tick () { t += 1; throw new Error('thrown') } }, 'monitors', 16))   // counted all the same
  led.frame(16)
  const by = Object.fromEntries(led.read().rows.map(x => [x.name, x.last]))
  assert.deepEqual(by, { stage: 4.5, 'stage gpu': 6, monitors: 1, strip: 2 })
  assert.match(ledgerText(led.read()), /main thread 7\.50 ms of 16\.00/)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDjClock, DJ_PORT } from './dj-clock.js'
import { createClockFollower } from '../../hyv/extensions/midi/core/clock.js'

// a bridge and a deck: beat reports every 50 ms (with jitter), packets every 16 ms
function rig ({ bpm = 128, jitter = 3 } = {}) {
  const clock = createClockFollower(); const events = []
  clock.on(ev => { if (ev.type !== 'tempo') events.push(ev.type) })
  const dj = createDjClock({ feed: (b, t, p) => clock.feed(b, t, p) })
  const deck = { playing: false, fader: 1, bpm, beat: 0, beatAt: 0 }
  const other = { playing: false, fader: 0, bpm: 100, beat: 0, beatAt: 0 }
  let pos = 0; let pos2 = 0; let t = 1000; let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const BRIDGE = 1.7e12                          // the bridge's clock is nowhere near the page's
  const run = (ms, prefs = { clock: 'auto', deck: 'auto' }, link = { enabled: true, peers: 0, bpm: 120, beat: 0 }) => {
    for (const end = t + ms; t < end; t += 16) {
      if (deck.playing) pos += 16 * deck.bpm / 60000
      if (other.playing) pos2 += 16 * other.bpm / 60000
      if (Math.floor(t / 50) !== Math.floor((t - 16) / 50)) { deck.beat = pos; deck.beatAt = BRIDGE + t; other.beat = pos2; other.beatAt = BRIDGE + t }
      const late = 1 + rnd() * jitter
      dj.packet({ timestamp: BRIDGE + t, link: { ...link, beat: link.beat + (t - 1000) * link.bpm / 60000 }, stagelinq: { connected: true, deviceName: 'PRIME GO+', decks: { 1: { ...deck }, 2: { ...other } } } }, t + late, prefs)
    }
  }
  return { clock, dj, deck, other, events, run, get t () { return t }, get pos () { return pos }, set pos (v) { pos = v }, get pos2 () { return pos2 }, set pos2 (v) { pos2 = v } }
}

test('a deck started while watched is a song start, followed in tempo and beat', () => {
  const r = rig()
  r.run(500); assert.equal(r.dj.leader, null); assert.deepEqual(r.events, [])
  r.deck.playing = true; r.run(4000)
  assert.deepEqual(r.events, ['start'])
  assert.deepEqual(r.dj.leader, { kind: 'denon', deck: '1' })
  assert.equal(r.clock.source, DJ_PORT)
  assert.ok(r.clock.following(r.t), 'following')
  assert.ok(Math.abs(r.clock.bpm - 128) < 0.5, 'bpm ' + r.clock.bpm)
  assert.ok(Math.abs(r.clock.beat(r.t) - r.pos) < 0.06, `beat ${r.clock.beat(r.t)} vs ${r.pos}`)
})
test('a deck found already playing continues from where it is', () => {
  const r = rig(); r.deck.playing = true; r.pos = 300.4
  r.run(3000)
  assert.deepEqual(r.events, ['continue'])
  assert.ok(Math.abs(r.clock.beat(r.t) - r.pos) < 0.06, `beat ${r.clock.beat(r.t)} vs ${r.pos}`)
})
test('a seek moves the beat, with no stop or start', () => {
  const r = rig(); r.deck.playing = true; r.run(3000)
  r.pos = 64; r.run(1500)
  assert.deepEqual(r.events, ['continue'])
  assert.ok(Math.abs(r.clock.beat(r.t) - r.pos) < 0.06, `beat ${r.clock.beat(r.t)} vs ${r.pos}`)
})
test('pausing the deck stops the song; a pitch change is followed', () => {
  const r = rig(); r.deck.playing = true; r.run(2000)
  r.deck.bpm = 134; r.run(4000)
  assert.ok(Math.abs(r.clock.bpm - 134) < 0.5, 'bpm ' + r.clock.bpm)
  assert.ok(Math.abs(r.clock.beat(r.t) - r.pos) < 0.06)
  r.deck.playing = false; r.run(300)
  assert.deepEqual(r.events, ['continue', 'stop']); assert.equal(r.dj.leader, null)
})
test('the louder deck takes over, by a margin; a fixed deck is kept to', () => {
  const r = rig(); r.deck.playing = true; r.other.playing = true; r.pos2 = 40; r.run(2000)
  r.other.fader = 0.9; r.deck.fader = 0.8; r.run(500)
  assert.equal(r.dj.leader.deck, '1', 'not for a small difference')
  r.deck.fader = 0.2; r.run(3000)
  assert.equal(r.dj.leader.deck, '2')
  assert.ok(Math.abs(r.clock.beat(r.t) - r.pos2) < 0.06 && Math.abs(r.clock.bpm - 100) < 0.6, `beat ${r.clock.beat(r.t)} vs ${r.pos2}, bpm ${r.clock.bpm}`)
  assert.deepEqual(r.events, ['continue'])
  r.run(1000, { clock: 'auto', deck: '1' }); assert.equal(r.dj.leader.deck, '1')
})
test('MIDI clock wins in auto; Link leads when chosen or when it has peers', () => {
  const r = rig(); r.deck.playing = true
  r.run(500, { clock: 'auto', deck: 'auto', midiAlive: true }); assert.equal(r.dj.leader, null)
  r.run(500, { clock: 'midi' }); assert.equal(r.dj.leader, null)
  r.run(3000, { clock: 'link' }); assert.deepEqual(r.dj.leader, { kind: 'link' })
  assert.ok(Math.abs(r.clock.bpm - 120) < 0.5, 'bpm ' + r.clock.bpm)
  r.deck.playing = false
  r.run(300, { clock: 'auto' }); assert.equal(r.dj.leader, null, 'Link alone, no peers, is not followed in auto')
  r.run(300, { clock: 'auto' }, { enabled: true, peers: 1, bpm: 120, beat: 0 }); assert.deepEqual(r.dj.leader, { kind: 'link' })
})
test('a page throttled to one packet a second still keeps the beat', () => {
  const r = rig(); r.deck.playing = true; r.run(3000)
  const dj = r.dj; const real = dj.packet; let n = 0
  dj.packet = (...a) => { if (n++ % 60 === 0) real(...a) }
  r.run(5000); dj.packet = real; r.run(100)
  assert.ok(Math.abs(r.clock.beat(r.t) - r.pos) < 0.06, `beat ${r.clock.beat(r.t)} vs ${r.pos}`)
  assert.ok(Math.abs(r.clock.bpm - 128) < 0.5, 'bpm ' + r.clock.bpm)
})

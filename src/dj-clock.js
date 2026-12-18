/**
 * A DJ's clock as MIDI clock: the beat position HYG Sync Bridge reports (a Denon deck over
 * StageLinQ, or the Ableton Link session) turned into the pulses, Start, Stop and song
 * position the MIDI clock follower already understands, so that everything that follows
 * MIDI clock follows the deck with no code of its own. Pure: packets and times in, calls
 * to `feed` out; src/dj-sync.js connects it to the bridge and to window.midi.clock.
 *
 *   const dj = createDjClock({ feed: (bytes, timeMs, port) => clock.feed(bytes, timeMs, port) })
 *   dj.packet(packet, performance.now(), { clock: 'auto', deck: 'auto', midiAlive: false })
 *   dj.leader      // null | { kind: 'denon', deck: '1' } | { kind: 'link' }
 *
 * The packet is the bridge's (hyg-sync-bridge/README.md). A deck's `beat` was true at its
 * `beatAt`, Link's at the packet's `timestamp`: both on the bridge's clock, which is put on
 * this page's by the shortest delay seen. Between reports the beat runs on at the tempo, and
 * each report pulls it gently; a seek, or a jump of a quarter beat, moves it at once (the
 * follower is sent to the next sixteenth and waits there, so for up to a quarter beat it is
 * that much ahead). Pulses are stamped with the time their beat fell, not the time they were
 * sent, so a late packet or a throttled page costs nothing.
 *
 * A deck started while we watch is a song starting (Start); a clock found already running
 * is one continuing (Continue); the leader stopping is Stop. One port name for everything
 * fed from here: the follower will not change ports without two seconds of silence.
 */
export const DJ_PORT = 'DJ sync'
const PPQ = 24
const JUMP = 0.25         // beats off before the position is moved, not nudged
const PULL = 0.15         // of the error taken up at each report
const SWITCH = 0.15       // how much louder another deck must be to take over
const WRAP = 4096         // beats a MIDI song position can say (16383 sixteenths)
const FAR = PPQ * 8       // pulses behind before the follower is moved instead of caught up

export function createDjClock ({ feed }) {
  let offset = Infinity                 // page time minus bridge time, the least seen
  let leader = null                     // { kind, deck, stamp }
  let model = null                      // the beat was `beat` at page time `t`, running at `bpm`
  let sent = 0                          // pulses fed, counted from beat 0
  let lastT = -Infinity
  const idle = new Set()                // decks seen not playing: one of these playing has been started
  const say = (bytes, t) => { const at = Math.max(t, lastT + 0.01); lastT = at; feed(bytes, at, DJ_PORT) }
  const at = (t) => model.beat + (t - model.t) * model.bpm / 60000
  const timeOf = (beat) => model.t + (beat - model.beat) * 60000 / model.bpm

  function pick (packet, prefs) {
    const sl = packet.stagelinq || {}; const link = packet.link || {}
    const all = sl.connected ? Object.entries(sl.decks || {}) : []
    for (const [n, d] of all) if (!d.playing) idle.add(n)
    const decks = all.filter(([, d]) => d.playing && d.bpm > 0 && d.beat != null)
    const want = prefs.clock || 'auto'
    if (want === 'midi' || (want === 'auto' && prefs.midiAlive)) return null
    let deck = null
    if (prefs.deck && prefs.deck !== 'auto') deck = decks.find(([n]) => n === String(prefs.deck)) || null
    else if (decks.length) {
      const loudest = decks.slice().sort((a, b) => (b[1].fader || 0) - (a[1].fader || 0))[0]
      const held = leader && leader.kind === 'denon' ? decks.find(([n]) => n === leader.deck) : null
      deck = held && (loudest[1].fader || 0) - (held[1].fader || 0) < SWITCH ? held : loudest
    }
    if (deck && want !== 'link') return { kind: 'denon', deck: deck[0], beat: Math.max(0, deck[1].beat), bpm: deck[1].bpm, stamp: deck[1].beatAt || packet.timestamp }
    if (want === 'denon') return null
    if (link.enabled !== false && link.bpm > 0 && (want === 'link' || link.peers > 0)) return { kind: 'link', beat: Math.max(0, link.beat), bpm: link.bpm, stamp: packet.timestamp }
    return null
  }
  /** Send the follower to the next sixteenth of the model's beat; pulses resume when the beat gets there. */
  function locate (now) {
    const beat = at(now); const turns = Math.floor(beat / WRAP)
    const sixteenths = Math.ceil((beat - turns * WRAP) * 4)
    say([0xf2, sixteenths & 0x7f, (sixteenths >> 7) & 0x7f], now)
    sent = turns * WRAP * PPQ + sixteenths * 6
  }
  function pulses (now) {
    const target = Math.floor(at(now) * PPQ)
    if (target - sent > FAR) locate(now)
    while (sent < target) { sent++; say([0xf8], Math.min(now, timeOf(sent / PPQ))) }
  }
  function stop (now) { if (leader) say([0xfc], now); leader = null; model = null }

  return {
    get leader () { return leader && (leader.kind === 'denon' ? { kind: 'denon', deck: leader.deck } : { kind: 'link' }) },
    /** The beat being fed, at page time t; null when nothing leads. */
    beat: (t) => (model ? at(t) : null),
    get bpm () { return model ? model.bpm : 0 },
    packet (packet, now, prefs = {}) {
      if (!packet || !packet.timestamp) return
      const d = now - packet.timestamp
      offset = d < offset ? d : offset + 0.002           // creeps up, so a drifting clock is followed
      const next = pick(packet, prefs)
      if (!next) { stop(now); return }
      const st = Math.min(now, next.stamp + offset)      // when the report was true, on this page's clock
      if (!leader) {
        model = { beat: next.beat, t: st, bpm: next.bpm }
        if (next.kind === 'denon' && idle.has(next.deck)) { say([0xfa], now - 0.02); say([0xf8], now - 0.01) }   // Start, and the pulse it waits for
        else say([0xfb], now - 0.01)
        locate(now)
      } else if (leader.kind !== next.kind || leader.deck !== next.deck) {
        model = { beat: next.beat, t: st, bpm: next.bpm }; locate(now)       // another deck leads: its beat, no Stop or Start
      } else if (next.stamp !== leader.stamp) {
        const e = next.beat - at(st)
        if (Math.abs(e) > JUMP) { model = { beat: next.beat, t: st, bpm: next.bpm }; locate(now) }
        else model = { beat: at(st) + e * PULL, t: st, bpm: next.bpm }
      }
      if (next.kind === 'denon') idle.delete(next.deck)
      leader = next
      pulses(now)
    },
    /** The bridge went away. */
    lost (now) { stop(now) },
  }
}

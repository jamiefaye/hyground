/**
 * DJ sync: this page's end of HYG Sync Bridge (~/hydrastuff/hyg-sync-bridge). The bridge
 * reports a Denon player's decks and the Ableton Link session; here its beat becomes this
 * page's MIDI clock (src/dj-clock.js), and the rest is there for sketches as `djSync`:
 *
 *   djSync.connected, .bpm, .beat, .xfade, .deck(1).fader / .playing / .title, .leader
 *
 * Two ways to the bridge. Inside the HYG Suite app it is handed to the page (`hygSuite`),
 * always on, with the suite's settings (which clock leads, which deck). In a browser it is
 * the bridge's WebSocket on this computer, and only when asked for, since the browser asks
 * the person for leave to reach the local network: `?djsync` in the address once, or
 * localStorage `hyg-dj-sync` = '1' ('0' turns it off again).
 *
 * Which clock leads ('auto' | 'midi' | 'denon' | 'link'): in auto a MIDI clock that is
 * arriving wins, then a playing deck, then Link with peers. The MIDI clock follower takes
 * whichever port spoke first, so the choice is made here, at its door.
 */
import { createDjClock, DJ_PORT } from './dj-clock.js'

const WS = 'ws://localhost:8080'
const EMPTY = Object.freeze({ playing: false, fader: 0, bpm: 0, title: '', artist: '', key: '', beat: 0, totalBeats: 0 })

export function attachDjSync (win = window) {
  if (win.djSync && win.djSync.attached) return win.djSync
  const now = () => win.performance.now()
  let clock = null; let midiAt = -Infinity; let prefs = { clock: 'auto', deck: 'auto' }; let installing = false
  const dj = createDjClock({ feed: (b, t, p) => { if (clock) clock.inner(b, t, p) } })
  const sync = {
    attached: true, connected: false, via: null, bpm: 0, beat: 0, xfade: 0.5, leader: null,
    link: { connected: false, peers: 0, bpm: 0, beat: 0, phase: 0 }, stagelinq: { connected: false },
    deck: (n) => (sync.stagelinq.decks && sync.stagelinq.decks[n]) || EMPTY,
    get prefs () { return { ...prefs } },
    setTempo: () => false,
  }
  win.djSync = sync

  // the follower's door: MIDI ports are let in or not by the choice, and seen arriving
  function hook () {
    const c = win.midi && win.midi.clock
    if (!c) return false
    if (clock && clock.of === c) return true
    const inner = c.feed.bind(c)
    c.feed = (data, t, port) => {
      if (port === DJ_PORT) return inner(data, t, port)
      if (data && data[0] === 0xf8) midiAt = now()
      if (sync.connected && (prefs.clock === 'denon' || prefs.clock === 'link')) return true    // heard, not followed
      return inner(data, t, port)
    }
    clock = { of: c, inner }
    return true
  }
  async function wantClock () {
    if (hook() || installing) return
    installing = true
    try { const { installParm } = await import('./Parm.js'); await installParm() } catch (err) { console.warn('[dj-sync] no MIDI clock to drive', err) }
    installing = false; hook()
  }
  function take (packet) {
    if (!packet || !packet.link) return
    const t = now()
    if (packet.prefs) prefs = { clock: packet.prefs.clock || 'auto', deck: packet.prefs.deck || 'auto' }
    sync.connected = true; sync.link = packet.link; sync.stagelinq = packet.stagelinq || { connected: false }
    sync.xfade = typeof sync.stagelinq.crossfader === 'number' ? sync.stagelinq.crossfader : 0.5
    if (!hook()) { wantClock(); return }
    dj.packet(packet, t, { ...prefs, midiAlive: t - midiAt < 2000 })
    sync.leader = dj.leader
    const b = dj.beat(t)
    sync.bpm = dj.bpm || packet.link.bpm || 0
    sync.beat = b == null ? (packet.link.beat || 0) : b
  }
  function lost () { if (!sync.connected) return; sync.connected = false; sync.leader = null; dj.lost(now()) }

  if (win.hygSuite && win.hygSuite.onState) {
    sync.via = 'suite'
    win.hygSuite.onState(take)
    sync.setTempo = (bpm) => win.hygSuite.setTempo(bpm)
    // the suite sends sixty packets a second: a second without one is the suite gone
    let seen = 0; win.hygSuite.onState(() => { seen = now() })
    win.setInterval(() => { if (sync.connected && now() - seen > 1000) lost() }, 500)
    return sync
  }
  let asked = null
  try {
    if (/[?&]djsync\b/.test(win.location.search)) win.localStorage.setItem('hyg-dj-sync', '1')
    asked = win.localStorage.getItem('hyg-dj-sync')
  } catch (e) { /* no storage: no DJ sync */ }
  if (asked !== '1') return sync
  sync.via = 'websocket'
  let ws = null; let wait = 500
  const connect = () => {
    try { ws = new win.WebSocket(WS) } catch (e) { win.setTimeout(connect, 5000); return }
    ws.onopen = () => { wait = 500 }
    ws.onmessage = (ev) => { try { take(JSON.parse(ev.data)) } catch (e) { /* not for us */ } }
    ws.onclose = () => { lost(); win.setTimeout(connect, wait); wait = Math.min(5000, wait * 2) }
    ws.onerror = () => { /* onclose follows */ }
  }
  sync.setTempo = (bpm) => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ type: 'setTempo', bpm })); return true } return false }
  connect()
  return sync
}

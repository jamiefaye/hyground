// The stage's debug window: what the runtimes are doing, read without changing it.
//
// Everything here is a reading. `stageFacts(env)` turns the stage's Hydras, its compositor, its
// InAct player, the parm and the clocks into one plain object the panel shows (StageDebug.vue);
// nothing in it holds a Hydra, so it can be logged, compared and tested with fakes. A reading
// never throws: a part that cannot be read is left out (show must go on).
//
// Beside it: a meter for the frame loop and a tap on the console, both only while the window is open.

const num = (v, d = null) => (typeof v === 'number' && isFinite(v) ? v : d)
const read = (fn, d = null) => { try { const v = fn(); return v === undefined ? d : v } catch { return d } }
const value = v => { const x = typeof v === 'function' ? read(v) : v; return x === null || x === undefined ? null : num(x) ?? num(Number(x)) }

/** A cue's options as a few words: 'loop · 4 beats · on bar'. */
export function cueWords (opts = {}) {
  const w = []
  if (opts.loop) w.push(opts.loop === true ? 'loop' : `loop ${opts.loop}`)
  if (opts.beats) w.push(`${opts.beats} beats`)
  if (opts.quant) w.push(`on ${opts.quant === 1 ? 'beat' : opts.quant === 4 ? 'bar' : opts.quant}`)
  if (opts.note !== undefined) w.push(`note ${opts.note}`)
  return w.join(' · ')
}

/** The bytes one frame of an output takes, and so a ring of them. */
const frameBytes = (w, h, float) => w * h * (float ? 8 : 4)

/** One output: its levels, its ring, whether a chain is still coming, and what measure() says. */
export function outputFacts (o, i) {
  if (!o) return { i, levels: [], depth: 0, building: 0, stats: null }
  const levels = read(() => [...o.sprites.keys()].sort((a, b) => a - b).map(level => ({ level, on: o.isSpriteEnabled ? o.isSpriteEnabled(level) : true })), [])
  const st = o.stats
  return {
    i,
    levels,
    depth: num(o.depth, 2),
    building: read(() => (o.pendingOwners ? o.pendingOwners.size : 0), 0),
    stats: st && typeof st.mean === 'number' ? { mean: num(st.mean, 0), gain: num(st.gain), rail: num(st.rail) } : null,
  }
}

/** One Hydra as plain facts. `role` is what the stage calls it ('compositor', 'a', 'b', 'stage'). */
export function hydraFacts (h, role = '') {
  if (!h) return null
  const s = h.synth || {}
  const gpu = !!h.wgslHydra
  const float = gpu ? read(() => h.wgslHydra.outputFormat === 'rgba16float', false) : !!h.float
  const w = num(h.width, 0); const ht = num(h.height, 0)
  const outputs = read(() => h.o.map((o, i) => outputFacts(o, i)), [])
  const lib = h.playLib
  const players = lib ? read(() => [...lib.players].map(p => ({
    value: num(p.value), into: p.dest && p.dest.isParam ? 'param' : 'function', loop: p.how ? (p.how === true ? 'loop' : String(p.how)) : '', owner: p.owner,
  })), []) : []
  const cues = lib ? read(() => [...lib.cues].sort((a, b) => a[0] - b[0]).map(([n, c]) => ({
    n, state: lib.state(n) || '', presses: c.presses || 0, words: cueWords(c.opts), owner: c.owner,
  })), []) : []
  const code = typeof h.lastCode === 'string' ? h.lastCode : ''
  const lines = code.split('\n').map(l => l.trim()).filter(l => l && l !== '{' && l !== '}')
  return {
    role,
    backend: gpu ? 'WebGPU' : 'WebGL',
    float,
    w, h: ht,
    time: num(s.time, 0), speed: num(s.speed, 1), rate: num(h.rate, 1), bpm: num(s.bpm),
    presenting: h.presenting !== false,
    building: read(() => !!(h.building && h.building()), false),
    shown: h.isRenderingAll ? 'all' : read(() => h.o.indexOf(h.output), 0),
    sequence: h.generatorFunction ? (h._wait ? 'waiting' : 'running') : '',
    evaluation: lib && lib.owner ? read(() => lib.owner()) : null,
    outputs, players, cues,
    code: lines[0] || '', codeLines: lines.length,
    bytes: outputs.reduce((n, o) => n + o.depth * frameBytes(w, ht, float), 0),
  }
}

/** The compositor's state (stage-fx.js raw()) with the Hydras named: who is A, who is B, where p is. */
export function fxFacts (raw, words = '') {
  if (!raw) return null
  const name = i => 'ab'[i]
  const f = raw.flight
  return {
    on: name(raw.on), spare: f ? '' : name(1 - raw.on), words,
    flight: f ? {
      to: name(f.to), phase: f.phase, name: f.name || '', dur: num(f.dur), t: num(f.t, 0),
      p: num(f.p) ?? (f.phase === 'run' && f.dur > 0 ? Math.min(1, f.t / f.dur) : 0), waited: num(f.waited, 0),
    } : null,
  }
}

/** The stage's InAct player: where the show is. */
export function showFacts (player) {
  if (!player || !player.state) return null
  const st = player.state; const info = player.info || {}
  const pos = read(() => st.position())
  const ent = read(() => st.playA[st.playerIndex])
  return {
    scenes: read(() => st.playA.length, 0),
    index: num(st.playerIndex, -1),
    at: pos ? num(pos.at, 0) : null,
    dur: ent ? read(() => st.durOf(ent)) : null,
    key: !!(ent && ent.key), fx: ent && ent.fx ? ent.fx : null,
    playing: !!info.playing, holding: !!info.holding,
    rate: num(st.rate, 1), now: read(() => st.showNow() / 1000, 0),
    file: info.filename || '', changed: !!info.dirty,
  }
}

/** The parm's knobs: what each slot is called, where it stands, and whether its sketch still holds it. */
export function parmFacts (parm) {
  if (!parm || !parm.slots) return []
  return read(() => [...parm.slots].map(([slot, s]) => ({
    slot, label: s.label || '', value: value(s.fn), min: num(s.min), max: num(s.max), device: s.device ? (s.device.name || 'device') : '',
  })), [])
}

/** The clock a parm's takes and the cues go by, and the MIDI clock under it. */
export function clockFacts (parm, now = Date.now()) {
  const c = parm && parm.clock ? read(() => parm.clock()) : null
  const mc = parm && parm.midi ? parm.midi.clock : null
  return {
    bpm: c ? num(c.bpm) : null, beat: c ? num(c.beat) : null, song: !!(c && c.song), live: !!(c && c.live),
    midi: mc ? { bpm: num(mc.bpm, 0), running: !!mc.running, fresh: read(() => !!mc.fresh(now), false) } : null,
  }
}

/**
 * Everything, once. env: { fx, canvas, player, parm, meter, sketch, now }
 *   fx      the compositor (stage-fx.js) or null
 *   canvas  the Hydra that owns the stage's canvas
 */
export function stageFacts ({ fx = null, canvas = null, player = null, parm = null, meter = null, sketch = '', now = Date.now() } = {}) {
  const scenes = fx ? read(() => fx.hydras(), []) : []
  const hydras = fx
    ? [hydraFacts(canvas, 'compositor'), hydraFacts(scenes[0], 'a'), hydraFacts(scenes[1], 'b')]
    : [hydraFacts(canvas, 'stage')]
  const list = hydras.filter(Boolean)
  return {
    at: now,
    fx: fx ? fxFacts(read(() => fx.raw()), read(() => fx.state(), '')) : null,
    hydras: list,
    show: showFacts(player),
    parm: parmFacts(parm),
    clock: clockFacts(parm, now),
    frame: meter ? meter.read() : null,
    bytes: list.reduce((n, h) => n + h.bytes, 0),
    sketchLines: sketch ? sketch.split('\n').length : 0,
  }
}

// ---- words for numbers

export function bytesText (n) {
  if (!(n > 0)) return '0'
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(2)} GB`
  if (n >= 1 << 20) return `${Math.round(n / (1 << 20))} MB`
  return `${Math.round(n / 1024)} KB`
}
export const secs = (v, places = 2) => (typeof v === 'number' && isFinite(v) ? v.toFixed(places) : '-')

// ---- the frame meter: how long between frames, and how long the stage's own work took

/** createMeter(size) -> { frame(dt, cost), read(), reset() }. dt and cost in ms; cost may be left out. */
export function createMeter (size = 120) {
  let dts = []; let costs = []
  return {
    frame (dt, cost) {
      if (dt > 0) { dts.push(dt); if (dts.length > size) dts.shift() }
      if (cost >= 0) { costs.push(cost); if (costs.length > size) costs.shift() }
    },
    read () {
      if (!dts.length) return null
      const mean = a => a.reduce((x, y) => x + y, 0) / a.length
      const dt = mean(dts)
      return {
        fps: dt > 0 ? 1000 / dt : 0, dt, worst: Math.max(...dts),
        cost: costs.length ? mean(costs) : null, costWorst: costs.length ? Math.max(...costs) : null,
        // a frame that took more than one and a half of the usual is a late one
        late: dts.filter(d => d > dt * 1.5).length, of: dts.length,
      }
    },
    reset () { dts = []; costs = [] },
  }
}

// ---- the console tap: the lines hyg writes as `word: ...`, and every warning and error

const asText = a => {
  if (typeof a === 'string') return a
  if (a instanceof Error) return a.message || String(a)
  if (a && typeof a === 'object') { try { const t = JSON.stringify(a); return t.length > 200 ? `${t.slice(0, 200)}…` : t } catch { return String(a) } }
  return String(a)
}
const TAGGED = /^(?:\[([a-z][a-z-]*)\]|([a-z][a-z-]*):) /

/**
 * createLogTap(console, { limit, onLine }) -> { lines, stop() }
 * While it is on, console.log / warn / error also go into `lines` ({ t, level, tag, text }): every
 * warning and error, and a log that begins with a tag (`fx: `, `inact: `, `take: `, `[play] `),
 * but for the tags `skip` (a RegExp) matches.
 * The console still gets every line. It is on only while the debug window is open, because a
 * tapped console names this file as where each line came from.
 */
export function createLogTap (con = console, { limit = 400, onLine = null, skip = null, now = () => Date.now() } = {}) {
  const lines = []
  const was = {}
  const mine = {}
  for (const level of ['log', 'warn', 'error']) {
    was[level] = con[level]
    mine[level] = con[level] = function (...args) {
      try {
        const text = args.map(asText).join(' ')
        const m = TAGGED.exec(text)
        if (level !== 'log' || (m && !(skip && skip.test(m[1] || m[2])))) {
          const line = { t: now(), level, tag: m ? (m[1] || m[2]) : '', text }
          lines.push(line); if (lines.length > limit) lines.shift()
          if (onLine) onLine(line)
        }
      } catch { /* a tap never loses a line */ }
      return was[level].apply(con, args)
    }
  }
  return {
    lines,
    /** The console is given back as it was, unless something else has wrapped it since. */
    stop () { for (const level of Object.keys(was)) if (con[level] === mine[level]) con[level] = was[level] },
  }
}

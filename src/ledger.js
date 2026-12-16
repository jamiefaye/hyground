// The ledger: who spent what of each frame. A count only; nothing here schedules or holds
// anything back (that is the step after: work that is not the stage's asking for a slice of the
// headroom measured here).
//
//   const led = pageLedger()
//   led.add('monitors', ms)            time on the main thread: summed within a frame
//   led.add('stage', ms, 'gpu')        a wait for the GPU: the longest within a frame is kept
//   led.time('film strip', fn)         add what a call took
//   led.tick(hydra, 'stage', dt)       hydra.tick(dt), counted (and its WebGPU frame's own report)
//   led.watch(hydra, 'stage a')        only that report, for a Hydra something else ticks
//   led.frame(dt)                      the frame is over, dt ms after the last one
//   led.read()                         the last `size` frames as numbers and as rows to graph
//
// A name's first word is its group ('stage a' is of the stage): a host draws a group in one colour.
// Adding costs a map lookup; with nobody calling frame() the sums just grow and are thrown away
// when counting starts (start()). Pure but for the clock, which a test gives.
//
// What a 'cpu' number is: time on the main thread, measured round the call. What a 'gpu' number
// is: how long after a Hydra's submit its device had finished everything queued (hyv's
// wgslHydra.timing.gpu), so on a device several Hydras share it is how far behind the GPU is,
// not one Hydra's share; WebGL gives none. What nothing here sees: the browser's own work
// (compositing, raster of 2D canvases, decoding).

const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)

/** The display's frame period, guessed from the gaps between frames: the usual short one. */
export function periodOf (dts) {
  const a = dts.filter(d => d > 0).sort((x, y) => x - y)
  if (!a.length) return 1000 / 60
  return a[Math.floor(a.length * 0.2)]
}

export function createLedger ({ size = 240, now = () => performance.now() } = {}) {
  const rows = new Map()      // name -> { kind, cur, hist: [] }
  let dts = []
  let counting = false
  const row = (name, kind) => {
    let r = rows.get(name)
    if (!r) { r = { kind, cur: 0, hist: new Array(dts.length).fill(0) }; rows.set(name, r) }
    return r
  }
  const api = {
    get counting () { return counting },
    /** From now: what was added while nobody counted frames is thrown away. */
    start () { counting = true; api.reset() },
    stop () { counting = false },
    reset () { rows.clear(); dts = [] },
    add (name, ms, kind = 'cpu') {
      if (!(ms >= 0)) return
      const r = row(name, kind)
      r.cur = kind === 'gpu' ? Math.max(r.cur, ms) : r.cur + ms
    },
    time (name, fn) {
      const t = now()
      try { return fn() } finally { api.add(name, now() - t) }
    },
    /** A Hydra's frame: its tick on the main thread, and on WebGPU what the frame itself reports later. */
    tick (hydra, name, dt) {
      api.watch(hydra, name)
      const t = now()
      try { return hydra.tick(dt) } finally { api.add(name, now() - t) }
    },
    /** A WebGPU Hydra ticked by someone else: what its frames report goes under `name`. */
    watch (hydra, name) {
      const w = hydra && hydra.wgslHydra
      if (!w || w.ledgerName === name) return
      w.ledgerName = name
      w.onTiming = (t) => { api.add(name, t.late); if (t.gpu !== null) api.add(`${name} gpu`, t.gpu, 'gpu') }
    },
    /** The frame is over. */
    frame (dt) {
      if (!counting) return
      dts.push(dt > 0 ? dt : 0)
      for (const r of rows.values()) { r.hist.push(r.cur); r.cur = 0; if (r.hist.length > size) r.hist.shift() }
      if (dts.length > size) dts.shift()
    },
    /**
     * { frames, period, dt: { mean, worst }, late, cpu, head, rows: [{ name, group, kind, mean, worst, last, share, hist }], dts }
     * `cpu` is the mean of every cpu row together, `head` what is left of the period (below 0: over),
     * `share` a row's mean as a part of the period. Rows: the stage's first, then by what they take.
     */
    read () {
      const period = periodOf(dts)
      const list = [...rows].map(([name, r]) => {
        const m = mean(r.hist)
        return { name, group: name.split(' ')[0], kind: r.kind, mean: m, worst: r.hist.length ? Math.max(...r.hist) : 0, last: r.hist[r.hist.length - 1] || 0, share: m / period, hist: r.hist.slice() }
      }).filter(r => r.worst > 0)
      const rank = r => (r.group === 'stage' ? 0 : 1)
      list.sort((a, b) => rank(a) - rank(b) || (a.kind === b.kind ? b.mean - a.mean : a.kind === 'cpu' ? -1 : 1))
      const cpu = list.filter(r => r.kind === 'cpu').reduce((n, r) => n + r.mean, 0)
      return {
        frames: dts.length, period,
        dt: { mean: mean(dts), worst: dts.length ? Math.max(...dts) : 0 },
        late: dts.filter(d => d > period * 1.5).length,
        cpu, head: period - cpu,
        rows: list, dts: dts.slice(),
      }
    },
  }
  return api
}

/** A reading as lines of text (the debug window's `copy`). */
export function ledgerText (r) {
  if (!r || !r.frames) return 'ledger: nothing counted'
  const ms = v => v.toFixed(2).padStart(7)
  return [
    `ledger: ${r.frames} frames, period ${r.period.toFixed(2)} ms, frame ${r.dt.mean.toFixed(2)} ms (worst ${r.dt.worst.toFixed(1)}), ${r.late} late`,
    `  main thread ${r.cpu.toFixed(2)} ms of ${r.period.toFixed(2)}: ${(r.cpu / r.period * 100).toFixed(0)}%, ${r.head.toFixed(2)} ms to spare`,
    ...r.rows.map(x => `  ${x.name.padEnd(18)} ${x.kind}  mean ${ms(x.mean)}  worst ${ms(x.worst)}${x.kind === 'cpu' ? `  ${(x.share * 100).toFixed(0).padStart(3)}%` : ''}`),
  ].join('\n')
}

let page = null
/** The page's one ledger (popups of the page run in the page, so theirs too). */
export function pageLedger () {
  if (!page) page = createLedger()
  return page
}

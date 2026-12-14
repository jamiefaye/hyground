// The live log: what was on screen, kept without being asked.
//
// Every sketch that comes up goes into the session of the page it came up in, with its time and
// the cues pressed under it. A session is written to the browser's storage (IndexedDB) as it
// grows, so a reload or a crash loses nothing, and earlier sessions can be called back. The past
// is never changed: scenes are taken from it into a show, and the show is what is edited.
//
// A session, as stored (v is the record's version, as LJam's project has one):
//   { v: 1, id, started (ms), updated (ms), source ('stage' | 'editor' | ...), pinned,
//     entries: [{ timeStamp (ms), sketch, mark?, key?, fx?: { name, dur? }, cues?: [{ n, at }] }] }
// key: it began from a cleared slate; fx: the transition it came in by on a stage with Fx on (or a cut).
// The entries are a recording as hyv's writeInAct takes one, so a session is an InAct file away.
//
// Old sessions fall away by themselves: not pinned and older than KEEP_DAYS, or the oldest not
// pinned while everything together is over MAX_BYTES.
//
//   const log = openLiveLog({ source: 'stage' })
//   log.write(entries)            // the session of this page, as it now stands (saved a moment later)
//   await log.list()              // [{ id, started, updated, source, pinned, count, bytes, current }], newest first
//   await log.load(id)            // the session, entries and all
//   await log.pin(id, true) / log.forget(id)
// With no IndexedDB (or none allowed) the session of this page still works, in memory.

const DB = 'hyg-live'
const STORE = 'sessions'
const VERSION = 1
export const KEEP_DAYS = 30
export const MAX_BYTES = 50e6
const DAY = 86400000

export const bytesOf = entries => (entries || []).reduce((n, e) => n + (e.sketch ? e.sketch.length : 0) + 60, 0)

/** What a list shows of a session. */
export function metaOf (s, currentId) {
  return { id: s.id, started: s.started, updated: s.updated || s.started, source: s.source || '', pinned: !!s.pinned, count: (s.entries || []).length, bytes: bytesOf(s.entries), current: s.id === currentId }
}

/**
 * The sessions to let go of: those not pinned that are older than `days`, then the oldest not
 * pinned while what is left is over `maxBytes`. The current session is never one of them.
 * `metas` as metaOf gives them; returns ids.
 */
export function toDrop (metas, now, { days = KEEP_DAYS, maxBytes = MAX_BYTES } = {}) {
  const drop = new Set()
  for (const m of metas) if (!m.pinned && !m.current && now - m.updated > days * DAY) drop.add(m.id)
  let total = metas.reduce((n, m) => (drop.has(m.id) ? n : n + m.bytes), 0)
  const oldestFirst = metas.filter(m => !m.pinned && !m.current && !drop.has(m.id)).sort((a, b) => a.updated - b.updated)
  for (const m of oldestFirst) {
    if (total <= maxBytes) break
    drop.add(m.id); total -= m.bytes
  }
  return [...drop]
}

/** A session's name for a list: when it began, how much is in it, where it was heard. */
export function titleOf (m, now = Date.now()) {
  const d = new Date(m.started)
  const two = n => String(n).padStart(2, '0')
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`
  const sameDay = new Date(now).toDateString() === d.toDateString()
  const day = sameDay ? 'today' : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
  return `${m.current ? 'now · ' : ''}${day} ${time} · ${m.count} ${m.count === 1 ? 'scene' : 'scenes'}${m.source ? ' · ' + m.source : ''}${m.pinned ? ' · pinned' : ''}`
}

const asPromise = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error) })

export function openLiveLog ({ source = '', idb = (typeof indexedDB === 'undefined' ? null : indexedDB), now = () => Date.now(), delay = 400 } = {}) {
  const started = now()
  const session = { v: VERSION, id: `${started}-${source || 'page'}-${Math.random().toString(36).slice(2, 8)}`, started, updated: started, source, pinned: false, entries: [] }
  let timer = null
  let db = null

  // the store, opened once; null when there is none to be had (the log then lives in memory)
  const ready = (async () => {
    if (!idb) return null
    try {
      const req = idb.open(DB, 1)
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }) }
      db = await asPromise(req)
      return db
    } catch (err) { console.warn('live: no storage, this session is kept in memory only', err); return null }
  })()
  const store = async (mode) => { const d = await ready; return d ? d.transaction(STORE, mode).objectStore(STORE) : null }
  const all = async () => { try { const st = await store('readonly'); return st ? await asPromise(st.getAll()) : [] } catch (err) { console.warn('live: could not read the sessions', err); return [] } }
  const put = async (rec) => { try { const st = await store('readwrite'); if (st) await asPromise(st.put(rec)) } catch (err) { console.warn('live: could not save a session', err) } }

  async function flush () {
    if (timer) { clearTimeout(timer); timer = null }
    if (!session.entries.length) return     // a page where nothing came up leaves no session
    await put({ ...session, entries: session.entries.map(e => ({ timeStamp: e.timeStamp, sketch: e.sketch, ...(e.mark ? { mark: true } : {}), ...(e.key ? { key: true } : {}), ...(e.key && e.fx && e.fx.name ? { fx: { ...e.fx } } : {}), ...(e.cues && e.cues.length ? { cues: e.cues.map(c => ({ n: c.n, at: c.at })) } : {}) })) })
  }

  const api = {
    id: session.id,
    /** The session of this page as it now stands: `entries` is the recording (it is copied at the save). */
    write (entries) {
      session.entries = entries
      session.updated = now()
      if (!timer) timer = setTimeout(() => { timer = null; flush() }, delay)
    },
    flush,
    /** Every session there is, newest first; this page's own is among them once something came up. */
    async list () {
      const recs = await all()
      const metas = recs.filter(r => r.id !== session.id).map(r => metaOf(r, session.id))
      if (session.entries.length) metas.push(metaOf(session, session.id))
      return metas.sort((a, b) => b.started - a.started)
    },
    async load (id) {
      if (id === session.id) return session
      try { const st = await store('readonly'); return st ? (await asPromise(st.get(id))) || null : null } catch (err) { return null }
    },
    async pin (id, on = true) {
      if (id === session.id) { session.pinned = !!on; return flush() }
      const rec = await api.load(id)
      if (rec) await put({ ...rec, pinned: !!on })
    },
    /** A session let go of. This page's own is emptied in storage and begins again from what comes next. */
    async forget (id) {
      try { const st = await store('readwrite'); if (st) await asPromise(st.delete(id)) } catch (err) { console.warn('live: could not forget a session', err) }
    },
    /** Old sessions let go of (see toDrop). Returns how many went. */
    async prune (opts) {
      const metas = (await all()).map(r => metaOf(r, session.id))
      const ids = toDrop(metas, now(), opts)
      for (const id of ids) await api.forget(id)
      if (ids.length) console.log(`live: ${ids.length} old ${ids.length === 1 ? 'session' : 'sessions'} let go`)
      return ids.length
    },
  }
  return api
}

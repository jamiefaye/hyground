// Picons: a small picture of what a sketch looked like, kept by the sketch's text.
//
// The film strip, the sketch bank and whatever else shows sketches in a row ask for one by the
// text (`keyOf(text)`), so the same sketch has the same picture wherever it stands, and a sketch
// that has been changed has none until it has been played. They are taken from play
// (picon-capture.js) and kept in the browser's storage (IndexedDB `hyg-picons`), never in a
// show's file: a show stays text.
//
//   const picons = createPicons()
//   picons.get(key)                 // something a canvas can draw, or null (it is fetched, and onChange says when it is here)
//   picons.has(key)                 // one is kept; has(key, true): one taken after the sketch had settled
//   picons.put(key, { blob, picture, w, h, firm })
//   picons.onChange(fn)             // a picture arrived or went; returns the way to stop hearing
//   picons.count(), picons.forget(key), picons.clear()
//
// The store is the pictures as files (a few kB each) with when each was last wanted; the oldest
// go when there are more than `max`. In memory only the most recently drawn are held decoded.
// With no IndexedDB the pictures still work, for as long as the page does.

const DB = 'hyg-picons'
const STORE = 'picons'
const TOUCH = 7 * 86400000     // a picture wanted again after this long is marked as wanted now

/** The key a sketch's picture is kept by: its text (less the space at its ends), hashed. */
export function keyOf (text) {
  const s = String(text ?? '').trim()
  let a = 0x811c9dc5; let b = 0x01000193 ^ s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x85ebca6b) ^ (b >>> 13)
  }
  const hex = n => (n >>> 0).toString(16).padStart(8, '0')
  return hex(a) + hex(b)
}

/** The keys to let go of: the least recently wanted, while there are more than `max`. */
export function toPrune (known, max) {
  const over = known.size - max
  if (!(over > 0)) return []
  return [...known].sort((x, y) => x[1].t - y[1].t).slice(0, over).map(e => e[0])
}

// IndexedDB as the four things the store needs of it. Every call may fail; the caller muddles on.
function idbBacking (name = DB) {
  if (typeof indexedDB === 'undefined') return null
  let opening = null
  const open = () => opening || (opening = new Promise((resolve, reject) => {
    const rq = indexedDB.open(name, 1)
    rq.onupgradeneeded = () => { rq.result.createObjectStore(STORE, { keyPath: 'key' }) }
    rq.onsuccess = () => resolve(rq.result)
    rq.onerror = () => reject(rq.error)
  }))
  const run = (mode, fn) => open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode); const rq = fn(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(rq ? rq.result : undefined)
    tx.onerror = tx.onabort = () => reject(tx.error)
  }))
  return {
    // every record's { key, t, firm } without its picture
    index: () => open().then(db => new Promise((resolve, reject) => {
      const out = []; const rq = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor()
      rq.onsuccess = () => { const c = rq.result; if (!c) { resolve(out); return } out.push({ key: c.value.key, t: c.value.t || 0, firm: !!c.value.firm }); c.continue() }
      rq.onerror = () => reject(rq.error)
    })),
    get: key => run('readonly', st => st.get(key)),
    put: rec => run('readwrite', st => st.put(rec)),
    delete: key => run('readwrite', st => st.delete(key)),
    clear: () => run('readwrite', st => st.clear()),
  }
}

export function createPicons ({
  backing = idbBacking(), max = 4000, held = 400, now = () => Date.now(),
  decode = blob => createImageBitmap(blob),
} = {}) {
  const known = new Map()        // key -> { t, firm }: what the store has
  const mem = new Map()          // key -> picture, the most recently drawn last
  const loading = new Set()
  const listeners = new Set()
  const tell = (key) => { for (const fn of [...listeners]) { try { fn(key) } catch (e) { console.warn('[picons] a listener', e) } } }
  const quiet = p => Promise.resolve(p).catch(e => { console.warn('[picons] storage', e) })
  const hold = (key, picture) => {
    const old = mem.get(key)
    if (old && old !== picture && old.close) { try { old.close() } catch (e) { /* gone */ } }
    mem.delete(key); mem.set(key, picture)
    while (mem.size > held) { const [k, p] = mem.entries().next().value; mem.delete(k); if (!backing) known.delete(k); if (p && p.close) { try { p.close() } catch (e) { /* gone */ } } }
  }

  const ready = backing
    ? quiet(backing.index()).then(list => { for (const r of list || []) if (!known.has(r.key)) known.set(r.key, { t: r.t, firm: r.firm }); if (known.size) tell(null) })
    : Promise.resolve()

  async function load (key) {
    if (loading.has(key) || !backing) return
    loading.add(key)
    try {
      const rec = await backing.get(key)
      if (rec && rec.blob) {
        hold(key, await decode(rec.blob))
        if (now() - (rec.t || 0) > TOUCH) { rec.t = now(); const k = known.get(key); if (k) k.t = rec.t; quiet(backing.put(rec)) }
        tell(key)
      } else known.delete(key)
    } catch (e) { known.delete(key) } finally { loading.delete(key) }
  }

  return {
    ready,
    /** One is kept for this key; with `firm`, one taken after the sketch had settled. */
    has: (key, firm = false) => { const k = known.get(key); return !!k && (!firm || k.firm) },
    /** The picture, when it is at hand; else null, and it is fetched if the store has it. */
    get (key) {
      const p = mem.get(key)
      if (p) { mem.delete(key); mem.set(key, p); return p }
      if (known.has(key)) load(key)
      return null
    },
    /** A picture for a key: `picture` to draw, `blob` to keep. A firm one is not replaced by one that is not. */
    put (key, { blob = null, picture = null, w = 0, h = 0, firm = false } = {}) {
      const k = known.get(key)
      if (k && k.firm && !firm) return false
      const t = now()
      known.set(key, { t, firm: !!firm })
      if (picture) hold(key, picture)
      if (backing && blob) quiet(backing.put({ key, blob, w, h, t, firm: !!firm }))
      for (const gone of toPrune(known, max)) { known.delete(gone); mem.delete(gone); if (backing) quiet(backing.delete(gone)) }
      tell(key)
      return true
    },
    forget (key) { known.delete(key); mem.delete(key); if (backing) quiet(backing.delete(key)); tell(key) },
    clear () { known.clear(); mem.clear(); if (backing && backing.clear) quiet(backing.clear()); tell(null) },
    count: () => known.size,
    onChange (fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

// One store a page: the strip, the bank and the capture all mean the same pictures.
let page = null
export function pagePicons () {
  if (!page) page = createPicons()
  return page
}

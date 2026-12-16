// Picons taken from play: when a sketch comes up on a Hydra, a small picture of that Hydra is
// taken a moment later and kept by the sketch's text (picons.js).
//
// Two are tried: an early one (EARLY ms in), so a sketch that is soon replaced has something,
// and a settled one (SETTLED ms in), which takes the early one's place and is the one kept from
// then on. A sketch that has its settled picture is not pictured again. Another sketch coming up
// on the same Hydra calls off what the one before was waiting for. A frame that is all but black
// is no picture (a sketch still building, a Hydra cleared meanwhile): the frame shows the
// sketch's lines as before.
//
// How the frame is had: on WebGPU the output's texture is drawn small into a canvas on the same
// device (stage-debug-pictures.js), so nothing is read back from the GPU by us and a Hydra that
// puts nothing on a canvas (a scene Hydra under the stage's Fx) is pictured all the same; on
// WebGL the canvas is drawn down straight after the next tick, while its frame is still there.
// Parmed code (constants become knob calls) is not a sketch to keep a picture by.
import { createPictures } from './stage-debug-pictures.js'
import { keyOf, pagePicons } from './picons.js'
import { pageLedger } from './ledger.js'

export const EARLY = 400
export const SETTLED = 2000
const WIDTH = 192
const DARK = 3 / 255            // mean light under this: nothing to see

const isParmed = text => /\bparm\s*\.\s*begin\s*\(/.test(text)   // as Parm.js has it

/** How dark a frame is: the mean of its channels' brightest, 0..1 (pure, for the test). */
export function lightOf (data) {
  let sum = 0; let n = 0
  for (let i = 0; i + 3 < data.length; i += 16) { sum += Math.max(data[i], data[i + 1], data[i + 2]); n++ }   // every fourth pixel is plenty
  return n ? sum / n / 255 : 0
}

/** The size a picture is kept at for a canvas of this shape. */
export function sizeFor (cw, ch, width = WIDTH) {
  const h = cw > 0 && ch > 0 ? Math.round(width * ch / cw) : Math.round(width * 9 / 16)
  return [width, Math.max(48, Math.min(width * 2, h))]
}

const drawers = new WeakMap()   // GPUDevice -> { w, h, pics }
function gpuFrame (hydra, w, h) {
  const device = hydra.wgslHydra.device
  let d = drawers.get(device)
  if (!d || d.w !== w || d.h !== h) { if (d) d.pics.dispose(); d = { w, h, pics: createPictures(device, { cellW: w, cellH: h, cols: 1, rows: 1 }) }; drawers.set(device, d) }
  const out = hydra.output || (hydra.o && hydra.o[0])
  const view = out && out.getTexture ? out.getTexture() : null
  return view ? d.pics.draw([{ col: 0, row: 0, view }]) : null
}

// WebGL: the canvas holds its frame only until the browser has shown it, so it is drawn down
// inside the very tick that made it
function glFrame (hydra, c2, w, h) {
  return new Promise((resolve) => {
    const tick = hydra.tick
    if (typeof tick !== 'function' || !hydra.canvas) { resolve(false); return }
    const give = setTimeout(() => { if (hydra.tick === once) hydra.tick = tick; resolve(false) }, 1000)   // not being ticked
    function once (...a) {
      hydra.tick = tick
      const r = tick.apply(hydra, a)
      clearTimeout(give)
      try { c2.drawImage(hydra.canvas, 0, 0, w, h); resolve(true) } catch (e) { resolve(false) }
      return r
    }
    hydra.tick = once
  })
}

/** A small picture of what a Hydra is showing: { blob, picture, w, h, light }, or null. */
export async function grab (hydra) {
  if (!hydra || typeof OffscreenCanvas === 'undefined') return null
  const cv0 = hydra.canvas
  const [w, h] = sizeFor(cv0 ? cv0.width : 0, cv0 ? cv0.height : 0)
  const cv = new OffscreenCanvas(w, h)
  const c2 = cv.getContext('2d', { willReadFrequently: true })
  let t = performance.now()     // what this takes of the main thread goes in the ledger as `picons`
  if (hydra.wgslHydra && hydra.wgslHydra.device) {
    const bmp = gpuFrame(hydra, w, h)
    if (!bmp) return null
    c2.drawImage(bmp, 0, 0, w, h); if (bmp.close) bmp.close()
  } else { if (!(await glFrame(hydra, c2, w, h))) return null; t = performance.now() }
  const light = lightOf(c2.getImageData(0, 0, w, h).data)
  pageLedger().add('picons', performance.now() - t)
  const blob = await cv.convertToBlob({ type: 'image/webp', quality: 0.75 })
  const picture = await createImageBitmap(cv)
  return { blob, picture, w, h, light }
}

export function createCapture ({ picons = pagePicons(), early = EARLY, settled = SETTLED, take = grab, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const waiting = new WeakMap()   // Hydra -> the timers of the sketch that is up on it
  const one = async (hydra, key, firm) => {
    if (picons.has(key, true) || (!firm && picons.has(key))) return
    let got = null
    try { got = await take(hydra) } catch (e) { console.warn('[picons] no picture', e) }
    if (!got) return
    if (got.light < DARK) { if (got.picture && got.picture.close) got.picture.close(); return }
    picons.put(key, { ...got, firm })
  }
  return {
    /** A sketch has come up on a Hydra: its picture is taken when it has had a moment. */
    shown (hydra, text) {
      if (!hydra || typeof text !== 'string' || !text.trim()) return null
      for (const t of waiting.get(hydra) || []) clearTimer(t)
      waiting.delete(hydra)
      if (isParmed(text)) return null
      const key = keyOf(text)
      if (picons.has(key, true)) return key          // it has its picture
      waiting.set(hydra, [setTimer(() => one(hydra, key, false), early), setTimer(() => one(hydra, key, true), settled)])
      return key
    },
  }
}

let page = null
export function pageCapture () {
  if (!page) page = createCapture()
  return page
}

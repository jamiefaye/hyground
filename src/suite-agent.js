/**
 * Claude's hands in this page: inside the HYG Suite app, with its Claude switch on, the suite
 * passes tool calls here (~/hydrastuff/hyg-sync-bridge/src/suite/mcp/tools.js lists them) and
 * this answers from what the page already has. In a browser there is no `hygSuite.serve` and
 * none of this runs.
 *
 *   get_sketch()                  what plays on the stage, and each open editor's text
 *   set_sketch({ text, editor })  into an editor as one undo step, marked for a moment (ai-mark.js)
 *   eval({ editor })              the editor's Send, then a wait for errors -> { ok, errors }
 *   get_errors()                  errors since the last run
 *   screenshot({ width })         the stage's canvas as a PNG, and how light it is
 *
 * `editor` is 'stage' (the live editor over the picture; opened if it is shut) or a number: an
 * editor of the sketch bank, which exists only while the bank's window is open.
 *
 * The page's parts say they are here: EditorView calls agentEditor(handle), the stage calls
 * agentStage(handle); each returns the function that takes it away again.
 *
 * Errors are heard at the console, where hyv and the stage already put every one ('[hydra]
 * Error running the sketch (line 3): ...'): the console is tapped only inside the suite.
 */
import { parseSketch } from './sketch-parse.js'
import { lightOf } from './picon-capture.js'

const SETTLE = 700          // a shader that will not compile says so when it is first drawn
const editors = new Set()
let stage = null
const errors = []           // { t, text, line? } since the last run
let serving = false

export function agentEditor (handle) { editors.add(handle); return () => editors.delete(handle) }
export function agentStage (handle) { stage = handle; return () => { if (stage === handle) stage = null } }

const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const liveEditor = () => [...editors].find(e => e.live) || null
const bankEditor = (n) => [...editors].find(e => !e.live && e.index() === n) || null

async function editorFor (which = 'stage') {
  if (which === 'stage' || which == null) {
    if (!stage) throw new Error('this page has no stage')
    if (!liveEditor() || !stage.liveOpen()) stage.showLive(true)
    for (let i = 0; i < 40 && !liveEditor(); i++) await sleep(50)
    const ed = liveEditor()
    if (!ed) throw new Error("the stage's live editor did not open")
    return ed
  }
  const ed = bankEditor(Number(which))
  if (!ed) throw new Error(`the sketch bank has no editor ${which} open (its window must be open; it has ${[...editors].filter(e => !e.live).length})`)
  return ed
}

// ---- errors
const asText = (a) => a instanceof Error ? (a.name + ': ' + a.message) : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a) } catch (e) { return String(a) } })()
/** One console.error's arguments as an error record (pure, for the test). */
export function errorFrom (args, t = Date.now()) {
  const text = args.map(asText).join(' ').slice(0, 2000)
  const m = /\(line (\d+)\)/.exec(text)
  return { t, text, ...(m ? { line: Number(m[1]) } : {}) }
}
function tapErrors (con) {
  const was = con.error
  con.error = function (...args) {
    try { errors.push(errorFrom(args)); if (errors.length > 50) errors.shift() } catch (e) { /* a tap never loses a line */ }
    return was.apply(con, args)
  }
}
/** Where the text fails to parse, if it does: { text, line, column } (pure, for the test). */
export function syntaxError (text) {
  try { parseSketch(text); return null } catch (e) {
    const loc = e && e.loc
    const lines = text.split('\n').length
    const past = !!loc && loc.line - 1 > lines        // the text ran out: the wrapper's closing brace is where the parser gave up
    return { text: 'SyntaxError: ' + String((e && e.message) || e).replace(/\s*\(\d+:\d+\)$/, '') + (past ? ' (the text ends too soon)' : ''), ...(loc ? (past ? { line: lines } : { line: loc.line - 1, column: loc.column + 1 }) : {}) }
  }
}
/** The errors as told: the same one said twice (hyv says it, then the stage) is told once. */
export function tidy (list) {
  const out = []
  for (const e of list) {
    const core = e.text.replace(/^\[[^\]]+\]\s*/, '').replace(/^Hydra eval error:\s*/, '').replace(/^Error (running|compiling)[^:]*:\s*/, '')
    const twin = out.find(o => o.core === core)
    if (twin) { if (e.line && !twin.line) twin.line = e.line; continue }
    out.push({ core, text: e.text, ...(e.line ? { line: e.line } : {}), ...(e.column ? { column: e.column } : {}) })
  }
  return out.map(({ core, ...e }) => e)
}

// ---- the picture: one frame of the canvas's capture stream (a WebGPU canvas is empty to anything
// that reads it outside the task that drew it; its stream is what the screen is given)
async function frameOf (canvas) {
  const track = canvas.captureStream().getVideoTracks()[0]
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader()
  try {
    const got = await Promise.race([reader.read(), sleep(3000).then(() => ({ done: true }))])
    if (got.done || !got.value) throw new Error('the stage drew no frame in 3 s (is its window hidden with full speed off?)')
    return got.value
  } finally { reader.cancel().catch(() => {}); track.stop() }
}
async function base64 (blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()); let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const TOOLS = {
  async get_sketch () {
    return {
      stage: stage ? { playing: stage.sketch(), liveEditorOpen: !!liveEditor() && stage.liveOpen() } : null,
      editors: [...editors].map(e => ({ editor: e.live ? 'stage' : e.index(), text: e.text(), running: e.running() })),
    }
  },
  async set_sketch ({ text, editor }) {
    if (typeof text !== 'string') throw new Error('text must be a string')
    const ed = await editorFor(editor)
    const undoable = ed.set(text)
    const bad = syntaxError(text)
    return { editor: ed.live ? 'stage' : ed.index(), lines: text.split('\n').length, undoable, ...(bad ? { warning: 'this text does not parse', syntax: bad } : {}) }
  },
  async eval ({ editor } = {}) {
    const ed = await editorFor(editor)
    const text = ed.text()
    errors.length = 0
    const bad = syntaxError(text)
    ed.run()
    await sleep(SETTLE)
    const told = tidy(errors)
    if (bad && told.length && !told.some(e => e.line)) Object.assign(told[0], { line: bad.line, column: bad.column })
    return { ok: told.length === 0, editor: ed.live ? 'stage' : ed.index(), errors: told }
  },
  async get_errors () { return { errors: tidy(errors) } },
  async screenshot ({ width = 640 } = {}) {
    const canvas = stage && stage.canvas()
    if (!canvas) throw new Error('the stage has no canvas yet')
    const frame = await frameOf(canvas)
    try {
      const w = Math.max(64, Math.min(1920, Math.round(width)))
      const h = Math.max(1, Math.round(w * frame.displayHeight / frame.displayWidth))
      const cv = new OffscreenCanvas(w, h)
      const c2 = cv.getContext('2d', { willReadFrequently: true })
      c2.fillStyle = '#000'; c2.fillRect(0, 0, w, h)       // what is clear on the canvas shows the black behind it
      c2.drawImage(frame, 0, 0, w, h)
      const light = Number(lightOf(c2.getImageData(0, 0, w, h).data).toFixed(3))
      return { width: w, height: h, light, black: light < 0.012, image: { data: await base64(await cv.convertToBlob({ type: 'image/png' })), mimeType: 'image/png' } }
    } finally { frame.close() }
  },
}

export function attachSuiteAgent (win = window) {
  if (serving || !win.hygSuite || typeof win.hygSuite.serve !== 'function') return false
  serving = true
  tapErrors(win.console)
  win.hygSuite.serve('hyg', (tool, args) => {
    if (!Object.prototype.hasOwnProperty.call(TOOLS, tool)) throw new Error(`HyGround has no tool ${tool}`)
    return TOOLS[tool](args || {})
  })
  return true
}

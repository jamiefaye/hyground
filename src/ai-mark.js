/**
 * Text written into an editor by Claude (suite-agent.js) is shown as such for a moment: every
 * line carries a bar and a tint, which fade out. Nothing of the document changes; typing during
 * the moment is as ever.
 *
 *   extensions: [aiMark()]        flashAi(view)  -> true (false with no view)
 */
import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'

export const AI_MARK_MS = 1800
const setAi = StateEffect.define()
const line = Decoration.line({ class: 'cm-ai-line' })
const all = (doc) => { const marks = []; for (let n = 1; n <= doc.lines; n++) marks.push(line.range(doc.line(n).from)); return Decoration.set(marks) }

const field = StateField.define({
  create: () => Decoration.none,
  update (deco, tr) {
    for (const e of tr.effects) if (e.is(setAi)) return e.value ? all(tr.state.doc) : Decoration.none
    return deco.size && tr.docChanged ? all(tr.state.doc) : deco
  },
  provide: f => EditorView.decorations.from(f),
})
const theme = EditorView.baseTheme({
  '.cm-ai-line': { boxShadow: 'inset 4px 0 0 #4cc9f0', backgroundColor: 'rgba(76, 201, 240, 0.22) !important', transition: 'background-color 0.4s' },
})

export const aiMark = () => [field, theme]

const timers = new WeakMap()
export function flashAi (view, ms = AI_MARK_MS) {
  if (!view) return false
  view.dispatch({ effects: setAi.of(true) })
  clearTimeout(timers.get(view))
  timers.set(view, setTimeout(() => { try { view.dispatch({ effects: setAi.of(false) }) } catch (e) { /* the editor has gone */ } }, ms))
  return true
}

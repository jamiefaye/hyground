/**
 * Text put into a CodeMirror view by the program, as steps of its own in the editor's history:
 * each text replaces the whole document and is never joined with what came before or after, so
 * one undo takes back exactly one of them. (A text that arrives through the wrapper's v-model is
 * a change like typing: two inside half a second are one step.)
 *
 * Leaving parm writes the baked sketch this way, which makes Cmd-Z the way back.
 *
 *   commitTexts(view, [a, b]) -> the document becomes a, then b; false with no view
 */
import { isolateHistory } from '@codemirror/commands';

export function commitTexts (view, texts) {
  if (!view) return false;
  for (const text of texts) {
    if (typeof text !== 'string' || view.state.doc.toString() === text) continue;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: 0 },
      annotations: isolateHistory.of('full'),
    });
  }
  return true;
}

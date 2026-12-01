/**
 * Folds for the blocks hyg bakes into a sketch (baked-blocks.js: the takes, the baked gestures): a
 * block arrives folded to its head line and a few words of what is in it, so the sketch itself is
 * what shows.
 *
 *   extensions: [foldBaked()]
 *
 * A block is folded when it arrives (the host puts a new text in, or the block was not there
 * before); one opened by hand stays open while it is edited. Open: click the summary. Hide again:
 * click the `hide` mark that an open block carries at the end of its head line. The gutter arrow
 * (where the editor has a fold gutter) and the fold keys do both: Cmd-Alt-[ and ] on a Mac,
 * Ctrl-Shift-[ and ] elsewhere, with the caret anywhere in the block.
 */
import { codeFolding, foldedRanges, foldEffect, foldKeymap, foldService } from '@codemirror/language';
import { Prec, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view';
import { findBlocks, headKind } from './baked-blocks.js';

const blocksOf = state => findBlocks(state.doc.toString());

// the fold a head line offers (the gutter arrow, the fold keys)
const service = foldService.of((state, lineStart, lineEnd) => {
  if (!headKind(state.doc.sliceString(lineStart, lineEnd))) return null;
  const b = blocksOf(state).find(k => k.from === lineEnd);
  return b ? { from: b.from, to: b.to } : null;
});

const autoFold = ViewPlugin.fromClass(class {
  constructor (view) { this.fold(view, blocksOf(view.state)); }
  update (u) {
    if (!u.docChanged) return;
    let whole = false;
    u.changes.iterChangedRanges((fromA, toA) => { if (fromA === 0 && toA === u.startState.doc.length) whole = true; });
    const had = new Set(whole ? [] : blocksOf(u.startState).map(b => b.kind));
    this.fold(u.view, blocksOf(u.state).filter(b => !had.has(b.kind)));
  }
  // not inside an update: at the next moment, against the text as it then is
  fold (view, blocks) {
    if (!blocks.length) return;
    const kinds = new Set(blocks.map(b => b.kind));
    queueMicrotask(() => {
      const now = blocksOf(view.state).filter(b => kinds.has(b.kind));
      if (now.length) view.dispatch({ effects: now.map(b => foldEffect.of({ from: b.from, to: b.to })) });
    });
  }
});

const isFolded = (state, b) => { let yes = false; foldedRanges(state).between(b.from, b.to, (from, to) => { if (from === b.from && to === b.to) yes = true; }); return yes; };
const foldBlock = (view, b) => view.dispatch({ effects: foldEffect.of({ from: b.from, to: b.to }) });

// An open block says how to close it: a mark after its head line
class HideMark extends WidgetType {
  constructor (kind) { super(); this.kind = kind; }
  eq (other) { return other.kind === this.kind; }
  toDOM (view) {
    const el = document.createElement('span');
    el.className = 'cm-baked-fold cm-baked-hide';
    el.textContent = '\u25be hide';
    el.title = `fold the ${this.kind} away`;
    el.onmousedown = e => {
      e.preventDefault();
      const b = blocksOf(view.state).find(k => k.kind === this.kind && k.from === view.posAtDOM(el));
      if (b) foldBlock(view, b);
    };
    return el;
  }
  ignoreEvent () { return true; }
}
const hideMarks = ViewPlugin.fromClass(class {
  constructor (view) { this.decorations = this.build(view.state); }
  update (u) { if (u.docChanged || u.transactions.some(tr => tr.effects.length)) this.decorations = this.build(u.state); }
  build (state) {
    const b = new RangeSetBuilder();
    for (const k of blocksOf(state)) if (!isFolded(state, k)) b.add(k.from, k.from, Decoration.widget({ widget: new HideMark(k.kind), side: 1 }));
    return b.finish();
  }
}, { decorations: v => v.decorations });

// the fold key with the caret anywhere in an open block (CodeMirror's own wants it on the head line)
const foldHere = view => {
  const at = view.state.selection.main.head;
  const b = blocksOf(view.state).find(k => at >= view.state.doc.lineAt(k.from).from && at <= k.to && !isFolded(view.state, k));
  if (!b) return false;
  foldBlock(view, b);
  return true;
};

const theme = EditorView.baseTheme({
  '.cm-baked-fold': { margin: '0 6px', padding: '0 7px', borderRadius: '8px', cursor: 'pointer', fontSize: '0.85em', whiteSpace: 'nowrap' },
  '&light .cm-baked-fold': { background: 'rgba(60, 140, 220, 0.18)', color: '#246' },
  '&dark .cm-baked-fold': { background: 'rgba(102, 204, 255, 0.22)', color: '#bfe6ff' },
  '.cm-baked-hide': { opacity: '0.75' },
});

export function foldBaked () {
  return [
    codeFolding({
      // what stands for the folded lines: the block's summary where it is one of ours
      preparePlaceholder: (state, range) => { const b = blocksOf(state).find(k => k.from === range.from && k.to === range.to); return b ? b.summary : null; },
      placeholderDOM (view, onclick, summary) {
        const el = document.createElement('span');
        el.className = summary ? 'cm-baked-fold' : 'cm-foldPlaceholder';
        el.textContent = summary ? `▸ ${summary}` : '…';
        el.title = 'unfold';
        el.setAttribute('aria-label', 'folded code');
        el.onclick = onclick;
        return el;
      },
    }),
    service, autoFold, hideMarks, theme,
    Prec.high(keymap.of([{ key: 'Ctrl-Shift-[', mac: 'Cmd-Alt-[', run: foldHere }])),
    keymap.of(foldKeymap),
  ];
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { history, redo, undo } from '@codemirror/commands';
import { commitTexts } from './editor-commit.js';

// a view as far as commitTexts and the history commands need one
const fakeView = doc => {
  const v = { state: EditorState.create({ doc, extensions: [history()] }), dispatch (tr) { v.state = tr.state ?? v.state.update(tr).state; } };
  const d = v.dispatch;
  v.dispatch = spec => d(spec.state ? spec : v.state.update(spec));
  return v;
};
const text = v => v.state.doc.toString();

test('each committed text is an undo step of its own, though they come at once', () => {
  const v = fakeView('source');
  commitTexts(v, ['original', 'baked']);
  assert.equal(text(v), 'baked');
  undo(v); assert.equal(text(v), 'original');
  undo(v); assert.equal(text(v), 'source');
  redo(v); redo(v); assert.equal(text(v), 'baked');
});

test('a text the editor already shows adds no step', () => {
  const v = fakeView('same');
  commitTexts(v, ['same', 'baked']);
  undo(v); assert.equal(text(v), 'same');
  assert.equal(undo(v), false);
});

test('a change that follows at once is not joined to the committed one', () => {
  const v = fakeView('source');
  commitTexts(v, ['baked']);
  v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: 'the next sketch' } }); // as the v-model does it
  undo(v); assert.equal(text(v), 'baked');
  undo(v); assert.equal(text(v), 'source');
});

test('no view: nothing happens', () => { assert.equal(commitTexts(null, ['a']), false); });

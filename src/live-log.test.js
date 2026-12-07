import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metaOf, openLiveLog, titleOf, toDrop } from './live-log.js';

const DAY = 86400000;

test('old sessions fall away; pinned ones and the current one never do', () => {
  const now = 100 * DAY;
  const m = (id, age, extra = {}) => ({ id, started: now - age * DAY, updated: now - age * DAY, pinned: false, current: false, bytes: 1000, count: 3, ...extra });
  const metas = [m('new', 1), m('old', 40), m('oldPinned', 40, { pinned: true }), m('cur', 50, { current: true })];
  assert.deepEqual(toDrop(metas, now), ['old']);
  // over the size: the oldest not pinned go until it fits
  const big = [m('a', 3, { bytes: 40 }), m('b', 2, { bytes: 40 }), m('c', 1, { bytes: 40 }), m('p', 9, { bytes: 40, pinned: true })];
  assert.deepEqual(toDrop(big, now, { maxBytes: 100 }), ['a', 'b']);
  assert.deepEqual(toDrop(big, now, { maxBytes: 1000 }), []);
});

test('a session in a list', () => {
  const s = { id: 'x', started: new Date(2026, 11, 4, 21, 5).getTime(), source: 'stage', entries: [{ timeStamp: 1, sketch: 'osc().out()' }] };
  const meta = metaOf(s, 'x');
  assert.deepEqual([meta.count, meta.current, meta.source], [1, true, 'stage']);
  assert.equal(titleOf(meta, new Date(2026, 11, 7).getTime()), 'now · 2026-12-04 21:05 · 1 scene · stage');
  assert.equal(titleOf({ ...meta, current: false, count: 4, pinned: true }, s.started + 1000), 'today 21:05 · 4 scenes · stage · pinned');
});

test('with no storage the session of the page is still there', async () => {
  const log = openLiveLog({ source: 'stage', idb: null });
  assert.deepEqual(await log.list(), []);
  const entries = [{ timeStamp: 5, sketch: 'A' }];
  log.write(entries);
  await log.flush();
  const list = await log.list();
  assert.deepEqual([list.length, list[0].current, list[0].count], [1, true, 1]);
  assert.equal((await log.load(log.id)).entries, entries);
  assert.equal(await log.load('nothing'), null);
  assert.equal(await log.prune(), 0);
});

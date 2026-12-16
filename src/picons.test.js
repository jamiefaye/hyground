import test from 'node:test';
import assert from 'node:assert/strict';
import { createPicons, keyOf, toPrune } from './picons.js';

const tick = () => new Promise(r => setTimeout(r, 0));
function fake (recs = []) {
  const m = new Map(recs.map(r => [r.key, r])); const log = [];
  return {
    m, log,
    index: async () => [...m.values()].map(r => ({ key: r.key, t: r.t, firm: !!r.firm })),
    get: async k => { log.push('get ' + k); return m.get(k); },
    put: async r => { log.push('put ' + r.key); m.set(r.key, { ...r }); },
    delete: async k => { log.push('del ' + k); m.delete(k); },
    clear: async () => { m.clear(); },
  };
}

test('a key is the sketch\'s text: the same for the same text, space at the ends aside', () => {
  assert.equal(keyOf('osc(10).out()'), keyOf('  osc(10).out()\n\n'));
  assert.notEqual(keyOf('osc(10).out()'), keyOf('osc(11).out()'));
  assert.notEqual(keyOf('ab'), keyOf('ba'));
  assert.match(keyOf(''), /^[0-9a-f]{16}$/);
  assert.equal(keyOf(null), keyOf(''));
});

test('a picture put is at hand at once, and kept', async () => {
  const b = fake(); const p = createPicons({ backing: b, now: () => 1000 }); await p.ready;
  const heard = []; p.onChange(k => heard.push(k));
  assert.equal(p.get('k1'), null); assert.equal(p.has('k1'), false);
  assert.equal(p.put('k1', { blob: 'B1', picture: 'P1', w: 4, h: 2 }), true);
  assert.equal(p.get('k1'), 'P1'); assert.equal(p.has('k1'), true); assert.equal(p.has('k1', true), false);
  await tick();
  assert.deepEqual(b.m.get('k1'), { key: 'k1', blob: 'B1', w: 4, h: 2, t: 1000, firm: false });
  assert.deepEqual(heard, ['k1']); assert.equal(p.count(), 1);
});

test('one in the store is fetched when first wanted, and said when it is here', async () => {
  const b = fake([{ key: 'k1', blob: 'B1', t: 5 }, { key: 'k2', blob: 'B2', t: 6, firm: true }]);
  const p = createPicons({ backing: b, decode: async blob => 'pic of ' + blob, now: () => 10 }); await p.ready;
  assert.equal(p.has('k1'), true); assert.equal(p.has('k2', true), true); assert.equal(p.has('k9'), false);
  const heard = []; p.onChange(k => heard.push(k));
  assert.equal(p.get('k1'), null); assert.equal(p.get('k1'), null);   // asked twice, fetched once
  await tick(); await tick();
  assert.equal(p.get('k1'), 'pic of B1'); assert.deepEqual(heard, ['k1']);
  assert.deepEqual(b.log.filter(l => l.startsWith('get')), ['get k1']);
  assert.equal(p.get('k9'), null); await tick(); assert.deepEqual(b.log.filter(l => l.startsWith('get')), ['get k1']);   // not kept: not asked for
});

test('a settled picture is not replaced by an early one; a later settled one takes its place', async () => {
  const p = createPicons({ backing: fake() }); await p.ready;
  p.put('k', { picture: 'early' }); p.put('k', { picture: 'settled', firm: true });
  assert.equal(p.put('k', { picture: 'early again' }), false);
  assert.equal(p.get('k'), 'settled');
  p.put('k', { picture: 'newer', firm: true }); assert.equal(p.get('k'), 'newer');
});

test('the oldest go when there are too many; forget and clear', async () => {
  assert.deepEqual(toPrune(new Map([['a', { t: 3 }], ['b', { t: 1 }], ['c', { t: 2 }]]), 1), ['b', 'c']);
  assert.deepEqual(toPrune(new Map([['a', { t: 3 }]]), 5), []);
  let t = 0; const b = fake(); const p = createPicons({ backing: b, max: 2, now: () => ++t }); await p.ready;
  p.put('a', { blob: 1, picture: 'A' }); p.put('b', { blob: 2, picture: 'B' }); p.put('c', { blob: 3, picture: 'C' });
  await tick();
  assert.equal(p.count(), 2); assert.equal(p.has('a'), false); assert.equal(p.get('a'), null); assert.deepEqual([...b.m.keys()], ['b', 'c']);
  p.forget('b'); await tick(); assert.equal(p.has('b'), false); assert.deepEqual([...b.m.keys()], ['c']);
  p.clear(); await tick(); assert.equal(p.count(), 0); assert.equal(b.m.size, 0);
});

test('only so many are held decoded; with no storage it works for the page\'s life', async () => {
  const closed = []; const pic = n => ({ n, close () { closed.push(n); } });
  const p = createPicons({ backing: null, held: 2 }); await p.ready;
  p.put('a', { picture: pic('a') }); p.put('b', { picture: pic('b') });
  p.get('a');                                  // a is the most recently drawn now
  p.put('c', { picture: pic('c') });
  assert.deepEqual(closed, ['b']); assert.equal(p.get('a').n, 'a'); assert.equal(p.get('b'), null);
});

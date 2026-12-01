/**
 * Parm gestures: a looped knob movement, captured in parm mode and baked into the sketch as a
 * plain Hydra array, so the baked sketch runs in stock Hydra with nothing of hyg's in it.
 *
 *   //=== hyg baked gestures v1 ===
 *   // (comment)
 *   globalThis.gest ??= {}
 *   gest.osc_frequency = [10, 10.4, 11.2, ...]
 *   //=== end baked #3fa91c ===
 *
 *   osc(gest.osc_frequency.fast(8).smooth(), 0.1, 0.8).out()
 *
 * How Hydra plays an array (hyv/src/lib/array-utils.js, read 2026-11-15):
 *   index = time * fast * bpm / 60 (+ offset); element i is on from index i to i + 1, so at
 *   fast(1) an element lasts one beat and fast(S) gives S steps a beat. The index comes from
 *   absolute time: a loop of L beats starts wherever time * bpm / 60 is a multiple of L, not
 *   where the sketch was evaluated. So a capture is stored by its phase on that grid, and
 *   element 0 of the baked array is the loop's beat 0 (the rotation is in the data; no offset()).
 *   offset() could not do it anyway: it keeps only the fraction, less than one element.
 *   smooth() is linear from element i to i + 1 between index i + 0.5 and i + 1.5, wrapping from
 *   the last element to the first: element i is the value at the middle of step i, and the loop
 *   seam is eased over one step like every other step. So the resampler reads the capture at
 *   step middles, and a smoothed array plays back the line through those points.
 *   Whole-number parms (curve 'int') are baked without smooth() and read without interpolation.
 *
 * Pure functions, no DOM: tested in gesture.test.js. The runtime (capture, live playback,
 * touch) is in Parm.js; the editor side in components/EditorView.vue.
 */
import { parseSketch } from './sketch-parse.js';

export const BEATS = [1, 2, 4, 8, 16];   // loop lengths offered
export const STEPS = [4, 8, 16];         // steps per beat offered
export const WARN_LENGTH = 512;

const HEAD = '//=== hyg baked gestures v1 ===';
const HEAD_RE = /^\/\/=== hyg baked gestures v\d+ ===[ \t]*$/m;
const END_RE = /^\/\/=== end baked #([0-9a-f]{6}) ===[ \t]*$/m;
const NOTE = '// loops on Hydra\'s beat grid: element 0 starts where time * bpm / 60 is a multiple of the loop length';

const mod = (n, d) => ((n % d) + d) % d;

/** 32-bit FNV-1a of a string, as six hex digits (the low 24 bits). */
export function hashOf (text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h & 0xffffff).toString(16).padStart(6, '0');
}

/** What Hydra's array reader returns for these values at this time: the live playback is the baked playback. */
export function arrayValue (values, steps, smooth, time, bpm) {
  const n = values.length;
  if (!n) return undefined;
  const index = time * steps * (bpm / 60);
  if (!smooth) return values[Math.floor(mod(index, n))];
  const x = index - 0.5;
  const a = values[Math.floor(mod(x, n))]; const b = values[Math.floor(mod(x + 1, n))];
  return a + (b - a) * mod(x, 1);
}

const round4 = v => Number(Number(v).toPrecision(4));

/**
 * A capture, [{ beat, value }] with beat = time * bpm / 60 as Hydra counts it, as an array of
 * beats * steps values on the beat grid. Only the last `beats` beats count (a longer capture
 * is cut to its end); a shorter one is closed by a line from its last value round to its first.
 * int: the value in force at each step's middle, no interpolation, whole numbers.
 */
export function resample (samples, { beats = 4, steps = 8, int = false } = {}) {
  const n = Math.max(1, Math.round(beats * steps));
  if (!samples || !samples.length) return [];
  const last = samples[samples.length - 1].beat;
  const pts = samples.filter(s => s.beat > last - beats || s === samples[samples.length - 1])
    .map(s => ({ p: mod(s.beat, beats), v: s.value })).sort((a, b) => a.p - b.p);
  const out = [];
  let j = 0;   // pts[j] is the first point after x
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / steps;
    while (j < pts.length && pts[j].p <= x) j++;
    const a = j > 0 ? pts[j - 1] : { p: pts[pts.length - 1].p - beats, v: pts[pts.length - 1].v };
    const b = j < pts.length ? pts[j] : { p: pts[0].p + beats, v: pts[0].v };
    if (int) { out.push(Math.round(a.v)); continue; }
    const span = b.p - a.p;
    out.push(round4(span > 0 ? a.v + (b.v - a.v) * (x - a.p) / span : a.v));
  }
  return out;
}

/** A gesture from a raw capture: { values, steps, smooth, raw }. The raw capture rides along for a resample at another resolution. */
export function makeGesture (raw, { steps = 8 } = {}) {
  return { values: resample(raw.samples, { beats: raw.beats, steps, int: raw.int }), steps, smooth: !raw.int, raw };
}

/** The expression a gestured parm bakes to. */
export function gestureExpr (name, g) {
  return `gest.${name}${g.steps === 1 ? '' : `.fast(${g.steps})`}${g.smooth ? '.smooth()' : ''}`;
}

const sanitize = s => { const t = String(s).replace(/[^A-Za-z0-9_$]/g, '_'); return /^[0-9]/.test(t) ? '_' + t : (t || 'g'); };
/** A name not yet in `taken` (added to it): base, base_2, base_3 ... */
export function uniqueName (base, taken) {
  const b = sanitize(base);
  let name = b;
  for (let i = 2; taken.has(name); i++) name = `${b}_${i}`;
  taken.add(name);
  return name;
}

/** The block for these lines (`gest.x = [...]` statements): markers, the body, the body's hash. */
export function formatBlock (lines) {
  const body = [NOTE, 'globalThis.gest ??= {}', ...lines].join('\n');
  return { text: `${HEAD}\n${body}\n//=== end baked #${hashOf(body)} ===`, hash: hashOf(body) };
}

/**
 * Find a baked block: { body, hash (as the end marker has it), edited (the body no longer
 * hashes to it), rest (the sketch without the block) } or null.
 */
export function splitBaked (text) {
  const head = HEAD_RE.exec(text);
  if (!head) return null;
  const from = head.index + head[0].length;
  const end = END_RE.exec(text.slice(from));
  if (!end) return null;
  const body = text.slice(from, from + end.index).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const after = text.slice(from + end.index + end[0].length).replace(/^(\r?\n){1,2}/, '');
  return { body, hash: end[1], edited: hashOf(body) !== end[1], rest: text.slice(0, head.index) + after };
}

const numberOf = node => {
  if (node && node.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node && node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal' && typeof node.argument.value === 'number') return -node.argument.value;
  return undefined;
};
const isGestMember = n => n && n.type === 'MemberExpression' && !n.computed && n.object.type === 'Identifier' && n.object.name === 'gest' && n.property.type === 'Identifier';

/** The `gest.name = [numbers]` statements of a block body: [{ name, values, text }]; null when the body does not parse. */
export function parseBlock (body) {
  let ast, offset;
  try { ({ ast, offset } = parseSketch(body)); } catch { return null; }
  const entries = [];
  for (const st of ast.body) {
    const e = st.type === 'ExpressionStatement' ? st.expression : null;
    if (!e || e.type !== 'AssignmentExpression' || e.operator !== '=' || !isGestMember(e.left) || e.right.type !== 'ArrayExpression') continue;
    const values = e.right.elements.map(numberOf);
    if (!values.length || values.some(v => v === undefined)) continue;
    entries.push({ name: e.left.property.name, values, text: body.slice(st.start - offset, st.end - offset).replace(/;$/, '') });
  }
  return entries;
}

/**
 * Where a sketch uses baked gestures: gest.name, gest.name.fast(S), gest.name.fast(S).smooth()
 * (fast and smooth in either order) -> [{ start, end, name, steps, smooth }]. A use dressed any
 * other way (offset, ease, smooth(0.5), a subscript) is not one of ours and is left alone.
 */
export function findUses (text) {
  let ast, offset;
  try { ({ ast, offset } = parseSketch(text)); } catch { return []; }
  const uses = [];
  const peel = node => {
    let n = node; let steps = 1; let smooth = false; let calls = 0;
    while (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed) {
      const m = n.callee.property.name;
      if (m === 'fast' && n.arguments.length === 1 && numberOf(n.arguments[0]) > 0) steps = numberOf(n.arguments[0]);
      else if (m === 'smooth' && (n.arguments.length === 0 || numberOf(n.arguments[0]) === 1)) smooth = true;
      else return null;
      n = n.callee.object; calls++;
    }
    return isGestMember(n) && calls <= 2 ? { name: n.property.name, steps, smooth } : null;
  };
  const skip = new Set(['type', 'start', 'end', 'loc', 'range']);
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'CallExpression' || node.type === 'MemberExpression') {
      const u = peel(node);
      // not the left side of an assignment, not a longer chain's inside (gest.x.fast(8).offset(0.2) is not ours)
      const inside = parent && ((parent.type === 'MemberExpression' && parent.object === node) || (parent.type === 'AssignmentExpression' && parent.left === node));
      if (u && !inside) { uses.push({ start: node.start - offset, end: node.end - offset, ...u }); return; }
      if (u) return;
    }
    for (const key of Object.keys(node)) {
      if (skip.has(key)) continue;
      const child = node[key];
      if (Array.isArray(child)) child.forEach(c => visit(c, node));
      else if (child && typeof child.type === 'string') visit(child, node);
    }
  };
  visit(ast, null);
  return uses.sort((a, b) => a.start - b.start);
}

// What this page last baked, by block hash: the gestures with their raw captures, so coming back
// into parm mode has them again (a resample at another resolution; the other side of a hand edit)
const memory = new Map();
function remember (hash, byName) {
  memory.delete(hash); memory.set(hash, byName);
  while (memory.size > 32) memory.delete(memory.keys().next().value);
}
/** Does this page still hold the gestures it baked into the block with this hash? */
export function remembers (hash) { return memory.has(hash); }

/**
 * Coming into parm mode: take a baked sketch apart. Each use of a baked array becomes a plain
 * constant again (the array's first value), the sketch is parmed, and the control on that
 * constant gets the gesture back.
 *
 *   ingest(text, source => parmSketch(source), { prefer: 'block' | 'memory' })
 *     -> { source, parmed, gestures: Map(slot -> gesture), orphans: [entry], edited, hash }
 *
 * `source` is the sketch as parm mode shows it (no block). A use that parming gives no gesture
 * control for (inside an expression, in a call that is not Hydra's) stays as written, and its
 * array is an orphan: kept word for word in the next block, like an array nothing uses.
 * prefer 'memory': where this page still has what it baked under the block's hash, that wins
 * over the block's numbers (the answer "overwrite" to a hand-edited block).
 * A sketch with no block comes back whole, with no gestures.
 */
export function ingest (text, parmFn, { prefer = 'block' } = {}) {
  const split = splitBaked(text);
  const entries = split && parseBlock(split.body);
  if (!split || !entries) return { source: text, parmed: parmFn(text), gestures: new Map(), orphans: [], edited: false, hash: null };
  const byName = new Map(entries.map(e => [e.name, e]));
  const kept = memory.get(split.hash);
  const uses = findUses(split.rest).filter(u => byName.has(u.name));
  const refused = new Set();
  for (;;) {
    let source = ''; let at = 0;
    const placed = [];
    for (const u of uses) {
      if (refused.has(u)) continue;
      source += split.rest.slice(at, u.start);
      placed.push({ use: u, start: source.length });
      // the constant the knob comes home to: the loop's first value (the remembered one when that is what will play)
      const mem = prefer === 'memory' && kept && kept.get(u.name);
      source += String((mem || byName.get(u.name)).values[0]);
      at = u.end;
    }
    source += split.rest.slice(at);
    const parmed = parmFn(source);
    const gestures = new Map(); const used = new Set();
    let again = false;
    for (const { use, start } of placed) {
      const c = parmed.controls.find(k => k.start === start && k.gest);
      if (!c) { refused.add(use); again = true; continue; }
      const mine = kept && kept.get(use.name);
      const values = byName.get(use.name).values;
      const same = mine && mine.steps === use.steps && mine.values.length === values.length && mine.values.every((v, i) => v === values[i]);
      const g = mine && (same || prefer === 'memory')
        ? { ...mine, name: use.name }
        : { values: values.slice(), steps: use.steps, smooth: use.smooth, name: use.name };
      gestures.set(c.slot, g); used.add(use.name);
    }
    if (again) continue;
    return { source, parmed, gestures, orphans: entries.filter(e => !used.has(e.name)), edited: split.edited, hash: split.hash };
  }
}

/**
 * Leaving parm mode: the sketch as written with the knobs where they are; a parm with a gesture
 * becomes its array expression and the arrays go in one block at the top (before the chain,
 * which runs as soon as it is read). No gestures and no orphans: no block, the plain bake.
 *
 *   bakeSketch(source, controls, valueText, gestureOf, orphans) -> { text, hash, warnings }
 *
 * valueText(control) -> the constant's text, or undefined to keep what is written;
 * gestureOf(control) -> gesture or undefined. A gesture keeps the name it came in with;
 * a new one is named for its function and argument (osc_frequency, then osc_frequency_2).
 */
export function bakeSketch (source, controls, valueText, gestureOf, orphans = []) {
  const taken = new Set(orphans.map(o => o.name));
  const ordered = [...controls].sort((a, b) => a.start - b.start);
  const named = new Map(); const lines = []; const warnings = []; const byName = new Map();
  for (const c of ordered) { const g = gestureOf(c); if (g && g.name && !taken.has(g.name)) { taken.add(g.name); named.set(c, g.name); } }
  for (const c of ordered) {
    const g = gestureOf(c);
    if (!g || !g.values || !g.values.length) continue;
    const name = named.get(c) || uniqueName(`${c.fn}_${c.arg}`, taken);
    named.set(c, name);
    lines.push(`gest.${name} = [${g.values.join(', ')}]`);
    byName.set(name, g);
    if (g.values.length > WARN_LENGTH) warnings.push(`gest.${name} has ${g.values.length} elements (over ${WARN_LENGTH})`);
  }
  let out = source;
  for (const c of ordered.reverse()) {
    const g = gestureOf(c);
    const text = g && named.has(c) && byName.has(named.get(c)) ? gestureExpr(named.get(c), g) : valueText(c);
    if (text === undefined) continue;
    out = out.slice(0, c.start) + text + out.slice(c.end);
  }
  for (const o of orphans) lines.push(o.text);
  if (!lines.length) return { text: out, hash: null, warnings };
  const block = formatBlock(lines);
  remember(block.hash, byName);
  return { text: `${block.text}\n\n${out}`, hash: block.hash, warnings };
}

/** The lines a parmed sketch needs in front of it for arrays it still reads by name (the orphans). */
export function orphanPrelude (orphans) {
  return orphans.length ? `globalThis.gest ??= {}\n${orphans.map(o => o.text).join('\n')}\n` : '';
}

/**
 * Parm takes: a knob movement recorded as it was played, free of the beat grid, and fired by a cue
 * (Option+digit). Where a gesture (gesture.js) is a loop baked as a Hydra array, a take is a time
 * series baked for hyv's play library (hyv/extensions/play/play.js): each knob a take moved
 * becomes a param, each movement a series, and the cue plays the one into the other.
 *
 *   //=== hyg takes v1 ===
 *   // (comment)
 *   const p_osc1 = param(10)
 *   const t1_osc1 = series([0, 10, 0.8, 14, 0.2, 15.3])
 *   cue(1, () => { play(t1_osc1, p_osc1) })
 *   //=== end takes ===
 *
 * Cue 0 is the pass: the knobs as they were played, kept whole. It is a take like the others
 * (key 0), baked as cue(0, ...) and run as they are, on request: Option+0.
 *
 *   osc(p_osc1, 0.1, 0.8).out()            // a constant inside an expression reads it: () => time * p_x()
 *
 * A series is flat gap, value pairs in seconds: the first pair is the knob where it stood when
 * the recording began (gap 0), the next gap the time until it first moved. Only knobs that moved
 * are in a take. The baked sketch needs series / param / play / cue, which createHydra supplies;
 * stock Hydra does not have them yet.
 *
 * Pure functions, no DOM: tested in takes.test.js. The recording, the strip and the playback in
 * parm mode are in components/EditorView.vue.
 */
import { parseSketch } from './sketch-parse.js';

export const CUES = 9; // the numbered cues on the strip, Option+1 .. Option+9 (Option+0 is cue 0, the pass)

const HEAD = '//=== hyg takes v1 ===';
const END = '//=== end takes ===';
const HEAD_RE = /^\/\/=== hyg takes v\d+ ===[ \t]*$/m;
const END_RE = /^\/\/=== end takes ===[ \t]*$/m;
const NOTE = '// Option+n fires cue n: a recorded knob movement, played into its param';

const round = (v, digits) => Number(Number(v).toPrecision(digits));
const ms = t => Math.round(t * 1000) / 1000;

/** The first cue number from `from` on (wrapping) that `filled` does not have; `from` itself when all are taken. */
export function firstFree (filled, from = 1) {
  for (let i = 0; i < CUES; i++) { const n = ((from - 1 + i) % CUES) + 1; if (!filled.has(n)) return n; }
  return from;
}

/**
 * A recorder for one take. start(t, values) with every knob's value by key; sample(t, key, value)
 * whenever one is read (every frame is fine: a value that has not changed adds nothing);
 * end(t) -> { dur, parts: [{ key, points }] }, the knobs that moved, in the order they first did.
 * Moves closer than `coalesce` seconds on one knob are one point (the later value, the earlier time).
 */
export function createRecorder ({ coalesce = 0.03 } = {}) {
  let t0 = 0; let home = new Map(); const tracks = new Map();
  return {
    start (t, values) { t0 = t; home = new Map(values); tracks.clear(); },
    sample (t, key, value) {
      if (typeof value !== 'number' || !isFinite(value)) return;
      let tr = tracks.get(key);
      if (!tr) {
        const v0 = home.get(key);
        if (v0 === undefined) { home.set(key, value); return; }   // no value when the recording began (the knob was not there yet): this is where it stood
        if (v0 === value) return;
        tr = { points: [0, v0, t - t0, value], at: t, value };
        tracks.set(key, tr);
        return;
      }
      if (value === tr.value) return;
      if (t - tr.at < coalesce && tr.points.length > 4) tr.points[tr.points.length - 1] = value;
      else { tr.points.push(t - tr.at, value); tr.at = t; }
      tr.value = value;
    },
    moved: key => tracks.has(key),
    any: () => tracks.size > 0,
    end (t) { return { dur: Math.max(0, t - t0), parts: [...tracks].map(([key, tr]) => ({ key, points: tr.points })) }; },
  };
}

/** How long a series runs, and how many points it has. */
export function measure (points) {
  let dur = 0;
  for (let i = 0; i < points.length; i += 2) dur += points[i];
  return { dur, count: points.length / 2 };
}

/**
 * Fewer points for the same movement: a step that moves the value less than `tolerance` from the
 * last one kept goes, and its time is added to the next. The first and the last point stay, so the
 * take is as long as it was and ends where it ended.
 */
export function thinPoints (points, tolerance) {
  if (!(tolerance > 0) || points.length <= 4) return points.slice();
  const out = [points[0], points[1]]; let kept = points[1]; let gap = 0;
  for (let i = 2; i + 1 < points.length; i += 2) {
    gap += points[i];
    if (i + 2 < points.length && Math.abs(points[i + 1] - kept) < tolerance) continue;
    out.push(gap, points[i + 1]); kept = points[i + 1]; gap = 0;
  }
  return out;
}

/** The points as they are written: gaps to the millisecond, values to four figures (whole for a count). */
export function formatPoints (points, int = false) {
  const out = [];
  for (let i = 0; i + 1 < points.length; i += 2) out.push(ms(points[i]), int ? Math.round(points[i + 1]) : round(points[i + 1], 4));
  return out.join(', ');
}

export const sanitize = s => { const t = String(s).replace(/[^A-Za-z0-9_$]/g, '_'); return t || 'k'; };
export const identifiersIn = text => new Set(String(text).match(/[A-Za-z_$][\w$]*/g) || []);
export function unique (base, taken) {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
  taken.add(name);
  return name;
}

/**
 * The block and the names for these takes.
 *
 *   bakeTakes(takes, valueText, source) -> { block, paramOf: Map(key -> name) } | null (no takes)
 *
 * takes: Map(cue -> { parts: [{ key, points, int }] }); valueText(key) -> the param's home value as
 * text (the knob where it stands); source: the sketch, so no name collides with one of its own.
 */
/** What a cue asks of the play library, from a take: {} or some of { loop: true, beats, quant, note, channel } (the last two for the midi extension: the note that fires it). */
export function cueOptions (take) {
  const o = {};
  if (take && take.loop) o.loop = true;
  if (take && take.beats > 0) o.beats = take.beats;
  if (take && (take.quant > 0 || take.quant === 'song')) o.quant = take.quant;
  if (take && Number.isInteger(take.note) && take.note >= 0) { o.note = take.note; if (take.channel > 0) o.channel = take.channel; }
  return o;
}
const optionsText = (o) => { const k = Object.keys(o); return k.length ? `, { ${k.map(n => `${n}: ${typeof o[n] === 'string' ? `'${o[n]}'` : o[n]}`).join(', ')} }` : ''; };

export function bakeTakes (takes, valueText, source = '') {
  const cues = [...takes].filter(([, t]) => t && t.parts && t.parts.length).sort((a, b) => a[0] - b[0]);
  if (!cues.length) return null;
  const taken = identifiersIn(source);
  const paramOf = new Map(); const params = []; const series = []; const lines = [];
  for (const [n, take] of cues) {
    const plays = [];
    for (const part of take.parts) {
      if (!paramOf.has(part.key)) {
        const p = unique('p_' + sanitize(part.key), taken);
        paramOf.set(part.key, p);
        params.push(`const ${p} = param(${valueText(part.key) ?? formatPoints([0, part.points[1]], part.int).split(', ')[1]})`);
      }
      const s = unique(`t${n}_${sanitize(part.key)}`, taken);
      series.push(`const ${s} = series([${formatPoints(part.points, part.int)}])`);
      plays.push(`play(${s}, ${paramOf.get(part.key)})`);
    }
    lines.push(`cue(${n}, () => { ${plays.join('; ')} }${optionsText(cueOptions(take))})`);
  }
  return { block: [HEAD, NOTE, ...params, ...series, ...lines, END].join('\n'), paramOf };
}

/** What stands in the sketch where a taken knob's constant was: the param, called when the constant sat inside an expression. */
export function paramText (name, control) {
  return control.direct ? name : `${name}()`;
}

/** Find a takes block: { body, rest (the sketch without it), start, end (the span taken out of the text) } or null. */
export function splitTakes (text) {
  const head = HEAD_RE.exec(text);
  if (!head) return null;
  const from = head.index + head[0].length;
  const end = END_RE.exec(text.slice(from));
  if (!end) return null;
  const stop = from + end.index + end[0].length;
  const gap = /^(\r?\n){1,2}/.exec(text.slice(stop));
  const cut = stop + (gap ? gap[0].length : 0);
  return { body: text.slice(from, from + end.index), rest: text.slice(0, head.index) + text.slice(cut), start: head.index, end: cut };
}

const numberOf = node => {
  if (node && node.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node && node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal' && typeof node.argument.value === 'number') return -node.argument.value;
  return undefined;
};
const callOf = (node, name, argc) => (node && node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === name && node.arguments.length === argc ? node.arguments : null);

/**
 * A block body as this file writes it: { params: Map(name -> { value, raw }), series: Map(name -> points),
 * cues: [{ n, plays: [{ series, param }], loop?, beats?, quant? }] } (n 0: the pass). Anything else in it (a hand has been at it: a loop(), a
 * function, another statement) gives null, and the block is then left in the sketch as written.
 */
export function parseTakes (body) {
  let ast, offset;
  try { ({ ast, offset } = parseSketch(body)); } catch { return null; }
  const params = new Map(); const series = new Map(); const cues = []; const seriesRaw = new Map();
  for (const st of ast.body) {
    if (st.type === 'VariableDeclaration' && st.kind === 'const' && st.declarations.length === 1 && st.declarations[0].id.type === 'Identifier') {
      const d = st.declarations[0];
      const p = callOf(d.init, 'param', 1); const s = callOf(d.init, 'series', 1);
      if (p && numberOf(p[0]) !== undefined) { params.set(d.id.name, { value: numberOf(p[0]), raw: body.slice(p[0].start - offset, p[0].end - offset) }); continue; }
      if (s && s[0].type === 'ArrayExpression') {
        const points = s[0].elements.map(numberOf);
        if (points.length >= 2 && points.length % 2 === 0 && points.every(v => v !== undefined)) { series.set(d.id.name, points); seriesRaw.set(d.id.name, body.slice(s[0].start - offset, s[0].end - offset)); continue; }
      }
      return null;
    }
    const c = st.type === 'ExpressionStatement' ? (callOf(st.expression, 'cue', 2) || callOf(st.expression, 'cue', 3)) : null;
    if (!c) return null;
    const n = numberOf(c[0]); const fn = c[1];
    // the options, as written above: { loop: true, beats: 4, quant: 4 }, any of them
    const opts = {};
    if (c[2]) {
      if (c[2].type !== 'ObjectExpression') return null;
      for (const pr of c[2].properties) {
        const name = pr.type === 'Property' && !pr.computed && pr.key.type === 'Identifier' ? pr.key.name : null;
        if (name === 'loop' && pr.value.type === 'Literal' && pr.value.value === true) opts.loop = true;
        else if ((name === 'beats' || name === 'quant') && numberOf(pr.value) > 0) opts[name] = numberOf(pr.value);
        else if (name === 'quant' && pr.value.type === 'Literal' && pr.value.value === 'song') opts.quant = 'song';
        else if ((name === 'note' || name === 'channel') && Number.isInteger(numberOf(pr.value)) && numberOf(pr.value) >= 0) opts[name] = numberOf(pr.value);
        else return null;
      }
    }
    if (!Number.isInteger(n) || n < 0 || cues.some(k => k.n === n) || fn.type !== 'ArrowFunctionExpression' || fn.params.length || fn.body.type !== 'BlockStatement') return null;
    const plays = [];
    for (const ps of fn.body.body) {
      const a = ps.type === 'ExpressionStatement' ? callOf(ps.expression, 'play', 2) : null;
      if (!a || a[0].type !== 'Identifier' || a[1].type !== 'Identifier') return null;
      plays.push({ series: a[0].name, param: a[1].name });
    }
    cues.push({ n, plays, ...opts });
  }
  for (const c of cues) for (const p of c.plays) if (!series.has(p.series) || !params.has(p.param)) return null;
  return { params, series, cues, seriesRaw };
}

/**
 * The takes of a sketch as its text has them, with no parm: for a graph that edits the text.
 *
 *   readTakes(text) -> Map(cue -> { parts: [{ key, param, points }], dur, loop?, beats?, quant?, note?, channel? }) | null
 *
 * A part's key is its series' name in the block. null: no block, or one that is not as this file
 * writes it.
 */
export function readTakes (text) {
  const split = splitTakes(String(text));
  const parsed = split && parseTakes(split.body);
  if (!parsed) return null;
  const takes = new Map();
  for (const c of parsed.cues) {
    const parts = c.plays.map(p => ({ key: p.series, param: p.param, points: parsed.series.get(p.series).slice() }));
    if (parts.length) takes.set(c.n, { ...cueOptions(c), parts, dur: Math.max(...parts.map(p => measure(p.points).dur)) });
  }
  return takes;
}

/**
 * The text again with its takes block holding these takes (as readTakes gave them, edited): names
 * kept, the params as written, a series whose points did not change as written too (so a number
 * typed by hand keeps its digits), a cue left with nothing to play gone with its series. The rest
 * of the sketch is not touched. null when the text has no block this file can read.
 */
export function writeTakes (text, takes) {
  text = String(text);
  const split = splitTakes(text);
  const parsed = split && parseTakes(split.body);
  if (!parsed) return null;
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
  const params = [...parsed.params].map(([name, p]) => `const ${name} = param(${p.raw})`);
  const series = []; const lines = [];
  for (const [n, take] of [...takes].sort((a, b) => a[0] - b[0])) {
    const parts = (take.parts || []).filter(p => p.points && p.points.length >= 2 && parsed.params.has(p.param));
    if (!parts.length) continue;
    for (const p of parts) series.push(`const ${p.key} = series(${same(p.points, parsed.series.get(p.key)) ? parsed.seriesRaw.get(p.key) : `[${formatPoints(p.points, p.int)}]`})`);
    lines.push(`cue(${n}, () => { ${parts.map(p => `play(${p.key}, ${p.param})`).join('; ')} }${optionsText(cueOptions(take))})`);
  }
  const block = [HEAD, NOTE, ...params, ...series, ...lines, END].join('\n');
  const head = HEAD_RE.exec(text); const from = head.index + head[0].length;
  const end = END_RE.exec(text.slice(from)); const stop = from + end.index + end[0].length;
  return text.slice(0, head.index) + block + text.slice(stop);
}

/** Where a sketch reads each of these names as a value: Map(name -> [{ start, end }]). */
function usesOf (text, names) {
  const { ast, offset } = parseSketch(text);
  const uses = new Map([...names].map(n => [n, []]));
  const skip = new Set(['type', 'start', 'end', 'loc', 'range']);
  const visit = (node, parent, key) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Identifier') {
      const named = (parent.type === 'MemberExpression' && key === 'property' && !parent.computed) || (parent.type === 'Property' && key === 'key' && !parent.computed && !parent.shorthand);
      if (named || !uses.has(node.name)) return;
      // p_x() inside an expression (a knob read where it sits): the whole call is the constant's place
      const called = parent.type === 'CallExpression' && key === 'callee' && parent.arguments.length === 0;
      const span = called ? parent : node;
      uses.get(node.name).push({ start: span.start - offset, end: span.end - offset, shorthand: parent.type === 'Property' && parent.shorthand });
      return;
    }
    for (const k of Object.keys(node)) {
      if (skip.has(k)) continue;
      const child = node[k];
      if (Array.isArray(child)) child.forEach(c => visit(c, node, k));
      else if (child && typeof child.type === 'string') visit(child, node, k);
    }
  };
  visit(ast, { type: 'Program' }, 'body');
  return uses;
}

/** The cue numbers a sketch registers in its own text (cue(3, ...)): theirs, not this page's to replace. */
export function cuesInText (text) {
  const found = new Set();
  for (const m of String(text).matchAll(/\bcue\s*\(\s*(\d+)\s*,/g)) found.add(Number(m[1]));
  return found;
}

/**
 * Coming into parm mode: take a sketch with a takes block apart. Each param's place in the sketch
 * is a constant again (its home value), the sketch is parmed, and the takes come back on those
 * knobs.
 *
 *   ingestTakes(source, source => parmSketch(source))
 *     -> { source, parmed, takes: Map(cue -> { parts: [{ key, slot, points, int }] }), mapPos, taken }
 *
 * mapPos(position in the text given) -> the same place in `source`, for whoever holds positions in
 * the old text. It is all or nothing: a block that is not as this file writes it, a param the sketch
 * reads twice or not at all, or one parming gives no live knob for, and the sketch comes back whole
 * (taken false, parmed null): it still runs, its cues its own.
 */
export function ingestTakes (text, parmFn) {
  const whole = { source: text, parmed: null, takes: new Map(), mapPos: p => p, taken: false };
  const split = splitTakes(text);
  const parsed = split && parseTakes(split.body);
  if (!parsed) return whole;
  let uses;
  try { uses = usesOf(split.rest, parsed.params.keys()); } catch { return whole; }
  const edits = [];
  for (const [name, list] of uses) {
    if (list.length !== 1 || list[0].shorthand) return whole;
    edits.push({ ...list[0], name, raw: parsed.params.get(name).raw });
  }
  edits.sort((a, b) => a.start - b.start);
  let source = ''; let at = 0;
  for (const e of edits) { source += split.rest.slice(at, e.start); e.placed = source.length; source += e.raw; at = e.end; }
  source += split.rest.slice(at);
  const parmed = parmFn(source);
  const controlOf = new Map();
  for (const e of edits) {
    const c = parmed.controls.find(k => k.start === e.placed && k.kind === 'arg');
    if (!c) return whole;
    controlOf.set(e.name, c);
  }
  const takes = new Map();
  for (const c of parsed.cues) {
    takes.set(c.n, { ...cueOptions(c), parts: c.plays.map(p => { const k = controlOf.get(p.param); return { key: k.key, slot: k.slot, points: parsed.series.get(p.series), int: k.curve === 'int' }; }) });
  }
  const mapPos = p => {
    const q = p >= split.end ? p - (split.end - split.start) : Math.min(p, split.start);
    let shift = 0;
    for (const e of edits) if (e.end <= q) shift += e.raw.length - (e.end - e.start);
    return q + shift;
  };
  return { source, parmed, takes, mapPos, taken: true };
}

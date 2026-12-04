/**
 * Parming: hand a sketch's constants to the knobs. The dice picks a literal and jumps it;
 * this replaces every numeric literal in a Hydra chain with a call that returns a MIDI
 * control's value, labelled on the controller's display, so the person does the adjusting.
 *
 *   parmSketch(text, { label: 'index' | 'digit', slots: 128 })
 *     -> { code, controls: [{ slot, key, label, fn, arg, index, value, min, max, curve }] }
 *   installParm()   once per page: installs the midi extension (EC4 PARM profile, sysex) and
 *                   defines window.parm, which the transformed code calls.
 *
 * The transformed code is plain text and self-contained, so it runs anywhere window.parm
 * exists: the editor's preview and the stage alike. A literal that is a direct argument of
 * a Hydra function becomes parm(...) (a function Hydra samples every frame); one inside an
 * expression, such as () => time * 0.1, becomes parm(...)() and is read where it sits. A
 * literal assigned to a variable (let speed = 0.5, speed = 0.5) becomes parm(...)() too, with
 * a label of '=' and the name (=spe): a variable holds a number, read once at eval, so a host
 * that wants those knobs live re-evaluates the sketch when one moves (controls[].kind ===
 * 'assign' says which).
 * The vertex extension's functions are parmed too (its table, extensions/vertex/vertex-functions.js):
 * a chain transform's argument (rotateY(0.5), perspective(60), a geometry's scale(2)) is a live
 * uniform and becomes parm(...) like a Hydra argument; a geometry primitive's (sphere(0.1, 32)) or
 * a CPU layout's (grid(3, 3, 1)) is read when the sketch runs, so it becomes parm(...)() with kind
 * 'eval', re-evaluated like an assignment. scale, offset, rotate and repeat are both Hydra's and the
 * extension's: the chain's root decides (osc().scale() is Hydra's, sphere().scale() the extension's).
 * Array subscripts, sequences ([1, 2, 3]) and calls that are not in either table (out,
 * setResolution, ...) are left alone. The knob's home value is the literal: the picture is
 * the same until a knob turns. parm.begin() at the top marks the previous sketch's slots
 * stale so their labels clear; parm(slot, label, init, min, max, curve) re-registers the
 * same slot across re-evals and keeps the live value unless the label or init changed.
 *
 * Ranges come from the argument's name in the function table: multiplicative parameters
 * (frequency, scale, speed, ...) get a log range an octave-triplet each side of the literal,
 * counts (nSides, repeatX, ...) get integer detents, everything else the dice's rule, zero
 * to twice the literal, or a unit range when the literal is zero. The range is not a rail:
 * the knobs are endless and the controls are registered open, so min..max only sets the size
 * of a detent (a 64th of the range) and a value can go on past either end. A log control
 * turned down approaches zero without reaching it; a count keeps its floor of 1. Push and
 * turn moves a tenth of a detent (the EC4's push sends a note on the encoder's number).
 */
import { parseSketch } from './sketch-parse.js';
import { generate } from 'astring';
import { attachComments } from 'astravel';
import { hydraFunctions, vertexFunctions } from './hydra-functions.js';
import { arrayValue, makeGesture } from './gesture.js';

// Three-letter codes for labels; anything not listed takes its first three letters.
const ABBREV = {
  noise: 'noi', voronoi: 'vor', osc: 'osc', shape: 'shp', gradient: 'grd', src: 'src', srcb: 'srb', solid: 'sol',
  rotate: 'rot', scale: 'scl', pixelate: 'pix', posterize: 'pos', shift: 'sft', repeat: 'rep', modulateRepeat: 'mrp',
  repeatX: 'rpx', modulateRepeatX: 'mrx', repeatY: 'rpy', modulateRepeatY: 'mry', kaleid: 'kal', modulateKaleid: 'mkl',
  offset: 'off', tilt: 'tlt', scroll: 'scr', scrollX: 'scx', modulateScrollX: 'msx', scrollY: 'scy', modulateScrollY: 'msy',
  add: 'add', sub: 'sub', layer: 'lay', blend: 'bln', mult: 'mul', diff: 'dif', modulate: 'mod', modulateScale: 'msc',
  modulatePixelate: 'mpx', modulateRotate: 'mrt', modulateHue: 'mhu', invert: 'inv', contrast: 'con', ingamut: 'ing',
  opaque: 'opq', age: 'age', colormat: 'cmt', knee: 'kne', brightness: 'bri', mask: 'msk', luma: 'lum', thresh: 'thr',
  color: 'col', saturate: 'sat', hue: 'hue', colorama: 'cor', blur: 'blr', blurb: 'blb', prev: 'prv', sum: 'sum',
  r: 'chr', g: 'chg', b: 'chb', a: 'cha', diffuse: 'dfs', specular: 'spc', fresnel: 'frs', halfLambert: 'hlb',
  // the vertex extension (cone and grid avoid contrast's con and gradient's grd)
  tri: 'tri', quad: 'qud', poly: 'ply', circle: 'cir', line: 'lin', ring: 'rng', cube: 'cub', sphere: 'sph', plane: 'pln',
  torus: 'tor', cylinder: 'cyl', cone: 'cne', rotateX: 'rtx', rotateY: 'rty', rotateZ: 'rtz', translate: 'trn', perspective: 'per',
  grid: 'gri', scatter: 'sct',
};

// Argument classes for ranges (see the header)
const MULT = new Set(['frequency', 'scale', 'multiple', 'radius', 'speed', 'sync', 'headroom', 'shininess', 'power', 'dist', 'tubeRadius', 'innerRadius', 'outerRadius', 'size']);
const INT = new Set(['nSides', 'sides', 'repeatX', 'repeatY', 'reps', 'pixelX', 'pixelY', 'bins',
  'segments', 'rings', 'radialSegments', 'tubularSegments', 'heightSegments', 'subdivisionsX', 'subdivisionsY', 'nx', 'ny', 'nz', 'count', 'seed']);
const UNIT = new Set(['r', 'g', 'b', 'a', 'alpha', 'threshold', 'tolerance', 'amount', 'blending', 'smoothing', 'gamma', 'hue',
  'keep', 'intensity', 'ambient', 'xMult', 'yMult', 'offsetX', 'offsetY', 'scrollX', 'scrollY', 'x', 'y', 'offset']);

const table = {};
for (const f of hydraFunctions) table[f.name] = f;
const vtable = {};
for (const f of vertexFunctions) vtable[f.name] = f;
const GEOMETRY = new Set(vertexFunctions.filter(f => f.type === 'geometry').map(f => f.name));

/** Is this chain rooted in a geometry primitive (sphere(0.5).scale(2)) rather than a texture (osc().scale(2))? */
function rootIsGeometry (callee) {
  let n = callee;
  while (n) {
    if (n.type === 'MemberExpression') n = n.object;
    else if (n.type === 'CallExpression') { if (n.callee.type === 'Identifier') return GEOMETRY.has(n.callee.name); n = n.callee; }
    else return false;
  }
  return false;
}

/** The table entry a call names, or null: the vertex extension's for a name only it has, or on a geometry chain. */
export function metaFor (callee) {
  const name = callee.type === 'MemberExpression' ? (!callee.computed && callee.property && callee.property.name) : (callee.type === 'Identifier' ? callee.name : null);
  if (!name) return null;
  const v = vtable[name];
  if (v && (!table[name] || table[name].type === v.type || rootIsGeometry(callee))) return v;
  return table[name] || null;
}

export function abbrev (name) { return ABBREV[name] || String(name).slice(0, 3).toLowerCase(); }

/** First significant digit of a number's source text: '0.4' -> '4', '12' -> '1', '0' -> '0'. */
export function firstDigit (raw) {
  const m = String(raw).match(/[1-9]/);
  return m ? m[0] : '0';
}

const sig = x => Number(Number(x).toPrecision(3));

/** Is this text parmSketch's output (or a sketch built from it)? */
export function isParmed (text) { return /\bparm\s*\.\s*begin\s*\(/.test(text); }

/**
 * The reverse of parmSketch: parm(slot, label, init, min, max[, curve]) and parm(...)() become
 * the init literal again, parm.begin() statements go. Text that parmSketch did not make comes
 * back unchanged (a sketch calling its own parm is left alone).
 */
export function unparmSketch (text) {
  const comments = [];
  const { ast } = parseSketch(text, comments);
  // the init is a number as written: 0.5, or -0.5, which parses as a minus sign on a literal
  const isNegative = n => n.type === 'UnaryExpression' && n.operator === '-' && n.argument.type === 'Literal';
  const isParmCall = n => n && n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'parm' && n.arguments.length >= 3 && (n.arguments[2].type === 'Literal' || isNegative(n.arguments[2]));
  const isBegin = n => n && n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression' && n.expression.callee.type === 'MemberExpression'
    && n.expression.callee.object.type === 'Identifier' && n.expression.callee.object.name === 'parm' && n.expression.callee.property.name === 'begin';
  const literalOf = n => { const init = n.arguments[2]; return isNegative(init) ? lit(-init.argument.value, '-' + init.argument.raw) : lit(init.value, init.raw); };
  // Returns a replacement node or undefined
  const visit = node => {
    if (!node || typeof node.type !== 'string') return undefined;
    if (node.type === 'CallExpression' && node.arguments.length === 0 && isParmCall(node.callee)) return literalOf(node.callee); // parm(...)()
    if (isParmCall(node)) return literalOf(node);
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (let i = child.length - 1; i >= 0; i--) {
          if (isBegin(child[i])) { child.splice(i, 1); continue; }
          const r = visit(child[i]); if (r) child[i] = r;
        }
      } else if (child && typeof child.type === 'string') { const r = visit(child); if (r) node[key] = r; }
    }
    return undefined;
  };
  visit(ast);
  attachComments(ast, comments);
  return generate(ast, { comments: true }).trimEnd();
}

/** Range for a literal from its function and argument: { min, max, curve } with curve linear | log | int. */
export function rangeFor (fn, argName, value) {
  const v = Number(value);
  const mult = MULT.has(argName) || (fn === 'scale' && ['amount', 'x', 'y', 'z'].includes(argName));
  if (INT.has(argName) && v >= 1) return { min: 1, max: Math.max(Math.round(2 * v), 8), curve: 'int' };
  if (mult && v > 0) return { min: sig(v / 8), max: sig(v * 8), curve: 'log' };
  if (v > 0) return { min: 0, max: sig(2 * v), curve: 'linear' };
  if (v < 0) return { min: sig(2 * v), max: 0, curve: 'linear' };
  return { min: UNIT.has(argName) ? 0 : -1, max: 1, curve: 'linear' };
}

const lit = (value, raw) => ({ type: 'Literal', value, raw: raw ?? String(value) });
const str = s => ({ type: 'Literal', value: s, raw: JSON.stringify(s) });
const SKIP_KEYS = new Set(['type', 'start', 'end', 'loc', 'range', 'comments', 'leadingComments', 'trailingComments']);

/**
 * Transform a sketch. options.label: 'index' (osc1, osc2: function + argument position, the
 * default) or 'digit' (osc5, noi2: function + first digit of the literal). options.slots caps
 * the number of controls (EC4 PARM: 8 groups x 16).
 */
export function parmSketch (text, options = {}) {
  const opts = Object.assign({ label: 'index', slots: 128 }, options);
  // Parming a parmed sketch (the stage's text is the parmed code; Meta showed it; Auto Parm on a
  // re-run) would add a second parm.begin() and find no constants: undo the first parm and parm
  // the sketch as written, so a re-parm gives the same knobs back.
  if (isParmed(text)) text = unparmSketch(text);
  const comments = [];
  const { ast, offset } = parseSketch(text, comments); // positions are offset by the generator wrapper
  const controls = [];
  const taken = new Set();

  // osc1, osc1b .. osc1z, then osc1bb, osc1bc ..: the letters never run out (27 controls on one
  // label used to go round b..z for ever)
  const LETTERS = 'bcdefghijklmnopqrstuvwxyz';
  const suffix = n => { let t = ''; for (; n > 0; n = Math.floor((n - 1) / 25)) t = LETTERS[(n - 1) % 25] + t; return t; };
  const uniqueKey = base => {
    let key = base;
    for (let i = 1; taken.has(key); i++) key = base + suffix(i);
    taken.add(key);
    return key;
  };

  // A control for a function argument ({ meta, fn, index }) or an assignment ({ name }). kind: 'arg' is
  // sampled every frame (a Hydra argument, a vertex transform's uniform); 'eval' is read once when the
  // sketch runs (a geometry primitive's size, a grid's counts), so a host re-evaluates when it moves;
  // 'assign' likewise, a variable's value
  const control = ({ meta, fn, index, name }, value, raw, start, end) => {
    if (controls.length >= opts.slots) return null;
    let label, arg, kind;
    if (name !== undefined) {
      kind = 'assign'; arg = name; label = '=' + name.slice(0, 3);
    } else {
      kind = meta.live === false ? 'eval' : 'arg';
      // combine / combineCoord functions take the other texture as their first argument, unlisted in the table
      const offset = (meta.type === 'combine' || meta.type === 'combineCoord') ? 1 : 0;
      const input = meta.inputs[index - offset];
      if (!input || input.type !== 'float') return null;
      arg = input.name;
      label = opts.label === 'index' ? `${abbrev(fn)}${index + 1}` : `${abbrev(fn)}${firstDigit(raw)}`;
    }
    const key = uniqueKey(label);
    const range = rangeFor(fn, arg, value);
    const c = { slot: controls.length + 1, key, label: key.slice(0, 4), kind, fn, arg, index, value, raw, start, end, ...range };
    controls.push(c);
    return c;
  };

  const callNode = c => {
    const args = [lit(c.slot), str(c.key), lit(c.value, c.raw), lit(c.min), lit(c.max)];
    if (c.curve !== 'linear') args.push(str(c.curve));
    return { type: 'CallExpression', callee: { type: 'Identifier', name: 'parm' }, arguments: args, optional: false };
  };

  // A numeric literal, or a negated one, as { value, raw }; null for anything else
  const numberOf = node => {
    if (node.type === 'Literal' && typeof node.value === 'number') return { value: node.value, raw: node.raw ?? String(node.value) };
    if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal' && typeof node.argument.value === 'number') {
      return { value: -node.argument.value, raw: '-' + (node.argument.raw ?? String(node.argument.value)) };
    }
    return null;
  };
  const visitChildren = (node, ctx) => {
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const child = node[key];
      if (Array.isArray(child)) child.forEach((ch, i) => { const r = visit(ch, ctx, false); if (r) child[i] = r; });
      else if (child && typeof child.type === 'string') { const r = visit(child, ctx, false); if (r) node[key] = r; }
    }
  };

  // ctx: { meta, fn, index } = the call and argument we are inside; direct = this node is the argument itself.
  // Returns a replacement node or undefined.
  const visit = (node, ctx, direct) => {
    if (!node || typeof node.type !== 'string') return undefined;
    if (node.type === 'ArrayExpression') return undefined; // sequences are patterns, not constants
    const num = numberOf(node);
    if (num) {
      const c = ctx && control(ctx, num.value, num.raw, node.start - offset, node.end - offset);
      if (!c) return undefined;
      const call = callNode(c);
      // a gesture bakes to a Hydra array, which only a plain argument of one of Hydra's own functions can be
      // (not a number inside an expression, not the vertex extension's transforms: those read no sequences)
      c.gest = !!direct && c.kind === 'arg' && !!ctx.meta && vtable[ctx.meta.name] !== ctx.meta;
      c.direct = !!direct;   // the argument itself (a function may stand there), not a number inside an expression
      return direct && c.kind === 'arg' ? call : { type: 'CallExpression', callee: call, arguments: [], optional: false };
    }
    // let x = 0.5 / x = 0.5: the value is read where it sits, so the call form
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      const r = visit(node.init, { name: node.id.name }, false); if (r) node.init = r;
      return undefined;
    }
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left.type === 'Identifier') {
      const r = visit(node.right, { name: node.left.name }, false); if (r) node.right = r;
      return undefined;
    }
    if (node.type === 'CallExpression') {
      const meta = metaFor(node.callee);
      visit(node.callee, null, false);
      node.arguments.forEach((arg, i) => {
        const r = visit(arg, meta ? { meta, fn: meta.name, index: i } : null, !!meta);
        if (r) node.arguments[i] = r;
      });
      return undefined;
    }
    if (node.type === 'MemberExpression') {
      const r = visit(node.object, ctx, false); if (r) node.object = r;
      return undefined; // a computed property (subscript) stays as written
    }
    if (node.type === 'Property' && !node.computed) { const r = visit(node.value, ctx, false); if (r) node.value = r; return undefined; }
    visitChildren(node, ctx);
    return undefined;
  };
  visit(ast, null, false);

  attachComments(ast, comments);
  const body = generate(ast, { comments: true }).trimEnd();
  // always, even with no constants (it clears the last sketch's labels); the argument is one letter per
  // slot, 'a' an argument knob and '=' a named constant, so a host can place the knobs by slot number
  // before the parm calls run (the ones inside arrow functions run at the first frame, not at eval)
  const kinds = controls.map(c => (c.kind === 'assign' ? '=' : 'a')).join('');
  const code = `parm.begin('${kinds}')\n` + body;
  return { code, controls };
}

/** A value as it would be written in a sketch: three significant digits, no trailing zeros, counts whole. */
export function formatValue (v, curve) {
  if (v == null || !isFinite(v)) return String(v);
  return curve === 'int' ? String(Math.round(v)) : String(Number(Number(v).toPrecision(3)));
}

/**
 * The original sketch with each parmed constant replaced by a value: what the sketch would
 * be if written with the knobs where they are. valueOf(control) -> number (undefined keeps
 * the original text). Controls carry the literal's source span from parmSketch.
 */
export function renderValues (text, controls, valueOf) {
  let out = text;
  for (const c of [...controls].sort((a, b) => b.start - a.start)) {
    const v = valueOf(c);
    if (v === undefined) continue;
    out = out.slice(0, c.start) + formatValue(v, c.curve) + out.slice(c.end);
  }
  return out;
}

/** Text of the substitutions for reading: one line per control. */
export function describeControls (controls) {
  return controls.map(c => `${String(c.slot).padStart(3)} ${c.key.padEnd(6)} ${c.kind === 'assign' ? c.arg + ' =' : c.fn + '(' + c.arg + ') ='} ${c.raw}  [${c.min}..${c.max}${c.curve === 'linear' ? '' : ' ' + c.curve}]`).join('\n');
}

// ---------------------------------------------------------------- the runtime global

let _parm = null;

// A knob's colour on a device with RGB LEDs: one hue family per Hydra function (the label's first
// letters), so every osc knob is one colour and every rotate another; the level shows the value.
const FAMILY_NAMES = ['red', 'orange', 'yellow', 'lime', 'green', 'spring', 'turquoise', 'cyan', 'sky', 'blue', 'indigo', 'purple', 'magenta', 'pink'];
function familyFor (label) {
  const fn = String(label).replace(/^=/, '').replace(/[0-9]+$/, '') || label;
  let h = 0;
  for (const ch of fn) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FAMILY_NAMES[h % FAMILY_NAMES.length];
}
const levelFor = pos => (pos < 0.25 ? 3 : pos < 0.5 ? 2 : pos < 0.75 ? 1 : 0); // dim, mid, full, light

/**
 * Install once per page. Registers window.parm and window.midi (EC4 PARM profile: setup 14,
 * channel 14, labels written live to the OLED over sysex; a Launch Control XL 3 in DAW mode
 * when one is plugged in). Safe without a controller: the knobs keep their init values and
 * the picture is the sketch as written.
 *
 * Where a sketch's knobs land (decided at each parm.begin('aa=a'), by slot number):
 * the rows of every device that has ports, the ones added after the default first (an XL3
 * before the EC4's groups), then the default device's groups. With parm.faders on (the default,
 * the Parm faders setting) a device's faders come first, then its encoders (the XL3: slots 1..8
 * on the faders, 9..32 on the three encoder rows); off, only encoders take the knobs. A named
 * constant (let x = 0.5, label '=x..') goes to a fader while one is free either way. A device
 * without ports is skipped, so a sketch parmed with the EC4 alone puts everything on the EC4.
 */
// When a person last moved a control: a knob, fader or button on a controller or in the knobs box,
// a drag on a parmed cell. A host that waits on people reads it (InAct holds a sketch while someone
// is adjusting it). A value set by code (a new sketch's home values, the dice) is not a touch.
let _touched = 0;
export function touchParm () { _touched = Date.now(); }
export function lastParmTouch () { return _touched; }

export async function installParm (options = {}) {
  if (_parm) return _parm;
  const { install, parm: profile, xl3daw, nano, palette } = await import('hydra-synth/extensions/midi');
  const { faders = true, ...midiOptions } = options;
  const midi = await install(null, Object.assign({ profile, sysex: true, log: false, devices: [xl3daw, nano] }, midiOptions));
  const slots = new Map(); // slot -> { label, init, min, max, curve, fn, device, id, row }
  const byKey = new Map(); // 'device:channel:number' -> slot, for events coming back
  let live = new Set();
  let plan = null;
  let taken = new Set();   // the targets this sketch has placed (a fader is in both lists)
  const placed = new Map();

  // Every knob a sketch could land on, in order: page 1 of each paged device (an XL3's rows), the
  // default device's groups, then pages 2.. of the paged devices until `need` knobs are found.
  // `pool` is every target in fill order, `bounded` the faders alone (named constants look there first)
  const MAX_PAGES = 8;
  const targets = (need = 0) => {
    const pool = []; const bounded = []; const paged = [];
    const devs = [...midi._order.filter(d => d !== midi.default), midi.default];
    const pageOf = (d, rows, page) => {
      // a surface with no endless rows at all (the nano: knobs and faders, all bounded) gives its bounded rows to every knob
      const onlyBounded = !rows.some(r => r.kind === 'endless');
      // a row's `fill` says who goes first (the nano: knobs before faders); without one, faders before encoders
      const inFillOrder = rows.slice().sort((a, b) => (a.fill ?? (a.kind === 'bounded' ? 0 : 1)) - (b.fill ?? (b.kind === 'bounded' ? 0 : 1)));
      for (const r of inFillOrder) {
        const isFader = r.kind === 'bounded' && !onlyBounded && page === 1;
        const inPool = r.kind === 'endless' || (onlyBounded && r.kind === 'bounded') || (isFader && parm.faders);
        if (!inPool && !isFader) continue;
        for (let n = 1; n <= (r.count || 8); n++) {
          const t = { device: d, id: [r.group, n], row: r, page };
          if (inPool) pool.push(t);
          if (isFader) bounded.push(t);
        }
      }
    };
    // plugged in = a port whose name the profile knows (the default device also takes every port the others left)
    const plugged = d => d.inputs.some(n => (d.profile.match instanceof RegExp ? d.profile.match.test(n) : true));
    const others = devs.filter(d => d !== midi.default && plugged(d));
    for (const d of devs) {
      if (d !== midi.default && !plugged(d)) continue; // not plugged in
      if (d === midi.default && others.length && !plugged(d)) continue; // an absent default device, with another to hand
      const rows = (d.profile.layout || []).filter(r => r.group);
      if (rows.length) { pageOf(d, rows, 1); paged.push({ d, rows }); } else if (d.profile.encoder) {
        const groups = d.profile.groups || 1; const per = d.profile.encodersPerGroup || 16;
        for (let g = 1; g <= groups; g++) for (let n = 1; n <= per; n++) pool.push({ device: d, id: [g, n], row: { kind: 'endless', closed: false } });
      }
    }
    for (let page = 2; page <= MAX_PAGES && pool.length < need; page++) for (const { d, rows } of paged) pageOf(d, rows, page);
    return { pool, bounded, paged: paged.map(x => x.d) };
  };
  // the first target of a list no slot of this sketch has yet
  const take = list => { for (const t of list) if (!taken.has(t)) { taken.add(t); return t; } return null; };
  const placeOne = (slot, label) => {
    if (!plan) plan = targets();
    const t = (label.startsWith('=') && take(plan.bounded)) || take(plan.pool);
    placed.set(slot, t);
    return t;
  };
  // begin('aa=a') places every slot up front, in slot order; a begin() without the letters places as the calls come
  const place = (slot, label) => (placed.has(slot) ? placed.get(slot) : placeOne(slot, label));
  const keyOf = (device, channel, number) => `${device.id}:${channel == null ? '*' : channel}:${number}`;

  // ---- gestures (gesture.js has the format and the arithmetic)
  // What a sketch gets from parm() is `out`, not the knob itself: Hydra calls it every frame with
  // { time, bpm }, and it answers with the knob, or with the slot's gesture read at that time exactly
  // as Hydra reads a baked array. While a capture runs it is also the sampler: one (beat, value)
  // a frame, on Hydra's own clock. A hand on the knob (a cc, a cell drag) takes over from a gesture
  // for HOLD_MS past the last move.
  const HOLD_MS = 600;
  const gestures = new Map();   // slot -> { values, steps, smooth, name?, raw? }
  const captures = new Map();   // slot -> { beats, steps, int, samples, beat0 }
  const held = new Map();       // slot -> performance.now() until which the knob has it
  const watchers = new Set();
  const clock = { time: 0, bpm: 30, at: -1e9 };   // the last props a Hydra gave us
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const tell = (slot, why) => { for (const w of watchers) { try { w(slot, gestures.get(slot) || null, why); } catch (e) { console.warn('parm gesture watcher:', e); } } };
  const finish = slot => {
    const cap = captures.get(slot);
    if (!cap) return;
    captures.delete(slot);
    if (!captures.size && fallbackTimer) { clearInterval(fallbackTimer); fallbackTimer = null; }
    if (cap.samples.length) gestures.set(slot, makeGesture({ samples: cap.samples, beats: cap.beats, int: cap.int, bpm: clock.bpm }, { steps: cap.steps }));
    tell(slot, 'captured');
  };
  const sample = (slot, cap, value) => {
    const beat = clock.time * clock.bpm / 60;
    if (cap.beat0 === undefined) cap.beat0 = beat;
    const last = cap.samples[cap.samples.length - 1];
    if (!last || beat > last.beat) cap.samples.push({ beat, value });
    if (beat - cap.beat0 >= cap.beats) finish(slot);
  };
  // A sketch keeps the `out` it was given for as long as it runs, and two sketches can run at once
  // (a dissolve on the stage: the old side goes on until the next change). When the slot passes to
  // another sketch's control the old `out` is let go (freeze): it answers with the last value it
  // gave, so the outgoing picture stays as it was and does not jump to the newcomer's knob.
  const outOf = (slot, fn) => {
    let last; let frozen = false;
    const read = () => {
      const cap = captures.get(slot);
      if (cap) { const v = fn(); sample(slot, cap, v); return v; }
      const g = gestures.get(slot);
      if (g && !(held.get(slot) > now())) { const v = arrayValue(g.values, g.steps, g.smooth, clock.time, clock.bpm); if (typeof v === 'number' && isFinite(v)) return v; }
      return fn();
    };
    const out = props => {
      if (frozen) return last;
      if (props && typeof props.time === 'number') { clock.time = props.time; if (props.bpm > 0) clock.bpm = props.bpm; clock.at = now(); }
      return (last = read());
    };
    out.freeze = () => { if (!frozen) { if (last === undefined) last = fn(); frozen = true; } };
    out.set = v => fn.set(v); out.reset = () => fn.reset && fn.reset(); out.knob = fn;
    return out;
  };
  // No Hydra in this window is reading the knob (the monitor is off, the picture is on the stage):
  // the capture still runs, on this window's own clock at the last bpm seen, so the shape is kept
  let fallbackTimer = null;
  const fallbackTick = () => {
    if (now() - clock.at < 200) return;
    const t = now() / 1000;
    for (const [slot, cap] of [...captures]) { const s = slots.get(slot); if (!s) { captures.delete(slot); continue; } clock.time = t; sample(slot, cap, s.fn()); }
  };

  const parm = (slot, label, init, min, max, curve = 'linear') => {
    live.add(slot);
    const prev = slots.get(slot);
    // Inside an arrow function this runs every frame: the same control again is a lookup, not a registration
    if (prev && prev.label === label && prev.init === init && prev.min === min && prev.max === max && prev.curve === curve) return prev.out;
    if (prev && prev.out && prev.out.freeze) prev.out.freeze();   // another sketch's control on this slot: its sketch keeps the value it had
    const t = place(slot, label);
    if (!t) { // more constants than knobs: a plain value, as written
      const fn = () => init; fn.set = () => {}; fn.reset = () => {}; fn.config = { min, max, init, curve: curve === 'int' ? 'linear' : curve };
      slots.set(slot, { label, init, min, max, curve, fn, out: outOf(slot, fn), device: null, id: null, row: null });
      return slots.get(slot).out;
    }
    const { device, id, row } = t;
    const opts = { min, max, init, label };
    if (t.page) opts.page = t.page;
    if (row.kind === 'bounded') {
      // a fader: its range is the whole travel, soft pickup so nothing jumps
      opts.curve = curve === 'int' ? 'linear' : curve; opts.pickup = 'soft';
    } else {
      // an endless encoder: no rails unless the device's range is closed; push and turn: a tenth of a detent
      opts.open = row.closed ? false : true; opts.fine = 10;
      if (curve === 'int') { opts.curve = 'linear'; opts.steps = Math.max(1, Math.round(max - min)); opts.open = row.closed ? false : 'up'; opts.fine = 0; } else opts.curve = curve;
    }
    if (device.profile.feedback && device.profile.feedback.colour) opts.colour = palette.hue(familyFor(label), levelFor(prev && prev.fn.pos !== undefined ? prev.fn.pos : 0.5));
    const fn = device.cc(id, opts);
    if (!prev || prev.label !== label || prev.init !== init) fn.set(init); // a new sketch on this slot starts at its own value
    slots.set(slot, { label, init, min, max, curve, fn, out: outOf(slot, fn), device, id, row });
    for (const a of fn.aliases || []) byKey.set(keyOf(device, a.channel, a.number), slot);
    if (device.profile.feedback && device.profile.feedback.text) device.text(id, [label, formatValue(fn(), curve)]);
    return slots.get(slot).out;
  };
  /** Start of a parmed sketch: the knobs are placed afresh; slots it does not use again lose their labels after the eval. */
  parm.begin = (kinds = '') => {
    live = new Set(); taken = new Set(); placed.clear();
    plan = targets(String(kinds).length);
    Array.from(String(kinds)).forEach((k, i) => placeOne(i + 1, k === '=' ? '=' : 'a'));
    for (const d of plan.paged) if (d.page !== 1) d.setPage(1); // a new sketch starts on page 1
    queueMicrotask(() => {
      for (const [slot, s] of slots) {
        if (live.has(slot)) continue;
        if (s.out && s.out.freeze) s.out.freeze();   // a sketch still running on it (the other side of a dissolve) keeps its value
        if (s.device) {
          s.device.cc(s.id, { min: s.fn.config.min, max: s.fn.config.max, label: '----' });
          const fb = s.device.profile.feedback || {};
          if (fb.colour) s.device.colour(s.id, 0);
          if (fb.text) s.device.text(s.id, ['']);
          for (const a of s.fn.aliases || []) byKey.delete(keyOf(s.device, a.channel, a.number));
        }
        slots.delete(slot);
      }
      pageLamps();
    });
  };
  // The pages of a paged device on its last button row: press = that page; lit for the live page, dim
  // where a page holds knobs, off where it is empty
  const pagesOf = d => Math.max(1, ...[...slots.values()].filter(s => s.device === d && s.fn.page).map(s => s.fn.page));
  // 'pages': one button per page (the XL3's lower row); 'pageStep': two buttons step back and forth (the nano's track arrows)
  const pageRow = d => (d.profile.layout || []).find(r => r.group && r.kind === 'button' && (r.role === 'pages' || r.role === 'pageStep')) || null;
  const pageLamps = () => {
    for (const d of midi._order) {
      const row = pageRow(d);
      if (!row || !(d.profile.feedback && d.profile.feedback.lamp)) continue;
      const n = pagesOf(d);
      if (row.role === 'pageStep') { d.lamp([row.group, row.step[0]], d.page > 1 ? 1 : 0); d.lamp([row.group, row.step[1]], d.page < n ? 1 : 0); continue; }
      for (let i = 1; i <= (row.count || 8); i++) d.lamp([row.group, i], i === d.page ? 1 : (i <= n ? 0.3 : 0));
    }
  };
  for (const d of midi._order) {
    const row = pageRow(d);
    if (!row) continue;
    for (let i = 1; i <= (row.count || 8); i++) if (row.role === 'pages' || row.step.includes(i)) d.note([row.group, i]);
    d.onPage(pageLamps);
  }
  midi.onEvent(ev => {
    if (ev.type !== 'noteon') return;
    const d = midi.device(ev.device); const row = d && pageRow(d);
    if (!row) return;
    const at = d.profile.locate ? d.profile.locate(ev.number, ev.channel) : null;
    if (!at || at[0] !== row.group) return;
    const n = pagesOf(d);
    if (row.role === 'pageStep') {
      if (at[1] === row.step[0] && d.page > 1) d.setPage(d.page - 1);
      if (at[1] === row.step[1] && d.page < n) d.setPage(d.page + 1);
    } else if (at[1] <= n) d.setPage(at[1]);
  });
  /** Hydra's clock as last seen here: { time, bpm, beat, live, song }. A song running on the MIDI clock gives the tempo and the beat instead (song true). With no Hydra reading a knob in this window (live false) it is this window's own clock at the last bpm seen. */
  parm.clock = () => {
    const live = now() - clock.at < 200;
    const time = live ? clock.time : now() / 1000;
    // a song on the MIDI clock: its tempo while the pulses come, its beat while it runs
    const mc = midi.clock; const t = now();
    const bpm = mc && mc.fresh(t) ? mc.bpm : clock.bpm;
    const song = !!(mc && mc.following(t));
    return { time, bpm, beat: song ? mc.beat(t) : time * bpm / 60, live, song, source: song ? mc.source : null };
  };
  parm.gesture = {
    /** Start a capture on a slot: it ends by itself after `beats` beats (or at stop()) and plays from then on. */
    start (slot, { beats = 4, steps = 8, int = false } = {}) {
      if (!slots.has(slot)) return false;
      held.delete(slot);
      captures.set(slot, { beats, steps, int, samples: [], beat0: undefined });
      if (!fallbackTimer && typeof setInterval !== 'undefined') fallbackTimer = setInterval(fallbackTick, 16);
      tell(slot, 'recording');
      return true;
    },
    /** End a capture early: what there is becomes the loop, closed from its last value round to its first. */
    stop (slot) { finish(slot); },
    /** Give a slot a gesture ({ values, steps, smooth }), or null to take it away. */
    set (slot, g) {
      captures.delete(slot);
      if (g && g.values && g.values.length) gestures.set(slot, g); else gestures.delete(slot);
      tell(slot, 'set');
    },
    get: slot => gestures.get(slot),
    /** Every gesture and capture goes (a new sketch has the knobs). */
    clear () { const had = [...gestures.keys(), ...captures.keys()]; gestures.clear(); captures.clear(); held.clear(); for (const slot of had) tell(slot, 'cleared'); },
    /** A hand is on this slot's knob: the gesture steps back until HOLD_MS after the last touch. */
    touch (slot) { held.set(slot, now() + HOLD_MS); },
    /** 'rec', 'held' (a gesture, the knob has it for now), 'play' or null. */
    state: slot => (captures.has(slot) ? 'rec' : gestures.has(slot) ? (held.get(slot) > now() ? 'held' : 'play') : null),
    /** What the slot is giving the sketch right now. */
    value (slot) {
      const s = slots.get(slot); const g = gestures.get(slot);
      if (!s) return undefined;
      if (!g || captures.has(slot) || held.get(slot) > now()) return s.fn();
      return arrayValue(g.values, g.steps, g.smooth, clock.time, clock.bpm);
    },
    /** The gestures made again from their raw captures at another resolution (those that have one). */
    resample (steps) { for (const [slot, g] of [...gestures]) if (g.raw && g.steps !== steps) { gestures.set(slot, { ...makeGesture(g.raw, { steps }), name: g.name }); tell(slot, 'set'); } },
    /** watch((slot, gesture | null, why) => ...) -> stop watching. */
    watch (fn) { watchers.add(fn); return () => watchers.delete(fn); },
    clock,
  };
  // a turn of a slot's knob takes over from its gesture
  midi.onEvent(ev => { if (ev.type !== 'cc' || !gestures.size) return; const slot = parm.slotOf(ev); if (slot !== undefined) parm.gesture.touch(slot); });

  /** The slot a controller event belongs to, or undefined. */
  parm.slotOf = ev => (ev && ev.device !== undefined ? byKey.get(keyOf({ id: ev.device }, ev.channel, ev.number)) ?? byKey.get(keyOf({ id: ev.device }, null, ev.number)) : undefined);
  parm.slots = slots;
  parm.midi = midi;
  /** Faders take knobs too (before the encoders); off, named constants alone. Read at the next parm.begin(). */
  parm.faders = faders;
  parm.familyFor = familyFor;

  // A hand on a controller (the knobs box feeds the same messages); 'set' is code, not a person
  midi.onEvent(ev => { if (ev.type === 'cc' || ev.type === 'noteon') touchParm(); });

  // A knob turned or set: its LED level and its display page follow (devices that have them)
  midi.onEvent(ev => {
    if (!ev.registered || (ev.type !== 'cc' && ev.type !== 'set') || ev.pos === undefined) return;
    const slot = parm.slotOf(ev);
    const s = slot !== undefined ? slots.get(slot) : null;
    if (!s || !s.device) return;
    const fb = s.device.profile.feedback || {};
    if (fb.colour) s.device.colour(s.id, palette.hue(familyFor(s.label), levelFor(ev.pos)));
    if (fb.text) s.device.text(s.id, [s.label, formatValue(s.fn(), s.curve), s.row.kind === 'bounded' && !ev.caught ? 'move to catch' : '']);
    // the nano's S, M, R under a fader or knob say where it stands against its value: below, caught, above
    if (s.device.profile.id === 'nano' && s.row.kind === 'bounded' && ev.phys !== undefined) {
      const n = s.id[1];
      const below = !ev.caught && ev.phys < ev.pos; const above = !ev.caught && ev.phys > ev.pos;
      s.device.lamp([3, n], below ? 1 : 0); s.device.lamp([4, n], ev.caught ? 1 : 0); s.device.lamp([5, n], above ? 1 : 0);
    }
  });

  _parm = parm;
  if (typeof window !== 'undefined') window.parm = parm;
  return parm;
}

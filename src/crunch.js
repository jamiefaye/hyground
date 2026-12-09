/**
 * Crunch: several scenes of a show made one, at edit time.
 *
 * A live session has a scene for every evaluation, so a passage of live coding is a run of
 * nearly the same sketch: the motion-JPEG of it, every frame whole. Crunching is the edit that
 * turns such a run into one scene.
 *
 *   crunch(scenes)         the last version, staying as long as the whole run did. What was
 *                          tried on the way is dropped: it ends where the exploration ended.
 *   crunchSeries(scenes)   the first version, with every number that changed along the way
 *                          turned into a param played by a series of the values it had, at the
 *                          times it had them: the changes are kept as motion (the P frames).
 *
 * Both need the run to be one sketch with only numbers changed: the same text once the numbers
 * parm would put a knob on (arguments of Hydra's functions, named constants) are masked. Anything
 * else that differs is a different sketch, and the answer is { why } instead of { scene }.
 * The cues of the run are kept at their times; the scene is `key` when the run's first was, and
 * marked when any of the run was. What a crunch gives up is the evaluations in between: a
 * sequence or a counter the sketch restarted at each of them now starts once.
 *
 * Pure, no DOM: tested in crunch.test.js.
 */
import { parmSketch } from './Parm.js';
import { parseSketch } from './sketch-parse.js';
import { generate } from 'astring';
import { formatPoints, identifiersIn, paramText, sanitize, unique } from './takes.js';

const HEAD = '// crunched:';
const round = t => Math.round(t * 1000) / 1000;
const lengthOf = (s, def) => (s && s.dur > 0 ? s.dur : def);

// a text with its numbers masked: { controls, masked }, or null when it does not parse
function mask (text) {
  let controls;
  try { controls = parmSketch(String(text)).controls.slice().sort((a, b) => a.start - b.start); } catch (err) { return null; }
  let masked = ''; let at = 0;
  for (const c of controls) { masked += text.slice(at, c.start) + '\u0000'; at = c.end; }
  masked += text.slice(at);
  return { controls, masked: masked.replace(/[ \t]+$/gm, '').trim() };
}

/**
 * A sketch's numbers and what is left when they are masked: { controls, masked, canon }, or null
 * when it does not parse. `canon` is what two sketches are compared by: the same masking of the
 * sketch written out again from its parse, so layout, comments, a spare pair of brackets or a
 * semicolon are no difference. The dice (Mutator.js) write the whole sketch out that way at every
 * throw: a run of throws is the sketch as typed followed by rewritten ones, and compared as
 * written the second was already 'a different sketch'. The numbers come in the same order either
 * way, so the controls (with their places in the sketch as it stands) still pair up by position.
 */
export function shapeOf (text) {
  const own = mask(text);
  if (!own) return null;
  let canon = own.masked;
  try {
    const again = mask(generate(parseSketch(String(text)).ast));
    if (again && again.controls.length === own.controls.length) canon = again.masked;
  } catch (err) { /* compared as written */ }
  return { ...own, canon };
}

/** Two sketches that differ only in numbers (or not at all). */
export function sameShape (a, b) {
  if (a === b) return true;
  const x = shapeOf(a); const y = shapeOf(b);
  return !!x && !!y && x.canon === y.canon;
}

// the run looked over: each scene's shape and when it came up, or why it cannot be crunched
function survey (scenes, def) {
  if (!scenes || scenes.length < 2) return { why: 'a crunch takes two scenes or more' };
  const shapes = scenes.map(s => shapeOf(s.sketch));
  const starts = [0];
  for (const s of scenes) starts.push(round(starts[starts.length - 1] + lengthOf(s, def)));
  for (let i = 1; i < scenes.length; i++) {
    if (scenes[i].sketch === scenes[0].sketch) continue;
    if (!shapes[0] || !shapes[i] || shapes[i].canon !== shapes[0].canon) return { why: `scene ${i + 1} of the ${scenes.length} is a different sketch from the first, not the same one with other numbers` };
  }
  return { shapes, starts };
}

// what every crunched scene has: the run's whole time, its cues at their times, the first's key, any mark
function shell (scenes, starts, def) {
  const cues = [];
  scenes.forEach((s, i) => { for (const c of s.cues || []) if (c.at <= lengthOf(s, def)) cues.push({ ...c, at: round(starts[i] + c.at) }); });
  return { ...scenes[0], dur: starts[scenes.length], key: !!scenes[0].key, mark: scenes.some(s => s.mark), cues: cues.sort((a, b) => a.at - b.at) };
}

/** The run as its last version. { scene } or { why }. `def`: how long a scene with no time of its own stays. */
export function crunch (scenes, def = 2) {
  const { why, starts } = survey(scenes, def);
  if (why) return { why };
  return { scene: { ...shell(scenes, starts, def), sketch: scenes[scenes.length - 1].sketch } };
}

/**
 * The run as its first version with the numbers that changed played as series.
 * { scene, moved: how many numbers became series } or { why }. A run in which no number
 * changed comes back as crunch() gives it, with moved 0.
 */
export function crunchSeries (scenes, def = 2) {
  const { why, shapes, starts } = survey(scenes, def);
  if (why) return { why };
  const base = scenes[0].sketch;
  const first = shapes[0];
  if (!first) return { ...crunch(scenes, def), moved: 0 };   // identical texts that do not parse: nothing to find
  const taken = identifiersIn(base);
  const lines = []; const places = [];
  first.controls.forEach((c, k) => {
    // the values this number had, as flat gap, value pairs: a pair at each evaluation that changed it
    const pts = [0, c.value]; let last = c.value; let lastT = 0;
    for (let i = 1; i < scenes.length; i++) {
      const v = shapes[i] ? shapes[i].controls[k].value : last;   // a null shape here is the same text as the first
      if (v === last) continue;
      pts.push(round(starts[i] - lastT), v); last = v; lastT = starts[i];
    }
    if (pts.length === 2) return;
    const int = c.curve === 'int';
    const p = unique('p_' + sanitize(c.key), taken); taken.add(p);
    const s = unique('c_' + sanitize(c.key), taken); taken.add(s);
    lines.push(`const ${p} = param(${formatPoints(pts.slice(0, 2), int).split(', ')[1]})`, `const ${s} = series([${formatPoints(pts, int)}])`, `play(${s}, ${p})`);
    places.push({ c, name: p });
  });
  const made = shell(scenes, starts, def);
  if (!places.length) return { scene: { ...made, sketch: scenes[scenes.length - 1].sketch }, moved: 0 };
  let text = base;
  for (const { c, name } of places.sort((a, b) => b.c.start - a.c.start)) text = text.slice(0, c.start) + paramText(name, c) + text.slice(c.end);
  const head = `${HEAD} ${scenes.length} evaluations as one, ${places.length} ${places.length === 1 ? 'number' : 'numbers'} played as the series of what ${places.length === 1 ? 'it was' : 'they were'} set to`;
  return { scene: { ...made, sketch: [head, ...lines, '', text].join('\n') }, moved: places.length };
}

/**
 * A run that may change sketch along the way (the dice's less common throw puts another function
 * in; a hand may too): it is cut wherever the sketch stops being the same one with other numbers,
 * and each stretch is crunched by itself, so the answer is as many scenes as there were sketches.
 * A stretch of one scene stays as it is.
 *
 *   crunchRun(scenes, def, asSeries) -> { scenes, moved } or { why } (no two neighbours are one sketch: nothing to make one of)
 */
export function crunchRun (scenes, def = 2, asSeries = false) {
  if (!scenes || scenes.length < 2) return { why: 'a crunch takes two scenes or more' };
  const stretches = [[scenes[0]]];
  for (let i = 1; i < scenes.length; i++) {
    const at = stretches[stretches.length - 1];
    if (sameShape(at[0].sketch, scenes[i].sketch)) at.push(scenes[i]); else stretches.push([scenes[i]]);
  }
  if (stretches.length === scenes.length) return { why: 'every scene of the run is a different sketch from the one before: there is nothing to make one of' };
  const out = []; let moved = 0;
  for (const st of stretches) {
    if (st.length === 1) { out.push(st[0]); continue; }
    const r = asSeries ? crunchSeries(st, def) : crunch(st, def);
    if (r.why) return { why: r.why };
    out.push(r.scene); moved += r.moved || 0;
  }
  return { scenes: out, moved };
}

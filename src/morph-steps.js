/**
 * Morph: the sketches between one sketch and the next, for a stage that steps through them.
 *
 *   morphSteps(from, to, n)  ->  { steps: [text...], how, why? }
 *
 * how 'numbers': the two are one sketch with other numbers (crunch's sameShape: the numbers parm
 *   would knob). Every step is the whole of `to` with each number part of the way from where it
 *   stood: all its chains, its comments and whatever else it has are there at every step.
 * how 'chains': two different sketches, each one chain and nothing else. HydraSketchMorpher lines
 *   the two chains up by position: the same function slides its numbers, another function takes
 *   its place at the midpoint.
 * how 'cut': anything else (steps is empty, `why` says). A sketch of several chains or with code
 *   of its own would lose all but its first chain while it morphed.
 *
 * The last step is never `to` itself: the caller ends on the sketch as written. Pure, tested.
 */
import { shapeOf } from './crunch.js';
import { HydraSketchMorpher } from './HydraSketchMorpher.js';
import { parseSketch } from './sketch-parse.js';

const ease = t => t * t * (3 - 2 * t);
// a number as a sketch has it: short, and never 1e-7
const num = v => { const s = String(Math.round(v * 1e4) / 1e4); return s === '-0' ? '0' : s; };

let morpher = null;

export function morphSteps (from, to, n = 30) {
  if (typeof from !== 'string' || typeof to !== 'string' || !from.trim() || !to.trim()) return { steps: [], how: 'cut', why: 'nothing to morph between' };
  if (from === to) return { steps: [], how: 'cut', why: 'the same sketch' };
  const a = shapeOf(from); const b = shapeOf(to);
  if (a && b && a.canon === b.canon && a.controls.length === b.controls.length) {
    const moving = b.controls.some((c, i) => c.value !== a.controls[i].value);
    if (!moving) return { steps: [], how: 'cut', why: 'no number differs' };
    const steps = [];
    for (let k = 1; k < n; k++) {
      const t = ease(k / n);
      let text = ''; let at = 0;
      b.controls.forEach((c, i) => {
        const v0 = a.controls[i].value;
        text += to.slice(at, c.start) + (v0 === c.value ? to.slice(c.start, c.end) : num(v0 + (c.value - v0) * t));
        at = c.end;
      });
      steps.push(text + to.slice(at));
    }
    return { steps, how: 'numbers' };
  }
  try {
    const one = text => { const { ast } = parseSketch(text); return ast.body.length === 1 && ast.body[0].type === 'ExpressionStatement'; };
    if (!one(from) || !one(to)) return { steps: [], how: 'cut', why: 'different sketches, and not each a single chain' };
    if (!morpher) morpher = new HydraSketchMorpher();
    const all = morpher.morphSketches(from, to, n).map(s => s.code);
    const steps = all.slice(1, -1);
    return steps.length ? { steps, how: 'chains' } : { steps: [], how: 'cut', why: 'no steps between them' };
  } catch (err) {
    return { steps: [], how: 'cut', why: err.message };
  }
}

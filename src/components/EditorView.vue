<script setup lang="ts">

  import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
  import Hyground from './Hyground.vue';
  import Hydra from './Hydra.vue';
  import Editor from './Editor.vue';
  import LiveEditor from './LiveEditor.vue';
  import examples from '../examples.json';
  import { Mutator } from '../Mutator.js';
  import { Parser } from 'acorn';
  import { describeControls, formatValue, parmSketch, touchParm } from '../Parm.js';
  import { bakeSketch, BEATS, ingest, orphanPrelude, remembers, splitBaked, STEPS } from '../gesture.js';
  import { bakeTakes, createRecorder, CUES, cuesInText, firstFree, ingestTakes, measure, paramText, splitTakes } from '../takes.js';
  import { createPlay } from 'hydra-synth/extensions/play';
  import InActorPanel from './InActorPanel.vue';
  import { RandomHydra } from '../RandomHydra.js';
  import { useAppStore } from '@/stores/app';

  const props = defineProps({
    index: Number,
    showVid: Boolean,
    limit: Boolean,
    autoStage: Boolean,    // every sketch shown in the monitor goes to the stage too
    parmsToStage: Boolean, // parm sends the parmed sketch to the stage, as Shift does
    autoParm: Boolean,     // every sketch pulled into the monitor is parmed on arrival
    parmLabels: { type: Boolean, default: true },   // the cells show the knob's label beside the value
    generate: Boolean,     // the shuffle makes a sketch with the generator instead of loading an example
    // On the stage: the stage is this view's monitor. `stage(text, info)` runs a sketch there, `renderer`
    // is the stage's Hydra (for parm re-evals), `live` lays the view over the picture with the live
    // editor as its text area, `text` is the sketch playing there (followed while not being typed in).
    live: Boolean,
    stage: Function,
    renderer: Object,
    text: String,
  });
  const emit = defineEmits(['hide', 'focusChanged']);
  // (the stage's text is the parmed code while a parm runs: the editor keeps the sketch as written)
  watch(() => props.text, t => { if (typeof t === 'string' && t !== nextSketch.value && !(parmed.value && t === parmed.value.code)) nextSketch.value = t; });
  const renderer = () => props.renderer || hydraRenderer;


  // BroadcastChannel for stage communication (replaces MsgBroker)
  const stageChannel = new BroadcastChannel('hydra-stage');
  let stageReady = false;

  stageChannel.onmessage = (event) => {
    if (event.data.type === 'stage-ready') {
      stageReady = true;
      console.log('Stage is ready');
    } else if (event.data.type === 'parm-faders') {
      // the stage's Parm faders setting: this window's parm places its own knobs
      if (window.parm) window.parm.faders = event.data.value;
    }
  };

  const sketch = ref('');
  const nextSketch = ref('');
  const title = ref('');
  const mutator = new Mutator;
  const filmOpen = ref(false);
  const sketchInfoRef = ref({});
  const previousSketch = ref(''); // Track the previous sketch sent to stage


  let hydraRenderer;
  let hydraCanvas;

  async function reportHydra (newH, newCanvas) {
    hydraRenderer = newH;
    hydraCanvas = newCanvas;
  }

  function sendToStage(sketchCode: string, info: object = {}) {
    stageChannel.postMessage({
      type: 'update',
      sketch: sketchCode,
      sketchInfo: info
    });
  }

  onMounted(() => {
    // Request stage presence announcement
    stageChannel.postMessage({ type: 'editor-ready' });
  });

  onBeforeUnmount(() => {
    stageChannel.close();
  });

  function changed (e, t) {
    nextSketch.value = e;
  }

  async function sendTargetHydra (evt) {
    // Check if shift key is pressed and we have a previous sketch to morph from
    if (evt && evt.shiftKey && previousSketch.value && previousSketch.value !== nextSketch.value) {
      setLocalSketch(nextSketch.value, false);
      await morphToStage(previousSketch.value, nextSketch.value);
    } else if (props.autoParm) {
      parmNow(nextSketch.value, { toStage: true });
    } else {
      setLocalSketch(nextSketch.value, true);
    }
  }

  // A sketch pulled into the monitor (random, mutate, InAct): parmed on arrival with Auto Parm on
  function showSketch (text) {
    if (props.autoParm) parmNow(text); else setLocalSketch(text);
  }

  // Send a sketch to the stage and remember it as the next morph's starting point (A=B)
  function stageSketch (text) {
    sendToStage(text, { ...sketchInfoRef.value });
    previousSketch.value = text;
  }

  // Show a sketch in the monitor; with Auto Stage on (or toStage) it goes to the stage too.
  // On the stage the monitor is the stage: the sketch runs there and nothing goes over the channel.
  // A sketch that is not the parmed code (random, InAct, Mod-Enter, a morph step) ends a running
  // parm: the knobs let go, and the next click of the knob icon parms this sketch, not the old one.
  function setLocalSketch (text, toStage = props.autoStage) {
    //console.log("Set Local Sketch to: " + text);
    if (parmed.value && text !== parmed.value.code) {
      dropParm();
      if (window.parm) window.parm.begin();
    }
    sketch.value = text;
    if (props.stage) {
      props.stage(text, { ...sketchInfoRef.value });
      previousSketch.value = text;
      // no monitor Hydra to call evalDone here: this view's recorder hears what this view runs
      if (inActState && inActState.evalDone && renderer()) inActState.evalDone(renderer(), text, performance.now());
      return;
    }
    if (toStage) stageSketch(text);
  }

  async function morphToStage (fromSketch, toSketch) {
    // Create parameter interpolation steps
    const steps = await createParameterInterpolationSteps(fromSketch, toSketch);

    // Send each interpolated step
    for (let i = 0; i < steps.length; i++) {
      // Update the editor to show the current interpolation step
      nextSketch.value = steps[i];
      setLocalSketch(steps[i], true);

      // Wait between steps
      if (i < steps.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }

    // Snap to the exact final target sketch to ensure consistency
    // This ensures the stage matches exactly what's in the local preview
    nextSketch.value = toSketch;
    setLocalSketch(toSketch, true);
  }

  async function createParameterInterpolationSteps (fromSketch, toSketch) {
    const steps = [];
    const numSteps = 8;

    try {
      // Parse both sketches to extract numeric parameters
      const fromParams = extractNumericParameters(fromSketch);
      const toParams = extractNumericParameters(toSketch);

      // Create interpolated versions
      for (let i = 0; i <= numSteps; i++) {
        const t = i / numSteps; // 0 to 1
        const interpolatedSketch = interpolateParameters(fromSketch, toSketch, fromParams, toParams, t);
        steps.push(interpolatedSketch);
      }
    } catch (error) {
      console.log('Parameter interpolation failed, falling back to simple transition:', error);
      // Fallback to simple transition
      steps.push(fromSketch);
      steps.push(toSketch);
    }

    return steps;
  }

  // The numeric literals of a sketch, in source order, with their spans: what Shift-morph interpolates.
  // Parsed, not scanned: a regex here used to pick up numbers in comments (a date in a credit line)
  // and morph them along with the parameters. Subscripts (o[1]) are left out; a parse error throws,
  // and the caller falls back to a plain cut.
  function extractNumericParameters (code) {
    const ast = Parser.parse(code, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true });
    const params = [];
    const skip = new Set(['type', 'start', 'end', 'loc', 'range']);
    const visit = (node) => {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'Literal' && typeof node.value === 'number') {
        params.push({ value: node.value, start: node.start, end: node.end, original: node.raw });
        return;
      }
      if (node.type === 'MemberExpression') { visit(node.object); if (node.computed && node.property.type !== 'Literal') visit(node.property); return; }
      for (const key of Object.keys(node)) {
        if (skip.has(key)) continue;
        const child = node[key];
        if (Array.isArray(child)) child.forEach(visit);
        else if (child && typeof child.type === 'string') visit(child);
      }
    };
    visit(ast);
    return params;
  }

  function interpolateParameters (fromCode, toCode, fromParams, toParams, t) {
    // Use Hydra's array extensions for smooth interpolation
    // Create arrays for from/to values and use Hydra's built-in easing
    let result = fromCode;

    // Sort parameters by position (descending) to replace from end to start
    const sortedFromParams = [...fromParams].sort((a, b) => b.start - a.start);
    const sortedToParams = [...toParams].sort((a, b) => b.start - a.start);

    // Only interpolate if we have matching parameter counts
    const minCount = Math.min(sortedFromParams.length, sortedToParams.length);

    for (let i = 0; i < minCount; i++) {
      const fromParam = sortedFromParams[i];
      const toParam = sortedToParams[i];

      // Create interpolated value using Hydra-style array interpolation
      // Arrays can be used with .ease() and .smooth() in Hydra
      const fromVal = fromParam.value;
      const toVal = toParam.value;

      // Use smooth interpolation - this could be enhanced to use actual Hydra arrays
      const interpolatedVal = fromVal + (toVal - fromVal) * smoothStep(t);

      // Replace the parameter with interpolated value
      const beforeParam = result.substring(0, fromParam.start);
      const afterParam = result.substring(fromParam.end);
      const formattedVal = interpolatedVal.toFixed(2);

      result = beforeParam + formattedVal + afterParam;
    }

    return result;
  }

  function smoothStep (t) {
    // Smooth step function similar to Hydra's easing
    return t * t * (3 - 2 * t);
  }


  // The generator's settings are the app's (settings > Generator), one set for every editor
  const hydraGen = new RandomHydra(useAppStore().gen);

  function getRandomInt (max) {
    return Math.floor(Math.random() * max);
  }
  // Connected to the crossing arrows icon: a random example, or with the Generate setting (or Alt)
  // a sketch from the generator. Shift sends it to the stage.
  function randomHydra (evt) {
    let ska;
    if (props.generate || evt.altKey) {
      ska = hydraGen.generateCode();
    } else {
      const sketchX = getRandomInt(examples.length);
      const sketche = examples[sketchX];
      console.log(sketche.sketch_id);
      title.value = sketche.sketch_id;
      const s64 = sketche.code;
      ska = decodeURIComponent(atob(s64));
    }
    nextSketch.value = ska;
    if (evt.shiftKey) sendTargetHydra(); else showSketch(ska);
  }


  // Parmed: the dice turns a knob instead (no recompile; Shift: the same knob again). Meta still
  // changes a transform, which is a text change, so the sketch is re-parmed.
  function mutate (evt) {
    if (parmed.value && !evt.metaKey) { diceKnob(evt.shiftKey); return; }
    // Mutate the sketch as written, not the parmed one running in the monitor
    const base = parmed.value ? parmed.value.source : sketch.value;
    const newSk = mutator.mutate({ changeTransform: evt.metaKey }, base);
    nextSketch.value = newSk;
    if (parmed.value) parmNow(newSk, { toStage: parmed.value.toStage });
    else if (evt.shiftKey) sendTargetHydra(); else showSketch(newSk);
  }

  // The dice on a parmed sketch: pick a control (or the last one again) and set its knob to the
  // dice's roll, zero to twice the literal as written. Argument knobs are live uniforms, so the
  // picture changes without a compile; a variable's knob needs the re-eval any turn of it needs.
  let lastDiced = null;
  function diceKnob (again) {
    const controls = parmed.value.controls;
    if (!controls.length) return;
    const c = (again && controls.includes(lastDiced)) ? lastDiced : controls[Math.floor(Math.random() * controls.length)];
    lastDiced = c;
    let v = mutator.glitchRelToInit(c.value, c.value);
    if (c.curve === 'int') v = Math.max(1, Math.round(v));
    else if (c.curve === 'log') v = Math.max(v, c.min);   // a log knob has no zero
    console.log(`dice: ${c.label} ${c.value} -> ${v}`);
    setKnob(c, v);
  }

  // Set a parmed knob's value here and, if the parmed sketch is on the stage, there too (the
  // stage has its own window.parm; the EC4 reaches both, a set from here does not)
  // (touch: a person's drag on a cell, not the dice; InAct holds a sketch for it, here and on the stage)
  function setKnob (c, v, touch = false) {
    const s = window.parm && window.parm.slots.get(c.slot);
    if (!s) return;
    s.fn.set(v);
    if (touch) { touchParm(); lastTouched = c; if (window.parm && window.parm.gesture) window.parm.gesture.touch(c.slot); }
    if (parmed.value.toStage && !props.stage) stageChannel.postMessage({ type: 'parm-set', slot: c.slot, value: v, touch });
    if (c.kind !== 'arg') scheduleReeval();   // a variable's or a geometry's value is read at eval
  }

  // A re-eval at most every 150 ms: a drag on a geometry's cell or a turn of its knob sends many steps
  let reevalTimer = null;
  function scheduleReeval () {
    if (reevalTimer) return;
    reevalTimer = setTimeout(() => { reevalTimer = null; reevalParmed(); }, 150);
  }

  // A variable's knob is read once at eval: run the parmed sketch again, here and on the stage if it is there
  function reevalParmed () {
    if (!parmed.value) return;
    const { code, toStage } = parmed.value;
    const h = renderer();
    if (h) Promise.resolve(h.eval(code)).catch(err => console.error('Hydra eval error:', err));
    if (toStage && !props.stage) sendToStage(code, { ...sketchInfoRef.value });
  }

  // Connected to the knob icon: hand the sketch's constants to the EC4 (setup 14 PARM).
  // Not parmed: plain click parms (the editor keeps the sketch as written, the preview runs
  // the parmed one, an overlay shows the live values). Shift: send the parmed sketch to the
  // stage too (so do the Auto Stage and Parms to Stage boxes). Alt: labels by the literal's
  // first digit (osc5) instead of argument position (osc1). Meta: show the parmed sketch in
  // the editor.
  // Parmed: plain click closes (knobs let go, preview back to the sketch as written);
  // Alt (Option) bakes the live values into the editor.
  function parm (evt) {
    if (parmed.value) {
      if (evt.altKey) bakeParm(); else closeParm();
      return;
    }
    const text = nextSketch.value || sketch.value;
    const opts = {
      label: evt.altKey ? 'digit' : 'index',
      showCode: evt.metaKey,
      toStage: evt.shiftKey || props.autoStage || props.parmsToStage,
    };
    // A baked block changed by hand since this page wrote it, and the page still has what it wrote:
    // which one is meant is the person's call. (With nothing remembered the text is all there is,
    // and the automatic ways in, Auto Parm and the dice, take the text as it stands too.)
    const baked = splitBaked(text);
    if (baked && baked.edited && remembers(baked.hash)) { edited.value = { text, opts }; return; }
    parmNow(text, opts);
  }
  const edited = ref(null);   // { text, opts } while the hand-edit question is up
  function answerEdited (prefer) {
    const q = edited.value;
    edited.value = null;
    if (q && prefer) parmNow(q.text, { ...q.opts, prefer });
  }

  // Parm a sketch and run the parmed one in the monitor (and on the stage when toStage).
  // A parm already running is dropped first; the new code's parm.begin() relabels the knobs.
  // A sketch with baked gestures (gesture.js) is taken apart first: each baked array's place is a
  // constant again with its gesture playing on the knob, and the editor shows the sketch without the block.
  function parmNow (text, { label = 'index', showCode = false, toStage = props.autoStage || props.parmsToStage, prefer = 'block' } = {}) {
    if (parmed.value) dropParm();
    const ing = ingest(text, s => parmSketch(s, { label }), { prefer });
    // then the takes block (takes.js): each param's place is a constant again, with its takes on that knob
    const tk = ingestTakes(ing.source, s => parmSketch(s, { label }));
    const r = tk.taken ? tk.parmed : ing.parmed;
    const source = tk.source;
    // a gesture was found on a control of the sketch before the takes came out: the same constant now
    const slotNow = (slot) => {
      if (!tk.taken) return slot;
      const was = ing.parmed.controls.find(k => k.slot === slot);
      const now = was && r.controls.find(k => k.start === tk.mapPos(was.start));
      return now ? now.slot : undefined;
    };
    const code = orphanPrelude(ing.orphans) + r.code;
    console.log(`parm: ${r.controls.length} controls\n${describeControls(r.controls)}\n${code}`);
    parmed.value = { original: text, source, code, controls: r.controls, toStage, orphans: ing.orphans };
    gestNote.value = ing.orphans.length ? `kept as written: ${ing.orphans.map(o => 'gest.' + o.name).join(', ')}` : '';
    if (ing.orphans.length) console.warn(`parm: baked arrays with no knob to go back on, kept as written: ${ing.orphans.map(o => 'gest.' + o.name).join(', ')}`);
    lastTouched = null;
    const G = gestures();
    if (G) {
      G.clear();
      toStageGesture({ clear: true });
      gestUnwatch = G.watch((slot, g, why) => {
        if (why === 'cleared') return;
        toStageGesture({ slot, gesture: g ? { values: g.values, steps: g.steps, smooth: g.smooth } : null });
      });
      for (const [slot, g] of ing.gestures) { const at = slotNow(slot); if (at !== undefined) G.set(at, g); }
    }
    takes.value = new Map([...tk.takes].map(([n, t]) => [n, { ...t, dur: Math.max(...t.parts.map(p => measure(p.points).dur)) }]));
    textCues.value = cuesInText(source);
    armed.value = armed.value === 0 ? 0 : firstFree(cuesTaken());
    nextSketch.value = showCode ? code : source;
    setLocalSketch(code, toStage);
    watchAssigns(r);
    watchTouches();
  }

  // ---- gestures: a looped knob movement on a parm, baked as a Hydra array (gesture.js; the runtime is window.parm.gesture)
  const gestBeats = ref(4);   // loop length of the next capture, in beats
  const gestSteps = ref(8);   // array steps per beat
  const gestNote = ref('');
  let gestUnwatch = null;
  let lastTouched = null;     // the control whose knob or cell moved last: what a bare g means
  const gestures = () => (window.parm && window.parm.gesture) || null;
  function toStageGesture (msg) {
    if (parmed.value && parmed.value.toStage && !props.stage) stageChannel.postMessage({ type: 'parm-gesture', ...msg });
  }
  // g on a cell (or on the knob last turned): start a capture, or end the one running; clear takes the gesture away.
  // With a cue armed (the strip) g records a take instead, whichever knobs move, and needs no cell.
  function toggleGesture (c, clear = false) {
    if (armed.value !== 0) { toggleTake(clear); return; }
    const G = gestures();
    if (!G || !parmed.value || !c) return;
    if (clear) { G.set(c.slot, null); gestNote.value = ''; return; }
    if (!c.gest) { gestNote.value = `${c.key}: no gesture here (only a plain Hydra argument can be an array)`; return; }
    gestNote.value = '';
    if (G.state(c.slot) === 'rec') G.stop(c.slot);
    else G.start(c.slot, { beats: gestBeats.value, steps: gestSteps.value, int: c.curve === 'int' });
  }
  watch(gestSteps, steps => { const G = gestures(); if (G && parmed.value) G.resample(steps); });
  // g with no cell focused goes to the knob last turned; never while something is being typed into
  function gestureKey (e) {
    if (e.code !== 'KeyG' || e.metaKey || e.ctrlKey || e.altKey || e.repeat || !parmed.value || (armed.value === 0 && !lastTouched)) return;
    const t = e.target;
    if (t && t.closest && (t.closest('.parm-cell') || t.closest('input, textarea, select') || t.isContentEditable)) return;
    e.preventDefault();
    toggleGesture(lastTouched, e.shiftKey);
  }
  onMounted(() => { window.addEventListener('keydown', gestureKey); window.addEventListener('keydown', cueKey, true); });
  onBeforeUnmount(() => { window.removeEventListener('keydown', gestureKey); window.removeEventListener('keydown', cueKey, true); if (gestUnwatch) gestUnwatch(); endTake(false); stopTakes(); });

  // ---- takes: knob movements recorded as played and fired by a cue, Option+digit (takes.js; baked for hyv's play library).
  // The strip arms where the next recording goes: `loop` is the gesture above, a number a cue. g starts
  // and ends a take; whatever live knobs move while it runs are in it. A take plays back through the
  // knobs themselves (setKnob), so the cells, the controller and the stage all follow.
  const takes = ref(new Map());        // cue -> { parts: [{ key, slot, points, int }], dur }
  const textCues = ref(new Set());     // cues the sketch registers in its own text: not ours to replace
  const armed = ref(1);                // 0: the loop; 1..10: the cue the next take goes to
  const recording = ref(false);
  let recorder = null; let recTimer = null; let noteTimer = null;
  const seconds = () => performance.now() / 1000;
  const cuesTaken = () => new Set([...takes.value.keys(), ...textCues.value]);
  const liveControls = () => (parmed.value ? parmed.value.controls.filter(c => c.kind === 'arg') : []);
  // a line in the bar that goes away by itself (0: stays until the next one)
  function say (text, ms = 6000) {
    gestNote.value = text;
    if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
    if (ms && text) noteTimer = setTimeout(() => { noteTimer = null; if (gestNote.value === text) gestNote.value = ''; }, ms);
  }
  function arm (n, evt) {
    if (recording.value) return;
    if (n !== 0 && evt && evt.shiftKey) {
      if (takes.value.delete(n)) say(`cue ${n}: cleared`);
      return;
    }
    if (n !== 0 && textCues.value.has(n) && !takes.value.has(n)) { say(`cue ${n} is the sketch's own (cue(${n}, ...) in its text)`); return; }
    armed.value = n;
    if (n === 0) say('g on a cell records a loop on the beat grid', 4000);
    else say(takes.value.has(n) ? `cue ${n} armed: g records over the take that is there` : `cue ${n} armed: g records`, 4000);
  }
  function sampleTake () {
    if (!recorder) return;
    const t = seconds();
    for (const c of liveControls()) recorder.sample(t, c.key, knobValue(c));
  }
  function toggleTake (clear = false) {
    if (!parmed.value) return;
    if (clear && !recording.value) { if (takes.value.delete(armed.value)) say(`cue ${armed.value}: cleared`); return; }
    if (recording.value) { endTake(true); return; }
    const live = liveControls();
    if (!live.length) { say('no live knobs in this sketch to record'); return; }
    recorder = createRecorder();
    recorder.start(seconds(), new Map(live.map(c => [c.key, knobValue(c)])));
    recording.value = true;
    recTimer = setInterval(sampleTake, 16);
    say(`recording cue ${armed.value}: turn knobs, g ends`, 0);
  }
  function endTake (keep) {
    if (!recorder) return;
    sampleTake();
    const take = recorder.end(seconds());
    recorder = null; recording.value = false;
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    if (!keep || !parmed.value) return;
    if (!take.parts.length) { say('nothing recorded: no knob moved'); return; }
    const n = armed.value;
    const byKey = new Map(parmed.value.controls.map(c => [c.key, c]));
    const parts = take.parts.filter(p => byKey.has(p.key)).map(p => ({ ...p, slot: byKey.get(p.key).slot, int: byKey.get(p.key).curve === 'int' }));
    const dur = Math.max(...parts.map(p => measure(p.points).dur));
    const points = parts.reduce((sum, p) => sum + measure(p.points).count, 0);
    takes.value.set(n, { parts, dur });
    say(`cue ${n}: ${dur.toFixed(1)} s, ${points} points on ${parts.map(p => p.key).join(', ')} (Option+${n % 10} plays it)`, 8000);
    armed.value = firstFree(cuesTaken(), n);
  }
  // Playback while parmed: one player to a knob on this window's clock, written through setKnob
  const takePlay = createPlay({ now: seconds, warn: (...a) => console.warn('take:', ...a) });
  const takeParams = new Map();   // slot -> param (so a second take on a knob takes over from the first)
  let takeTimer = null;
  function stopTakes () {
    takePlay.reset(); takeParams.clear();
    if (takeTimer) { clearInterval(takeTimer); takeTimer = null; }
  }
  function fireTake (n) {
    const take = takes.value.get(n);
    if (!take || !parmed.value) return false;
    for (const part of take.parts) {
      const c = parmed.value.controls.find(k => k.slot === part.slot);
      if (!c) continue;
      if (!takeParams.has(c.slot)) takeParams.set(c.slot, takePlay.param());
      let last;
      takePlay.play(takePlay.series(part.points), takeParams.get(c.slot), (v) => {
        const w = part.int ? Math.round(v) : v;
        if (w !== last) { last = w; setKnob(c, w); }
        return w;
      });
    }
    if (!takeTimer) takeTimer = setInterval(() => { takePlay.tick(); if (!takePlay.players.size) { clearInterval(takeTimer); takeTimer = null; } }, 16);
    return true;
  }
  // Option+digit, by the physical key, before the editor or a Hydra in this window sees it. A take of this
  // parm session plays here. Any other cue belongs to the sketch: a Hydra in this window hears the key
  // itself, and the stage in its own window is told over the channel.
  function cueKey (e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    const m = /^Digit(\d)$/.exec(e.code || '');
    if (!m) return;
    const n = (+m[1] || 10) + (e.shiftKey ? 10 : 0);
    if (parmed.value && takes.value.has(n)) {
      e.preventDefault(); e.stopPropagation();
      fireTake(n);
      return;
    }
    if (!cuesInText(sketch.value).has(n)) return;
    e.preventDefault();   // not a character for the editor
    if (!props.stage) stageChannel.postMessage({ type: 'cue', n });
  }
  const cueClass = n => ({ armed: armed.value === n, filled: takes.value.has(n), theirs: textCues.value.has(n) && !takes.value.has(n), rec: recording.value && armed.value === n });
  const cueTitle = (n) => {
    const t = takes.value.get(n);
    if (t) return `cue ${n}: ${t.dur.toFixed(1)} s on ${t.parts.map(p => p.key).join(', ')}. Option+${n % 10} plays it; click arms it (g records over it); Shift-click clears it`;
    if (textCues.value.has(n)) return `cue ${n}: the sketch's own`;
    return `cue ${n}: empty. Click arms it; g records`;
  };
  let touchUnlisten = null;
  function watchTouches () {
    if (touchUnlisten || !window.midi) return;
    touchUnlisten = window.midi.onEvent((ev) => {
      if (ev.type !== 'cc' || !parmed.value || !window.parm) return;
      const slot = window.parm.slotOf(ev);
      const c = slot !== undefined && parmed.value.controls.find(k => k.slot === slot);
      if (c) lastTouched = c;
    });
  }

  // A variable's knob (let x = 0.5 -> parm(...)()) or a geometry's (sphere(0.5), grid(3, 3)) is read
  // once at eval, so a turn on one of those re-evaluates the parmed sketch, at most every 150 ms.
  // Argument knobs are live anyway (Hydra's and a vertex transform's).
  let parmUnlisten = null;
  function watchAssigns (r) {
    if (parmUnlisten) { parmUnlisten(); parmUnlisten = null; }
    const assignSlots = new Set(r.controls.filter(c => c.kind !== 'arg').map(c => c.slot));
    if (!assignSlots.size || !window.midi) return;
    parmUnlisten = window.midi.onEvent((ev) => {
      if (ev.type !== 'cc' || !ev.registered || ev.number === undefined) return;
      const slot = window.parm ? window.parm.slotOf(ev) : undefined;   // whichever device the knob is on
      if (slot !== undefined && assignSlots.has(slot)) scheduleReeval();
    });
  }

  // The parmed sketch: the editor keeps the sketch as written and shows each constant as a cell
  // (parm-scrub.js) with the knob's live value, which turns when dragged; bake writes the values in
  const parmed = ref(null);
  const knobValue = (c) => { const s = window.parm && window.parm.slots.get(c.slot); return s ? s.fn() : undefined; };
  const parmHooks = computed(() => (parmed.value ? {
    source: parmed.value.source,
    controls: parmed.value.controls,
    valueOf: knobValue,
    set: (c, v) => setKnob(c, v, true),
    describe: (c) => describeControls([c]).trim(),
    gesture: toggleGesture,
    gestureState: (c) => { if (recorder && recorder.moved(c.key)) return 'rec'; const G = gestures(); return G ? G.state(c.slot) : null; },
    shown: (c) => { const G = gestures(); return G ? G.value(c.slot) : undefined; },
    labels: props.parmLabels,
  } : null));

  // The knobs let go: their slots lose their labels once nothing re-registers them
  // If the parmed sketch went to the stage, its release (baked or as written) follows it there
  function releaseParm (text) {
    const toStage = props.autoStage || parmed.value.toStage;
    dropParm();   // here, not left to setLocalSketch: a sketch with no constants parms to its own text
    if (window.parm) window.parm.begin();
    setLocalSketch(text, toStage);
  }
  function dropParm () {
    const G = gestures();
    if (gestUnwatch) { gestUnwatch(); gestUnwatch = null; }
    if (G) G.clear();
    toStageGesture({ clear: true });
    lastTouched = null; gestNote.value = '';
    endTake(false); stopTakes();
    takes.value = new Map(); textCues.value = new Set();
    parmed.value = null;
    if (parmUnlisten) { parmUnlisten(); parmUnlisten = null; }
  }
  // Bake: the live values become the sketch text
  function bakeParm () {
    if (!parmed.value) return;
    const G = gestures();
    const { source, controls, orphans } = parmed.value;
    if (G) for (const c of controls) if (G.state(c.slot) === 'rec') G.stop(c.slot);   // a capture still running: what it has is the loop
    const valueText = (c) => { const v = knobValue(c); return v === undefined ? undefined : formatValue(v, c.curve); };
    // a knob with takes becomes a param the cues play into (takes.js); a take wins over a gesture on the same knob
    endTake(true);
    const byKey = new Map(controls.map(c => [c.key, c]));
    const tk = bakeTakes(takes.value, key => valueText(byKey.get(key)), source);
    const paramOf = tk ? tk.paramOf : new Map();
    const placeText = c => (paramOf.has(c.key) ? paramText(paramOf.get(c.key), c) : valueText(c));
    const baked = bakeSketch(source, controls, placeText, (c) => (G && !paramOf.has(c.key) ? G.get(c.slot) : undefined), orphans);
    for (const w of baked.warnings) console.warn('bake:', w);
    let text = baked.text;
    if (tk) {
      // after a takes block the sketch came in with and kept as written, so this one's cues are the later ones
      const old = splitTakes(text);
      text = old ? `${text.slice(0, old.end)}${tk.block}\n\n${text.slice(old.end)}` : `${tk.block}\n\n${text}`;
    }
    nextSketch.value = text;
    releaseParm(text);
  }
  // Close: back to the sketch as written
  function closeParm () {
    if (!parmed.value) return;
    const original = parmed.value.original;   // with its baked block, if it came in with one
    nextSketch.value = original;
    releaseParm(original);
  }

  function toggleFilm (evt) {
    filmOpen.value = !filmOpen.value;
  }


  function updater (newV, sketchInfo, e, what) {
    nextSketch.value = newV;
    sketchInfoRef.value = sketchInfo;
    title.value='';
    if (what === 'step' || what === 'fast') {
      if (e.shiftKey){sendTargetHydra(e)}
      else {showSketch(nextSketch.value)}
    } else {
      sendTargetHydra(e)
    }

  }


  if (crossOriginIsolated) {
    console.log('***SharedArrayBuffer is available');
  } else {
    console.log('***SharedArrayBuffer is not available');
  }

  function getHydraRenderer () {
    return hydraRenderer;
  }

  let inActState;

  function reportInActorState (state) {
    inActState = state;
  }

  function evalDone (hydraRenderer, text, timeB4) {
    console.log(`evalDone ${timeB4}`);
    inActState.evalDone(hydraRenderer, text, timeB4);
  }

  // The live editor's Mod-Enter: the text runs where this view's monitor is (on the stage, the stage)
  const liveEditorRef = ref(null);
  function runLive (text) {
    nextSketch.value = text;
    sendTargetHydra();
  }
  defineExpose({ focus: () => liveEditorRef.value && liveEditorRef.value.focus() });

</script>


<template>
  <div class="editorview" :class="{ live }">
  <table><tbody><tr>
    <template v-if="showVid && !stage">
      <td>
        <Hydra
          :eval-done="evalDone"
          :height="108"
          :report-hydra="reportHydra"
          :sketch="sketch"
          :sketch-info="sketchInfoRef"
          :width="192"
        />
      </td>
    </template>
    <td>
      <v-container fluid><v-row class="ga-1">
        <v-tooltip text="Load Random Example (Alt: Generate Code)">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidShuffle v-bind="tooltipProps" @click="randomHydra" />
          </template>
        </v-tooltip>
        <v-tooltip text="Mutate Current Code (Shift: stage too, Meta: change a transform). Parmed: turns a knob, no recompile (Shift: the same knob again)">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidDiceD6 v-bind="tooltipProps" @click="mutate" />
          </template>
        </v-tooltip>
        <v-tooltip text="Parm: constants to knobs (Shift: stage too, Alt: digit labels, Meta: show code); again: close, Alt: bake. Parmed: g records to what the strip has armed: a cue (a take of the knobs you turn, Option+digit plays it) or the loop (a gesture on one knob, baked as a Hydra array)">
          <template #activator="{ props: tooltipProps }">
            <IMdiKnob v-bind="tooltipProps" @click="parm" />
          </template>
        </v-tooltip>
        <!-- On the stage (live) the monitor is the stage, so Send has no meaning. The recorder stays: the stage
             panel's InActor hears everything the stage runs, this one only what this view runs (a dub) -->
        <v-tooltip v-if="!stage" text="Send to Stage">
          <template #activator="{ props: tooltipProps }">
            <ICarbonSendActionUsage v-bind="tooltipProps" @click="sendTargetHydra" />
          </template>
        </v-tooltip>
        <v-tooltip text="Record/Play Controls">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidFilm v-bind="tooltipProps" @click="toggleFilm" />
          </template>
        </v-tooltip>
      </v-row>
      </v-container>
      <InActorPanel
        :hidden="!filmOpen"
        :report-in-actor-state="reportInActorState"
        :script="sketch"
        :update-script="updater"
      />

      {{ title }}
    </td></tr></tbody></table>
  <div class="editor-wrap" :class="{ parmed: !!parmed }">
    <LiveEditor
      v-if="live"
      ref="liveEditorRef"
      :parm="parmHooks"
      :text="nextSketch"
      @focus-changed="v => emit('focusChanged', v)"
      @hide="emit('hide')"
      @run="runLive"
      @text-changed="changed"
    />
    <Editor v-else :limit="limit" :parm="parmHooks" :text="nextSketch" @text-changed="changed" />
    <span v-if="parmed" class="parm-actions">
      <span v-if="gestNote" class="parm-note">{{ gestNote }}</span>
      <span class="cue-strip">
        <button class="cue" :class="{ armed: armed === 0 }" title="g on a cell (or after turning a knob) records a loop on the beat grid, baked as a Hydra array" @click="arm(0)">loop</button>
        <button v-for="n in CUES" :key="n" class="cue" :class="cueClass(n)" :title="cueTitle(n)" @click="arm(n, $event)">{{ n % 10 }}</button>
      </span>
      <template v-if="armed === 0">
        <label title="Gesture loop length in beats (g on a cell records one)">beats <select v-model.number="gestBeats"><option v-for="b in BEATS" :key="b" :value="b">{{ b }}</option></select></label>
        <label title="Array steps per beat in the baked gesture">steps <select v-model.number="gestSteps"><option v-for="n in STEPS" :key="n" :value="n">{{ n }}</option></select></label>
      </template>
      <button @click="bakeParm">bake</button> <button @click="closeParm">close</button>
    </span>
    <span v-else-if="edited" class="parm-actions">
      <span class="parm-note">Baked gestures were edited by hand.</span>
      <button title="Use the gestures as this page baked them; the edits go at the next bake" @click="answerEdited('memory')">overwrite</button>
      <button title="The edited arrays are the gestures" @click="answerEdited('block')">keep edits</button>
      <button @click="answerEdited(null)">cancel</button>
    </span>
  </div>
  </div>
</template>

<style scoped>
.editor-wrap { position: relative; }
/* Parmed: the constants are cells (parm-scrub.js) and the rest of the text steps back */
.editor-wrap.parmed :deep(.cm-content) { color: #999; }
.editor-wrap.parmed :deep(.cm-line > span:not(.parm-cell)) { opacity: 0.55; }
.editorview.live .editor-wrap.parmed :deep(.cm-content) { color: rgba(255, 255, 255, 0.6); }
.parm-actions { position: absolute; top: 2px; right: 6px; z-index: 6; font: 12px monospace; }   /* above the live editor (5), or CodeMirror takes the clicks */
.parm-actions label { background: #333; color: #ddd; padding: 0 4px; margin-left: 4px; }
.parm-actions select { font: inherit; color: #ddd; background: #333; border: 1px solid #666; }
.parm-note { background: #333; color: #fc6; padding: 0 6px; }
.parm-actions button { font: inherit; background: #333; color: #ddd; border: 1px solid #666; padding: 0 6px; margin-left: 4px; }
/* the cue strip: where the next recording goes (armed), what is there (filled; theirs = the sketch's own) */
.cue-strip { margin-left: 4px; }
.parm-actions .cue-strip button.cue { margin-left: 1px; padding: 0 5px; color: #888; border-color: #555; }
.parm-actions .cue-strip button.cue.filled { color: #111; background: #6cf; border-color: #6cf; }
.parm-actions .cue-strip button.cue.theirs { color: #6cf; border-style: dashed; }
.parm-actions .cue-strip button.cue.armed { box-shadow: 0 0 0 2px #fc6; color: #fff; }
.parm-actions .cue-strip button.cue.filled.armed { color: #111; box-shadow: 0 0 0 2px #f93; }   /* a take is there: g records over it */
.parm-actions .cue-strip button.cue.rec { background: #f33; border-color: #f33; color: #fff; animation: cue-rec 0.8s steps(2) infinite; }
@keyframes cue-rec { 50% { opacity: 0.45; } }
/* On the stage: the icon row on a dark strip at the top left, the live editor filling the rest of the picture */
.editorview.live { position: absolute; inset: 0; z-index: 5; display: flex; flex-direction: column; }
.editorview.live > table { background: rgba(0, 0, 0, 0.55); color: #fff; width: fit-content; border-radius: 0 0 6px 0; }
.editorview.live .editor-wrap { flex: 1; min-height: 0; }
</style>

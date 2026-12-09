<script setup lang="ts">

  import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
  import Hyground from './Hyground.vue';
  import Hydra from './Hydra.vue';
  import Editor from './Editor.vue';
  import LiveEditor from './LiveEditor.vue';
  import examples from '../examples.json';
  import { Mutator } from '../Mutator.js';
  import { Parser } from 'acorn';
  import { describeControls, formatValue, parmSketch, touchParm } from '../Parm.js';
  import { bakeSketch, BEATS, ingest, orphanPrelude, remembers, splitBaked, STEPS } from '../gesture.js';
  import { portal } from 'hydra-synth/src/lib/windows.js';
  import { beatsRuler, createTimeline, fromPairs, secondsRuler, toPairs, trim } from 'strips';
  import { cueOptions, bakeTakes, createRecorder, CUES, cuesInText, firstFree, ingestTakes, measure, paramText, splitTakes } from '../takes.js';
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
    // On the stage: the stage's InAct player, which this view's film panel shows in place of one of
    // its own. The stage hears what runs there and records it, so this view does not.
    player: Object,
  });
  const emit = defineEmits(['hide', 'focusChanged', 'textChanged']);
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
  const nextSketch = ref(typeof props.text === 'string' ? props.text : '');   // an editor opened over a sketch already playing starts with it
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
    applyRate();
  }
  // The show's rate (this view's InAct player, InActorState.setRate) is given to the Hydra the
  // sketches run on: its time goes at the show's rate times the sketch's speed. A stage that takes
  // this view's sketches as they come is told too.
  function applyRate (tell = false) {
    const r = inActState ? inActState.rate : 1;
    const h = renderer();
    if (h) h.rate = r;
    if (tell && !props.stage && props.autoStage) stageChannel.postMessage({ type: 'rate', value: r });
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

  // (a text this view put into the editor itself, commitToEditor, comes back here a moment later:
  // nextSketch is already where it should be, and may have moved on since)
  let echo = null;
  function changed (e, t) {
    if (echo !== null && e === echo) { echo = null; emit('textChanged', nextSketch.value); return; }
    nextSketch.value = e;
    emit('textChanged', e);
    // An undo or redo across a bake (leaveParm, overtaken) lands on the sketch as it was before
    // parm, or on the baked one: that text runs, as it did when it was put there, so the picture
    // follows the editor. (Any other text waits for Mod-Enter, as ever.)
    if (!parmed.value && bakeSides.has(e) && e !== sketch.value) {
      takeLog('undo/redo across a bake: the sketch now in the editor runs');
      setLocalSketch(e, bakeSides.get(e));
    }
  }
  // text -> whether it went to the stage: the two sides of the last few bakes
  const bakeSides = new Map();
  function noteBaked (toStage, ...texts) {
    for (const t of texts) { bakeSides.delete(t); bakeSides.set(t, toStage); }
    while (bakeSides.size > 12) bakeSides.delete(bakeSides.keys().next().value);
  }
  // Texts into the editor as undo steps of their own (editor-commit.js). The last one is what the
  // editor is left showing, so it must be what nextSketch holds.
  const editorRef = ref(null);
  function commitToEditor (...texts) {
    const ed = liveEditorRef.value || editorRef.value;
    if (!ed || !ed.commit) return false;
    echo = texts[texts.length - 1];
    ed.commit(...texts);
    nextTick(() => { echo = null; });
    return true;
  }

  async function sendTargetHydra (evt) {
    // Check if shift key is pressed and we have a previous sketch to morph from
    if (evt && evt.shiftKey && previousSketch.value && previousSketch.value !== nextSketch.value) {
      setLocalSketch(nextSketch.value, false);
      await morphToStage(previousSketch.value, nextSketch.value);
    } else if (parmed.value && !props.stage && (nextSketch.value === parmed.value.source || nextSketch.value === parmed.value.code)) {
      parmToStage();
    } else if (props.autoParm) {
      parmNow(nextSketch.value, { toStage: true });
    } else {
      setLocalSketch(nextSketch.value, true);
    }
  }

  // Send to stage while a sketch is parmed here and its text has not been changed: the parm goes
  // with it. The stage runs the parmed sketch, its knobs are set as they stand here and follow from
  // now on, so the takes a cue plays (and the cycles) are seen there, not only in the monitor.
  function parmToStage () {
    const pm = parmed.value;
    pm.toStage = true;
    stageSketch(pm.code);
    const G = gestures();
    // the stage's knobs exist once it has run the sketch: a moment, then where the knobs are here
    setTimeout(() => {
      if (parmed.value !== pm) return;
      for (const c of pm.controls) {
        const s = window.parm && window.parm.slots.get(c.slot);
        if (s) stageChannel.postMessage({ type: 'parm-set', slot: c.slot, value: s.fn(), touch: false });
        const g = G && G.get(c.slot);
        if (g) toStageGesture({ slot: c.slot, gesture: { values: g.values, steps: g.steps, smooth: g.smooth } });
      }
    }, 300);
    say('on the stage with its knobs: cues and cycles play there too', 5000);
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
  // parm: the knobs let go (what they did is baked and left one undo back in the editor, overtaken),
  // and the next click of the knob icon parms this sketch, not the old one.
  function setLocalSketch (text, toStage = props.autoStage) {
    //console.log("Set Local Sketch to: " + text);
    if (parmed.value && text !== parmed.value.code) {
      overtaken();
      if (window.parm) window.parm.begin();
    }
    sketch.value = text;
    if (props.stage) {
      props.stage(text, { ...sketchInfoRef.value });
      previousSketch.value = text;
      // no monitor Hydra to call evalDone here: this view's recorder hears what this view runs
      if (inActState && inActState.evalDone && renderer()) { hearCues(renderer()); inActState.evalDone(renderer(), text, performance.now()); }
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
    handOn(c);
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
  // Parmed: a click leaves parm, and leaving bakes: the knobs where they stand, the takes and the
  // cycles become the sketch's text (leaveParm). Cmd-Z in the editor is the way back.
  function parm (evt) {
    if (parmed.value) { leaveParm(); return; }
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
  // A parm already running ends first (overtaken); the new code's parm.begin() relabels the knobs.
  // A sketch with baked gestures (gesture.js) is taken apart first: each baked array's place is a
  // constant again with its gesture playing on the knob, and the editor shows the sketch without the block.
  function parmNow (text, { label = 'index', showCode = false, toStage = props.autoStage || props.parmsToStage, prefer = 'block' } = {}) {
    if (parmed.value) overtaken();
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
        if (why === 'captured') unbaked.value.add('a cycle');
        toStageGesture({ slot, gesture: g ? { values: g.values, steps: g.steps, smooth: g.smooth } : null });
      });
      for (const [slot, g] of ing.gestures) { const at = slotNow(slot); if (at !== undefined) G.set(at, g); }
    }
    takes.value = new Map([...tk.takes].map(([n, t]) => [n, { ...t, dur: Math.max(...t.parts.map(p => measure(p.points).dur)) }]));
    textCues.value = cuesInText(source);
    armed.value = armed.value === 0 ? 0 : firstFree(cuesTaken());
    unbaked.value = new Set(); clearUndo();
    shownCue.value = [...takes.value.keys()].sort((a, b) => a - b)[0] || 0;
    drawGraph();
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
    if (clear) { if (G.get(c.slot)) unbaked.value.add('a cycle cleared'); G.set(c.slot, null); gestNote.value = ''; return; }
    if (!c.gest) { gestNote.value = `${c.key}: no gesture here (only a plain Hydra argument can be an array)`; return; }
    gestNote.value = '';
    if (G.state(c.slot) === 'rec') G.stop(c.slot);
    else G.start(c.slot, { beats: gestBeats.value, steps: gestSteps.value, int: c.curve === 'int' });
  }
  watch(gestSteps, steps => { const G = gestures(); if (G && parmed.value) { G.resample(steps); if (parmed.value.controls.some(c => G.get(c.slot))) unbaked.value.add('cycle steps'); } });
  // g with no cell focused goes to the knob last turned; never while something is being typed into
  function gestureKey (e) {
    if (e.code !== 'KeyG' || e.metaKey || e.ctrlKey || e.altKey || e.repeat || !parmed.value || (armed.value === 0 && !lastTouched)) return;
    const t = e.target;
    if (t && t.closest && (t.closest('.parm-cell') || t.closest('input, textarea, select') || t.isContentEditable)) return;
    e.preventDefault();
    toggleGesture(lastTouched, e.shiftKey);
  }
  onMounted(() => { window.addEventListener('keydown', gestureKey); window.addEventListener('keydown', cueKey, true); });
  onBeforeUnmount(() => { window.removeEventListener('keydown', gestureKey); window.removeEventListener('keydown', cueKey, true); if (gestUnwatch) gestUnwatch(); endTake(false); stopTakes(); closeGraph(); if (graphPortal) graphPortal.close(); });

  // ---- takes: knob movements recorded as played and fired by a cue, Option+digit (takes.js; baked for hyv's play library).
  // The strip arms where the next recording goes: `loop` is the gesture above, a number a cue. g starts
  // and ends a take; whatever live knobs move while it runs are in it. A take plays back through the
  // knobs themselves (setKnob), so the cells, the controller and the stage all follow.
  const takes = ref(new Map());        // cue -> { parts: [{ key, slot, points, int }], dur }
  const textCues = ref(new Set());     // cues the sketch registers in its own text: not ours to replace
  const armed = ref(1);                // 0: the loop; 1..10: the cue the next take goes to
  const recording = ref(false);
  // What was recorded, cleared or edited since the parm began and is not in the sketch's text yet.
  // Leaving parm writes it there (leaveParm); with none of it and no knob moved, leaving changes nothing.
  const unbaked = ref(new Set());
  const unbakedText = computed(() => [...unbaked.value].join(', '));
  const parmTip = computed(() => (parmed.value
    ? 'Leave parm: the knobs, takes and cycles are written into the sketch (Cmd-Z in the editor takes that back)'
    : 'Parm: constants to knobs (Shift: stage too, Alt: digit labels, Meta: show code)'));
  // ---- the graph: one cue's take as strips on a timeline (~/hydrastuff/strips), under the editor.
  // It shows the cue last recorded, fired or clicked; the playhead runs when that cue is fired.
  const graphOpen = ref(false);
  const shownCue = ref(0);             // 0: none yet
  const graphEl = ref(null);
  let timeline = null; let headRaf = 0; let drawnCue = 0;
  const graphSel = ref(null);          // the timeline's selection, for the header's buttons
  const graphTool = ref('select');     // 'draw': a plain drag in a strip is the brush (Option+drag is the other of the two)
  function toggleBrush () { graphTool.value = graphTool.value === 'draw' ? 'select' : 'draw'; if (timeline) timeline.setTool(graphTool.value); }
  const graphDelete = () => { if (timeline) timeline.deleteSelection(); };
  const graphCrop = () => { if (timeline) timeline.cropToSelection(); };
  // An edit made in the graph: the timeline has worked out the new strips; they become the take, through the undo
  function graphEdit ({ label, tracks }) {
    const n = shownCue.value; const take = takes.value.get(n);
    if (!take || !parmed.value || recording.value) { drawGraph(); return; }
    const byId = new Map(tracks.map(tr => [tr.id, tr]));
    const parts = take.parts.map(p => ({ ...p, points: toPairs((byId.get(p.key) || { points: [] }).points) })).filter(p => p.points.length >= 2);
    pushUndo();
    stopTakes();
    if (parts.length) { takes.value.set(n, { ...cueOptions(take), parts, dur: Math.max(...parts.map(p => measure(p.points).dur)) }); noteTake(n); } else { takes.value.delete(n); noteTake(n, true); }
    takeLog(`cue ${n}: ${label}; ${parts.length ? describeTake({ parts }) : 'nothing left'}`);
    say(`cue ${n}: ${label} (undo takes it back)`);
    drawGraph();
  }
  function graphTracks () {
    const take = takes.value.get(shownCue.value);
    if (!take || !parmed.value) return [];
    const byKey = new Map(parmed.value.controls.map(c => [c.key, c]));
    return take.parts.map((part) => {
      const c = byKey.get(part.key);
      return { id: part.key, label: c && c.arg ? `${part.key} ${c.arg}` : part.key, points: fromPairs(part.points), int: part.int, min: c && c.min, max: c && c.max };
    });
  }
  function drawGraph () {
    if (!graphOpen.value || !parmed.value) { closeGraph(); return; }
    nextTick(() => {
      if (!graphEl.value || !graphOpen.value) return;
      const fresh = !timeline;
      if (!timeline) timeline = createTimeline(graphEl.value, { onEdit: graphEdit, onSelection: (sl) => { graphSel.value = sl; }, tool: graphTool.value });
      window.hygGraph = timeline;   // the graph last drawn, for the console and for tests
      // the same cue again (an edit, an undo): the zoom and scroll stay where they are
      const shown = takes.value.get(shownCue.value);   // stretched to beats: the ruler counts them
      timeline.setRuler(shown && shown.beats > 0 && shown.dur > 0 ? beatsRuler({ beat: shown.dur / shown.beats }) : secondsRuler());
      timeline.setTracks(graphTracks(), { fit: fresh || drawnCue !== shownCue.value });
      drawnCue = shownCue.value;
    });
  }
  function closeGraph () {
    if (headRaf && timeline) { try { timeline.window.cancelAnimationFrame(headRaf); } catch (e) { /* its window has gone */ } }
    headRaf = 0;
    if (timeline) { timeline.destroy(); timeline = null; }
    graphSel.value = null;
  }
  function showCue (n) {
    if (!takes.value.has(n)) return;
    const same = shownCue.value === n;
    shownCue.value = n;
    if (same) drawGraph();   // the same cue recorded over: the watch below would not see a change
  }
  // The playhead is where the cue's players are in the take: stretched to beats, going round, or
  // not started yet (waiting for its beat). An overdub's players have no cue: by the clock, as recorded.
  function runPlayhead (n) {
    if (!timeline || shownCue.value !== n) return;
    const take = takes.value.get(n); const from = seconds();
    const w = timeline.window;   // the graph's own window: a popup keeps its frames when this page is covered
    if (headRaf) { w.cancelAnimationFrame(headRaf); headRaf = 0; }   // fired again while it runs: from the top
    const step = () => {
      headRaf = 0;
      if (!timeline) return;
      const c = takePlay.cues.get(n); const p = c && c.live.find(q => !q.done);
      let t = seconds() - from;
      if (c && c.due !== null) t = null;
      else if (p) { t = p.phrase && p.phrase.beats ? p.pos : seconds() - p.start; if (p.phrase && p.how && p.how.span && !p.how.count) t %= p.phrase.span; }
      else if (c && (c.live.length || !take)) { timeline.setPlayhead(null); return; }
      if (!take || (t !== null && t > take.dur + 0.05)) { timeline.setPlayhead(null); return; }
      timeline.setPlayhead(t);
      headRaf = w.requestAnimationFrame(step);
    };
    step();
  }
  watch([graphOpen, shownCue], drawGraph);
  // where the graph sits: right under the bar, or at the foot of the window; remembered
  const graphAt = ref(localStorage.getItem('hyg.graphAt') === 'bottom' ? 'bottom' : 'top');
  // Detached: the graph in a window of its own (hyv's portal: a popup, or a box over the page when
  // popups are blocked; keys come back to this page, so g and Option+digit still work from there).
  // The timeline is made again on each move, since it runs on the frames of the window it is in.
  const graphRoot = ref(null);
  let graphPortal = null;
  async function detachGraph () {
    if (graphPortal && !graphPortal.closed) { graphPortal.close(); return; }
    const p = await portal('hyg-cue-graph', { role: 'panel', title: 'Cue graph', width: 1000, height: 240, boxStyle: 'position: fixed; left: 8px; right: 8px; bottom: 8px; z-index: 1500; background: #1c1c1c; border: 1px solid #555; box-sizing: border-box;' });
    if (!p) return;
    graphPortal = p;
    // A window of its own never scrolls: a scrollbar that comes and goes as the window is dragged
    // shorter than the strips takes its width off the graph and gives it back, and the graph jumps.
    // (The stylesheets copied in include Vuetify's `html { overflow-y: scroll }`.)
    if (!p.boxed) {
      p.document.documentElement.style.overflow = 'hidden';
      Object.assign(p.document.body.style, { overflow: 'hidden', margin: '0' });
    }
    p.onClose(() => { graphPortal = null; closeGraph(); graphRoot.value = null; drawGraph(); });
    closeGraph();
    graphRoot.value = p.root;
    drawGraph();
  }
  function flipGraph () {
    graphAt.value = graphAt.value === 'top' ? 'bottom' : 'top';
    try { localStorage.setItem('hyg.graphAt', graphAt.value); } catch (e) { /* private mode: not remembered */ }
  }
  function toggleGraph () {
    graphOpen.value = !graphOpen.value;
    if (!graphOpen.value && graphPortal) graphPortal.close();
    if (graphOpen.value && !takes.value.has(shownCue.value)) shownCue.value = takes.value.has(armed.value) ? armed.value : ([...takes.value.keys()].sort((a, b) => a - b)[0] || 0);
  }
  // ---- undo for the takes: every change to them (a recording, a clear, a bring back) can be stepped
  // back and forward again. Takes are replaced, never changed in place, so a snapshot is the map itself.
  const undoStack = []; const redoStack = [];
  const undoN = ref(0); const redoN = ref(0);
  const snapshot = () => ({ takes: new Map(takes.value), unbaked: new Set(unbaked.value), armed: armed.value });
  const countStacks = () => { undoN.value = undoStack.length; redoN.value = redoStack.length; };
  function pushUndo () {
    undoStack.push(snapshot()); if (undoStack.length > 50) undoStack.shift();
    redoStack.length = 0; countStacks();
  }
  function clearUndo () { undoStack.length = 0; redoStack.length = 0; countStacks(); }
  function stepUndo (from, to, word) {
    if (recording.value || !from.length || !parmed.value) return;
    to.push(snapshot());
    const sn = from.pop();
    stopTakes();
    takes.value = sn.takes; unbaked.value = sn.unbaked; armed.value = sn.armed;
    if (!takes.value.has(shownCue.value)) shownCue.value = takes.value.has(armed.value) ? armed.value : ([...takes.value.keys()].sort((a, b) => a - b)[0] || 0);
    countStacks(); drawGraph();
    takeLog(`${word}: ${[...takes.value].map(([n, t]) => `cue ${n} (${describeTake(t)})`).join('; ') || 'no takes'}`);
    say(`${word}: ${takes.value.size ? 'cues ' + [...takes.value.keys()].sort((a, b) => a - b).join(', ') : 'no takes'}`, 4000);
  }
  const undoTakes = () => stepUndo(undoStack, redoStack, 'undo');
  const redoTakes = () => stepUndo(redoStack, undoStack, 'redo');

  // ---- the buttons beside the strip: rec is g; run and clear act on the cue they name, which is the
  // armed one when it has a take, else the one last recorded, run or clicked
  const targetCue = computed(() => (takes.value.has(armed.value) ? armed.value : takes.value.has(shownCue.value) ? shownCue.value : 0));
  function recButton () {
    if (armed.value === 0 && !lastTouched) { say('turn a knob first: a cycle records the knob last touched', 4000); return; }
    toggleGesture(lastTouched, false);
  }
  function clearCue () {
    const n = targetCue.value;
    if (!n || recording.value) return;
    pushUndo();
    takes.value.delete(n); noteTake(n, true);
    say(`cue ${n}: cleared (undo brings it back)`);
  }
  function noteTake (n, cleared) {
    if (cleared && n === shownCue.value) drawGraph();
    if (cleared) takeLog(`cue ${n}: cleared`);
    const had = unbaked.value.delete(`cue ${n}`);
    if (!cleared) unbaked.value.add(`cue ${n}`);
    else if (!had) unbaked.value.add(`cue ${n} cleared`);
  }
  let recorder = null; let recTimer = null; let noteTimer = null;
  // The takes' clock is sketch time: seconds as the monitor's Hydra counts them, the show's rate
  // times the sketch's speed (which may itself be on a knob). A take is recorded on it and played
  // on it, so it keeps its place against the picture, and baked (where the play library runs on
  // Hydra's `time`) it is what was heard here. It only counts up: a hush() or a clock running
  // backwards does not take it back.
  let sketchT = 0; let sketchAt = performance.now();
  const sketchRate = () => { const h = renderer(); const r = h ? (h.rate ?? 1) * ((h.synth && h.synth.speed) ?? 1) : 1; return isFinite(r) ? Math.abs(r) : 1; };
  const seconds = () => { const now = performance.now(); sketchT += (now - sketchAt) / 1000 * sketchRate(); sketchAt = now; return sketchT; };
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
      if (takes.value.has(n)) { pushUndo(); takes.value.delete(n); noteTake(n, true); say(`cue ${n}: cleared (undo brings it back)`); }
      return;
    }
    if (n !== 0 && textCues.value.has(n) && !takes.value.has(n)) { say(`cue ${n} is the sketch's own (cue(${n}, ...) in its text)`); return; }
    armed.value = n;
    showCue(n);
    if (n === 0) say('cycle: g on a cell records that knob, repeating on the beat grid', 4000);
    else say(takes.value.has(n) ? `cue ${n} armed: g adds to the take that is there (clear it first to start again)` : `cue ${n} armed: g records`, 4000);
  }
  function sampleTake () {
    if (!recorder) return;
    const t = seconds();
    for (const c of liveControls()) {
      const v = knobValue(c);
      if (dub && dub.players.has(c.slot)) {
        if (v === dub.wrote.get(c.slot)) continue;   // where the old take put it: not a hand
        handOn(c);                                   // moved by something with no event of its own
      }
      recorder.sample(t, c.key, v);
    }
  }
  // Overdub: recording onto a cue that has a take plays that take while it records. A knob the old
  // take is playing belongs to the old take until a hand comes on it (a controller, a drag on its
  // cell, the dice); from then on it is the hand's for the rest of the pass and is recorded.
  // what the takes do, in the console (the bar's notes go by quickly): prefix `take:`
  const takeLog = (...a) => console.log('take:', ...a);
  const sinceRec = () => (recorder ? `${(seconds() - recStart).toFixed(2)} s` : '');
  let recStart = 0;
  const describeTake = t => t.parts.map(p => `${p.key} ${measure(p.points).count} pts ${measure(p.points).dur.toFixed(2)} s`).join(', ');
  let dub = null;   // { n, old, players: Map(slot -> player), wrote: Map(slot -> value read back after the take's last write) }
  function handOn (c) {
    if (!dub || !c) return;
    const p = dub.players.get(c.slot);
    if (!p) return;
    try { p.stop(); } catch (e) { /* already ended */ }
    dub.players.delete(c.slot);
    takeLog(`cue ${dub.n}: hand on ${c.key} at ${sinceRec()}, the old take lets go of it`);
  }
  function toggleTake (clear = false) {
    if (!parmed.value) return;
    if (clear && !recording.value) { if (takes.value.has(armed.value)) { pushUndo(); takes.value.delete(armed.value); noteTake(armed.value, true); say(`cue ${armed.value}: cleared (undo brings it back)`); } return; }
    if (recording.value) { endTake(true); return; }
    const live = liveControls();
    if (!live.length) { say('no live knobs in this sketch to record'); return; }
    const old = takes.value.get(armed.value);
    stopTakes();
    recorder = createRecorder();
    recStart = seconds();
    recorder.start(recStart, new Map(live.map(c => [c.key, knobValue(c)])));
    recording.value = true;
    takeLog(old ? `cue ${armed.value}: overdub starts over ${describeTake(old)}` : `cue ${armed.value}: recording starts (${live.length} live knobs)`);
    if (old) {
      dub = { n: armed.value, old, players: new Map(), wrote: new Map(live.map(c => [c.slot, knobValue(c)])) };
      fireTake(armed.value, dub);
    }
    recTimer = setInterval(sampleTake, 16);
    say(old ? `adding to cue ${armed.value}: it plays, turn knobs to add or redo them, g ends` : `recording cue ${armed.value}: turn knobs, g ends`, 0);
  }
  function endTake (keep) {
    if (!recorder) return;
    sampleTake();
    const take = recorder.end(seconds());
    recorder = null; recording.value = false;
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    const over = dub; dub = null;
    if (over) stopTakes();
    if (!keep || !parmed.value) return;
    if (!take.parts.length) { takeLog('ended: no knob moved'); say(over ? `cue ${over.n}: nothing added, no knob moved` : 'nothing recorded: no knob moved'); return; }
    const n = armed.value;
    const byKey = new Map(parmed.value.controls.map(c => [c.key, c]));
    let parts = take.parts.filter(p => byKey.has(p.key)).map(p => ({ ...p, slot: byKey.get(p.key).slot, int: byKey.get(p.key).curve === 'int' }));
    let added = '';
    if (over && over.n === n) {
      // the old take's knobs stay; a knob the hand took keeps its old movement up to the touch and has the new from there
      const fresh = new Map(parts.map(p => [p.key, p]));
      const redone = []; const kept = over.old.parts.map((o) => {
        const p = fresh.get(o.key);
        if (!p) return o;
        fresh.delete(o.key); redone.push(o.key);
        const touch = p.points.length > 2 ? p.points[2] : 0;
        const before = trim(fromPairs(o.points), 0, touch).filter(q => q.t < touch);
        return { ...p, points: toPairs([...before, ...fromPairs(p.points).slice(1)]) };
      });
      added = [fresh.size ? `added ${[...fresh.keys()].join(', ')}` : '', redone.length ? `redid ${redone.join(', ')}` : ''].filter(Boolean).join('; ');
      parts = [...kept, ...fresh.values()];
    }
    const dur = Math.max(...parts.map(p => measure(p.points).dur));
    const points = parts.reduce((sum, p) => sum + measure(p.points).count, 0);
    pushUndo();
    takes.value.set(n, { ...cueOptions(takes.value.get(n)), parts, dur });   // recorded over: the cue keeps how it plays
    takeLog(`cue ${n}: ${added || 'recorded'}; ${describeTake({ parts })}`);
    noteTake(n);
    showCue(n);
    say(added ? `cue ${n}: ${added}; now ${dur.toFixed(1)} s on ${parts.map(p => p.key).join(', ')} (undo takes it back)` : `cue ${n}: ${dur.toFixed(1)} s, ${points} points on ${parts.map(p => p.key).join(', ')} (Option+${n % 10} plays it)`, 8000);
    if (!added) armed.value = firstFree(cuesTaken(), n);   // after an overdub the cue stays armed: another pass adds more
  }
  // Playback while parmed: one player to a knob on this window's clock, written through setKnob
  const hydraClock = () => (window.parm && window.parm.clock ? window.parm.clock() : { bpm: 60, beat: seconds(), live: false });
  const takePlay = createPlay({ now: seconds, bpm: () => hydraClock().bpm, beat: () => hydraClock().beat, warn: (...a) => console.warn('take:', ...a) });
  // a take's cue started (or was stopped by a press): live notes it with the sketch that is up, as it does a sketch's own cue
  takePlay.onCue((n) => { if (inActState && inActState.cueDone) inActState.cueDone(n); });
  const cued = new Map();              // cue -> the take its players were set up for (a changed take is set up again)
  const going = ref(new Map());        // cue -> 'waiting' | 'playing', for the strip
  function noteGoing () {
    const now = new Map();
    for (const n of takePlay.cues.keys()) { const st = takePlay.state(n); if (st) now.set(n, st); }
    const was = going.value;
    if (now.size !== was.size || [...now].some(([n, st]) => was.get(n) !== st)) going.value = now;
  }
  const takeParams = new Map();   // slot -> param (so a second take on a knob takes over from the first)
  let takeTimer = null;
  function stopTakes () {
    takePlay.reset(); takeParams.clear(); cued.clear(); noteGoing();
    if (takeTimer) { clearInterval(takeTimer); takeTimer = null; }
  }
  // A cue pressed. Its take plays through the play library's own cue, so loop, beats and quant here
  // are the baked sketch's exactly: a looping cue pressed again stops, a quantised one waits for its beat.
  function fireTake (n, into = null) {
    const take = takes.value.get(n);
    if (!take || !parmed.value) return false;
    if (into) startPlays(take, into);
    else {
      setUpCue(n, take);
      const was = takePlay.state(n);
      takePlay.press(n);
      const st = takePlay.state(n);
      const how = Object.entries(cueOptions(take)).map(([k, v]) => `${k} ${v}`).join(', ');
      takeLog(`cue ${n}: ${was && take.loop ? 'stopped' : st === 'waiting' ? `waiting for beat ${takePlay.cues.get(n).due}` : 'run'} (${describeTake(take)}${how ? '; ' + how : ''})`);
      if (st === 'waiting') say(`cue ${n}: starts on the beat`, 2000);
    }
    noteGoing();
    showCue(n);
    nextTick(() => nextTick(() => runPlayhead(n)));
    runTakeTimer();
    return true;
  }
  function startPlays (take, into) {
    for (const part of take.parts) {
      const c = parmed.value.controls.find(k => k.slot === part.slot);
      if (!c) continue;
      if (!takeParams.has(c.slot)) takeParams.set(c.slot, takePlay.param());
      let last;
      const player = takePlay.play(takePlay.series(part.points), takeParams.get(c.slot), (v) => {
        const w = part.int ? Math.round(v) : v;
        if (w !== last) { last = w; setKnob(c, w); if (into) into.wrote.set(c.slot, knobValue(c)); }
        return w;
      });
      if (into) into.players.set(c.slot, player);
    }
  }
  // ---- how a cue plays: loop, stretched to beats, started on the beat. Changes go through undo like any other.
  // They are in the graph's header and are the settings of the cue shown there.
  const targetTake = computed(() => takes.value.get(targetCue.value) || null);
  const shownTake = computed(() => takes.value.get(shownCue.value) || null);
  const beatsNow = () => { const t = shownTake.value; return t ? (t.dur * hydraClock().bpm / 60).toFixed(1) : '0'; };   // as recorded, at the tempo now
  const launchOf = t => (t && t.quant === 'song' ? 'song' : !t || !(t.quant > 0) ? 'now' : t.quant === 1 ? 'beat' : 'bar');
  function setCue (change) {
    const n = shownCue.value; const take = takes.value.get(n);
    if (!take || recording.value) return;
    const next = { ...take, ...change };
    if (next.quant !== 'song' && next.quant > 1) next.quant = next.beats > 0 ? next.beats : 4;   // a bar is the cue's own length in beats, or four
    pushUndo();
    stopTakes();
    takes.value.set(n, next); noteTake(n);
    const o = cueOptions(next);
    takeLog(`cue ${n}: now ${Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') : 'plays once, as recorded, at once'}`);
    if (n === shownCue.value) drawGraph();
  }
  const setLaunch = v => setCue({ quant: v === 'song' ? 'song' : v === 'beat' ? 1 : v === 'bar' ? 4 : 0 });
  // The song started or stopped (MIDI Start / Stop, from whatever is sending clock): the cues set to
  // start with the song do, from the top, and their loops end with it.
  function songEvent (ev) {
    if (ev.type === 'tempo') return;
    takeLog(`song ${ev.type}${ev.source ? ' from ' + ev.source : ''}${ev.bpm ? ` at ${ev.bpm.toFixed(1)} bpm` : ''}`);
    if ((ev.type !== 'start' && ev.type !== 'stop') || !parmed.value || recording.value) return;
    const mine = [...takes.value].filter(([, t]) => t.quant === 'song');
    if (!mine.length) return;
    for (const [n, take] of mine) setUpCue(n, take);
    takePlay.song(ev.type);
    noteGoing();
    if (ev.type === 'start') { const n = mine.some(([k]) => k === shownCue.value) ? shownCue.value : mine[0][0]; showCue(n); nextTick(() => nextTick(() => runPlayhead(n))); runTakeTimer(); }
  }
  // (a cue defined again stops what it had going, so a take changed while it plays, in the graph
  // say, starts again from the top with the change in it)
  function setUpCue (n, take) {
    if (cued.get(n) === take) return;
    const going = cued.has(n) && takePlay.state(n) === 'playing';
    takePlay.cue(n, () => startPlays(take, null), cueOptions(take)); cued.set(n, take);
    if (going) takePlay.press(n, { immediate: true });
  }
  function runTakeTimer () {
    if (!takeTimer) takeTimer = setInterval(() => { takePlay.tick(); noteGoing(); if (!takePlay.players.size && !going.value.size) { clearInterval(takeTimer); takeTimer = null; } }, 16);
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
  const cueClass = n => ({ armed: armed.value === n, filled: takes.value.has(n), theirs: textCues.value.has(n) && !takes.value.has(n), rec: recording.value && armed.value === n, going: going.value.get(n) === 'playing', waiting: going.value.get(n) === 'waiting' });
  // A click with the other finger (right-click) on a cue's button runs it and leaves the arming alone; so does a double-click, which arms it on the way: a take plays, the sketch's own cue goes the way its key does
  function runCue (n, evt) {
    if (recording.value || (evt && evt.shiftKey)) return;
    if (takes.value.has(n)) { fireTake(n); return; }
    if (textCues.value.has(n)) document.dispatchEvent(new KeyboardEvent('keydown', { code: `Digit${n % 10}`, key: String(n % 10), altKey: true, bubbles: true, cancelable: true }));
  }
  const cueTitle = (n) => {
    const t = takes.value.get(n);
    if (t) return `cue ${n}: ${t.dur.toFixed(1)} s on ${t.parts.map(p => p.key).join(', ')}. Option+${n % 10} or a right-click plays it; click arms it (g then adds to it); Shift-click clears it`;
    if (textCues.value.has(n)) return `cue ${n}: the sketch's own. Option+${n % 10} or a right-click runs it`;
    return `cue ${n}: empty. Click arms it; g records`;
  };
  let touchUnlisten = null; let songUnlisten = null; let cueUnlisten = null;
  // Cues from MIDI notes (pads, a sequencer's cue track): channel 16, note 36 = cue 1, or a note of the cue's own.
  const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = t => (t && Number.isInteger(t.note) ? `${t.channel ? t.channel + ':' : ''}${NOTES[t.note % 12]}${Math.floor(t.note / 12) - 1}` : '');   // middle C (60) is C4, so 36 reads C2; some sequencers call it C1
  const learning = ref(0);             // the cue waiting for its note
  // The note button: bind the cue to the next note that arrives, from any port and channel; with a note bound, unbind
  function learnNote () {
    const n = shownCue.value; const take = takes.value.get(n); const C = window.midi && window.midi.cues;
    if (!take || !C || recording.value) return;
    if (learning.value) { C.learn(null); learning.value = 0; say(''); return; }
    if (Number.isInteger(take.note)) { setCue({ note: undefined, channel: undefined }); say(`cue ${n}: its note is let go (channel 16, note ${35 + n} still fires it)`, 5000); return; }
    learning.value = n;
    say(`cue ${n}: play the note that should fire it`, 0);
    C.learn((from) => {
      learning.value = 0;
      if (shownCue.value !== n || !takes.value.has(n)) return;
      setCue({ note: from.note, channel: from.channel });
      say(`cue ${n}: fired by ${noteName(from)}${from.port ? ' (heard on ' + from.port + ')' : ''}`, 6000);
    });
  }
  // Notes reach a take of this parm session here. A sketch's own cues are its Hydra's, and each
  // Hydra hears the notes itself (Hydra.vue attaches it to the controller), here and on the stage.
  function noteCue (n, from) {
    if (!parmed.value || !takes.value.has(n) || recording.value) return;
    takeLog(`cue ${n}: note ${from.note}${from.port ? ' from ' + from.port : ''}`);
    fireTake(n);
  }
  function watchTouches () {
    if (!songUnlisten && window.midi && window.midi.clock) songUnlisten = window.midi.clock.on(songEvent);
    if (!cueUnlisten && window.midi && window.midi.cues) {
      cueUnlisten = window.midi.cues.on(noteCue);
      // a cue bound to a note of its own (the strip's note button): that note fires it, on its channel
      window.midi.cues.bind((ch, note) => (parmed.value ? [...takes.value].filter(([, t]) => t.note === note && (!t.channel || t.channel === ch)).map(([n]) => n) : []));
    }
    if (touchUnlisten || !window.midi) return;
    touchUnlisten = window.midi.onEvent((ev) => {
      if (ev.type !== 'cc' || !parmed.value || !window.parm) return;
      const slot = window.parm.slotOf(ev);
      const c = slot !== undefined && parmed.value.controls.find(k => k.slot === slot);
      if (c) { lastTouched = c; handOn(c); }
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
    set: (c, v) => { handOn(c); setKnob(c, v, true); },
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
    endTake(true);
    const G = gestures();
    if (gestUnwatch) { gestUnwatch(); gestUnwatch = null; }
    if (G) G.clear();
    toStageGesture({ clear: true });
    lastTouched = null; gestNote.value = '';
    endTake(false); stopTakes();
    takes.value = new Map(); textCues.value = new Set();
    unbaked.value = new Set(); clearUndo();
    closeGraph();
    if (graphPortal) graphPortal.close();
    parmed.value = null;
    if (parmUnlisten) { parmUnlisten(); parmUnlisten = null; }
  }
  // Live (the InAct panel's record of what came up) kept the parmed code for this session: it gets
  // the sketch the session came to in its place, so going back to it there is going back to a
  // sketch, with its takes in it and the cues fired under it (InActorState.rewriteLive)
  function liveResult (code, text) {
    if (inActState && inActState.rewriteLive) inActState.rewriteLive(code, text);
  }
  // A knob that is not where the sketch's text has it
  const knobMoved = (c) => {
    const s = window.parm && window.parm.slots.get(c.slot);
    return !!s && formatValue(s.fn(), c.curve) !== formatValue(s.init, c.curve);
  };
  // The parmed sketch as text, with what was done to it: the knobs where they stand (one that was
  // not moved keeps its constant as written), the takes and the cycles. null when nothing was done:
  // no knob moved, nothing recorded, cleared or edited. Then the sketch as it came in is the text,
  // to the letter, so going into parm and out again never rewrites one.
  function bakedText () {
    if (!parmed.value) return null;
    const G = gestures();
    const { source, controls, orphans } = parmed.value;
    if (G) for (const c of controls) if (G.state(c.slot) === 'rec') G.stop(c.slot);   // a capture still running: what it has is the loop
    endTake(true);
    if (!unbaked.value.size && !controls.some(knobMoved)) return null;
    const valueText = (c) => { const v = knobValue(c); return v === undefined ? undefined : formatValue(v, c.curve); };
    // a knob with takes becomes a param the cues play into (takes.js); a take wins over a gesture on the same knob
    const byKey = new Map(controls.map(c => [c.key, c]));
    const tk = bakeTakes(takes.value, key => valueText(byKey.get(key)), source);
    const paramOf = tk ? tk.paramOf : new Map();
    const placeText = c => (paramOf.has(c.key) ? paramText(paramOf.get(c.key), c) : knobMoved(c) ? valueText(c) : undefined);
    const baked = bakeSketch(source, controls, placeText, (c) => (G && !paramOf.has(c.key) ? G.get(c.slot) : undefined), orphans);
    for (const w of baked.warnings) console.warn('bake:', w);
    let text = baked.text;
    if (tk) {
      // after a takes block the sketch came in with and kept as written, so this one's cues are the later ones
      const old = splitTakes(text);
      text = old ? `${text.slice(0, old.end)}${tk.block}\n\n${text.slice(old.end)}` : `${tk.block}\n\n${text}`;
    }
    return text;
  }
  // Leaving parm (the knob icon, `done`): it bakes. The baked sketch goes into the editor as one
  // step of its history, with the sketch as it was before parm the step under it, so one Cmd-Z
  // there takes the parm's work back (and a redo brings it again). Text typed into the editor
  // while parmed is what that undo returns to instead.
  function leaveParm () {
    const pm = parmed.value;
    if (!pm) return;
    const what = [...unbaked.value];
    const baked = bakedText();
    const text = baked ?? pm.original;
    if (baked === null) liveResult(pm.code, text);
    const toStage = props.autoStage || pm.toStage;
    const shown = nextSketch.value;
    nextSketch.value = text;
    releaseParm(text);
    if (baked === null) return;
    liveResult(pm.code, text);
    takeLog(`left parm, baked${what.length ? ': ' + what.join(', ') : ' the knobs'} (undo in the editor takes it back)`);
    noteBaked(toStage, pm.original, text);
    if (shown === pm.source || shown === pm.code) commitToEditor(pm.original, text); else commitToEditor(text);
  }
  // Another sketch takes the monitor while one is parmed (random, InAct, a run of edited text, a
  // re-parm): the parm ends, and what was done in it is not lost: the baked sketch is put into the
  // editor's history just under the text the editor goes on to show, one undo back.
  function overtaken () {
    const what = [...unbaked.value];
    const pm = parmed.value;
    const toStage = props.autoStage || pm.toStage;
    const baked = bakedText();
    dropParm();
    liveResult(pm.code, baked ?? pm.original);
    if (baked === null) return;
    noteBaked(toStage, baked);
    takeLog(`parm ended by another sketch, baked${what.length ? ': ' + what.join(', ') : ' the knobs'} (one undo back in the editor)`);
    commitToEditor(baked, nextSketch.value);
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
    // A cue from a recording, at the moment it started when recorded. It goes where the key would:
    // a take of a parm session plays here; else the sketch's own cue, in the monitor and (when
    // sketches go to the stage as they come) on the stage.
    state.pressCue = (n) => {
      if (parmed.value && takes.value.has(n)) { fireTake(n); return; }
      const h = renderer();
      if (h && h.playLib) h.playLib.press(n, { immediate: true });
      if (!props.stage && props.autoStage) stageChannel.postMessage({ type: 'cue', n, immediate: true });
    };
    state.onRate = () => applyRate(true);
    applyRate();
  }
  // The InAct recorder hears the cues of every Hydra this view runs sketches on
  const cueHeard = new WeakSet();
  function hearCues (h) {
    if (!h || !h.playLib || !h.playLib.onCue || cueHeard.has(h)) return;
    cueHeard.add(h);
    h.playLib.onCue((n) => { if (inActState && inActState.cueDone) inActState.cueDone(n); });
  }

  function evalDone (hydraRenderer, text, timeB4) {
    console.log(`evalDone ${timeB4}`);
    hearCues(hydraRenderer);
    if (inActState) inActState.evalDone(hydraRenderer, text, timeB4);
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
      <!-- one line: this view's own icons, then the record/play controls beside them (they drop to
           a line of their own only where there is no room, as in a narrow editor beside its monitor) -->
      <div class="ev-bar">
      <v-container fluid><v-row class="ga-1">
        <v-tooltip location="bottom" max-width="300" text="Load Random Example (Alt: Generate Code)">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidShuffle v-bind="tooltipProps" @click="randomHydra" />
          </template>
        </v-tooltip>
        <v-tooltip location="bottom" max-width="300" text="Mutate Current Code (Shift: stage too, Meta: change a transform). Parmed: turns a knob, no recompile (Shift: the same knob again)">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidDiceD6 v-bind="tooltipProps" @click="mutate" />
          </template>
        </v-tooltip>
        <v-tooltip location="bottom" max-width="300" :text="parmTip">
          <template #activator="{ props: tooltipProps }">
            <IMdiKnob v-bind="tooltipProps" @click="parm" />
          </template>
        </v-tooltip>
        <!-- On the stage (live) the monitor is the stage, so Send has no meaning. The recorder stays: the stage
             panel's InActor hears everything the stage runs, this one only what this view runs (a dub) -->
        <v-tooltip v-if="!stage" location="bottom" text="Send to Stage">
          <template #activator="{ props: tooltipProps }">
            <ICarbonSendActionUsage v-bind="tooltipProps" @click="sendTargetHydra" />
          </template>
        </v-tooltip>
        <v-tooltip location="bottom" text="Record/Play Controls">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidFilm v-bind="tooltipProps" @click="toggleFilm" />
          </template>
        </v-tooltip>
      </v-row>
      </v-container>
      <InActorPanel
        source="editor"
        :hidden="!filmOpen"
        :player="props.player"
        :report-in-actor-state="reportInActorState"
        :script="sketch"
        :update-script="updater"
      />
      </div>

      {{ title }}
    </td></tr></tbody></table>
  <!-- the bar is anchored to this zone, so the graph can sit right under it (top) or at the foot of the window (bottom) -->
  <div class="parm-zone">
  <Teleport :disabled="!graphRoot" :to="graphRoot || 'body'">
    <div v-if="parmed && graphOpen" class="take-graph" :class="graphRoot ? 'detached' : graphAt">
      <div class="take-graph-head">
        {{ shownCue && takes.has(shownCue) ? `cue ${shownCue}` : 'no take yet: g records one' }}
        <button v-if="!graphRoot" :title="graphAt === 'top' ? 'Move the graph to the bottom' : 'Move the graph up under the bar'" @click="flipGraph">{{ graphAt === 'top' ? 'to bottom' : 'to top' }}</button>
        <button :title="graphRoot ? 'Back into the editor' : 'The graph in a window of its own'" @click="detachGraph">{{ graphRoot ? 'attach' : 'detach' }}</button>
        <span v-if="shownTake" class="take-graph-set">
          <button :class="{ on: shownTake.loop }" :disabled="recording" :title="`Cue ${shownCue} goes round until it is pressed again (every knob together, over the take's whole length)`" @click="setCue({ loop: !shownTake.loop })">loop</button>
          <label :title="`Stretch cue ${shownCue} to a number of beats; it then follows bpm. As recorded it is ${beatsNow()} beats at the tempo now`">fit <select :value="shownTake.beats || 0" :disabled="recording" @change="setCue({ beats: +$event.target.value })"><option :value="0">free</option><option v-for="b in BEATS" :key="b" :value="b">{{ b }}</option></select></label>
          <label :title="`When cue ${shownCue} starts after it is pressed: at once, on the next beat, on the next bar (a multiple of its own length in beats; four when it is free), or song: by itself when the song starts (a MIDI Start from whatever sends clock), stopping with it`">start <select :value="launchOf(shownTake)" :disabled="recording" @change="setLaunch($event.target.value)"><option value="now">now</option><option value="beat">beat</option><option value="bar">bar</option><option value="song">song</option></select></label>
          <button :class="{ on: learning === shownCue || noteName(shownTake) }" :disabled="recording" :title="noteName(shownTake) ? `Cue ${shownCue} is fired by ${noteName(shownTake)} (channel:note). Click to let the note go` : `Bind cue ${shownCue} to a MIDI note: click, then play the note (any port, any channel). It can be one already in the song. Without one, channel 16 note ${35 + shownCue} fires it`" @click="learnNote">{{ learning === shownCue ? 'play it…' : noteName(shownTake) || 'note' }}</button>
        </span>
        <span class="take-graph-edit">
          <button :class="{ on: graphTool === 'draw' }" title="The brush: a drag in a strip draws the curve, replacing what was under the stroke. Off: a drag selects, and Option+drag draws" @click="toggleBrush">draw</button>
          <button :disabled="!graphSel" :title="graphSel && graphSel.ids ? 'Flatten the selected stretch of this knob: its value holds across it, the other knobs stay in step (Delete)' : 'Cut the selected time out of every knob: what follows moves up (Delete)'" @click="graphDelete">{{ graphSel && graphSel.ids ? 'flatten' : 'cut out' }}</button>
          <button :disabled="!graphSel" title="Keep only the selected stretch of time, in every knob" @click="graphCrop">crop</button>
          <button :disabled="!undoN || recording" title="Undo the last change to the takes" @click="undoTakes">undo</button>
          <button :disabled="!redoN || recording" title="Redo" @click="redoTakes">redo</button>
          <span class="take-graph-hint">drag: select (ruler = every knob) · Option+drag: draw · drag a point: move it · drag up or down in a selection: raise or lower it · drag a strip's bar: slide it · drag the take's ends: trim</span>
        </span>
      </div>
      <div ref="graphEl" />
    </div>
  </Teleport>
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
    <Editor v-else ref="editorRef" :limit="limit" :parm="parmHooks" :text="nextSketch" @text-changed="changed" />
  </div>
    <span v-if="parmed" class="parm-actions">
      <span v-if="gestNote" class="parm-note">{{ gestNote }}</span>
      <span class="cue-strip">
        <button class="cue" :class="{ armed: armed === 0 }" title="Cycle: g on a cell (or after turning a knob) records that one knob for a set number of beats; it then repeats on the beat grid and bakes as a plain Hydra array, which stock Hydra plays" @click="arm(0)">cycle</button>
        <button v-for="n in CUES" :key="n" class="cue" :class="cueClass(n)" :title="cueTitle(n)" @click="arm(n, $event)" @contextmenu.prevent="runCue(n)" @dblclick="runCue(n, $event)">{{ n % 10 }}</button>
      </span>
      <span class="cue-acts">
        <button :class="{ rec: recording }" :title="recording ? 'End the recording (g)' : armed === 0 ? 'Record the knob last touched as a cycle (g)' : `Record a take to cue ${armed} (g): turn knobs, then stop`" @click="recButton">{{ recording ? 'stop' : 'rec' }}</button>
        <button :disabled="!targetCue || recording" :title="targetCue ? `Play cue ${targetCue} (Option+${targetCue % 10})` : 'No take to play yet'" @click="runCue(targetCue)">{{ targetTake && targetTake.loop && going.has(targetCue) ? 'stop' : 'run' }}{{ targetCue ? ' ' + targetCue % 10 : '' }}</button>
        <button :disabled="!targetCue || recording" :title="targetCue ? `Clear cue ${targetCue}; undo brings it back` : 'No take to clear'" @click="clearCue">clear{{ targetCue ? ' ' + targetCue % 10 : '' }}</button>
        <button :disabled="!undoN || recording" title="Undo the last change to the takes" @click="undoTakes">undo</button>
        <button :disabled="!redoN || recording" title="Redo" @click="redoTakes">redo</button>
      </span>
      <template v-if="armed === 0">
        <label title="Length of the next cycle in beats (g on a cell records one)">beats <select v-model.number="gestBeats"><option v-for="b in BEATS" :key="b" :value="b">{{ b }}</option></select></label>
        <label title="Array steps per beat in the baked gesture">steps <select v-model.number="gestSteps"><option v-for="n in STEPS" :key="n" :value="n">{{ n }}</option></select></label>
      </template>
      <button :class="{ on: graphOpen }" title="The cue editor: the take of the last cue recorded, fired or clicked as a graph over time, with how it plays (loop, fit, start, note)" @click="toggleGraph">graph</button>
      <button :title="unbaked.size ? `Leave parm and write into the sketch: ${unbakedText}, and the knobs where they stand. Cmd-Z in the editor takes it back` : 'Leave parm: knobs that were moved are written into the sketch (Cmd-Z in the editor takes that back); with nothing changed the sketch stays as written'" @click="leaveParm">done</button>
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
.ev-bar { display: flex; flex-wrap: wrap; align-items: center; }
.ev-bar > .v-container { width: auto; max-width: 100%; margin: 0; flex: 0 1 auto; }
.ev-bar > .v-container + .v-container { padding-left: 0; margin-left: 18px; }   /* the film icon is wider than its box: clear of the open icon */
.parm-actions { position: absolute; top: 2px; right: 6px; z-index: 6; font: 12px monospace; }   /* above the live editor (5), or CodeMirror takes the clicks */
.parm-actions label { background: #333; color: #ddd; padding: 0 4px; margin-left: 4px; }
.parm-actions select { font: inherit; color: #ddd; background: #333; border: 1px solid #666; }
.parm-note { background: #333; color: #fc6; padding: 0 6px; }
.parm-actions button { font: inherit; background: #333; color: #ddd; border: 1px solid #666; padding: 0 6px; margin-left: 4px; }
.parm-actions button:disabled { color: #666; border-color: #444; }
.parm-actions .cue-acts { margin: 0 4px; }
.parm-actions .cue-acts button { margin-left: 1px; }
.parm-actions .cue-acts button.rec { background: #f33; border-color: #f33; color: #fff; }
.parm-actions button.on { background: #6cf; border-color: #6cf; color: #111; }
/* the graph of a take: comes down under the editor */
.parm-zone { position: relative; }
.take-graph { background: #1c1c1c; border-top: 1px solid #555; position: relative; z-index: 6; }
.take-graph-head { font: 12px monospace; color: #ddd; background: #333; padding: 2px 8px; height: 20px; }
.take-graph-head button { font: inherit; background: #333; color: #aaa; border: 1px solid #666; padding: 0 6px; margin-left: 8px; }
.take-graph-head button.on { background: #6cf; border-color: #6cf; color: #111; }
.take-graph-head button:disabled { color: #555; border-color: #444; }
.take-graph-set { margin-left: 12px; }
.take-graph-set button { margin-left: 2px; }
.take-graph-set label { margin-left: 6px; color: #aaa; }
.take-graph-set select { font: inherit; background: #333; color: #ddd; border: 1px solid #666; }
.take-graph-edit { margin-left: 16px; }
.take-graph-edit button { margin-left: 2px; }
.take-graph-hint { color: #777; margin-left: 12px; white-space: nowrap; }
.take-graph-head { white-space: nowrap; overflow: hidden; }
.take-graph.detached { border-top: 0; }
.take-graph.top { padding-top: 20px; }   /* the parm bar lies over this row, so the header's own buttons are clear of it */
.take-graph.bottom { position: fixed; left: 0; right: 0; bottom: 0; z-index: 20; }
.editorview.live .parm-zone { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.editorview.live .take-graph.bottom { position: relative; order: 9; }
/* the cue strip: where the next recording goes (armed), what is there (filled; theirs = the sketch's own) */
.cue-strip { margin-left: 4px; }
.parm-actions .cue-strip button.cue { margin-left: 1px; padding: 0 5px; color: #888; border-color: #555; }
.parm-actions .cue-strip button.cue.filled { color: #111; background: #6cf; border-color: #6cf; }
.parm-actions .cue-strip button.cue.going { box-shadow: inset 0 -3px 0 #3c6; }      /* playing (a loop going round) */
.parm-actions .cue-strip button.cue.waiting { box-shadow: inset 0 -3px 0 #fc6; }    /* pressed, waiting for its beat */
.parm-actions .cue-strip button.cue.theirs { color: #6cf; border-style: dashed; }
.parm-actions .cue-strip button.cue.armed { box-shadow: 0 0 0 2px #fc6; color: #fff; }
.parm-actions .cue-strip button.cue.filled.armed { color: #111; box-shadow: 0 0 0 2px #f93; }   /* a take is there: g adds to it */
.parm-actions .cue-strip button.cue.rec { background: #f33; border-color: #f33; color: #fff; animation: cue-rec 0.8s steps(2) infinite; }
@keyframes cue-rec { 50% { opacity: 0.45; } }
/* On the stage: the icon row on a dark strip at the top left, the live editor filling the rest of the picture */
.editorview.live { position: absolute; inset: 0; z-index: 5; display: flex; flex-direction: column; }
.editorview.live > table { background: rgba(0, 0, 0, 0.55); color: #fff; width: fit-content; border-radius: 0 0 6px 0; }
.editorview.live .editor-wrap { flex: 1; min-height: 0; }
.parm-actions { z-index: 7; }
</style>

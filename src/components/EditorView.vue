<script setup lang="ts">

  import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
  import Hyground from './Hyground.vue';
  import Hydra from './Hydra.vue';
  import Editor from './Editor.vue';
  import LiveEditor from './LiveEditor.vue';
  import examples from '../examples.json';
  import { Mutator } from '../Mutator.js';
  import { morphSteps } from '../morph-steps.js';
  import { describeControls, formatValue, isParmed, parmSketch, touchParm } from '../Parm.js';
  import { bakeSketch, BEATS, ingest, orphanPrelude, remembers, splitBaked, STEPS } from '../gesture.js';
  import { portal } from 'hydra-synth/src/lib/windows.js';
  import { beatsRuler, createTimeline, fromPairs, secondsRuler, toPairs, trim } from 'strips';
  import { cueOptions, bakeTakes, createRecorder, CUES, cuesInText, firstFree, formatPoints, ingestTakes, measure, paramText, readTakes, splitTakes, thinPoints, writeTakes } from '../takes.js';
  import { createPlay } from 'hydra-synth/extensions/play';
  import InActorPanel from './InActorPanel.vue';
  import { RandomHydra } from '../RandomHydra.js';
  import { useAppStore } from '@/stores/app';
  import { pageLedger } from '../ledger.js';
  import { agentEditor } from '../suite-agent.js';

  const props = defineProps({
    index: Number,
    showVid: Boolean,
    limit: Boolean,
    autoStage: Boolean,    // every sketch shown in the monitor goes to the stage too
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
    // In the sketch bank: the sketch this editor's monitor was showing when the bank's window was
    // last open, shown again when it is made (not sent to the stage); `shown` is emitted as it changes
    shown: String,
    // On the stage: the stage's InAct player, which this view's film panel shows in place of one of
    // its own. The stage hears what runs there and records it, so this view does not.
    player: Object,
  });
  const emit = defineEmits(['hide', 'focusChanged', 'textChanged', 'shown']);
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

  const sketch = ref(typeof props.shown === 'string' ? props.shown : '');
  // what the monitor shows is remembered by the bank; not a parmed sketch's code, which is nothing without its knobs
  watch(sketch, t => { if (!isParmed(t)) emit('shown', t); });
  const nextSketch = ref(typeof props.text === 'string' ? props.text : '');   // an editor opened over a sketch already playing starts with it
  const title = ref('');
  const mutator = new Mutator;
  const filmOpen = ref(false);
  const sketchInfoRef = ref({});
  const previousSketch = ref(''); // Track the previous sketch sent to stage


  let hydraRenderer;
  let hydraCanvas;

  // The monitor draws with what the stage draws with, so it shows what the stage will: WebGPU on
  // the page's one shared device unless the stage is on WebGL (its settings box, or a machine with
  // no WebGPU). With no stage in this page it is WebGPU where there is any. A change makes the
  // monitor's Hydra again.
  const monDevice = ref(null);
  const monReady = ref(false);
  const monKey = ref(0);
  async function monBackend () {
    let dev = null;
    if (useAppStore().stageGpu !== false) {
      try { dev = await (await import('hydra-synth/extensions/vertex/webgpu')).getSharedDevice(); } catch (err) { dev = null; }
    }
    if (monReady.value && dev === monDevice.value) return;
    monDevice.value = dev; monReady.value = true; monKey.value++;
    console.log(`monitor: ${dev ? 'WebGPU' : 'WebGL'}`);
  }
  watch(() => useAppStore().stageGpu, monBackend, { immediate: true });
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

  // Claude, inside the HYG Suite app (suite-agent.js): this editor's text read, written as one undo
  // step and marked as Claude's for a moment, and run as Send runs it
  const agentGone = agentEditor({
    live: !!props.live,
    index: () => props.index,
    text: () => nextSketch.value,
    running: () => sketch.value,
    set (text) {
      nextSketch.value = text;
      const done = commitToEditor(text);
      const ed = liveEditorRef.value || editorRef.value;
      if (ed && ed.markAi) ed.markAi();
      return done;
    },
    run: () => sendTargetHydra(),
  });
  onBeforeUnmount(agentGone);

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
      morphToStage(previousSketch.value, nextSketch.value);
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
    stopMorph();     // a morph under way is over: this is what the stage shows now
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

  // Shift-Send: the stage steps from the sketch last sent to this one (morph-steps.js) in 1.5 s,
  // by the clock, a late step left out. One sketch with other numbers glides whole; two single
  // chains are lined up; anything else is a plain send, with the reason said. The monitor and the
  // editor show the sketch as written from the start; the steps go to the stage alone, marked
  // `step` so its live log keeps only the sketch arrived at. (Until 2026-12-14 this was nine steps
  // of every number in the text, shown in the editor as they went, and the stage had a Morph box
  // of its own that did the same to whatever arrived.)
  let morphTimer = null; let morphAt = '';   // the step on the stage while a morph runs
  function stopMorph () { if (morphTimer) { clearInterval(morphTimer); morphTimer = null; } }
  function morphToStage (fromSketch, toSketch) {
    const from = morphTimer && morphAt ? morphAt : fromSketch;   // one under way: from where it stands
    stopMorph();
    const m = morphSteps(from, toSketch, 30);
    if (!m.steps.length) {
      if (m.why) { console.log(`morph: a plain send (${m.why})`); say(`no morph: ${m.why}`, 4000); }
      stageSketch(toSketch);
      return;
    }
    console.log(`morph: ${m.steps.length} steps by ${m.how}`);
    const info = { ...sketchInfoRef.value, key: false };
    const steps = m.steps; const began = performance.now(); const STEP = 50;
    let shown = -1;
    previousSketch.value = toSketch;
    morphTimer = setInterval(() => {
      const due = Math.floor((performance.now() - began) / STEP);
      if (due < steps.length) {
        if (due !== shown) { shown = due; morphAt = steps[due]; sendToStage(steps[due], { ...info, step: true }); }
      } else {
        stopMorph(); morphAt = '';
        sendToStage(toSketch, info);           // the sketch as written
      }
    }, STEP / 2);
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
  // stage too (so does the Send icon's latch). Alt: labels by the literal's
  // first digit (osc5) instead of argument position (osc1). Meta: show the parmed sketch in
  // the editor.
  // Parmed: a click leaves parm, and leaving bakes: the knobs where they stand, the takes and the
  // cycles become the sketch's text (leaveParm). Cmd-Z in the editor is the way back.
  function parm (evt) {
    if (latchPressed) { latchPressed = false; return; }   // the click that ends a long press
    if (parmed.value) { if (latched.value) setLatch(false); leaveParm(); return; }
    const text = nextSketch.value || sketch.value;
    const opts = {
      label: evt.altKey ? 'digit' : 'index',
      showCode: evt.metaKey,
      toStage: evt.shiftKey || props.autoStage,
    };
    // A baked block changed by hand since this page wrote it, and the page still has what it wrote:
    // which one is meant is the person's call. (With nothing remembered the text is all there is,
    // and the automatic ways in, Auto Parm and the dice, take the text as it stands too.)
    const baked = splitBaked(text);
    if (baked && baked.edited && remembers(baked.hash)) { edited.value = { text, opts }; return; }
    parmNow(text, opts);
  }
  // The latch: a long press on the knob icon holds parm down. It is the auto parm preference (`prefs.autoParm`, once a box in
  // settings, now only here): while it is on, a sketch that is run or pulled in is parmed as it arrives (what the
  // one before did is baked, one undo back), so the knobs stay under the hands between changes. A
  // click still leaves parm, and lets the latch go with it: one press is always the way out.
  const prefs = useAppStore().prefs;
  const latched = computed(() => !!prefs.autoParm);
  function setLatch (on) {
    prefs.autoParm = !!on;
    takeLog(on ? 'parm latched: what runs next is parmed on arrival' : 'parm latch off');
  }
  const LATCH_MS = 500;
  let latchTimer = null; let latchPressed = false;
  function parmDown (evt) {
    if (evt.button) return;
    latchPressed = false;
    clearTimeout(latchTimer);
    latchTimer = setTimeout(() => {
      latchTimer = null; latchPressed = true;
      const on = !latched.value;
      setLatch(on);
      say(on ? 'parm latched: it stays on through a run or a new sketch (click the knob to leave)' : 'parm latch off', 4000);
      if (on && !parmed.value) parm({ altKey: evt.altKey, metaKey: evt.metaKey, shiftKey: evt.shiftKey });
    }, LATCH_MS);
  }
  // released early or slid off: a plain click, or nothing. (After a long press the click that follows is swallowed in parm.)
  function parmUp () { clearTimeout(latchTimer); latchTimer = null; }
  function parmOff () { parmUp(); latchPressed = false; }
  // The same latch on the Send icon: a long press holds send to stage down. It is the auto stage
  // preference (`prefs.autoStage`, once a box in settings): while it is on, whatever lands in a
  // monitor of the editor bank goes to the stage too, parms included. A click still sends, as ever;
  // another long press lets the latch go.
  const stageLatched = computed(() => !!prefs.autoStage);
  let sendTimer = null; let sendPressed = false;
  function sendDown (evt) {
    if (evt.button) return;
    sendPressed = false;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(() => {
      sendTimer = null; sendPressed = true;
      const on = !stageLatched.value;
      prefs.autoStage = on;
      console.log(on ? 'stage: send latched, what lands in a monitor goes to the stage too' : 'stage: send latch off');
      say(on ? 'send latched: what lands in a monitor goes to the stage too (long press again: off)' : 'send latch off', 4000);
      if (on) sendTargetHydra({});     // and what is here now goes, as the press of a Send does
    }, LATCH_MS);
  }
  function sendUp () { clearTimeout(sendTimer); sendTimer = null; }
  function sendOff () { sendUp(); sendPressed = false; }
  function sendClick (evt) {
    if (sendPressed) { sendPressed = false; return; }   // the click that ends a long press
    sendTargetHydra(evt);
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
  function parmNow (text, { label = 'index', showCode = false, toStage = props.autoStage, prefer = 'block' } = {}) {
    if (parmed.value) overtaken();
    textGraph.value = false;   // the graph, if it was open on the text, is parm's from here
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
    startPass();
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
  onBeforeUnmount(() => { window.removeEventListener('keydown', gestureKey); window.removeEventListener('keydown', cueKey, true); if (gestUnwatch) gestUnwatch(); if (knobWait) clearInterval(knobWait); endTake(false); stopTakes(); closeGraph(); if (graphPortal) graphPortal.close(); });

  // ---- takes: knob movements recorded as played and fired by a cue, Option+digit (takes.js; baked for hyv's play library).
  // The strip arms where the next recording goes: `loop` is the gesture above, a number a cue. g starts
  // and ends a take; whatever live knobs move while it runs are in it. A take plays back through the
  // knobs themselves (setKnob), so the cells, the controller and the stage all follow.
  const takes = ref(new Map());        // cue -> { parts: [{ key, slot, points, int }], dur }
  const textCues = ref(new Set());     // cues the sketch registers in its own text: not ours to replace
  const armed = ref(1);                // 0: the loop; 1..10: the cue the next take goes to
  // The cues being recorded now. Several can run at once: g starts and ends the armed one and another
  // can be armed meanwhile; cue 0, the pass, runs beside them from when the sketch is parmed.
  const recCues = ref(new Set());
  const recording = computed(() => [...recCues.value].some(n => n !== 0));   // a numbered cue is recording
  const recArmed = computed(() => armed.value !== 0 && recCues.value.has(armed.value));
  // What was recorded, cleared or edited since the parm began and is not in the sketch's text yet.
  // Leaving parm writes it there (leaveParm); with none of it and no knob moved, leaving changes nothing.
  const unbaked = ref(new Set());
  const unbakedText = computed(() => [...unbaked.value].join(', '));
  const parmTip = computed(() => (parmed.value
    ? `Leave parm: the knobs, takes and cycles are written into the sketch (Cmd-Z in the editor takes that back)${latched.value ? '. Latched: the click lets the latch go too' : '. Hold: latch parm on'}`
    : `Parm: constants to knobs (Shift: stage too, Alt: digit labels, Meta: show code). Hold: latch it on, so a run or a new sketch is parmed on arrival${latched.value ? ' (latched now; hold again to let go)' : ''}`));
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
    if (take && textGraph.value && !parmed.value) {
      const byId = new Map(tracks.map(tr => [tr.id, tr]));
      const parts = take.parts.map(p => ({ ...p, points: toPairs((byId.get(p.key) || { points: [] }).points) })).filter(p => p.points.length >= 2);
      const next = new Map(takes.value); next.set(n, { ...take, parts });
      writeGraphText(next, `cue ${n}: ${label}`);
      return;
    }
    if (!take || !parmed.value || (n && recs.has(n))) { drawGraph(); return; }
    // the pass still running over cue 0: an edit ends it first (kept, since cue 0 is there); if that
    // changed the take, the strips drawn were the old ones and the edit is to be made again
    if (n === 0 && recs.has(0)) {
      endTake(true, 0);
      if (takes.value.get(0) !== take) { drawGraph(); say('the pass was still running: it is in cue 0 now. Make the edit again', 6000); return; }
    }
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
    if (take && textGraph.value && !parmed.value) return take.parts.map(part => ({ id: part.key, label: part.param, points: fromPairs(part.points) }));
    if (!take || !parmed.value) return [];
    const byKey = new Map(parmed.value.controls.map(c => [c.key, c]));
    return take.parts.map((part) => {
      const c = byKey.get(part.key);
      return { id: part.key, label: c && c.arg ? `${part.key} ${c.arg}` : part.key, points: fromPairs(part.points), int: part.int, min: c && c.min, max: c && c.max };
    });
  }
  function drawGraph () {
    if (!graphOpen.value || !(parmed.value || textGraph.value)) { closeGraph(); return; }
    nextTick(() => {
      if (!graphEl.value || !graphOpen.value) return;
      const fresh = !timeline;
      if (!timeline) timeline = createTimeline(graphEl.value, { onDraw: ms => pageLedger().add('strips graph', ms), onEdit: graphEdit, onSelection: (sl) => { graphSel.value = sl; }, tool: graphTool.value });
      window.hygGraph = timeline;   // the graph last drawn, for the console and for tests
      // the same cue again (an edit, an undo): the zoom and scroll stay where they are
      const shown = takes.value.get(shownCue.value);   // stretched to beats: the ruler counts them
      timeline.setRuler(shown && shown.beats > 0 && shown.dur > 0 ? beatsRuler({ beat: shown.dur / shown.beats }) : secondsRuler());
      timeline.setTracks(graphTracks(), { fit: fresh || drawnCue !== shownCue.value });
      drawnCue = shownCue.value;
      // a cue already going when the graph comes up has its head
      if (textGraph.value && !parmed.value) runTextPlayhead();
      else if (parmed.value && !headRaf && takePlay.state(shownCue.value) === 'playing') runPlayhead(shownCue.value);
    });
  }
  function closeGraph () {
    if (headRaf && timeline) { try { timeline.window.cancelAnimationFrame(headRaf); } catch (e) { /* its window has gone */ } }
    headRaf = 0;
    if (timeline) { timeline.destroy(); timeline = null; }
    graphSel.value = null;
  }
  // The same for the graph with no parm: the cue is the sketch's own, played by the Hydra it runs
  // in, so the place is read from that Hydra's players, on its time. Not started by a press: it
  // looks every frame while the graph is open on the text, so a cue a show pressed, or one that
  // was already going when the graph opened, has its head too.
  function runTextPlayhead () {
    if (!timeline || headRaf) return;
    const w = timeline.window;
    const step = () => {
      headRaf = 0;
      if (!timeline) return;
      if (!textGraph.value || parmed.value) { timeline.setPlayhead(null); return; }
      const n = shownCue.value; const h = renderer(); const lib = h && h.playLib;
      const take = takes.value.get(n); const c = lib && lib.cues.get(n); const p = c && c.live && c.live.find(q => !q.done);
      let t = null;
      if (p) {
        t = p.phrase && p.phrase.beats ? p.pos : ((h.synth && h.synth.time) || 0) - p.start;
        if (p.phrase && p.how && p.how.span && !p.how.count) t %= p.phrase.span;
      }
      timeline.setPlayhead(take && t !== null && t >= 0 && t <= take.dur + 0.05 ? t : null);
      headRaf = w.requestAnimationFrame(step);
    };
    step();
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

  // ---- the graph with no parm: the takes a sketch has in its text (its takes block), read from
  // the text and written back into it. Nothing is parmed: no knob is taken, the text stays text.
  // An edit is one step of the editor's own history (Cmd-Z there takes it back) and the sketch
  // runs again with it, so the cue's key plays it as edited. Recording is parm's.
  const textGraph = ref(false);
  const hasTakesBlock = computed(() => !parmed.value && !!splitTakes(nextSketch.value || ''));
  const cueList = computed(() => [...takes.value.keys()].sort((a, b) => a - b));
  function openTextGraph () {
    if (parmed.value) return;
    const read = readTakes(nextSketch.value || '');
    if (!read || !read.size) { say(read ? 'the takes block has no cue to show' : 'the takes block was changed by hand into something the graph cannot read: it stays as text', 6000); return; }
    takes.value = read;
    if (!read.has(shownCue.value)) shownCue.value = [...read.keys()].sort((a, b) => a - b)[0];
    textGraph.value = true; graphOpen.value = true;
    drawGraph();
  }
  function closeTextGraph () {
    if (!textGraph.value) return;
    textGraph.value = false;
    if (!parmed.value) { graphOpen.value = false; takes.value = new Map(); closeGraph(); if (graphPortal) graphPortal.close(); }
  }
  const toggleTextGraph = () => (textGraph.value ? closeTextGraph() : openTextGraph());
  function writeGraphText (next, label) {
    const text = writeTakes(nextSketch.value || '', next);
    if (text === null) { say('the takes block no longer reads: nothing written', 6000); drawGraph(); return; }
    takes.value = readTakes(text) || new Map();
    if (text !== nextSketch.value) {
      // live gets the edit as a new entry: the presses it has for the sketch as it was go with it
      const from = nextSketch.value; const keep = [...takes.value.keys()];
      if (props.autoStage && !props.stage) stageChannel.postMessage({ type: 'live-carry', from, to: text, keep });
      const live = liveState();
      const carried = live && live.carryCues ? live.carryCues(from, text, keep) : 0;
      if (carried) takeLog(`live: ${carried} cue ${carried === 1 ? 'press goes' : 'presses go'} with the edited sketch`);
      nextSketch.value = text;
      commitToEditor(text);
      setLocalSketch(text);
      takeLog(`${label} (written into the sketch; Cmd-Z in the editor takes it back)`);
      say(`${label} (Cmd-Z in the editor takes it back)`);
    }
    if (!takes.value.size && !graphPortal) { closeTextGraph(); return; }
    if (takes.value.size && !takes.value.has(shownCue.value)) shownCue.value = cueList.value[0];
    drawGraph();
  }
  // the text changed under the graph (typing, an undo, another sketch): the graph follows it. With
  // no cues there it closes, unless it is in a window of its own: that stays, blank, for the next
  // sketch that has some (a window that came and went with every sketch would be no window at all)
  function followText (text) {
    if (!textGraph.value || parmed.value) return;
    const read = readTakes(text || '');
    if (!read || !read.size) {
      if (graphPortal) { takes.value = new Map(); drawGraph(); } else closeTextGraph();
      return;
    }
    takes.value = read;
    if (!read.has(shownCue.value)) shownCue.value = [...read.keys()].sort((a, b) => a - b)[0];
    drawGraph();
  }
  watch(nextSketch, followText);
  // where the graph sits: right under the bar, or at the foot of the window; remembered
  const graphAt = ref(localStorage.getItem('hyg.graphAt') === 'bottom' ? 'bottom' : 'top');
  // Detached: the graph in a window of its own (hyv's portal: a popup, or a box over the page when
  // popups are blocked; keys come back to this page, so g and Option+digit still work from there).
  // The timeline is made again on each move, since it runs on the frames of the window it is in.
  const graphRoot = ref(null);
  let graphPortal = null;
  async function detachGraph () {
    if (graphPortal && !graphPortal.closed) { graphPortal.close(); return; }
    const p = await portal('hyg-cue-graph', { role: 'panel', title: 'Cue graph', width: 1000, height: 240, minInnerHeight: 110, boxStyle: 'position: fixed; left: 8px; right: 8px; bottom: 8px; z-index: 1500; background: #1c1c1c; border: 1px solid #555; box-sizing: border-box;' });
    if (!p) return;
    graphPortal = p;
    // A window of its own never scrolls: a scrollbar that comes and goes as the window is dragged
    // shorter than the strips takes its width off the graph and gives it back, and the graph jumps.
    // (The stylesheets copied in include Vuetify's `html { overflow-y: scroll }`.)
    if (!p.boxed) {
      p.document.documentElement.style.overflow = 'hidden';
      Object.assign(p.document.body.style, { overflow: 'hidden', margin: '0' });
    }
    p.onClose(() => { graphPortal = null; closeGraph(); graphRoot.value = null; drawGraph(); followText(nextSketch.value); });   // (back in the page, a graph with no cues to show closes)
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
  // (null: none. 0 is a cue, the pass; armed 0 is the cycle, which is not one)
  const targetCue = computed(() => (armed.value !== 0 && takes.value.has(armed.value) ? armed.value : takes.value.has(shownCue.value) ? shownCue.value : null));
  const cueKeyName = n => (n < 10 ? `Option+${n}` : `Shift+Option+${n - 10}`);
  function recButton () {
    if (armed.value === 0 && !lastTouched) { say('turn a knob first: a cycle records the knob last touched', 4000); return; }
    toggleGesture(lastTouched, false);
  }
  function clearCue () {
    const n = targetCue.value;
    if (n === null || (n && recs.has(n))) return;
    if (n === 0) endTake(false, 0);   // a pass being added to it goes with it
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
  const recs = new Map();   // cue -> { n, recorder, start, dub }, the recordings running
  let recTimer = null; let noteTimer = null;
  function noteRecs () {
    recCues.value = new Set(recs.keys());
    if (recs.size && !recTimer) recTimer = setInterval(sampleTake, 16);
    else if (!recs.size && recTimer) { clearInterval(recTimer); recTimer = null; }
  }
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
    if (n !== 0 && evt && evt.shiftKey) {
      if (takes.value.has(n) && !recs.has(n)) { pushUndo(); takes.value.delete(n); noteTake(n, true); say(`cue ${n}: cleared (undo brings it back)`); }
      return;
    }
    if (n !== 0 && textCues.value.has(n) && !takes.value.has(n)) { say(`cue ${n} is the sketch's own (cue(${n}, ...) in its text)`); return; }
    armed.value = n;
    showCue(n);
    if (n === 0) say('cycle: g on a cell records that knob, repeating on the beat grid', 4000);
    else if (recs.has(n)) say(`cue ${n} is recording: g ends it`, 4000);
    else say(takes.value.has(n) ? `cue ${n} armed: g adds to the take that is there (clear it first to start again)` : `cue ${n} armed: g records${recording.value ? ' it beside what is recording now' : ''}`, 4000);
  }
  // Every recording running hears every live knob. A numbered cue records hands: a knob another cue
  // is playing is not in it until a hand comes on it. Cue 0, the pass, records what the knob did,
  // whoever moved it, so a cue pressed during the pass is in it as plain movement.
  const played = new Map();   // slot -> the value a take's player last left there
  function sampleTake () {
    if (!recs.size) return;
    const t = seconds();
    for (const c of liveControls()) {
      const v = knobValue(c);
      if (played.has(c.slot) && played.get(c.slot) !== v) played.delete(c.slot);   // moved since: no longer a player's
      for (const r of recs.values()) {
        if (r.dub && r.dub.players.has(c.slot)) {
          if (v === r.dub.wrote.get(c.slot)) continue;   // where the old take put it: not a hand
          handOn(c, r);                                  // moved by something with no event of its own
        } else if (r.n !== 0 && played.has(c.slot)) continue;
        r.recorder.sample(t, c.key, v);
      }
    }
  }
  // Overdub: recording onto a cue that has a take plays that take while it records. A knob the old
  // take is playing belongs to the old take until a hand comes on it (a controller, a drag on its
  // cell, the dice); from then on it is the hand's for the rest of the pass and is recorded.
  // what the takes do, in the console (the bar's notes go by quickly): prefix `take:`
  const takeLog = (...a) => console.log('take:', ...a);
  const sinceRec = r => `${(seconds() - r.start).toFixed(2)} s`;
  const describeTake = t => t.parts.map(p => `${p.key} ${measure(p.points).count} pts ${measure(p.points).dur.toFixed(2)} s`).join(', ');
  const cueName = n => (n ? `cue ${n}` : 'cue 0 (the pass)');
  // a recording's dub: { n, old, players: Map(slot -> player), wrote: Map(slot -> value read back after the take's last write) }
  function handOn (c, only = null) {
    if (!c) return;
    for (const r of only ? [only] : [...recs.values()]) {
      const p = r.dub && r.dub.players.get(c.slot);
      if (!p) continue;
      try { p.stop(); } catch (e) { /* already ended */ }
      r.dub.players.delete(c.slot);
      takeLog(`${cueName(r.n)}: hand on ${c.key} at ${sinceRec(r)}, the old take lets go of it`);
    }
  }
  function toggleTake (clear = false) {
    if (!parmed.value) return;
    const n = armed.value;
    if (clear && !recs.has(n)) { if (takes.value.has(n)) { pushUndo(); takes.value.delete(n); noteTake(n, true); say(`cue ${n}: cleared (undo brings it back)`); } return; }
    if (recs.has(n)) { endTake(true, n); return; }
    startTake(n);
  }
  // A recording onto cue n begins; whatever else is recording or playing goes on.
  // (the pass, cue 0, is an overdub only from the top: started any other way, cue 0 is not playing
  // and the pass is a new one, which takes cue 0's place if it is kept)
  function startTake (n, over = n !== 0) {
    const live = liveControls();
    if (!live.length) { if (n) say('no live knobs in this sketch to record'); return false; }
    const old = over ? takes.value.get(n) : undefined;
    const r = { n, recorder: createRecorder(), start: seconds(), dub: null };
    r.recorder.start(r.start, new Map(live.map(c => [c.key, knobValue(c)])));
    recs.set(n, r);
    takeLog(old ? `${cueName(n)}: overdub starts over ${describeTake(old)}` : `${cueName(n)}: recording starts (${live.length} live knobs)`);
    if (old) {
      r.dub = { n, old, players: new Map(), wrote: new Map(live.map(c => [c.slot, knobValue(c)])) };
      fireTake(n, r.dub);
    }
    noteRecs();
    if (n) say(old ? `adding to cue ${n}: it plays, turn knobs to add or redo them, g ends` : `recording cue ${n}: turn knobs, g ends`, 0);
    return true;
  }
  // End one recording (`only`, a cue number) or all of them. With all, the pass goes into cue 0
  // only when it was an overdub of it (from the top); a pass nobody asked to keep is let go.
  function endTake (keep, only) {
    const list = only === undefined ? [...recs.values()] : recs.has(only) ? [recs.get(only)] : [];
    if (!list.length) return;
    sampleTake();
    for (const r of list) endOne(r, keep && (only !== undefined || r.n !== 0 || !!r.dub));
    noteRecs();
  }
  // what a knob's steps may be thinned by in the pass: a four-hundredth of its range (a count or a log knob: not at all)
  const thinBy = c => (c && c.curve !== 'int' && c.curve !== 'log' && isFinite(c.min) && isFinite(c.max) ? Math.abs(c.max - c.min) / 400 : 0);
  const bakedSize = parts => parts.reduce((sum, p) => sum + formatPoints(p.points, p.int).length, 0);
  function endOne (r, keep) {
    const take = r.recorder.end(seconds());
    recs.delete(r.n);
    const over = r.dub; const n = r.n;
    if (over) for (const p of over.players.values()) { try { p.stop(); } catch (e) { /* already ended */ } }
    if (!keep || !parmed.value) { if (n === 0 && parmed.value && take.parts.length) takeLog('the pass ended, not kept'); return; }
    if (!take.parts.length) { takeLog(`${cueName(n)}: ended, no knob moved`); say(over ? `cue ${n}: nothing added, no knob moved` : 'nothing recorded: no knob moved'); return; }
    const byKey = new Map(parmed.value.controls.map(c => [c.key, c]));
    let parts = take.parts.filter(p => byKey.has(p.key)).map(p => ({ ...p, slot: byKey.get(p.key).slot, int: byKey.get(p.key).curve === 'int' }));
    if (n === 0) parts = parts.map(p => ({ ...p, points: thinPoints(p.points, thinBy(byKey.get(p.key))) }));
    let added = '';
    const base = over && takes.value.get(n);   // as it is now: it may have been edited since the overdub began
    if (base) {
      // the old take's knobs stay; a knob the hand took keeps its old movement up to the touch and has the new from there
      const fresh = new Map(parts.map(p => [p.key, p]));
      const redone = []; const kept = base.parts.map((o) => {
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
    takeLog(`${cueName(n)}: ${added || 'recorded'}; ${describeTake({ parts })}`);
    noteTake(n);
    showCue(n);
    const size = `${points} points, about ${(bakedSize(parts) / 1000).toFixed(1)} KB of text when written`;
    if (n === 0) say(`cue 0: ${added ? added + '; now ' : ''}${dur.toFixed(1)} s on ${parts.map(p => p.key).join(', ')}; ${size}. Trim it in the graph; Option+0 plays it`, 10000);
    else say(added ? `cue ${n}: ${added}; now ${dur.toFixed(1)} s on ${parts.map(p => p.key).join(', ')} (undo takes it back)` : `cue ${n}: ${dur.toFixed(1)} s, ${points} points on ${parts.map(p => p.key).join(', ')} (Option+${n} plays it)`, 8000);
    if (n && !added && armed.value === n) armed.value = firstFree(cuesTaken(), n);   // after an overdub the cue stays armed: another pass adds more
  }

  // ---- cue 0, the pass: every live knob from the sketch's start, recorded without being asked.
  // It begins when the sketch is parmed (and again at `top`) and is nothing until it is kept: the
  // `0` on the strip ends it and makes it cue 0's take, to be trimmed in the graph. Cue 0 is then
  // a cue like the others: it plays when it is asked to (Option+0, a right-click on 0, a press a
  // show recorded), has loop, fit and start, and is baked as cue(0, ...). A sketch that is just
  // run does not play it: the knobs are where they stood. A new pass kept takes cue 0's place;
  // from the top (`top`) cue 0 plays and the pass is an overdub of it, a knob a hand (or another
  // cue) comes on being the new pass's from there.
  let knobWait = null;
  function whenKnobs (fn) {
    const pm = parmed.value; let tries = 0;
    if (knobWait) clearInterval(knobWait);
    // the knobs are there once the sketch has run (the ones inside arrow functions at its first frame)
    knobWait = setInterval(() => {
      if (parmed.value !== pm) { clearInterval(knobWait); knobWait = null; return; }
      const live = liveControls();
      if (++tries < 40 && live.some(c => knobValue(c) === undefined)) return;
      clearInterval(knobWait); knobWait = null;
      fn();
    }, 50);
  }
  const startPass = (over = false) => whenKnobs(() => { if (!recs.has(0)) startTake(0, over); });
  function passButton (evt) {
    if (!parmed.value) return;
    if (evt && evt.shiftKey) {
      endTake(false, 0);
      if (takes.value.has(0)) { pushUndo(); takes.value.delete(0); noteTake(0, true); say('cue 0: cleared (undo brings it back); `top` starts a new pass'); }
      return;
    }
    const r = recs.get(0);
    if (r && !r.dub && !r.recorder.any()) { say('cue 0: nothing to keep yet, no knob has moved since the pass began', 4000); return; }
    if (r) endTake(true, 0);
    if (takes.value.has(0)) { graphOpen.value = true; showCue(0); if (!r) say('cue 0: the pass as kept. Option+0 or a right-click plays it; `top` starts the sketch again with it playing, and a knob you touch is recorded over it from there', 6000); return; }
    say('no pass running: `top` starts the sketch again, and a pass with it', 5000);
  }
  // From the top: the sketch starts again as a new instance (hush, time 0) with cue 0 as it now is
  // playing, and a new pass records over it.
  function fromTop () {
    const pm = parmed.value;
    if (!pm) return;
    endTake(true);
    stopTakes();
    const h = renderer();
    if (h) {
      try { h.synth.hush(); } catch (e) { console.warn('take: no hush here', e); }
      Promise.resolve(h.eval(pm.code)).catch(err => console.error('Hydra eval error:', err));
    }
    if (pm.toStage && !props.stage) sendToStage(pm.code, { ...sketchInfoRef.value, key: true });
    takeLog(`from the top: the sketch starts again${takes.value.has(0) ? ' with cue 0 playing' : ''}, a new pass with it`);
    say(takes.value.has(0) ? 'from the top: cue 0 plays, a knob you touch is recorded over it; `0` keeps the pass' : 'from the top: a new pass; `0` keeps it', 6000);
    startPass(true);
  }
  // Playback while parmed: one player to a knob on this window's clock, written through setKnob
  const hydraClock = () => (window.parm && window.parm.clock ? window.parm.clock() : { bpm: 60, beat: seconds(), live: false });
  const takePlay = createPlay({ now: seconds, bpm: () => hydraClock().bpm, beat: () => hydraClock().beat, warn: (...a) => console.warn('take:', ...a) });
  // a take's cue started (or was stopped by a press): live notes it with the sketch that is up, as it does a sketch's own cue
  takePlay.onCue((n) => { const st = liveState(); if (st && st.cueDone) st.cueDone(n); });
  // Whose live this view's sketches are in: its own panel's player, or on the stage the stage's
  // (the panel there is a view of that player and reports no state of its own)
  const liveState = () => inActState || (props.player && props.player.state) || null;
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
    takePlay.reset(); takeParams.clear(); cued.clear(); played.clear(); noteGoing();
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
        if (w !== last) { last = w; setKnob(c, w); const now = knobValue(c); played.set(c.slot, now); if (into) into.wrote.set(c.slot, now); }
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
    if (textGraph.value && !parmed.value) {
      const all = new Map(takes.value); all.set(n, next);
      const o = cueOptions(next);
      writeGraphText(all, `cue ${n}: now ${Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') : 'plays once, as recorded, at once'}`);
      return;
    }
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
    const n = +m[1] + (e.shiftKey ? 10 : 0);   // Option+0..9 are cues 0..9 (0 the pass), with Shift 10..19
    if (n === 0 && parmed.value && !takes.value.has(0)) {
      e.preventDefault(); e.stopPropagation();
      say(recs.has(0) ? 'no cue 0 yet: the pass is still recording, 0 keeps it' : 'no cue 0: `top` starts a pass, 0 keeps it', 5000);
      return;
    }
    if (parmed.value && takes.value.has(n)) {
      e.preventDefault(); e.stopPropagation();
      fireTake(n);
      return;
    }
    if (!cuesInText(sketch.value).has(n)) return;
    e.preventDefault();   // not a character for the editor
    if (!props.stage) stageChannel.postMessage({ type: 'cue', n });
  }
  const cueClass = n => ({ armed: armed.value === n, filled: takes.value.has(n), theirs: textCues.value.has(n) && !takes.value.has(n), rec: recCues.value.has(n), going: going.value.get(n) === 'playing', waiting: going.value.get(n) === 'waiting' });
  // A click with the other finger (right-click) on a cue's button runs it and leaves the arming alone; so does a double-click, which arms it on the way: a take plays, the sketch's own cue goes the way its key does
  function runCue (n, evt) {
    if (n === null || (n && recs.has(n)) || (evt && evt.shiftKey)) return;
    if (takes.value.has(n)) { fireTake(n); return; }
    if (n === 0) { say(recs.has(0) ? 'no cue 0 yet: the pass is still recording, 0 keeps it' : 'no cue 0: `top` starts a pass, 0 keeps it', 5000); return; }
    if (n && textCues.value.has(n)) document.dispatchEvent(new KeyboardEvent('keydown', { code: `Digit${n % 10}`, key: String(n % 10), altKey: true, shiftKey: n >= 10, bubbles: true, cancelable: true }));
  }
  const passTitle = computed(() => {
    const t = takes.value.get(0); const on = recCues.value.has(0);
    if (t) return `Cue 0, the pass: ${t.dur.toFixed(1)} s on ${t.parts.map(p => p.key).join(', ')}. Option+0 or a right-click plays it, like any cue. ${on ? 'A pass is being recorded: click keeps it' + (recs.get(0) && recs.get(0).dub ? ', added to this one' : ', in this one\'s place') : 'Click shows it in the graph'}. top: the sketch from the start with it playing. Shift-click clears it`;
    return on ? 'Cue 0, the pass: every knob is being recorded from the sketch\'s start, without being asked. Click keeps it as cue 0, to trim in the graph and write into the sketch; it then plays on request (Option+0), like any cue. Never clicked, leaving parm writes only where the knobs stand (with keep on, the pass too) and puts the other of the two one undo back' : 'Cue 0, the pass: none running. top starts the sketch again, and a pass with it';
  });
  const cueTitle = (n) => {
    const t = takes.value.get(n);
    if (t) return `cue ${n}: ${t.dur.toFixed(1)} s on ${t.parts.map(p => p.key).join(', ')}. Option+${n} or a right-click plays it; click arms it (g then adds to it); Shift-click clears it`;
    if (textCues.value.has(n)) return `cue ${n}: the sketch's own. Option+${n} or a right-click runs it`;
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
    gestureState: (c) => { if ([...recs.values()].some(r => r.n !== 0 && r.recorder.moved(c.key))) return 'rec'; const G = gestures(); return G ? G.state(c.slot) : null; },
    shown: (c) => { const G = gestures(); return G ? G.value(c.slot) : undefined; },
    // the takes block is not in the text while parmed: a line in its place says what the knobs hold
    takes: () => {
      const ns = [...takes.value.keys()].sort((a, b) => a - b);
      if (!ns.length) return recs.has(0) && recs.get(0).recorder.any() ? 'the pass is recording (0 keeps it)' : '';
      const series = [...takes.value.values()].reduce((sum, t) => sum + t.parts.length, 0);
      return `${ns.length === 1 ? 'cue' : 'cues'} ${ns.join(', ')} \u00b7 ${series} series`;
    },
    openTakes: () => { graphOpen.value = true; if (!takes.value.has(shownCue.value)) shownCue.value = [...takes.value.keys()].sort((a, b) => a - b)[0] || 0; else drawGraph(); },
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
    if (knobWait) { clearInterval(knobWait); knobWait = null; }
    takes.value = new Map(); textCues.value = new Set();
    unbaked.value = new Set(); clearUndo();
    closeGraph();
    // a graph in a window of its own outlives the parm: it goes on showing the sketch's text
    if (graphPortal && graphOpen.value) { textGraph.value = true; nextTick(() => followText(nextSketch.value)); } else if (graphPortal) graphPortal.close();
    parmed.value = null;
    if (parmUnlisten) { parmUnlisten(); parmUnlisten = null; }
  }
  // Live (the InAct panel's record of what came up) kept the parmed code for this session: it gets
  // the sketch the session came to in its place, so going back to it there is going back to a
  // sketch, with its takes in it and the cues fired under it (InActorState.rewriteLive)
  // Live is what was on screen, so it has the knobs as they were played whether or not anyone
  // kept the pass: when the session ends with a pass that was not kept by hand (lastPass), live
  // gets the sketch with it as cue 0 and a press of cue 0 as the sketch comes up, so going back
  // to it there, or taking it into the show, plays what happened. The presses of this session's
  // other takes go from that entry: what they did to the knobs is in the pass already, and
  // pressed again they would take the knobs from it.
  // The stage has a live of its own, in its own window: when the parmed code went there too, it is told the same.
  function liveResult (code, text, mine = [], toStage = false) {
    const pass = lastPass;
    const live = pass ? (pass.kept ? text : pass.text) : text;
    if (toStage && !props.stage) stageChannel.postMessage({ type: 'live-rewrite', from: code, to: live, pass: !!pass, drop: mine });
    const inActState = liveState();
    if (!inActState || !inActState.rewriteLive) return;
    // (a moment after it comes up: the cue is there once the sketch has run)
    const n = inActState.rewriteLive(code, live, pass ? (ent) => {
      ent.cues = [{ n: 0, at: 0.05 }, ...(ent.cues || []).filter(c => c.n !== 0 && !mine.includes(c.n))];
    } : undefined);
    if (pass) takeLog(n ? `live has the pass (${pass.dur.toFixed(1)} s) as cue 0, pressed as the sketch comes up (${n} ${n === 1 ? 'entry' : 'entries'})` : 'live had no entry for this parm session: the pass is only in the editor\'s undo');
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
    // A pass nobody kept is not written, and not lost either: the sketch with it as cue 0 is made
    // here too (lastPass), and whoever puts the baked text into the editor puts that one undo back.
    // With `keep` on (recording a performance: what is played is wanted) it is the other way
    // round: the pass is written, and the sketch without it is the one an undo back.
    lastPass = null;
    const loose = recs.has(0) && !recs.get(0).dub && recs.get(0).recorder.any();
    let withPass = null; let dur = 0;
    if (loose) {
      const was = takes.value.get(0); const flags = new Set(unbaked.value);
      endTake(true, 0);
      const t = takes.value.get(0);
      if (t && t !== was) {
        withPass = buildBaked(); dur = t.dur;
        if (was) takes.value.set(0, was); else takes.value.delete(0);   // the cue 0 that was there, if any, is what the other text has
        unbaked.value = flags;
      }
    }
    endTake(true);
    const plain = !unbaked.value.size && !controls.some(knobMoved) ? null : buildBaked();
    if (withPass === null) return plain;
    if (prefs.keepPass) { lastPass = { text: plain, dur, kept: true }; return withPass; }
    if (plain === null) return null;
    lastPass = { text: withPass, dur, kept: false };
    return plain;
  }
  // { text, dur, kept }: the last bake the other way, one undo back in the editor. kept false: the
  // text has the pass that was not kept, as cue 0; kept true: the pass was written and the text is
  // the sketch without it (null: nothing else was done, so that is the sketch before parm)
  let lastPass = null;
  function buildBaked () {
    const G = gestures();
    const { source, controls, orphans } = parmed.value;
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
    const mine = [...takes.value.keys()];
    const baked = bakedText();
    const text = baked ?? pm.original;
    const toStage = props.autoStage || pm.toStage;
    if (baked === null) liveResult(pm.code, text, [], toStage);
    const shown = nextSketch.value;
    nextSketch.value = text;
    releaseParm(text);
    if (baked === null) return;
    liveResult(pm.code, text, mine, toStage);
    takeLog(`left parm, baked${what.length ? ': ' + what.join(', ') : ' the knobs'} (undo in the editor takes it back)`);
    // the pass, when it was not kept: one undo back, between the sketch before parm and the baked one
    const pass = lastPass;
    const steps = pass && pass.text !== null && pass.text !== text && pass.text !== pm.original ? [pass.text, text] : [text];
    noteBaked(toStage, pm.original, ...steps);
    if (shown === pm.source || shown === pm.code) commitToEditor(pm.original, ...steps); else commitToEditor(...steps);
    if (pass && pass.kept) { takeLog(`the pass (${pass.dur.toFixed(1)} s) is written as cue 0 (keep is on); the sketch without it is one undo back`); say(`the pass (${pass.dur.toFixed(1)} s) is in the sketch as cue 0. Cmd-Z in the editor gives the sketch without it`, 10000); }
    else if (pass) { takeLog(`the pass (${pass.dur.toFixed(1)} s) was not kept: it is one undo back in the editor, as cue 0`); say(`the pass (${pass.dur.toFixed(1)} s) was not kept. Cmd-Z in the editor brings it back as cue 0`, 10000); }
  }
  // Another sketch takes the monitor while one is parmed (random, InAct, a run of edited text, a
  // re-parm): the parm ends, and what was done in it is not lost: the baked sketch is put into the
  // editor's history just under the text the editor goes on to show, one undo back.
  function overtaken () {
    const what = [...unbaked.value];
    const pm = parmed.value;
    const toStage = props.autoStage || pm.toStage;
    const mine = [...takes.value.keys()];
    const baked = bakedText();
    dropParm();
    liveResult(pm.code, baked ?? pm.original, mine, toStage);
    if (baked === null) return;
    const pass = lastPass && lastPass.text !== null && lastPass.text !== baked ? lastPass : null;
    const steps = pass ? [pass.text, baked] : [baked];
    noteBaked(toStage, ...steps);
    takeLog(`parm ended by another sketch, baked${what.length ? ': ' + what.join(', ') : ' the knobs'} (one undo back in the editor${pass ? (pass.kept ? `, with the pass, ${pass.dur.toFixed(1)} s, as cue 0; the sketch without it one more back` : `; the pass, ${pass.dur.toFixed(1)} s, not kept, one more back as cue 0`) : ''})`);
    commitToEditor(...steps, nextSketch.value);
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
    // the tempo and the beat a show's times in beats go by: this Hydra's (a song's while a MIDI clock is followed)
    state.clock = () => {
      const h = renderer(); const c = h && h.clock; const t = performance.now();
      const song = !!(c && c.following && c.following(t));
      return { bpm: c && c.fresh && c.fresh(t) ? c.bpm : (h && h.synth ? h.synth.bpm : 0), beat: song ? c.beat(t) : 0, song };
    };
    applyRate();
  }
  // The InAct recorder hears the cues of every Hydra this view runs sketches on
  const cueHeard = new WeakSet();
  function hearCues (h) {
    if (!h || !h.playLib || !h.playLib.onCue || cueHeard.has(h)) return;
    cueHeard.add(h);
    h.playLib.onCue((n, how) => {
      if (inActState && inActState.cueDone) inActState.cueDone(n);   // (a stop by a press is a press too)
      if (how !== 'stop' && textGraph.value && !parmed.value && takes.value.has(n)) showCue(n);   // (its head: runTextPlayhead)
    });
  }

  function evalDone (hydraRenderer, text, timeB4, how) {
    console.log(`evalDone ${timeB4}`);
    hearCues(hydraRenderer);
    if (inActState) inActState.evalDone(hydraRenderer, text, timeB4, how);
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
          v-if="monReady"
          :key="monKey"
          :eval-done="evalDone"
          :gpu-device="monDevice"
          :wgsl="!!monDevice"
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
            <IMdiKnob v-bind="tooltipProps" :class="{ 'parm-latched': latched }" @click="parm" @pointerdown="parmDown" @pointerup="parmUp" @pointerleave="parmOff" />
          </template>
        </v-tooltip>
        <!-- On the stage (live) the monitor is the stage, so Send has no meaning. The recorder stays: the stage
             panel's InActor hears everything the stage runs, this one only what this view runs (a dub) -->
        <v-tooltip v-if="!stage" location="bottom" max-width="300" :text="stageLatched ? 'Send to Stage. Shift: morph there from the sketch last sent. Latched: what lands in a monitor goes to the stage too (long press: off)' : 'Send to Stage. Shift: morph there from the sketch last sent. Long press: latch, so what lands in a monitor goes to the stage too'">
          <template #activator="{ props: tooltipProps }">
            <ICarbonSendActionUsage v-bind="tooltipProps" :class="{ 'parm-latched': stageLatched }" @click="sendClick" @pointerdown="sendDown" @pointerup="sendUp" @pointerleave="sendOff" />
          </template>
        </v-tooltip>
        <v-tooltip location="bottom" text="Record/Play Controls">
          <template #activator="{ props: tooltipProps }">
            <IFa6SolidClapperboard v-bind="tooltipProps" @click="toggleFilm" />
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
    <div v-if="(parmed || textGraph) && graphOpen" class="take-graph" :class="graphRoot ? 'detached' : graphAt">
      <div class="take-graph-head">
        <template v-if="textGraph && !parmed"><button v-for="n in cueList" :key="n" :class="{ on: n === shownCue }" :title="`Cue ${n} of this sketch, from its text`" @click="shownCue = n">{{ n }}</button> </template>{{ takes.has(shownCue) ? (shownCue ? `cue ${shownCue}` : 'cue 0, the pass') : (parmed ? 'no take yet: g records one, 0 keeps the pass' : 'no cues in this sketch') }}
        <button v-if="!graphRoot" :title="graphAt === 'top' ? 'Move the graph to the bottom' : 'Move the graph up under the bar'" @click="flipGraph">{{ graphAt === 'top' ? 'to bottom' : 'to top' }}</button>
        <button :title="graphRoot ? 'Back into the editor' : 'The graph in a window of its own'" @click="detachGraph">{{ graphRoot ? 'attach' : 'detach' }}</button>
        <span v-if="shownTake" class="take-graph-set">
          <button :class="{ on: shownTake.loop }" :disabled="recording" :title="`Cue ${shownCue} goes round until it is pressed again (every knob together, over the take's whole length)`" @click="setCue({ loop: !shownTake.loop })">loop</button>
          <label :title="`Stretch cue ${shownCue} to a number of beats; it then follows bpm. As recorded it is ${beatsNow()} beats at the tempo now`">fit <select :value="shownTake.beats || 0" :disabled="recording" @change="setCue({ beats: +$event.target.value })"><option :value="0">free</option><option v-for="b in BEATS" :key="b" :value="b">{{ b }}</option></select></label>
          <label :title="`When cue ${shownCue} starts after it is pressed: at once, on the next beat, on the next bar (a multiple of its own length in beats; four when it is free), or song: by itself when the song starts (a MIDI Start from whatever sends clock), stopping with it`">start <select :value="launchOf(shownTake)" :disabled="recording" @change="setLaunch($event.target.value)"><option value="now">now</option><option value="beat">beat</option><option value="bar">bar</option><option value="song">song</option></select></label>
          <button v-if="shownCue && parmed" :class="{ on: learning === shownCue || noteName(shownTake) }" :disabled="recording" :title="noteName(shownTake) ? `Cue ${shownCue} is fired by ${noteName(shownTake)} (channel:note). Click to let the note go` : `Bind cue ${shownCue} to a MIDI note: click, then play the note (any port, any channel). It can be one already in the song. Without one, channel 16 note ${35 + shownCue} fires it`" @click="learnNote">{{ learning === shownCue ? 'play it…' : noteName(shownTake) || 'note' }}</button>
        </span>
        <span class="take-graph-edit">
          <button :class="{ on: graphTool === 'draw' }" title="The brush: a drag in a strip draws the curve, replacing what was under the stroke. Off: a drag selects, and Option+drag draws" @click="toggleBrush">draw</button>
          <button :disabled="!graphSel" :title="graphSel && graphSel.ids ? 'Flatten the selected stretch of this knob: its value holds across it, the other knobs stay in step (Delete)' : 'Cut the selected time out of every knob: what follows moves up (Delete)'" @click="graphDelete">{{ graphSel && graphSel.ids ? 'flatten' : 'cut out' }}</button>
          <button :disabled="!graphSel" title="Keep only the selected stretch of time, in every knob" @click="graphCrop">crop</button>
          <button v-if="parmed" :disabled="!undoN || recording" title="Undo the last change to the takes" @click="undoTakes">undo</button>
          <button v-if="parmed" :disabled="!redoN || recording" title="Redo" @click="redoTakes">redo</button>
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
        <button class="cue" :class="{ filled: takes.has(0), pass: recCues.has(0), going: going.get(0) === 'playing', waiting: going.get(0) === 'waiting' }" :title="passTitle" @click="passButton($event)" @contextmenu.prevent="runCue(0)" @dblclick="runCue(0, $event)">0</button>
        <button class="cue keep" :class="{ on: prefs.keepPass }" :title="prefs.keepPass ? 'Keep is on: leaving parm writes the pass into the sketch as cue 0 without being asked, for recording a performance where what is played is wanted. The sketch without it is one undo back. Click: off' : 'Keep: leaving parm writes the pass into the sketch as cue 0 without being asked, for recording a performance (it plays only when asked: Option+0). Off, a pass is written only when 0 was clicked, and one not kept is one undo back'" @click="prefs.keepPass = !prefs.keepPass">keep</button>
        <button class="cue keep" :class="{ on: prefs.parmLabels }" title="Labels: a parmed constant shows the knob's label (osc1) beside its value; off, the value alone. Read at the next parm" @click="prefs.parmLabels = !prefs.parmLabels">labels</button>
        <button class="cue" :class="{ armed: armed === 0 }" title="Cycle: g on a cell (or after turning a knob) records that one knob for a set number of beats; it then repeats on the beat grid and bakes as a plain Hydra array, which stock Hydra plays" @click="arm(0)">cycle</button>
        <button v-for="n in CUES" :key="n" class="cue" :class="cueClass(n)" :title="cueTitle(n)" @click="arm(n, $event)" @contextmenu.prevent="runCue(n)" @dblclick="runCue(n, $event)">{{ n }}</button>
      </span>
      <span class="cue-acts">
        <button :class="{ rec: recArmed }" :title="recArmed ? `End the recording of cue ${armed} (g)` : armed === 0 ? 'Record the knob last touched as a cycle (g)' : `Record a take to cue ${armed} (g): turn knobs, then stop${recording ? '. What is recording now goes on beside it' : ''}`" @click="recButton">{{ recArmed ? 'stop' : 'rec' }}</button>
        <button title="From the top: the sketch starts again at time 0 with cue 0 (the pass, as it now is) playing, and a new pass records over it. A new pass kept without it takes cue 0's place" @click="fromTop">top</button>
        <button :disabled="targetCue === null || (targetCue !== 0 && recCues.has(targetCue))" :title="targetCue !== null ? `Play cue ${targetCue} (${cueKeyName(targetCue)})` : 'No take to play yet'" @click="runCue(targetCue)">{{ targetTake && targetTake.loop && going.has(targetCue) ? 'stop' : 'run' }}{{ targetCue !== null ? ' ' + targetCue : '' }}</button>
        <button :disabled="targetCue === null || (targetCue !== 0 && recCues.has(targetCue))" :title="targetCue !== null ? `Clear cue ${targetCue}; undo brings it back` : 'No take to clear'" @click="clearCue">clear{{ targetCue !== null ? ' ' + targetCue : '' }}</button>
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
    <!-- what leaving parm has to say (a pass not kept, and where it went) -->
    <!-- not parmed: what leaving parm has to say, and the graph of the takes the sketch's text has -->
    <span v-else-if="(gestNote || hasTakesBlock || textGraph) && !edited" class="parm-actions">
      <span v-if="gestNote" class="parm-note">{{ gestNote }}</span>
      <button v-if="hasTakesBlock || textGraph" :class="{ on: textGraph && graphOpen }" title="The graph of this sketch's takes, from its text, with no parm: trim, crop, cut, draw, and how each cue plays. An edit is written into the sketch (Cmd-Z in the editor takes it back) and the sketch runs again. Recording needs parm" @click="toggleTextGraph">graph</button>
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
/* parm held down by a long press (the Auto parm setting): the knob icon stays lit */
.parm-latched { color: #fc6; filter: drop-shadow(0 0 3px #fc6); }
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
.parm-actions .cue-strip button.cue.keep.on { color: #111; background: #fc6; border-color: #fc6; }
.parm-actions .cue-strip button.cue.pass { box-shadow: inset 0 -3px 0 #f33; }       /* the pass is running (cue 0, not kept yet or being added to) */
.parm-actions .cue-strip button.cue.rec { background: #f33; border-color: #f33; color: #fff; animation: cue-rec 0.8s steps(2) infinite; }
@keyframes cue-rec { 50% { opacity: 0.45; } }
/* On the stage: the icon row on a dark strip at the top left, the live editor filling the rest of the picture */
.editorview.live { position: absolute; inset: 0; z-index: 5; display: flex; flex-direction: column; }
.editorview.live > table { background: rgba(0, 0, 0, 0.55); color: #fff; width: fit-content; border-radius: 0 0 6px 0; }
.editorview.live .editor-wrap { flex: 1; min-height: 0; }
.parm-actions { z-index: 7; }
</style>

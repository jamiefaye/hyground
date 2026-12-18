<script setup lang="ts">
  import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
  import { hostCaptAgent } from '../captagent-source.js';
  import Hydra from './Hydra.vue';
  import InActorPanel from './InActorPanel.vue';
  import StagePanel from './StagePanel.vue';
  import Editors from './Editors.vue'
  import EditorView from './EditorView.vue';
  import SettingsPanel from './SettingsPanel.vue';
  import StageDebug from './StageDebug.vue';
  import GenPanel from './GenPanel.vue';
  import { RandomHydra } from '../RandomHydra.js';
  import { useAppStore } from '@/stores/app';
  import { portal } from 'hydra-synth/src/lib/windows.js';
  import { installParm, isParmed, touchParm } from '../Parm.js';
  import { createInActPlayer, newInfo } from '../inact-player.js';
  import { arrival, createStageFx, transitionFor } from '../stage-fx.js';
  import { createMeter, stageFacts } from '../stage-debug.js';
  import { pageLedger } from '../ledger.js';
  const ledger = pageLedger();
  const props = defineProps({
    show: Boolean,
    // from the page: fullscreen and help, shown at the end of the stage's row now the app bar is gone
    isFullscreen: Boolean,
    toggleFullscreen: Function,
    openDocumentation: Function,
  });

  const appStore = useAppStore();
  let hydraRenderer;   // the Hydra that owns the stage's canvas (with Fx on: the compositor)
  let fxCanvas;

  const sharedDeviceRef = ref(null);
  // Fx: the compositor over two scene Hydras (src/stage-fx.js), made when the Fx box is ticked on WebGPU.
  // With it on, a sketch runs in a scene Hydra, never in the canvas's own: stageHydra() is where.
  let fx: any = null;
  const stageHydra = () => (fx ? fx.current() : hydraRenderer);
  const allHydras = () => [...(fx ? fx.hydras() : []), hydraRenderer].filter(Boolean);

  // the sketch playing on the stage (what the live editor and the row show), whichever Hydra runs it
  const fxSketch = ref('');

  let fxsketchInfo = {};

  const frameTime = 16;

  const fxActiveRef = ref(false);
  const widthRef = ref(100);
  const heightRef = ref(100);
  const containerRef = ref(null);
  let resizeObserver = null;

  const hidePanel = ref(false);

  const panelParams = reactive({
    live: false,   // the live editor over the picture
    fx: false,
    wgsl: true,    // WebGPU unless the machine has none (see startGpu); the box stays, for checking an issue on WebGL
    useCoreRenderer: false,  // Toggle between standalone createHydra and core + install()
    quad: false,
    syphon: false,
  });

  // ---- the live editor: code over the picture, run straight into this stage (Mod-Enter). Its text
  // follows the sketch playing here while it is not being typed in, so opening it shows what runs.
  const liveText = ref('');
  const liveFocused = ref(false);
  const liveEditor = ref(null);
  const stageRenderer = ref(null);   // this stage's Hydra, for the live view's parm re-evals
  function runLive (text: string, info: object = {}) {
    updater(text, info || {}, null, 'live');
  }
  // Hidden is not gone: once it has been opened the live editor stays made and is only not shown,
  // so what belongs to it goes on while the code is out of the way: a film strip or cue graph in a
  // window of its own, a parm and its knobs, the cue keys. (It was unmade, and took those with it.)
  const liveMade = ref(false);
  function showLive (on = !panelParams.live) {
    if (on) liveMade.value = true;
    panelParams.live = on;
  }
  // whether by key or by the Live box: opening loads what is playing and takes the caret
  watch(() => panelParams.live, on => { if (on) liveMade.value = true; if (on) { liveText.value = fxSketch.value; livePushed = liveNow = fxSketch.value; nextTick(() => liveEditor.value?.focus()); } });
  // It follows unless someone has typed in it: the caret being there is not enough to hold it back
  // (opening it puts the caret there, and a sketch sent from the editor's window should still show).
  let livePushed = ''; let liveNow = '';
  const liveTyped = (t: string) => { liveNow = t; };
  watch(fxSketch, v => { if (!liveFocused.value || liveNow === livePushed) { liveText.value = v; livePushed = liveNow = v; } });

  // ---- the sketch bank (its name for the user; in the code it is still Editors and 'hyg-editors', which is
  // what its window's place is remembered under): the Editors panel (monitors and all) in a window of its own on the
  // laptop screen, or in a box over the picture when popups are blocked. Same page, same Hydra
  // objects: it talks to this stage as the drawer does. Shift-click keeps the old separate /editor window.
  const editorsRoot = ref<HTMLElement | null>(null);
  let editorsPortal: any = null;
  async function toggleEditors (evt?: MouseEvent) {
    if (evt && evt.shiftKey) { window.open('/editor', 'editor', 'width=500,height=1080,left=20'); return; }
    if (editorsPortal && !editorsPortal.closed) { editorsPortal.close(); return; }
    const p = await portal('hyg-editors', { role: 'panel', title: 'Hydra sketch bank', width: 520, height: 960, boxStyle: 'position: fixed; left: 8px; top: 48px; width: 480px; max-width: calc(100vw - 16px); max-height: calc(100vh - 56px); overflow: auto; z-index: 1500; padding: 4px; background: rgba(255,255,255,0.96); border: 1px solid #888; box-sizing: border-box;' });
    if (!p) return;
    editorsPortal = p;
    p.onClose(() => { editorsRoot.value = null; editorsPortal = null; });
    editorsRoot.value = p.root;
  }
  // ---- settings: a box over the picture (top right), same portal mechanism, never a window
  const settingsRoot = ref<HTMLElement | null>(null);
  let settingsPortal: any = null;
  async function toggleSettings () {
    if (settingsPortal && !settingsPortal.closed) { settingsPortal.close(); return; }
    const p = await portal('hyg-settings', { box: 'always', keys: false, boxStyle: 'position: fixed; right: 8px; top: 40px; width: 240px; z-index: 1500; padding: 4px; background: rgba(255,255,255,0.96); border: 1px solid #888; border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.3); box-sizing: border-box;' });
    if (!p) return;
    settingsPortal = p;
    p.onClose(() => { settingsRoot.value = null; settingsPortal = null; });
    settingsRoot.value = p.root;
  }
  // ---- debug: what the runtimes are doing, in a window of its own (settings > Debug…; StageDebug.vue).
  // A reading only. The meter counts the stage's frames whether or not the window is open (two numbers a frame).
  const debugRoot = ref<HTMLElement | null>(null);
  let debugPortal: any = null;
  const debugMeter = createMeter();
  const debugSources = () => ({ fx, canvas: hydraRenderer, player: stagePlayer, parm: (window as any).parm, meter: debugMeter, sketch: fxSketch.value });
  async function toggleDebug () {
    if (debugPortal && !debugPortal.closed) { debugPortal.close(); return; }
    const p = await portal('hyg-debug', { role: 'panel', title: 'Hydra debug', width: 860, height: 900, minInnerHeight: 200, boxStyle: 'position: fixed; left: 8px; bottom: 8px; width: 820px; max-width: calc(100vw - 16px); height: 70vh; overflow: auto; z-index: 1500; border: 1px solid #555; box-sizing: border-box;' });
    if (!p) return;
    debugPortal = p;
    p.onClose(() => { debugRoot.value = null; debugPortal = null; });
    debugRoot.value = p.root;
  }
  (window as any).hygDebug = { open: toggleDebug, facts: () => stageFacts(debugSources()) };
  // ---- the generator's settings: a box of its own beside the settings box (settings > Generator settings…),
  // editing the app's one set (appStore.gen); the RandomHydra here only lists the sources and functions
  const generatorRoot = ref<HTMLElement | null>(null);
  let generatorPortal: any = null;
  const generatorLists = new RandomHydra(appStore.gen);
  async function toggleGenerator () {
    if (generatorPortal && !generatorPortal.closed) { generatorPortal.close(); return; }
    const p = await portal('hyg-generator', { box: 'always', keys: false, boxStyle: 'position: fixed; right: 256px; top: 40px; width: 360px; max-width: calc(100vw - 16px); max-height: calc(100vh - 56px); overflow: auto; z-index: 1500; padding: 4px; background: rgba(255,255,255,0.96); border: 1px solid #888; border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.3); box-sizing: border-box;' });
    if (!p) return;
    generatorPortal = p;
    p.onClose(() => { generatorRoot.value = null; generatorPortal = null; });
    generatorRoot.value = p.root;
  }
  // ---- knobs: the on-screen key to the controllers (every device in its own shape, labels live from parm)
  let knobsPortal: any = null;
  let knobsPanel: any = null;
  async function toggleKnobs () {
    if (knobsPortal && !knobsPortal.closed) { knobsPortal.close(); return; }
    // the controllers are installed with parm; before any parm, install them now
    if (!(window as any).midi) await installParm();
    const midi = (window as any).midi;
    if (!midi) { console.warn('knobs: no MIDI controller'); return; }
    // a box over the picture (bottom left) for now; a window of its own on the panel screen is the next step
    const p = await portal('hyg-knobs', { box: 'always', keys: false, title: 'Hydra knobs', boxStyle: 'position: fixed; left: 8px; bottom: 8px; max-width: calc(100vw - 16px); max-height: 60vh; overflow: auto; z-index: 1500; padding: 6px; background: rgba(0,0,0,0.85); border: 1px solid #555; border-radius: 4px; box-sizing: border-box;' });
    if (!p) return;
    knobsPortal = p;
    const { mountPanel } = await import('hydra-synth/extensions/midi/ui/panel.js');
    const profile = midi.profile;
    // the default device's groups (the EC4 PARM setup: 8 groups of 16) while it is plugged in, labels live; every other device from its layout
    // the default device takes every port the others left, so "plugged in" is a port whose name the profile knows
    const plugged = midi.default.inputs.some((n: string) => (profile && profile.match instanceof RegExp ? profile.match.test(n) : true));
    const groups = profile && profile.encoder && plugged && !(profile.layout || []).some((r: any) => r.group)
      ? Array.from({ length: Math.min(profile.groups || 1, 8) }, (_, i) => ({ group: i + 1, title: profile.setup ? `setup ${profile.setup}` : '' }))
      : [];
    knobsPanel = mountPanel(p.root, midi, { groups, devices: true });
    p.onClose(() => { if (knobsPanel) knobsPanel.destroy(); knobsPanel = null; knobsPortal = null; });
  }
  // Halt: end a running sequence (a sketch stepping through yields) where it is, picture kept.
  // Mod-. as in SuperCollider and Xcode; halt() in a sketch or the console does the same
  function haltStage () {
    for (const h of allHydras()) if (typeof h.halt === 'function') h.halt();
  }
  const stageKeys = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === '.') { e.preventDefault(); haltStage(); }
    // Mod-Shift-H shows and hides the live editor from anywhere on the page (as on hydra.ojack.xyz)
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'h' || e.key === 'H')) { e.preventDefault(); showLive(); }
    // Mod-Shift-K (or the faders icon on the stage row): the knobs box, the on-screen key to the controllers
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); toggleKnobs(); }
  };
  onMounted(() => document.addEventListener('keydown', stageKeys));
  // CaptAgent's studio way in: the stage's canvas, recorded in this window when a take is started there
  // Take on the stage row starts and stops a take for every app listening (LJam's sound too).
  let captHost: any = null;
  const take = ref({ recording: false, seconds: 0, error: '' });
  const toggleTake = () => { if (!captHost) return; if (take.value.recording) captHost.stop(); else captHost.start(); };
  onMounted(() => { try { captHost = hostCaptAgent(() => fxCanvas, (s: any) => { take.value = s; }); } catch (e) { console.warn('CaptAgent source:', e); } });
  onBeforeUnmount(() => { if (captHost) captHost.close(); });
  onBeforeUnmount(() => { document.removeEventListener('keydown', stageKeys); if (editorsPortal && !editorsPortal.closed) editorsPortal.close(); if (debugPortal && !debugPortal.closed) debugPortal.close(); });

  // Syphon output state
  const syphonAvailable = ref(false);
  const syphonActive = ref(false);
  let syphonFrameCount = 0;
  let syphonLoopId: number | null = null;
  let syphonReadbackCanvas: OffscreenCanvas | null = null;
  let syphonReadbackCtx: OffscreenCanvasRenderingContext2D | null = null;

  // Check for Syphon API (available when running in Electron with hydra-syphon)
  async function initSyphon() {
    if (window.syphonAPI) {
      syphonAvailable.value = await window.syphonAPI.isAvailable();
      if (syphonAvailable.value) {
        console.log('Syphon API available - recreating Hydra with preserveDrawingBuffer');
        keyctr.value++;  // Force Hydra recreation with preserveDrawingBuffer enabled
      }
    }
  }

  async function toggleSyphon() {
    if (!syphonAvailable.value) return;

    if (panelParams.syphon) {
      const result = await window.syphonAPI.startServer('Hydra Stage');
      syphonActive.value = result.success;
      if (result.success) {
        console.log('Syphon server started');
        // Start dedicated Syphon loop if FX mode is not active
        if (!fxActiveRef.value) {
          startSyphonLoop();
        }
      } else {
        console.error('Failed to start Syphon:', result.error);
      }
    } else {
      await window.syphonAPI.stopServer();
      syphonActive.value = false;
      stopSyphonLoop();
      console.log('Syphon server stopped');
    }
  }

  function startSyphonLoop() {
    if (syphonLoopId) return; // Already running

    function frame() {
      publishToSyphon();
      syphonLoopId = requestAnimationFrame(frame);
    }
    syphonLoopId = requestAnimationFrame(frame);
  }

  function stopSyphonLoop() {
    if (syphonLoopId) {
      cancelAnimationFrame(syphonLoopId);
      syphonLoopId = null;
    }
  }

  async function publishToSyphon() {
    if (!syphonActive.value || !hydraRenderer || !fxCanvas) return;

    // Throttle to ~30fps for Syphon to reduce CPU overhead
    syphonFrameCount++;
    if (syphonFrameCount % 2 !== 0) return;

    const width = hydraRenderer.width;
    const height = hydraRenderer.height;

    try {
      // WebGL mode - use regl.read() for fast pixel readback
      if (hydraRenderer.regl) {
        const pixels = hydraRenderer.regl.read();
        window.syphonAPI.publishFrame(pixels.buffer, width, height);
      }
      // WebGPU mode - use createImageBitmap + offscreen canvas
      else if (panelParams.wgsl && fxCanvas) {
        // Create/resize readback canvas if needed
        if (!syphonReadbackCanvas || syphonReadbackCanvas.width !== width || syphonReadbackCanvas.height !== height) {
          syphonReadbackCanvas = new OffscreenCanvas(width, height);
          syphonReadbackCtx = syphonReadbackCanvas.getContext('2d', { willReadFrequently: true });
        }
        if (!syphonReadbackCtx) return;

        // Copy from WebGPU canvas to 2D canvas
        const bitmap = await createImageBitmap(fxCanvas);
        syphonReadbackCtx.drawImage(bitmap, 0, 0);
        bitmap.close();

        // Read pixels from 2D canvas
        const imageData = syphonReadbackCtx.getImageData(0, 0, width, height);
        window.syphonAPI.publishFrame(imageData.data.buffer, width, height);
      }
    } catch (e) {
      console.error('Syphon publish error:', e);
    }
  }

  let lastSketch = '';
  let currentSketch = '';


  const mouseData = { x: 0, y:0 };

  let t0; let t1;

  function setupResizeObserver() {
    if (resizeObserver || !containerRef.value) return;

    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = Math.round(entry.contentRect.width);
        const height = Math.round(entry.contentRect.height);
        if (width > 0 && height > 0) {
          widthRef.value = width;
          heightRef.value = height;
          console.log('Stage container resized:', width, 'x', height);
        }
      }
    });
    resizeObserver.observe(containerRef.value);
  }

  onMounted(() => {
    initSyphon();
    // Try to set up ResizeObserver immediately
    nextTick(() => {
      setupResizeObserver();
    });
  });

  // Watch for containerRef to become available
  watch(containerRef, (newVal) => {
    if (newVal) {
      setupResizeObserver();
    }
  });

  onBeforeUnmount(() => {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    closeFx();
    stopSyphonLoop();
    syphonReadbackCanvas = null;
    syphonReadbackCtx = null;
    if (syphonActive.value) {
      window.syphonAPI?.stopServer();
    }
  });

  document.addEventListener('mousemove', function (event) {
    mouseData.x = event.clientX;
    mouseData.y = event.clientY;
  });

  // BroadcastChannel for editor communication (replaces MsgBroker)
  const stageChannel = new BroadcastChannel('hydra-stage');

  stageChannel.onmessage = (event) => {
    const { type, sketch, sketchInfo, slot, value, touch } = event.data;
    if (type === 'update') {
      updater(sketch, sketchInfo || {});
    } else if (type === 'parm-set') {
      // The editor set a parmed knob (the dice): mirror it on this window's parm, which the EC4 alone reaches
      const s = window.parm && window.parm.slots.get(slot);
      if (s) s.fn.set(value);
      if (touch) touchParm();   // a drag on a cell over there: InAct here holds the sketch for it
      if (touch && window.parm && window.parm.gesture) window.parm.gesture.touch(slot);   // and a gesture on it steps back
    } else if (type === 'parm-gesture') {
      // The editor's parm has a gesture on a slot (captured there, or read back from a baked sketch): play it here too
      const G = window.parm && window.parm.gesture;
      if (G) { if (event.data.clear) G.clear(); else G.set(slot, event.data.gesture || null); }
    } else if (type === 'rate') {
      applyRate(Number(event.data.value) >= 0 ? Number(event.data.value) : 1);
    } else if (type === 'cue') {
      // Option+digit in the editor's window: the sketch playing here has that cue (hyv's play library)
      const lib = stageHydra() && (stageHydra() as any).playLib;
      if (lib) lib.press(event.data.n, { immediate: !!event.data.immediate });
    } else if (type === 'live-rewrite') {
      // A parm session in an editor's window has ended, and its parmed code ran here: this stage's
      // live gets the sketch it came to in that code's place, as the editor's own live does
      // (EditorView liveResult), with the pass as cue 0, pressed as the sketch comes up, when there was one
      const d = event.data; const drop = Array.isArray(d.drop) ? d.drop : [];
      const n = stagePlayer.state.rewriteLive(d.from, d.to, d.pass ? (ent: any) => {
        ent.cues = [{ n: 0, at: 0.05 }, ...(ent.cues || []).filter((c: any) => c.n !== 0 && !drop.includes(c.n))];
      } : undefined);
      console.log(`inact: a parm session ended in an editor: ${n} live ${n === 1 ? 'entry' : 'entries'} here now ${d.pass ? 'hold the sketch with its pass as cue 0' : 'hold the sketch it came to'}`);
    } else if (type === 'live-carry') {
      // a sketch that is up here was edited in an editor's graph: the edit comes next, and the
      // presses this stage's live has for the sketch as it was go with it (EditorView writeGraphText)
      const d = event.data;
      const n = stagePlayer.state.carryCues(d.from, d.to, Array.isArray(d.keep) ? d.keep : undefined);
      if (n) console.log(`inact: ${n} cue ${n === 1 ? 'press goes' : 'presses go'} with the sketch edited in an editor's graph`);
    }
  };

  // Announce stage presence
  stageChannel.postMessage({ type: 'stage-ready' });

  // The Parm faders setting reaches this window's parm and, over the channel, the editor popup's
  // (each window places its own knobs); read at the next parm
  watch(() => appStore.prefs.parmFaders, on => {
    const parm = (window as any).parm;
    if (parm) parm.faders = on;
    stageChannel.postMessage({ type: 'parm-faders', value: on });
  });

  function openEditor () {
    window.open('/index.html?edit=t', 'editor', 'width=500,height=1080,left=20');
    //  	window.open("/hyground/index.html?edit=t", "editor", "width=500,height=1080,left=20");
  }

  async function updater (newV, sketchInfo, e, what) {
    // A morph (Shift-Send in an editor) arrives as its steps, each marked `step`: they play over
    // what is running like any sketch and are not kept in live
    if (!fx) {
      fxSketch.value = newV;
      fxsketchInfo = sketchInfo;
      lastSketch = currentSketch;
      currentSketch = newV;
    } else {
      // Fx: the compositor decides where the scene runs. A key scene arrives by its own transition
      // (its //@ fx line, set in the film strip) or, with none, by the default in settings; one that
      // is not key plays over what is running, in the Hydra on screen, and no transition is involved.
      const timeB4 = performance.now();
      try {
        const told: any = {};   // how it came in, for live: the transition that ran, or a cut
        const h = await fx.scene(newV, sketchInfo || {}, sketchInfo && sketchInfo.key ? transitionFor(sketchInfo.fx, appStore.prefs.fxDefault || 'dissolve') : null, told);
        // the sketch playing here is one that ran: what the live editor shows, and what goes on when Fx is turned off
        fxSketch.value = newV;
        fxsketchInfo = sketchInfo;
        lastSketch = currentSketch;
        currentSketch = newV;
        if (h && !(sketchInfo && sketchInfo.step)) evalDone(h, newV, timeB4, arrival(told));
      } catch (err) {
        console.error('Hydra eval error:', err);
      }
    }
  }

  // Hydras can be changed by the resize process, so we may need to fix stuff.
  async function reportHydra (newH, newCanvas) {
    hydraRenderer = newH;
    fxCanvas = newCanvas;
    if (!fx) stageRenderer.value = newH;
    applyRate();
    console.log('New Hydra instance reported.');
    syncFx();   // a new canvas Hydra: the compositor is made again over it
  }

  // ---- Fx on and off. It needs WebGPU and a canvas Hydra made by createHydra (present, reset);
  // without them the box does nothing and every scene is a cut in the one Hydra, as with it not ticked.
  let fxOver: any = null;      // the canvas Hydra the compositor was made over
  let fxWork = Promise.resolve();
  const detachScenes: any[] = [];
  function syncFx () {
    fxWork = fxWork.then(async () => {
      const comp = hydraRenderer;
      const can = !!(panelParams.fx && panelParams.wgsl && comp && comp.wgslHydra && comp.present && comp.reset);
      if (fx && (!can || fxOver !== comp)) closeFx();
      if (panelParams.fx && !can && comp) console.log('fx: needs WebGPU (and not the Core renderer): scenes cut, as with Fx off');
      if (can && !fx) await openFx(comp);
    }).catch(err => console.error('fx:', err));
    return fxWork;
  }

  async function openFx (comp) {
    const { createHydra } = await import('hydra-synth/extensions/vertex/webgpu');
    const device = comp.wgslHydra.device;
    const made = await createStageFx({
      comp,
      // a scene Hydra: on the compositor's device, the stage's size, nothing put on a canvas, and no
      // names on window (a sketch gets its names from the eval; two Hydras cannot both own window's)
      makeScene: async () => {
        const h = await createHydra({ useWGSL: true, gpuDevice: device, canvas: new OffscreenCanvas(fxCanvas.width, fxCanvas.height), width: fxCanvas.width, height: fxCanvas.height, makeGlobal: false, autoLoop: false, present: false });
        // the controller serves it as it does any Hydra here: the song's tempo and start, cues by note
        installParm({ faders: appStore.prefs.parmFaders }).then(parm => { if (parm && parm.midi && parm.midi.attachHydra) detachScenes.push(parm.midi.attachHydra(h)); }).catch(() => {});
        return h;
      },
      hushFor: (text, last) => isParmed(text) && text !== last,   // a parmed sketch leaves no ghosts on the knobs
      onCurrent: (h) => { stageRenderer.value = h; },
    });
    if (hydraRenderer !== comp || !panelParams.fx) { made.dispose(); return; }   // overtaken while it was made
    fx = made; fxOver = comp;
    debugMeter.reset();
    (window as any).hygFx = { state: () => (fx ? fx.state() : 'off'), raw: () => (fx ? fx.raw() : null) };
    applyRate();
    stopAnimationLoops();
    fxActiveRef.value = true;       // the canvas Hydra's own timer stops: one loop ticks all three
    startFxLoop();
    // what was playing goes on in the scene Hydra on screen
    if (fxSketch.value) { try { await fx.scene(fxSketch.value, fxsketchInfo || {}); } catch (err) { console.error('Hydra eval error:', err); } }
  }

  let fxLoopId: number | null = null;
  function startFxLoop () {
    let lastTime = performance.now();
    function frame () {
      const now = performance.now();
      const dt = now - lastTime;
      lastTime = now;
      if (fx) {
        // the ledger: the three ticks together are the stage's, and each Hydra's own frame reports what came after
        ledger.watch(hydraRenderer, 'stage comp'); fx.hydras().forEach((h, i) => ledger.watch(h, `stage ${'ab'[i]}`));
        fx.tick(dt);     // the scenes in play, then the compositor
      }
      const cost = performance.now() - now;
      ledger.add('stage', cost);
      debugMeter.frame(dt, cost);
      ledger.time('stage syphon', publishToSyphon);
      fxLoopId = requestAnimationFrame(frame);
    }
    fxLoopId = requestAnimationFrame(frame);
  }
  function stopAnimationLoops () {
    if (fxLoopId) { cancelAnimationFrame(fxLoopId); fxLoopId = null; }
    stopSyphonLoop();
  }

  function closeFx () {
    if (!fx) return;
    if (fxLoopId) { cancelAnimationFrame(fxLoopId); fxLoopId = null; }
    while (detachScenes.length) { try { detachScenes.pop()(); } catch (e) { /* gone already */ } }
    fx.dispose();
    fx = null; fxOver = null;
    debugMeter.reset();
    stageRenderer.value = hydraRenderer;
    fxActiveRef.value = false;      // the canvas Hydra ticks itself again and takes the sketch that is up
    if (syphonActive.value) startSyphonLoop();
  }
  // the stage changed size: the scene Hydras follow the canvas
  watch([widthRef, heightRef], ([w, h]) => { if (fx && w > 100 && h > 100) fx.resize(w, h); });

  const keyctr = ref(0);

  let inActState;

  function reportInActorState (state) {
    inActState = state;
    // a cue from a recording, pressed at the moment it started when recorded
    state.pressCue = (n) => { const lib = stageHydra() && (stageHydra() as any).playLib; if (lib) lib.press(n, { immediate: true }); };
    state.onRate = (r: number) => applyRate(r);
    // the tempo and the beat a show's times in beats go by: this Hydra's (a song's while a MIDI clock is followed)
    state.clock = () => {
      const h = stageHydra() as any; const c = h && h.clock; const t = performance.now();
      const song = !!(c && c.following && c.following(t));
      return { bpm: c && c.fresh && c.fresh(t) ? c.bpm : (h && h.synth ? h.synth.bpm : 0), beat: song ? c.beat(t) : 0, song };
    };
  }
  // The show's rate (the stage's InAct player, or an editor's whose sketches come here): every Hydra
  // of the stage counts its time at it (hydra.rate), so the picture goes at the show's pace
  let showRate = 1;
  function applyRate (r = showRate) {
    showRate = r;
    for (const h of allHydras()) (h as any).rate = r;
  }
  // The stage's InAct player: one, made here, for as long as the stage is. The row above the picture
  // and the live editor's film panel are views of it, so it plays on (with its show, its undo and
  // its place) when the row goes in fullscreen or the live editor closes.
  const stagePlayer = createInActPlayer({ update: (...a) => (updater as any)(...a), source: 'stage', info: reactive(newInfo()) });
  reportInActorState(stagePlayer.state);
  onBeforeUnmount(() => stagePlayer.dispose());
  // the InAct recorder hears this stage's cues
  const cueHeard = new WeakSet();

  function evalDone (hydraRenderer, text, timeB4, how = null) {
    console.log(`Stage evalDone ${timeB4}`);
    const lib = hydraRenderer && hydraRenderer.playLib;
    if (lib && lib.onCue && !cueHeard.has(hydraRenderer)) { cueHeard.add(hydraRenderer); lib.onCue((n) => { if (inActState && inActState.cueDone) inActState.cueDone(n); }); }
    if (inActState && inActState.evalDone) inActState.evalDone(hydraRenderer, text, timeB4, how);
    if (panelParams.quad) hydraRenderer.synth.render();
  }


  // The stage is WebGPU by default. The device is asked for before the first Hydra is made (gpuReady
  // holds the canvas back until then), and a machine with no WebGPU gets WebGL without being asked.
  const gpuReady = ref(false);
  async function getDevice () {
    try {
      const { getSharedDevice } = await import("hydra-synth/extensions/vertex/webgpu");
      return await getSharedDevice();
    } catch (err) {
      console.warn('stage: no WebGPU here, so WebGL:', err && err.message ? err.message : err);
      return null;
    }
  }
  async function startGpu () {
    if (panelParams.wgsl) {
      sharedDeviceRef.value = await getDevice();
      if (!sharedDeviceRef.value) panelParams.wgsl = false;
    }
    gpuReady.value = true;
  }
  startGpu();

  async function toggleWgsl () {
    if (!gpuReady.value) return;   // startGpu's own fallback, before any Hydra is made
    if (panelParams.wgsl) {
      sharedDeviceRef.value = await getDevice();
      if (!sharedDeviceRef.value) { panelParams.wgsl = false; return; }
    } else {
      sharedDeviceRef.value = null;
    }
    closeFx();       // the canvas Hydra is about to be made again: the compositor over it goes first (reportHydra makes it anew)
    keyctr.value++;  // Force Hydra recreation
  }

  // the edit monitors draw with what the stage draws with (EditorView monBackend)
  watch([gpuReady, () => panelParams.wgsl], ([ready, gpu]) => { if (ready) appStore.stageGpu = !!gpu; }, { immediate: true });
  watch(()=>panelParams.fx, () => syncFx());
  watch(()=>panelParams.wgsl, toggleWgsl);
  // With Fx on the canvas's Hydra is the compositor and is given no sketch: scenes run in the scene Hydras
  const canvasSketch = computed(() => (fxActiveRef.value ? '' : fxSketch.value));
  watch(()=>panelParams.syphon, toggleSyphon);

</script>


<template>
  <div class="stage-wrapper">
    <!-- hidden in fullscreen, not unmade: unmade, the InAct panel closed a film strip detached into its own window -->
    <div v-show="props.show" class="stage-panel-wrapper">
      <StagePanel
        :is-fullscreen="isFullscreen"
        :open-documentation="openDocumentation"
        :open-editors="toggleEditors"
        :open-settings="toggleSettings"
        :open-knobs="toggleKnobs"
        :toggle-fullscreen="toggleFullscreen"
        :params="panelParams"
        :player="stagePlayer"
        :sketch="fxSketch"
        :update-script="updater"
        :syphon-available="syphonAvailable"
        :take="take"
        :toggle-take="toggleTake"
      />
    </div>
    <div ref="containerRef" class="hydra-container">
      <Hydra
        v-if="gpuReady && widthRef > 100 && heightRef > 100"
        :key="keyctr"
        :eval-done="evalDone"
        :external-loop="fxActiveRef"
        ledger="stage"
        :gpu-device="sharedDeviceRef"
        :height="heightRef"
        :preserve-drawing-buffer="syphonAvailable"
        :report-hydra="reportHydra"
        :sketch="canvasSketch"
        :sketch-info="fxsketchInfo"
        :use-core-renderer="panelParams.useCoreRenderer"
        :wgsl="panelParams.wgsl"
        :width="widthRef"
      />
      <EditorView
        v-if="liveMade || panelParams.live"
        v-show="panelParams.live"
        ref="liveEditor"
        :index="0"
        :auto-parm="appStore.prefs.autoParm"
        :parm-labels="appStore.prefs.parmLabels"
        :generate="appStore.prefs.generate"
        live
        :player="stagePlayer"
        :renderer="stageRenderer"
        :stage="runLive"
        :text="liveText"
        @focus-changed="v => liveFocused = v"
        @text-changed="liveTyped"
        @hide="showLive(false)"
      />
    </div>
    <Teleport v-if="editorsRoot" :to="editorsRoot">
      <div class="v-application v-theme--light editors-popup"><Editors /></div>
    </Teleport>
    <Teleport v-if="settingsRoot" :to="settingsRoot">
      <SettingsPanel :open-debug="toggleDebug" :open-generator="toggleGenerator" :params="panelParams" :syphon-available="syphonAvailable" />
    </Teleport>
    <Teleport v-if="debugRoot" :to="debugRoot">
      <StageDebug :sources="debugSources" />
    </Teleport>
    <Teleport v-if="generatorRoot" :to="generatorRoot">
      <div class="v-application v-theme--light editors-popup"><h4 class="generator-title">Generator</h4><GenPanel :obj="generatorLists" :state="appStore.gen" /></div>
    </Teleport>
  </div>
</template>

<style scoped>
.stage-wrapper {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
}
.hydra-container {
  flex: 1;
  overflow: hidden;
  position: relative;
}
</style>
<style>
/* the Editors panel in its popup or box: Vuetify's theme variables come from these classes */
.editors-popup { display: block; min-height: 0; background: #fff; color: #000; padding: 4px; }
.generator-title { margin: 2px 4px 0; font: 12px sans-serif; text-transform: uppercase; letter-spacing: 0.05em; color: #666; }
</style>

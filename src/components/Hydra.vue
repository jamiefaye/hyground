
<script setup lang="ts">
import { installParm, isParmed } from '../Parm.js';
import { pageLedger } from '../ledger.js';
const ledger = pageLedger();
import { useAppStore } from '@/stores/app';
  import {onMounted, onBeforeUnmount, Ref, ref, watch, computed} from "vue";
  import { useToastStore } from '@/stores/toast'

  const toastStore = useToastStore()

  const props = defineProps({
  	sketch: String,
  	sketchInfo:  Object,
  	width:	Number,
  	height: Number,
  	reportHydra: Function,
  	evalDone:	Function,
  	wgsl:		Boolean,
  	gpuDevice: Object,  // Optional shared GPUDevice for zero-copy texture sharing
  	externalLoop: Boolean,  // If true, parent manages the animation loop
  	preserveDrawingBuffer: Boolean,  // Enable for Syphon/pixel readback
  	fillContainer: Boolean,  // If true, canvas fills container via CSS (for stage)
  	useCoreRenderer: Boolean,  // If true, use core hydra-synth + install() instead of standalone createHydra
  	makeGlobal: { type: Boolean, default: true },  // Whether to expose Hydra functions globally (required for sandbox eval)
  	numOutputs: { type: Number, default: 4 },
  	ledger: { type: String, default: 'monitors' },  // whose time this Hydra's frames are counted as (src/ledger.js)  // Number of output buffers (o0..oN-1); render() tiles them all
	});

const canvasElement: Ref<HTMLCanvasElement | undefined> = ref();
const context: Ref<CanvasRenderingContext2D | undefined> = ref();

// Computed style to ensure canvas displays at intended size
// fillContainer: no explicit size, let layout determine it
// otherwise: explicit pixel dimensions
const canvasStyle = computed(() => {
  if (props.fillContainer) {
    return {}  // No style - let CSS handle sizing
  }
  return {
    width: `${props.width}px`,
    height: `${props.height}px`
  }
});

onMounted(() => {
    context.value = canvasElement.value;
    render();
    watch(()=> props.sketch, ()=>render());
    // The stage container changes size (fullscreen, a window resize): tell Hydra, or it keeps drawing at
    // the old resolution into a canvas whose buffer the size attributes have already reset (top part black)
    watch(() => [props.width, props.height], ([w, ht]) => {
      if (h && typeof h.setResolution === 'function' && w > 0 && ht > 0) h.setResolution(w, ht);
    });
    //watch(()=> props.wgsl, ()=>render());
    // The parent takes the loop over, or gives it back (the stage's Fx going on and off): one of the two ticks, never both
    watch(() => props.externalLoop, ext => {
      stopAnimationTimer();
      if (!ext && h) frameTimerKey = setInterval(animationTick, frameTime);
    });

});

let detachMidi = null;
onBeforeUnmount(() => {
	if (detachMidi) { detachMidi(); detachMidi = null; }
	stopAnimationTimer();
	if (h && h._destroy) h._destroy();
	h = undefined;
});

let h; // hydra instance for this Hydra Vue object.
let creatingHydra = false; // Guard against concurrent creation
let lastEvaled = null; // the text last evaluated: a new parmed sketch hushes, a repeat of it does not

// For the hydra-synth tick timer. Used instead of RAF.
let frameTime = 16.6;
let frameTimerKey;


function stopAnimationTimer() {
	if(frameTimerKey !== undefined) {
		clearInterval(frameTimerKey);
		frameTimerKey = undefined;
		lastTickAt = 0;   // stopped: the time until it starts again is not the sketch's
	}
}


// Each tick is given the time that really passed since the last one, not the interval asked
// for. With a fixed 16.6 ms a frame that took longer (a rigged model skinned on the CPU, a big
// stage) still moved Hydra's clock by 16.6 ms, so `time` ran slow and everything on it with it:
// the same sketch clapped at speed in a small monitor and in slow motion on the stage.
let lastTickAt = 0;
function animationTick() {
	const now = performance.now();
	const dt = lastTickAt ? now - lastTickAt : frameTime;
	lastTickAt = now;
	if (h) {
		ledger.tick(h, props.ledger, dt);
	}
}

// Handle errors from Hydra (syntax, runtime, load errors)
function handleHydraError(error) {
	let message = error.message || String(error)
	let details = null

	// Format details based on error type
	if (error.line != null) {
		details = `Line ${error.line}${error.column != null ? `:${error.column}` : ''}`
		if (error.source) {
			details += ` - ${error.source}`
		}
	}
	if (error.suggestion) {
		message += ` (${error.suggestion})`
	}

	// Show toast based on error type
	const errorType = error.type || 'runtime'
	if (errorType === 'syntax') {
		toastStore.error(`Syntax error: ${message}`, details)
	} else if (errorType === 'load') {
		toastStore.warning(`Load error: ${message}`, details)
	} else {
		toastStore.error(message, details)
	}
}

async function render() {
    if (!context.value) return;
    // Wait for valid canvas dimensions
    if (!props.width || !props.height || props.width <= 0 || props.height <= 0) {
      console.warn('Hydra: Invalid canvas dimensions, skipping render');
      return;
    }
    let text = props.sketch;

		if (h === undefined) {
		  // Prevent concurrent Hydra creation
		  if (creatingHydra) {
		    console.log('Hydra: Already creating, will render when ready');
		    return;
		  }
		  creatingHydra = true;

    	// Ensure canvas has dimensions set before Hydra reads them
    	const canvas = context.value as HTMLCanvasElement;
    	canvas.width = props.width;
    	canvas.height = props.height;

    	try {
    	  if (props.useCoreRenderer) {
    	    // Mode: Core hydra-synth with renderer interface + vertex install()
    	    console.log("Creating Hydra via core + vertex install()");
    	    const HydraRenderer = (await import("hydra-synth")).default;
    	    const { install } = await import("hydra-synth/extensions/vertex/webgpu");

    	    h = new HydraRenderer({
    	      makeGlobal: props.makeGlobal,
    	      canvas: canvas,
    	      width: props.width,
    	      height: props.height,
    	      autoLoop: false,
    	      useWGSL: props.wgsl,
    	      gpuDevice: props.gpuDevice,
    	      numOutputs: props.numOutputs,
    	    });
    	    await h.ready();
    	    install(h);
    	    console.log("Core + vertex install() complete, renderer:", h.renderer?.capabilities?.name);
    	  } else {
    	    // Mode: Standalone createHydra from vertex extension (original behavior)
    	    console.log("Creating Hydra via standalone createHydra factory");
    	    const { createHydra } = await import("hydra-synth/extensions/vertex/webgpu");
    	    h = await createHydra({
    	      makeGlobal: props.makeGlobal,
    	      canvas: canvas,
    	      width: props.width,
    	      height: props.height,
    	      autoLoop: false,
    	      useWGSL: props.wgsl,
    	      gpuDevice: props.gpuDevice,
    	      preserveDrawingBuffer: props.preserveDrawingBuffer,
    	      numOutputs: props.numOutputs,
    	    });
    	    console.log("Standalone createHydra complete");
    	  }
    	} catch (err) {
    	  console.error('Failed to create Hydra instance:', err);
    	  creatingHydra = false;
    	  return;
    	}
    	creatingHydra = false;
    	// Knobs for parmed sketches (window.parm, window.midi); once per page, harmless without a controller
    	// The controller serves this Hydra too: a song's tempo and start from the MIDI clock, cues fired by notes,
    	// so a baked sketch plays here as it would anywhere the midi extension is loaded.
    	const mine = h;
    	installParm({ faders: useAppStore().prefs.parmFaders })
    	  .then(parm => { if (h === mine && parm && parm.midi && parm.midi.attachHydra) detachMidi = parm.midi.attachHydra(mine); })
    	  .catch(err => console.warn('parm install failed:', err));
    	if (props.reportHydra) {
    		props.reportHydra(h, context.value);
    	}
    	// Only start our own timer if parent isn't managing the loop
    	if (!props.externalLoop) {
    		stopAnimationTimer();
    		frameTimerKey = setInterval(animationTick, frameTime);
    	}
    	// Re-read sketch in case it changed while we were creating Hydra
    	text = props.sketch;
    }
    // hush if a key frame is requested. A new parmed sketch hushes too: chains an earlier sketch left on
    // other outputs keep calling parm() each frame, fight the new sketch for its slots and hold the knobs
    // (the same parmed code again, a re-eval for a variable's knob, keeps its feedback)
    if (props.sketchInfo?.key || (isParmed(text) && text !== lastEvaled)) h.synth.hush();
    lastEvaled = text;
    //console.log("Eval: " + text);
    // Skip eval if sketch is empty
    if (!text || text.trim() === '') return;
    let timeB4 = performance.now();
    try {
 		  await h.eval(text);
 		} catch (err) {
 		  console.error('Hydra eval error:', err);
 		  return;
 		}
 		if (props.evalDone && !props.sketchInfo?.step) {   // a morph's step is not one for live
 			props.evalDone(h, text, timeB4, props.sketchInfo?.key ? { key: true } : null);   // key: it began from a cleared slate (live keeps that)
 		}
 }
</script>


<template>
   <canvas ref="canvasElement" :width="width" :height="height" :style="canvasStyle"></canvas>
</template>

<style scoped>
canvas {
  margin: 0;
  padding: 0;
  border: 0;
  display: block;
}
</style>


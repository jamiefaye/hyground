// Utilities
import { defineStore } from 'pinia'

export const useAppStore = defineStore('app', {
  state: () => ({
    isFullscreen: false,
    // What the stage in this page draws with: true WebGPU, false WebGL, null when there is no stage
    // here or it has not said yet. The edit monitors follow it, so a monitor shows what the stage will
    stageGpu: null,
    // The sketch bank's editors, kept here so the bank is as it was when its window is closed and
    // opened again: each editor's text and the sketch its monitor was showing. For as long as the
    // page is; what an editor had beyond that (its undo, a parm under way, a show of its own) goes
    // with the window
    bank: [{ id: 0, text: '', shown: '' }],
    bankNext: 1,
    // Editor preferences (the settings panel edits them; Editors and the live view read them)
    prefs: {
      monitors: true,       // a monitor Hydra beside each editor
      limitHeight: false,   // short editors
      autoStage: false,     // whatever lands in a monitor goes to the stage too, parms included (the Send icon's latch, a long press)
      autoParm: false,      // whatever lands in a monitor (or on the stage, live) is parmed on arrival
      keepPass: false,      // leaving parm writes the pass (cue 0) though nobody kept it: for recording a performance (the `keep` beside 0 on the cue strip)
      parmLabels: true,     // a parmed constant's cell shows the knob's label (osc1) beside the value
      parmFaders: true,     // parm puts knobs on a controller's faders too (the XL3: faders first, then encoders); off, named constants alone
      fxDefault: 'dissolve', // how a key scene with no transition of its own arrives on the stage with Fx on: 'dissolve' or 'cut'
      generate: false,      // the shuffle makes a sketch with the generator instead of loading an example (Alt does either way)
    },
    // The random sketch generator's settings (RandomHydra reads them live), one set for every editor;
    // the generator box (settings > Generator) edits them
    gen: {
      minFunctions: 3,
      maxFunctions: 8,
      minValue: 0,
      maxValue: 5,
      arrowFunctionProb: 10,   // chance of an argument being an arrow function
      mouseFunctionProb: 0,    // ... one that reads the mouse (() => mouse.x)
      modulateItselfProb: 20,  // chance a modulator takes o0 (modulate(o0, 1))
      exclusiveSourceList: [],
      exclusiveFunctionList: [],
      ignoredList: ['solid', 'brightness', 'luma', 'invert', 'posterize', 'thresh', 'layer', 'modulateScrollX', 'modulateScrollY'],
    },
  }),
  actions: {
    setFullscreen (value) {
      this.isFullscreen = value;
    },
  },
})

<script setup lang="ts">
  // Settings: the stage's modes and the editors' options, in one box (gear on the stage's row).
  // Stage options are HydraStage's panelParams; editor options are the app store's prefs, read by
  // the Editors panel, the popup and the live view alike.
  import { useAppStore } from '@/stores/app';

  const props = defineProps({
    params: Object,
    syphonAvailable: Boolean,
    openDebug: Function,       // shows and hides the debug window (HydraStage)
    openGenerator: Function,   // shows and hides the generator's own box (HydraStage)
  });
  const prefs = useAppStore().prefs;
  import { transitionNames } from '../stage-fx.js';
  const fxNames = transitionNames();   // cut, then every transition in the table

  // The local asset store (hyv's src/lib/assets.js): the files sketches load, kept in this browser
  import { onBeforeUnmount, onMounted, ref } from 'vue';
  import { assets } from 'hydra-synth/src/lib/assets.js';
  import { exportZip, loadLine, sizeText, storeFiles } from '../asset-drop.js';
  const files = ref([]);
  const note = ref('');
  const picker = ref(null);
  const refresh = async () => { files.value = await assets.list(); };
  let unwatch = null;
  onMounted(() => { refresh(); unwatch = assets.onChange(refresh); });
  onBeforeUnmount(() => { if (unwatch) unwatch(); });
  async function pick (e) { await storeFiles(e.target.files, (t) => { note.value = t; }); e.target.value = ''; }
  async function copyLine (m) { const t = loadLine(m); try { await navigator.clipboard.writeText(t); note.value = `copied: ${t}`; } catch (err) { note.value = t; } }
</script>

<template>
  <div class="settings">
    <h4>Stage</h4>
    <label title="Transitions between scenes: a key scene arrives by the transition set on it in the film strip (the box at its top left); one that is not key plays over what is running. Needs WebGPU"><input v-model="props.params.fx" type="checkbox"> Fx</label>
    <label title="With Fx on: how a key scene arrives when it has no transition of its own">&nbsp;&nbsp;key scenes by <select v-model="prefs.fxDefault"><option v-for="n in fxNames" :key="n" :value="n">{{ n }}</option></select></label>
    <label title="The stage draws with WebGPU (on unless this machine has none). Untick for WebGL, to check an issue; Fx needs WebGPU"><input v-model="props.params.wgsl" type="checkbox"> WebGPU</label>
    <label title="Core renderer interface (plugin architecture)"><input v-model="props.params.useCoreRenderer" type="checkbox"> Core</label>
    <label title="Quad rendering"><input v-model="props.params.quad" type="checkbox"> Quad</label>
    <label v-if="props.syphonAvailable" title="Output to Syphon"><input v-model="props.params.syphon" type="checkbox"> Syphon</label>
    <button class="settings-button" title="A window that shows what the stage's runtimes are doing: each Hydra's outputs as small pictures, the transition in flight, clocks, cues, the parm's knobs, frame times and the log" @click="props.openDebug && props.openDebug()">Debug…</button>
    <h4>Controller</h4>
    <label title="Parm puts knobs on the controller's faders too, faders first (the XL3: 1-8 on the faders, then the encoders); off, only named constants (let x = ...) go to a fader"><input v-model="prefs.parmFaders" type="checkbox"> Parm faders</label>
    <h4 title="Pictures, video and models kept in this browser, so sketches load them without the network. A sketch names one by its file name, or by a URL ending in it. Drop files anywhere on the page to add them">Assets</h4>
    <div v-for="m in files" :key="m.key" class="asset">
      <span class="asset-name" :title="`${m.key} · ${m.type || 'file'} · click to copy the line that loads it`" @click="copyLine(m)">{{ m.key }}</span>
      <span class="asset-size">{{ sizeText(m.size) }}</span>
      <button class="asset-x" title="Remove this file from the store" @click="assets.remove(m.key)">×</button>
    </div>
    <div v-if="!files.length" class="asset-none">none yet: drop files on the page</div>
    <div class="asset-foot">
      <button class="settings-button" title="Choose pictures, video or models to keep, or a zip of them (a library exported on another machine, a pack someone made)" @click="picker && picker.click()">Add files</button>
      <button class="settings-button" :disabled="!files.length" title="Every file here in one zip, to take to another machine: Add files there, or drop the zip on the page" @click="(e) => exportZip(e.view || window, (t) => { note = t; })">Export</button>
      <span v-if="files.length" class="asset-size">{{ sizeText(files.reduce((n, m) => n + m.size, 0)) }} in all</span>
    </div>
    <input ref="picker" type="file" multiple accept="image/*,video/*,.glb,.gltf,.obj,.mtl,.bin,.zip" style="display: none" @change="pick">
    <div v-if="note" class="asset-none">{{ note }}</div>
    <h4>Generator</h4>
    <label title="The shuffle makes a sketch with the generator instead of loading a random example (Alt-click does either way)"><input v-model="prefs.generate" type="checkbox"> Generate</label>
    <button class="settings-button" title="The generator's settings: how many functions, argument ranges, which sources and functions" @click="props.openGenerator && props.openGenerator()">Generator settings…</button>
  </div>
</template>

<style scoped>
.settings { display: flex; flex-direction: column; gap: 4px; font: 13px sans-serif; color: #111; padding: 4px 8px 8px; }
.settings h4 { margin: 6px 0 2px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #666; }
.settings label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.settings-button { align-self: flex-start; font: inherit; padding: 2px 8px; margin-top: 2px; background: #f4f4f4; border: 1px solid #aaa; border-radius: 3px; cursor: pointer; }
.settings-button:hover { background: #e8e8e8; }
.asset { display: flex; align-items: center; gap: 6px; max-width: 260px; }
.asset-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 12px monospace; cursor: pointer; }
.asset-name:hover { text-decoration: underline; }
.asset-size, .asset-none { color: #777; font-size: 11px; white-space: nowrap; }
.asset-none { white-space: normal; max-width: 260px; }
.asset-x { border: 0; background: none; color: #a33; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
.asset-foot { display: flex; align-items: center; gap: 8px; }
</style>

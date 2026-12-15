<script setup lang="ts">

  import EditorView from './EditorView.vue';
  import { useAppStore } from '@/stores/app';

  // The editors' options are where they are used: monitors and limit height in the bar below, auto
  // stage and auto parm as latches on the Send and knob icons (a long press), parm labels on the
  // parm bar. They are the app's (prefs), so the live view on the stage shares them.
  const appStore = useAppStore();
  const prefs = appStore.prefs;

  // the editors are the app's (appStore.bank), not this component's: closing the bank's window
  // unmakes this, and opening it again finds each editor's text and its monitor's sketch
  const edList = appStore.bank;

  function addEd () {
    edList.push({ id: appStore.bankNext++, text: '', shown: '' });
  }

</script>

<template>
  <template v-for="(item, index) in edList" :key="item.id">
    <EditorView
      :index="index"
      :text="item.text"
      :shown="item.shown"
      @text-changed="t => { item.text = t; }"
      @shown="t => { item.shown = t; }"
      :limit="prefs.limitHeight"
      :show-vid="prefs.monitors"
      :auto-stage="prefs.autoStage"
      :auto-parm="prefs.autoParm"
      :parm-labels="prefs.parmLabels"
      :generate="prefs.generate"
    />
  </template>
  <div class="d-flex align-center ga-3">
    <v-btn id="EdAdd" variant="outlined" size="x-small" @click="addEd">New</v-btn>
    <label class="ed-opt" title="A monitor beside each editor"><input v-model="prefs.monitors" type="checkbox"> monitors</label>
    <label class="ed-opt" title="Short editors"><input v-model="prefs.limitHeight" type="checkbox"> limit height</label>
  </div>

</template>

<style scoped>
.ed-opt { font: 12px sans-serif; display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
</style>

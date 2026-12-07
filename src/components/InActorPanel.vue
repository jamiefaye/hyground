<script setup lang="ts">
import {InActorState} from "../InActorState.js";
import {ref, type Ref, reactive, onMounted, onBeforeUnmount, nextTick, watch} from "vue"
import { createFilmstrip } from 'strips';
import { readPasted, writeInAct } from 'hydra-synth/extensions/inact/inact-format.js';
import { openLiveLog, titleOf } from '../live-log.js';
import { crunch, crunchSeries } from '../crunch.js';

  const props = defineProps({
  	script: String,
  	updateScript: Function,
  	reportInActorState: Function,
  	hidden: Boolean,
  	source: String
	}); 

// holdDur: while playing, a sketch stays this long after the last touch of a parm control (0 = off)
let info = reactive({countdown: " 0.0", playerIndex: "", defaultDur: 2.0, maxDur: 0.0, holdDur: 0.0, holding: false, filename: "", dirty: false, hasplay: false, hasrecord: false, playing: false});

let state = new InActorState(props.updateScript, info);
if (props.reportInActorState) props.reportInActorState(state);
/*
watch(()=>props.script,
()=>{
state.pushSketch(props.script)
});
*/
	let settingsOpen = ref(false);

function openStateMenu(state, e) {
	settingsOpen.value = !settingsOpen.value;
}

// ---- the film strip: the player's list as frames in a row (strips' createFilmstrip) ----
// The strip works out an edit and reports it; the list is the player's (state.setList) and the
// undo is here. Scenes are cut, copied and pasted as InAct text, so the clipboard pastes into a
// text editor and out of one. Everything done is logged as `inact:`.
const stripOpen = ref(false);
const stripEl = ref(null);
const stripMode = ref(localStorage.getItem('hyg.inact.strip') === 'time' ? 'time' : 'scene');
const stripNote = ref('');
const stripSel = ref(null);
const canUndo = ref(false); const canRedo = ref(false);
let strip = null; let stripFrame = 0;
const undoA = []; const redoA = [];
const stacks = () => { canUndo.value = undoA.length > 0; canRedo.value = redoA.length > 0; };

// What the stacks hold is the show as it stood (state.snapshot(): the list and its file), so
// another show taking this one's place (new, open, a recording loaded) is a step like any other
// and undo brings the old one back: nothing asks "discard changes?" in the middle of a set.
const keep = (stack, snap) => { stack.push(snap); if (stack.length > 50) stack.shift(); };
(state as any).onList = (list, before) => {
	if (before && before.list.length) { keep(undoA, before); redoA.length = 0; }
	stacks(); stripNote.value = ''; showAt = null;
	if (strip && side.value === 'show') strip.setScenes(list);
};

// ---- live and show ----
// The strip shows one of two rows. The show is the document: it changes only when someone means
// it to (an edit here, a paste, take, keep). Live is what was on screen, kept without being
// asked (live-log.js): this page's session as it grows and the sessions before it, to look at,
// copy from and take from, never to change.
const side = ref('show');
const sessions = ref([]);
const liveId = ref('');
let liveScenes = [];
let showAt = null;       // where the show's selection ended when the strip last showed it: a take goes in after it
const liveLog = openLiveLog({ source: props.source || 'page' });
liveLog.prune();
const saveLive = () => { liveLog.flush(); };
window.addEventListener('pagehide', saveLive);

// a session's entries (sketches with the time each came up) as scenes: each stays until the next came up
const scenesOf = (entries) => (entries || []).map((en, i) => ({
	dur: i < entries.length - 1 ? Math.max(0, Math.round(entries[i + 1].timeStamp - en.timeStamp) / 1000) : 0,
	mark: !!en.mark, key: false, sketch: en.sketch,
	cues: (en.cues || []).map(c => ({ n: c.n, at: c.at })).sort((x, y) => x.at - y.at),
}));
const copyScene = (sc) => ({ ...sc, cues: (sc.cues || []).map(c => ({ ...c })) });

async function showLive (fit = false) {
	const ses = liveId.value ? await liveLog.load(liveId.value) : null;
	liveScenes = ses ? scenesOf(ses.entries) : [];
	if (strip && side.value === 'live') strip.setScenes(liveScenes, { fit });
}
async function refreshSessions () {
	sessions.value = await liveLog.list();
	if (!sessions.value.some(m => m.id === liveId.value)) liveId.value = sessions.value.length ? sessions.value[0].id : '';
}
(state as any).onLive = (entries) => {
	liveLog.write(entries);
	if (side.value !== 'live') return;
	if (liveId.value === liveLog.id || !liveId.value) refreshSessions().then(() => showLive());
};
async function setSide (next) {
	if (next === side.value && strip) return;
	if (side.value === 'show' && stripSel.value && stripSel.value.from !== undefined) showAt = stripSel.value.to + 1;
	side.value = next;
	if (!strip) return;
	strip.clearSelection();
	if (next === 'live') {
		strip.setEditable(false); strip.setPlayhead(null);
		await refreshSessions(); await showLive(true);
	} else {
		strip.setEditable(true); strip.setScenes(state.playA);
	}
}
// Scenes from live into the show: the selected ones, or the whole session with none selected.
// They go in after where the show's selection was, or at its end.
function take () {
	const sl = stripSel.value;
	const from = sl && sl.from !== undefined ? sl.from : 0;
	const to = sl && sl.from !== undefined ? sl.to : liveScenes.length - 1;
	const list = liveScenes.slice(from, to + 1).map(copyScene);
	if (!list.length) return;
	// what was taken begins from a cleared slate (key), so it plays the same wherever it is put:
	// in live it began over whatever was running then. K turns it off.
	list[0].key = true;
	const at = Math.min(state.playA.length, showAt === null ? state.playA.length : showAt);
	keep(undoA, state.snapshot()); redoA.length = 0;
	state.setList([...state.playA.slice(0, at), ...list, ...state.playA.slice(at)]);
	showAt = at + list.length; stacks();
	stripNote.value = `${list.length === 1 ? 'a scene' : list.length + ' scenes'} taken into the show at ${at}`;
	console.log('inact:', stripNote.value);
}
// The sketch on screen written into the scene of the show that is up: how a change made by hand
// while the show plays becomes the show's, and the only way it does.
function keepSketch () {
	const i = state.playerIndex; const scene = state.playA[i];
	const last = state.recordA[state.recordA.length - 1];
	if (!scene || !last || last.sketch === scene.sketch) { stripNote.value = scene ? 'the scene that is up is what is on screen: nothing to keep' : 'no scene of the show is up'; return; }
	keep(undoA, state.snapshot()); redoA.length = 0;
	const list = state.playA.map((sc, k) => (k === i ? { ...sc, sketch: last.sketch } : sc));
	state.setList(list); stacks();
	if (strip && side.value === 'show') strip.setScenes(list, { fit: false });
	stripNote.value = `what is on screen kept as scene ${i}`;
	console.log('inact:', stripNote.value);
}
// Crunch (crunch.js): the selected run of scenes, one sketch with its numbers changed along the
// way, made one scene: as its last version, or with the numbers that changed played as series.
function crunchSel (asSeries) {
	const sl = stripSel.value;
	if (!sl || sl.from === undefined || sl.to === sl.from) { stripNote.value = 'crunch: select the run of scenes to make one (Shift-click)'; return; }
	const run = state.playA.slice(sl.from, sl.to + 1);
	const r = asSeries ? crunchSeries(run, state.durOf({})) : crunch(run, state.durOf({}));
	if (r.why) { stripNote.value = `not crunched: ${r.why}`; console.log('inact:', stripNote.value); return; }
	keep(undoA, state.snapshot()); redoA.length = 0;
	const list = [...state.playA.slice(0, sl.from), r.scene, ...state.playA.slice(sl.to + 1)];
	state.setList(list); stacks();
	if (strip) { strip.setScenes(list, { fit: false }); strip.select(sl.from); }
	stripNote.value = asSeries
		? `scenes ${sl.from} to ${sl.to} crunched into one, ${r.moved} ${r.moved === 1 ? 'number' : 'numbers'} as series`
		: `scenes ${sl.from} to ${sl.to} crunched into their last version`;
	console.log('inact:', stripNote.value);
}
async function pinSession () {
	const m = sessions.value.find(x => x.id === liveId.value);
	if (!m) return;
	await liveLog.pin(m.id, !m.pinned); await refreshSessions();
}
async function forgetSession () {
	const id = liveId.value;
	if (!id) return;
	if (id === liveLog.id) { state.recordA.length = 0; liveLog.write(state.recordA); }
	await liveLog.forget(id);
	console.log('inact: a live session forgotten');
	liveId.value = ''; await refreshSessions(); await showLive(true);
}
// a scene of live asked for: its sketch comes up, and the show's player is not moved
function auditionLive (i, e) {
	const sc = liveScenes[i];
	if (sc && props.updateScript) props.updateScript(sc.sketch, { key: false, mark: false, dur: sc.dur }, e, 'step');
}

function stripEdit (e) {
	keep(undoA, state.snapshot());
	redoA.length = 0; stacks();
	state.setList(e.scenes);
	stripNote.value = e.label;
	console.log('inact:', e.label);
}
function stripUndo (from, to, word) {
	if (!from.length) return;
	to.push(state.snapshot());
	const snap = from.pop();
	state.restore(snap);
	if (strip && side.value === 'show') strip.setScenes(snap.list, { fit: false });
	stacks(); stripNote.value = word; console.log('inact:', word);
}
// the playhead, on the frames of the window the strip is in
function stripTick () {
	if (!strip) return;
	strip.setDefaultDur(state.durOf({}));
	if (side.value === 'show') strip.setPlayhead(state.position());
	stripFrame = strip.window.requestAnimationFrame(stripTick);
}
function closeStrip () {
	if (!strip) return;
	try { strip.window.cancelAnimationFrame(stripFrame); } catch (err) { /* its window has gone */ }
	strip.destroy(); strip = null;
}
async function toggleStrip () {
	stripOpen.value = !stripOpen.value;
	if (!stripOpen.value) { closeStrip(); return; }
	await nextTick();
	if (!stripEl.value || strip) return;
	strip = createFilmstrip(stripEl.value, {
		mode: stripMode.value,
		defaultDur: state.durOf({}),
		toText: writeInAct,
		fromText: readPasted,
		emptyText: 'an empty show: click here and paste sketches (InAct text, plain sketches, Hydra links), or open a file',
		onEdit: stripEdit,
		onOpen: (i, e) => (side.value === 'live' ? auditionLive(i, e) : state.jumpTo(e, i)),
		onSelection: (sl) => { stripSel.value = sl; },
	});
	if (side.value === 'live') { strip.setEditable(false); await refreshSessions(); await showLive(true); } else strip.setScenes(state.playA);
	stripTick();
}
function setStripMode (m) {
	stripMode.value = m; localStorage.setItem('hyg.inact.strip', m);
	if (strip) strip.setMode(m);
}
onBeforeUnmount(() => { closeStrip(); saveLive(); window.removeEventListener('pagehide', saveLive); });


</script>

<template>
<v-container fluid><v-row class='ga-1'>
<template v-if="!hidden">
	<v-tooltip text="Open an InAct file as the show">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidFileImport v-bind="tooltipProps" @click="(e)=>state.doFileImport(e)" />
		</template>
	</v-tooltip>
	<v-tooltip text="Film strip: the show as scenes in a row, to make, look over and edit">
		<template v-slot:activator="{ props: tooltipProps }">
			<IMdiFilmstrip v-bind="tooltipProps" :style="stripOpen ? 'color: #6cf' : ''" @click="toggleStrip" />
		</template>
	</v-tooltip>

	<template v-if="info.hasplay">
	<v-tooltip text="Fast Backward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidBackwardFast v-bind="tooltipProps" @click="(e)=>state.doFastBackward(e)" />
		</template>
	</v-tooltip>
	<v-tooltip text="Step Backward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidBackwardStep v-bind="tooltipProps" @click="(e)=>state.doStepBackward(e)" />
		</template>
	</v-tooltip>
	<template v-if="info.playing">
	<v-tooltip text="Pause">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6RegularCirclePause v-bind="tooltipProps" @click="(e)=>{state.doPlay(e)}" />
		</template>
	</v-tooltip>
	</template>
	<template v-if="!info.playing">
		<v-tooltip text="Play">
			<template v-slot:activator="{ props: tooltipProps }">
				<IFa6SolidPlay v-bind="tooltipProps" @click="(e)=>{state.doPlay(e)}" />
			</template>
		</v-tooltip>
	</template>
	<v-tooltip text="Step Forward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidForwardStep v-bind="tooltipProps" @click="(e)=>state.doStepForward(e)" />
		</template>
	</v-tooltip>
	<v-tooltip text="Fast Forward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidForwardFast v-bind="tooltipProps" @click="(e)=>state.doFastForward(e)" />
		</template>
	</v-tooltip>
	<v-tooltip text="Playback Settings">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidGear v-bind="tooltipProps" @click="(e)=>openStateMenu(state, e)" />
		</template>
	</v-tooltip>
  </template>

  <template v-if="settingsOpen">
   <v-row class="ga-2 pa-1">
     <v-col>
       <v-text-field
         v-model.number="info.defaultDur"
         label="Default Duration"
         type="number"
         min="0"
         max="60"
         step="0.1"
         suffix="sec"
         density="compact"
         hide-details
       />
     </v-col>
     <v-col>
       <v-text-field
         v-model.number="info.maxDur"
         label="Max Duration"
         type="number"
         min="0"
         max="300"
         step="0.1"
         suffix="sec"
         density="compact"
         hide-details
       />
     </v-col>
     <v-col>
       <v-tooltip text="While someone is adjusting the knobs, play waits: the sketch stays this long after the last touch (0 = off)">
         <template v-slot:activator="{ props: tooltipProps }">
           <v-text-field
             v-bind="tooltipProps"
             v-model.number="info.holdDur"
             label="Hold While Adjusting"
             type="number"
             min="0"
             max="300"
             step="1"
             suffix="sec"
             density="compact"
             hide-details
           />
         </template>
       </v-tooltip>
     </v-col>
   </v-row>
  </template>
&nbsp;{{info.playerIndex}}&nbsp;{{info.countdown}}<span v-if="info.holding" title="Someone is adjusting: holding this sketch">&nbsp;hold</span> {{info.filename}}
</template>
</v-row>
<div v-if="stripOpen && !hidden" class="inact-strip">
	<div class="inact-strip-head">
		<span class="inact-strip-side">
			<button :class="{ on: side === 'show' }" title="The show: the document. It plays, it is edited here, and it changes only when you mean it to" @click="setSide('show')">show</button>
			<button :class="{ on: side === 'live' }" title="Live: what was on screen, kept without being asked, this session and the ones before. To look at and take from, never changed" @click="setSide('live')">live</button>
		</span>
		<button :class="{ on: stripMode === 'scene' }" title="Every frame the same width: easy to find and move a scene, however short" @click="setStripMode('scene')">by scene</button>
		<button :class="{ on: stripMode === 'time' }" title="A frame as wide as its scene is long: the pacing, and a scene's right edge can be dragged" @click="setStripMode('time')">by time</button>
		<button title="The whole show in view" @click="strip && strip.zoomFit()">fit</button>
		<template v-if="side === 'live'">
		<select v-model="liveId" class="inact-strip-pick" title="The live session shown: this one as it grows, or an earlier one" @change="showLive(true)">
			<option v-if="!sessions.length" value="">nothing has come up yet</option>
			<option v-for="m in sessions" :key="m.id" :value="m.id">{{ titleOf(m) }}</option>
		</select>
		<button :disabled="!liveId" title="The selected scenes (all of them with none selected) copied into the show, after its selection or at its end" @click="take">take</button>
		<button :disabled="!liveId" title="Keep this session past the 30 days a session is kept, or let it go with the rest" @click="pinSession">{{ sessions.find(m => m.id === liveId)?.pinned ? 'unpin' : 'pin' }}</button>
		<button :disabled="!liveId" title="Let go of this session now (it cannot be brought back)" @click="forgetSession">forget</button>
		<span class="inact-strip-note">{{ stripNote || 'double-click: bring it up · Shift-click: more · copy works as text' }}</span>
		</template>
		<template v-else>
		<button :disabled="!stripSel || stripSel.from === undefined" title="The selected scenes again, after themselves (Cmd/Ctrl-D)" @click="strip && strip.duplicateSelection()">again</button>
		<button title="The scene that is up, made two where the playhead stands" @click="strip && strip.splitAt()">split</button>
		<button :disabled="!stripSel || stripSel.from === undefined" title="Mark the selected scenes, or take the mark off (M): fast forward stops at a mark" @click="strip && strip.toggleMark()">mark</button>
		<button :disabled="!stripSel || stripSel.from === undefined" title="Key (K): a key scene starts from a cleared slate (hush), so it looks the same however it is reached. Others play over whatever is running, as a live-coded change does" @click="strip && strip.toggleKey()">key</button>
		<button :disabled="!stripSel" title="Take out the selected scenes or cue (Delete)" @click="strip && strip.deleteSelection()">delete</button>
		<button :disabled="!stripSel || stripSel.from === undefined || stripSel.to === stripSel.from" title="Crunch: the selected run, one sketch with its numbers changed along the way, becomes one scene: its last version, for as long as the run lasted" @click="crunchSel(false)">crunch</button>
		<button :disabled="!stripSel || stripSel.from === undefined || stripSel.to === stripSel.from" title="Crunch to series: one scene, the first version, with each number that changed played as a series of the values it was set to, when it was set to them" @click="crunchSel(true)">to series</button>
		<button :disabled="!info.hasplay" title="What is on screen written into the scene that is up: a change made by hand becomes the show's only this way" @click="keepSketch">keep</button>
		<button :disabled="!canUndo" @click="stripUndo(undoA, redoA, 'undone')">undo</button>
		<button :disabled="!canRedo" @click="stripUndo(redoA, undoA, 'redone')">redo</button>
		<span class="inact-strip-file">
			<button title="An empty show (undo brings this one back)" @click="state.newShow()">new</button>
			<button title="Open an InAct file as the show (undo brings this one back)" @click="(e) => state.openFile(e)">open</button>
			<button :disabled="!info.hasplay" title="Save the show to its file; a show with no file asks for one" @click="(e) => state.save(e)">save</button>
			<button :disabled="!info.hasplay" title="Save the show to another file, which becomes its file" @click="(e) => state.savePlayer(e)">save as</button>
			<span :title="info.dirty ? 'changed since it was saved' : ''">{{ info.filename || (info.hasplay ? 'untitled' : '') }}{{ info.dirty ? ' •' : '' }}</span>
		</span>
		<span class="inact-strip-note">{{ stripNote || 'double-click: go there · drag: move · Shift-click: more · cut, copy, paste work as text' }}</span>
		</template>
	</div>
	<div ref="stripEl" />
</div>
</v-container>
</template>

<style scoped>
/* at the foot of the window it is in, clear of the bar: the bar's own row has no room for it */
.inact-strip { position: fixed; left: 0; right: 0; bottom: 0; z-index: 1400; background: #1c1c1c; border-top: 1px solid #555; text-align: left; }
.inact-strip-head { font: 12px monospace; color: #ddd; background: #333; padding: 2px 8px; white-space: nowrap; overflow: hidden; }
.inact-strip-head button { font: inherit; background: #333; color: #aaa; border: 1px solid #666; padding: 0 6px; margin-right: 6px; }
.inact-strip-head button.on { background: #6cf; border-color: #6cf; color: #111; }
.inact-strip-head button:disabled { color: #555; border-color: #444; }
.inact-strip-note { color: #888; margin-left: 6px; }
.inact-strip-side { margin-right: 8px; padding-right: 6px; border-right: 1px solid #666; }
.inact-strip-pick { font: inherit; background: #222; color: #ddd; border: 1px solid #666; margin-right: 6px; max-width: 320px; }
.inact-strip-file { margin-left: 8px; padding-left: 12px; border-left: 1px solid #666; color: #ddd; }
</style>


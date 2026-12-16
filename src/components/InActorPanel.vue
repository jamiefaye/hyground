<script setup lang="ts">
import { createInActPlayer, newInfo } from '../inact-player.js';
import {ref, type Ref, reactive, onMounted, onBeforeUnmount, nextTick, watch} from "vue"
import { createFilmstrip } from 'strips';
import { BEATS, entryInBeats, entryInSeconds, lengthWord, readLength, readPasted, writeInAct } from 'hydra-synth/extensions/inact/inact-format.js';
import { titleOf } from '../live-log.js';
import { crunchRun } from '../crunch.js';
import { portal } from 'hydra-synth/src/lib/windows.js';
import { assets } from 'hydra-synth/src/lib/assets.js';
import { gatherAssets } from 'hydra-synth/src/lib/asset-pack.js';
import { exportZip, importZip, isZipFile } from '../asset-drop.js';
import { frameLines } from '../baked-blocks.js';
import { fxLabel, transitionNames } from '../stage-fx.js';
import { keyOf, pagePicons } from '../picons.js';
import { pageLedger } from '../ledger.js';
const ledger = pageLedger();

  const props = defineProps({
  	script: String,
  	updateScript: Function,
  	reportInActorState: Function,
  	hidden: Boolean,
  	source: String,
  	// The player this panel shows (inact-player.js). A stage hands in its own, which outlives the
  	// panel (the row goes in fullscreen, the live editor closes) and may be shown by two panels at
  	// once. With none the panel makes one that lasts as long as it does (an editor's, which stays
  	// mounted and only hides).
  	player: Object
	}); 

const own = !props.player;
const player = props.player || createInActPlayer({ update: props.updateScript, source: props.source || 'page', info: reactive(newInfo()) });
const { state, info, liveLog } = player;
// a player handed in has been reported by whoever made it (its cues go where that one sends them)
if (own && props.reportInActorState) props.reportInActorState(state);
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
// what a frame shows of a sketch: its first comment, a line for its cue data, its first lines of code
const framed = new Map();
function frameText (scene) {
	const s = scene.sketch || '';
	let t = framed.get(s);
	if (t === undefined) { if (framed.size > 500) framed.clear(); t = frameLines(s); framed.set(s, t); }
	return t;
}
const stripOpen = ref(false);
const stripEl = ref(null);
const stripMode = ref(['time', 'scene', 'grid'].includes(localStorage.getItem('hyg.inact.strip')) ? localStorage.getItem('hyg.inact.strip') : 'scene');
// What a frame shows: the sketch's lines, its picon (a small picture taken when it last played:
// picons.js), the lines over the picture, or the picture above and the lines under (taller frames)
const FRAMES = ['text', 'picture', 'both', 'stack'];
const stripFrames = ref(FRAMES.includes(localStorage.getItem('hyg.inact.frames')) ? localStorage.getItem('hyg.inact.frames') : 'text');
const frameHeightFor = what => (what === 'stack' ? 184 : 96);
const picons = pagePicons();
const keys = new Map();   // a sketch's text -> its picon's key (the hash is not worked out every frame)
function piconOf (scene) {
	const s = scene.sketch || '';
	let k = keys.get(s);
	if (k === undefined) { if (keys.size > 2000) keys.clear(); k = keyOf(s); keys.set(s, k); }
	return picons.get(k);
}
const piconsOff = picons.onChange(() => { if (strip) strip.invalidate(); });
function setStripFrames (what) {
	if (!FRAMES.includes(what)) return;
	stripFrames.value = what; localStorage.setItem('hyg.inact.frames', what);
	if (strip) { strip.setShow(what); strip.setFrameHeight(frameHeightFor(what)); }
}
const stripNote = ref('');
const stripSel = ref(null);
let strip = null; let stripFrame = 0;
// The undo is the player's (another show taking this one's place is a step like any other, and
// undo brings the old one back). This panel is one view of the player: it is told when the show
// is replaced, when another view edits it and when live grows.
const view = {
	replaced: (list) => { stripNote.value = ''; showAt = null; if (strip && side.value === 'show') strip.setScenes(list); syncDur(); },
	edited: (list) => { if (strip && side.value === 'show') strip.setScenes(list, { fit: false }); syncDur(); },
	live: () => {
		if (side.value !== 'live') return;
		if (liveId.value === liveLog.id || !liveId.value) refreshSessions().then(() => showLive());
	},
};
const unwatch = player.watch(view);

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

// a session's entries (sketches with the time each came up) as scenes: each stays until the next came up
const scenesOf = (entries) => (entries || []).map((en, i) => ({
	dur: i < entries.length - 1 ? Math.max(0, Math.round(entries[i + 1].timeStamp - en.timeStamp) / 1000) : 0,
	mark: !!en.mark, key: !!en.key, sketch: en.sketch,
	...(en.key && en.fx && en.fx.name ? { fx: { ...en.fx } } : {}),   // how it came in: the transition that ran
	cues: (en.cues || []).map(c => ({ n: c.n, at: c.at })).sort((x, y) => x.at - y.at),
}));
const copyScene = (sc) => ({ ...sc, ...(sc.fx ? { fx: { ...sc.fx } } : {}), cues: (sc.cues || []).map(c => ({ ...c })) });

async function showLive (fit = false) {
	const ses = liveId.value ? await liveLog.load(liveId.value) : null;
	liveScenes = ses ? scenesOf(ses.entries) : [];
	if (strip && side.value === 'live') strip.setScenes(liveScenes, { fit });
}
async function refreshSessions () {
	sessions.value = await liveLog.list();
	if (!sessions.value.some(m => m.id === liveId.value)) liveId.value = sessions.value.length ? sessions.value[0].id : '';
}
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
	player.edit([...state.playA.slice(0, at), ...list, ...state.playA.slice(at)], view);
	showAt = at + list.length;
	stripNote.value = `${list.length === 1 ? 'a scene' : list.length + ' scenes'} taken into the show at ${at}`;
	console.log('inact:', stripNote.value);
}
// The sketch on screen written into the scene of the show that is up: how a change made by hand
// while the show plays becomes the show's, and the only way it does.
function keepSketch () {
	const i = state.playerIndex; const scene = state.playA[i];
	const last = state.recordA[state.recordA.length - 1];
	if (!scene || !last || last.sketch === scene.sketch) { stripNote.value = scene ? 'nothing to keep: what is on screen is the scene as the show has it. An edit has to run on the stage first (Send, or Mod-Enter in the live editor)' : 'no scene of the show is up'; return; }
	const list = state.playA.map((sc, k) => (k === i ? { ...sc, sketch: last.sketch } : sc));
	player.edit(list, view);
	if (strip && side.value === 'show') strip.setScenes(list, { fit: false });
	stripNote.value = `what is on screen kept as scene ${i}`;
	console.log('inact:', stripNote.value);
}
// Crunch (crunch.js): the selected run of scenes, one sketch with its numbers changed along the
// way, made one scene: as its last version, or with the numbers that changed played as series.
function crunchSel (asSeries) {
	const sl = stripSel.value;
	if (!sl || sl.from === undefined || sl.to === sl.from) { stripNote.value = 'crunch: select the run of scenes to make one (Shift-click)'; return; }
	// the run's times in seconds: what a series is written in (a scene in beats, at the tempo there is now)
	const run = state.playA.slice(sl.from, sl.to + 1).map(sc => entryInSeconds(sc, state.tempo()));
	// a run that changes sketch on the way (another function thrown in) comes back as one scene a sketch
	const r = crunchRun(run, state.durOf({}), asSeries);
	if (r.why) { stripNote.value = `not crunched: ${r.why}`; console.log('inact:', stripNote.value); return; }
	const list = [...state.playA.slice(0, sl.from), ...r.scenes, ...state.playA.slice(sl.to + 1)];
	player.edit(list, view);
	if (strip) { strip.setScenes(list, { fit: false }); strip.select(sl.from); }
	const into = r.scenes.length === 1 ? 'one' : `${r.scenes.length} (the sketch changed ${r.scenes.length - 1} ${r.scenes.length === 2 ? 'time' : 'times'} on the way)`;
	stripNote.value = asSeries
		? `scenes ${sl.from} to ${sl.to} crunched into ${into}, ${r.moved} ${r.moved === 1 ? 'number' : 'numbers'} as series`
		: `scenes ${sl.from} to ${sl.to} crunched into ${into}: the last version of each`;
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
// a scene of live asked for: its sketch comes up, and the show's player is not moved. The cues
// pressed under it when it was live are pressed again at their times, as a scene of the show's
// are (with Alt held it comes up bare)
function auditionLive (i, e) {
	const sc = liveScenes[i];
	if (!sc || !state.updateText) return;
	state.updateText(sc.sketch, { key: !!sc.key, mark: false, dur: sc.dur, ...(sc.fx ? { fx: sc.fx } : {}) }, e, 'step');   // as it came in then: from a cleared slate, by its transition
	const bare = !!(e && e.altKey);
	state.playCues(bare ? null : sc);
	if (sc.cues && sc.cues.length) { stripNote.value = bare ? 'brought up without its cues (Alt)' : `its cues play: ${sc.cues.map(c => `${c.n} at ${c.unit === BEATS ? lengthWord(c.at, c.unit) : Math.round(c.at * 10) / 10 + ' s'}`).join(', ')}`; console.log('inact:', stripNote.value); }
}

// ---- how a scene arrives: the box at a key scene's top left, and the list a click on it opens ----
// Only a key scene has the box (only it can take a transition: the others play over what is
// running). Empty is the default in settings; `cut` and the transitions are the scene's own, kept
// in its `//@ fx` line. A click sets the scenes selected when the one clicked is among them.
const fxNames = transitionNames();
const fxMenu = ref(null);   // { left, bottom, from, to, name, dur } while the list is open
const sceneJoin = (scene) => (scene.key ? { label: fxLabel(scene.fx), on: !!(scene.fx && scene.fx.name && scene.fx.name !== 'cut') } : null);
function fxDoc () { return stripEl.value ? stripEl.value.ownerDocument : document; }
const fxAway = (e) => { if (!(e.target && e.target.closest && e.target.closest('.inact-fx-menu'))) closeFxMenu(); };
const fxKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeFxMenu(); } };
function closeFxMenu () {
	if (!fxMenu.value) return;
	fxMenu.value = null;
	const d = fxDoc(); d.removeEventListener('pointerdown', fxAway, true); d.removeEventListener('keydown', fxKey, true);
}
function openJoin (i, { rect }) {
	closeFxMenu();
	const sc = strip.scenes[i]; if (!sc) return;
	const sl = strip.getSelection();
	const [from, to] = sl && sl.from !== undefined && i >= sl.from && i <= sl.to ? [sl.from, sl.to] : [i, i];
	const d = fxDoc(); const w = d.defaultView || window;
	fxMenu.value = { left: Math.max(4, Math.min(rect.left, w.innerWidth - 230)), bottom: Math.max(4, w.innerHeight - rect.top + 3), from, to, name: (sc.fx && sc.fx.name) || '', dur: sc.fx && sc.fx.dur >= 0 ? lengthWord(sc.fx.dur, sc.fx.unit) : '' };
	// a click anywhere else, or Escape, puts it away (the list itself stops its own clicks)
	setTimeout(() => { if (fxMenu.value) { d.addEventListener('pointerdown', fxAway, true); d.addEventListener('keydown', fxKey, true); } }, 0);
}
function setFx (name) {
	const m = fxMenu.value; if (!m || !strip) return;
	const len = readLength(m.dur);   // seconds, or beats with a b after the number
	const want = name ? { name, ...(name !== 'cut' && len ? { dur: len.v, ...(len.unit ? { unit: len.unit } : {}) } : {}) } : null;
	const same = (a, b) => (!a && !b) || (!!a && !!b && a.name === b.name && (a.dur ?? -1) === (b.dur ?? -1) && a.unit === b.unit);
	const what = m.to > m.from ? `scenes ${m.from} to ${m.to} arrive` : `scene ${m.from} arrives`;
	strip.change(`${what} by ${want ? fxLabel(want) : 'the default'}`, (sc) => {
		if (!sc.key || same(sc.fx, want)) return sc;
		const { fx, ...rest } = sc;
		return want ? { ...rest, fx: fx && fx.name === want.name && fx.args ? { ...want, args: fx.args } : want } : rest;
	}, m.from, m.to);
	closeFxMenu();
}

// ---- how long a scene stays, typed ----
// The field in the strip's header is for the selected scenes, or with none selected the scene
// that is up (so the one playing can be given more time without hunting for it). Empty or 0 is
// the player's default. It follows the selection and the playhead while it is not being typed in.
const durText = ref('');
const durFor = ref('');
let durTyping = false; let durWas = '';
function durTarget () {
	const sl = stripSel.value;
	if (sl && sl.from !== undefined) return [sl.from, sl.to];
	const i = state.playerIndex;
	return state.playA[i] ? [i, i] : null;
}
function syncDur () {
	if (durTyping) return;
	const t = side.value === 'show' ? durTarget() : null;
	const sc = t ? state.playA[t[0]] : null;
	const text = sc && sc.dur > 0 ? lengthWord(sc.dur, sc.unit) : '';
	const who = !t ? '' : t[1] > t[0] ? `scenes ${t[0]} to ${t[1]}` : `scene ${t[0]}`;
	if (text !== String(durText.value ?? '')) durText.value = text;
	if (who !== durFor.value) durFor.value = who;
}
// The show's rate, typed in the settings (a field half typed, or cleared, changes nothing)
function setRate (v) {
	const r = Number(v);
	if (v === '' || v === null || !isFinite(r) || r < 0) return;
	state.setRate(r);
	console.log(`inact: rate ${r}`);
}
function applyDur () {
	durTyping = false;
	const t = durTarget();
	// left as it was found: nothing is set (scenes of different times selected stay different)
	if (String(durText.value ?? '') === durWas) { syncDur(); return; }
	// seconds (12.5), or beats with a b after the number (16b); empty or 0 is the default time
	const typed = String(durText.value ?? '').trim();
	const len = typed === '' ? { v: 0 } : readLength(typed);
	if (!len) stripNote.value = `'${typed}' is not a time: seconds (12.5) or beats (16b)`;
	else if (strip && t) {
		const who = t[1] > t[0] ? `scenes ${t[0]} to ${t[1]} stay` : `scene ${t[0]} stays`;
		strip.change(len.v > 0 ? `${who} ${lengthWord(len.v, len.unit)}${len.unit ? '' : ' s'}` : `${who} the default time`, (sc) => {
			const unit = len.v > 0 ? len.unit : undefined;
			if ((sc.dur || 0) === len.v && sc.unit === unit) return sc;
			const { unit: was, ...rest } = sc;
			return { ...rest, dur: len.v, ...(unit ? { unit } : {}) };
		}, t[0], t[1]);
	}
	syncDur();
}
function leaveDur (e) { durTyping = false; syncDur(); e.target.blur(); }

// ---- Play, armed ----
// A long press on Play arms the player (it is a latch, as on the knob and Send icons): the show
// then starts from the top when the song does (a MIDI Start, from whatever sends the clock),
// pauses at its Stop and carries on at a Continue. A click plays and pauses as ever, armed or not.
const ARM_MS = 500;
let armTimer = null; let armPressed = false;
function playDown (evt) {
	if (evt.button) return;
	armPressed = false;
	clearTimeout(armTimer);
	armTimer = setTimeout(async () => {
		armTimer = null; armPressed = true;
		const on = !info.armed;
		const heard = await player.arm(on);
		stripNote.value = !on ? 'play is no longer armed' : heard ? 'play is armed: the show starts from the top when the song does (a MIDI Start)' : 'play is armed, but there is no MIDI here to hear a song start by';
		console.log('inact:', stripNote.value);
	}, ARM_MS);
}
function playUp () { clearTimeout(armTimer); armTimer = null; }
function playOff () { playUp(); armPressed = false; }
function playClick (e) {
	if (armPressed) { armPressed = false; return; }   // the click that ends a long press
	state.doPlay(e);
}

// ---- times in beats ----
// A scene's length, a cue's time and a transition's length may be in beats (`16b` in the file):
// the player counts them on the tempo. `to beats` / `to seconds` turns the selected scenes'
// times over at the tempo there is now; the strip draws a beat as long as it is at that tempo.
const tempoNow = ref(120);
const selInBeats = ref(false);
const hasBeats = sc => sc.unit === BEATS || (sc.cues || []).some(c => c.unit === BEATS) || !!(sc.fx && sc.fx.unit === BEATS);
const hasSeconds = sc => (sc.dur > 0 && sc.unit !== BEATS) || (sc.cues || []).some(c => c.unit !== BEATS) || !!(sc.fx && sc.fx.dur >= 0 && sc.fx.unit !== BEATS);
// the strip is drawn at a tempo that stands still: a MIDI clock's tempo wavers by a tenth of a bpm
// from frame to frame, and drawn at that every frame's width (and its picture) wavered with it
const stripUnit = thing => (thing.unit === BEATS ? { per: 60 / tempoNow.value, step: 'sketch' in thing ? 1 : 0.25, mark: 'b' } : null);
function syncBeats () {
	const bpm = state.tempo();
	if (Math.abs(bpm - tempoNow.value) > 0.5) { tempoNow.value = Math.round(bpm * 10) / 10; if (strip) strip.retime(); }
	const sl = stripSel.value;
	const run = side.value === 'show' && sl && sl.from !== undefined ? state.playA.slice(sl.from, sl.to + 1) : [];
	const all = run.length > 0 && run.some(hasBeats) && !run.some(hasSeconds);
	if (all !== selInBeats.value) selInBeats.value = all;
}
function unitSel () {
	const sl = stripSel.value; if (!strip || !sl || sl.from === undefined) return;
	const bpm = state.tempo(); const back = selInBeats.value;
	const who = sl.to > sl.from ? `scenes ${sl.from} to ${sl.to}` : `scene ${sl.from}`;
	const done = strip.change(`${who} in ${back ? 'seconds' : 'beats'} (at ${Math.round(bpm * 10) / 10} bpm)`, sc => (back ? entryInSeconds(sc, bpm) : entryInBeats(sc, bpm)), sl.from, sl.to);
	if (!done) stripNote.value = back ? 'nothing there is in beats' : 'nothing there has a time in seconds (a scene on the default time has no beats to be)';
}

function stripEdit (e) {
	player.edit(e.scenes, view);
	stripNote.value = e.label;
	console.log('inact:', e.label);
}
function stripUndo (redo) {
	const snap = redo ? player.redo(view) : player.undo(view);
	if (!snap) return;
	if (strip && side.value === 'show') strip.setScenes(snap.list, { fit: false });
	stripNote.value = redo ? 'redone' : 'undone'; console.log('inact:', stripNote.value);
}
// the playhead, on the frames of the window the strip is in
function stripTick () {
	if (!strip) return;
	strip.setDefaultDur(state.durOf({}));
	if (side.value === 'show') strip.setPlayhead(state.position());
	syncDur(); syncBeats();
	stripFrame = strip.window.requestAnimationFrame(stripTick);
}
function closeStrip () {
	closeFxMenu();
	if (!strip) return;
	try { strip.window.cancelAnimationFrame(stripFrame); } catch (err) { /* its window has gone */ }
	strip.destroy(); strip = null;
}
// ---- a show with the files it loads (hyv's asset-pack.js) ----
// `save with assets` writes a zip of the show and what its sketches load: what the local store has,
// and what can be fetched from where the sketches say, which is kept locally from then on. What
// cannot be had is named. The sketches are not changed (the store answers for their URLs), and the
// show's own file stays what it was: the zip is a copy to take elsewhere.
async function saveWithAssets (e) {
	const text = state.playerToText();
	const say = (t) => { stripNote.value = t; console.log('inact:', t); };
	let got = null;
	const name = `${(info.filename || 'show').replace(/\.[^.]*$/, '')}.zip`;
	const done = await exportZip((e && e.view) || window, () => {}, {
		name,
		prepare: async () => { say('gathering what the show loads…'); got = await gatherAssets(assets, text); return { keys: got.keys, show: text }; },
	});
	if (!done) { if (got) say('the zip could not be written'); return; }
	const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
	say(`${done.name}: the show with ${n(done.files, 'asset', 'assets')}${got.fetched.length ? ` (${got.fetched.length} fetched, and local from now on)` : ''}${got.missing.length ? `; not to be had: ${got.missing.join(', ')}` : ''}`);
}
// `open` takes an InAct file or such a zip: its assets go into the store and its show is the show
// (with no file of its own: the first save asks where)
async function openShow (e) {
	const win = (e && e.view) || window;
	if (!win.showOpenFilePicker) return state.openFile(e);
	let fh;
	try { fh = (await win.showOpenFilePicker())[0]; } catch (err) { if (err.name !== 'AbortError') console.error('inact: could not open the file picker', err); return; }
	return openShowFile(await fh.getFile(), fh);
}
async function openShowFile (file, fh = null) {
	if (!isZipFile(file)) { state.loadPlayer(await file.text(), { handle: fh, name: file.name }); return; }
	let line = '';
	const r = await importZip(file, (t) => { line = t; });
	if (r && r.show) state.loadPlayer(r.show, { handle: null, name: file.name.replace(/\.zip$/i, '') });
	stripNote.value = r && r.show ? line.replace(/; it has a show.*$/, '') : `${line || file.name}${r ? '; no show in it' : ''}`;
	console.log('inact:', stripNote.value);
}
if (typeof window !== 'undefined') window.hygShow = { saveWithAssets, openShowFile };   // the panel last made, for the console and for tests
async function toggleStrip () {
	stripOpen.value = !stripOpen.value;
	if (!stripOpen.value) { closeStrip(); if (stripPortal) stripPortal.close(); return; }
	await makeStrip();
}
// Detached: the strip in a window of its own (hyv's portal, as the cue graph has: a popup placed and
// remembered by screen set, or a box over the page when popups are blocked; keys come back to this
// page). It stays up there when the panel's row is hidden (the stage in fullscreen). The strip is
// made again on each move, since it draws on the frames of the window it is in.
const stripRoot = ref(null);
let stripPortal = null;
async function detachStrip () {
	if (stripPortal && !stripPortal.closed) { stripPortal.close(); return; }
	const p = await portal(`hyg-film-strip${props.source ? '-' + props.source : ''}`, { role: 'panel', title: `Film strip${props.source ? ': ' + props.source : ''}`, width: 1200, height: stripFrames.value === 'stack' ? 330 : 240, minInnerHeight: stripFrames.value === 'stack' ? 240 : 150, boxStyle: 'position: fixed; left: 8px; right: 8px; bottom: 8px; z-index: 1500; background: #1c1c1c; border: 1px solid #555; box-sizing: border-box;' });
	if (!p) return;
	stripPortal = p;
	if (!p.boxed) {   // a window of its own never scrolls (see the cue graph)
		p.document.documentElement.style.overflow = 'hidden';
		Object.assign(p.document.body.style, { overflow: 'hidden', margin: '0' });
	}
	p.onClose(async () => { stripPortal = null; closeStrip(); stripRoot.value = null; if (stripOpen.value) await makeStrip(); });
	closeStrip();
	stripRoot.value = p.root;
	console.log(`inact: the film strip is in ${p.boxed ? 'a box over the page (the popup was blocked)' : 'a window of its own'}`);
	await makeStrip();
}
async function makeStrip () {
	await nextTick();
	if (!stripEl.value || strip) return;
	strip = createFilmstrip(stripEl.value, {
		mode: stripMode.value,
		show: stripFrames.value,
		frameHeight: frameHeightFor(stripFrames.value),
		picture: piconOf,
		onDraw: ms => ledger.add('strips film', ms),
		// the matrix: as many rows as the window it is in has room for (its own window: most of it; at the foot of a page: a few)
		gridMaxHeight: () => { const w = stripEl.value && stripEl.value.ownerDocument.defaultView; return stripRoot.value && w ? Math.max(150, w.innerHeight - 64) : Math.max(150, Math.min(320, ((w || window).innerHeight || 800) * 0.4)); },
		defaultDur: state.durOf({}),
		toText: writeInAct,
		text: frameText,
		fromText: readPasted,
		emptyText: 'an empty show: click here and paste sketches (InAct text, plain sketches, Hydra links), or open a file',
		join: sceneJoin,
		onJoin: openJoin,
		unit: stripUnit,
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
// A player of this panel's own goes with it, stopped. One handed in plays on: it is its maker's.
onBeforeUnmount(() => { piconsOff(); closeStrip(); if (stripPortal) stripPortal.close(); unwatch(); if (own) player.dispose(); else liveLog.flush(); });


</script>

<template>
<v-container fluid><v-row class='ga-1'>
<!-- the bar's tooltips open below their button: to the side (the default) the label lay over the next buttons
     and the scene counter, so stepping to a place by the fast forward button could not be read -->
<template v-if="!hidden">
	<v-tooltip location="bottom" text="Open an InAct file as the show">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidFileImport v-bind="tooltipProps" @click="(e)=>state.doFileImport(e)" />
		</template>
	</v-tooltip>
	<v-tooltip location="bottom" text="Film strip: the show as scenes in a row, to make, look over and edit">
		<template v-slot:activator="{ props: tooltipProps }">
			<IMdiFilmstrip v-bind="tooltipProps" :style="stripOpen ? 'color: #6cf' : ''" @click="toggleStrip" />
		</template>
	</v-tooltip>

	<template v-if="info.hasplay">
	<v-tooltip location="bottom" text="Fast Backward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidBackwardFast v-bind="tooltipProps" @click="(e)=>state.doFastBackward(e)" />
		</template>
	</v-tooltip>
	<v-tooltip location="bottom" text="Step Backward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidBackwardStep v-bind="tooltipProps" @click="(e)=>state.doStepBackward(e)" />
		</template>
	</v-tooltip>
	<template v-if="info.playing">
	<v-tooltip location="bottom" :text="info.armed ? 'Pause. Armed: a MIDI Start begins the show from the top again. Long press: off' : 'Pause. Long press: arm it, to start with the song'">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6RegularCirclePause v-bind="tooltipProps" :class="{ 'inact-armed': info.armed }" @click="playClick" @pointerdown="playDown" @pointerup="playUp" @pointerleave="playOff" />
		</template>
	</v-tooltip>
	</template>
	<template v-if="!info.playing">
		<v-tooltip location="bottom" :text="info.armed ? 'Play. Armed: the show starts from the top when the song does (a MIDI Start), pauses with its Stop. Long press: off' : 'Play. Long press: arm it, and the show starts from the top when the song does (a MIDI Start)'">
			<template v-slot:activator="{ props: tooltipProps }">
				<IFa6SolidPlay v-bind="tooltipProps" :class="{ 'inact-armed': info.armed }" @click="playClick" @pointerdown="playDown" @pointerup="playUp" @pointerleave="playOff" />
			</template>
		</v-tooltip>
	</template>
	<v-tooltip location="bottom" text="Step Forward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidForwardStep v-bind="tooltipProps" @click="(e)=>state.doStepForward(e)" />
		</template>
	</v-tooltip>
	<v-tooltip location="bottom" text="Fast Forward">
		<template v-slot:activator="{ props: tooltipProps }">
			<IFa6SolidForwardFast v-bind="tooltipProps" @click="(e)=>state.doFastForward(e)" />
		</template>
	</v-tooltip>
	<v-tooltip location="bottom" text="Playback Settings">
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
       <v-tooltip text="The show's rate: 1 as written, 0.5 half as fast (scenes stay twice as long, cues come at the same place in the picture, the picture moves at half pace), 0 stands still">
         <template v-slot:activator="{ props: tooltipProps }">
           <v-text-field
             v-bind="tooltipProps"
             :model-value="info.rate"
             label="Rate"
             type="number"
             min="0"
             max="8"
             step="0.05"
             suffix="x"
             density="compact"
             hide-details
             @update:model-value="setRate"
           />
         </template>
       </v-tooltip>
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
<Teleport :disabled="!stripRoot" :to="stripRoot || 'body'">
<div v-if="stripOpen && (!hidden || stripRoot)" class="inact-strip" :class="{ detached: !!stripRoot }">
	<div class="inact-strip-head">
		<button :title="stripRoot ? 'Back to the foot of the window' : 'The film strip in a window of its own'" @click="detachStrip">{{ stripRoot ? 'attach' : 'detach' }}</button>
		<span class="inact-strip-side">
			<button :class="{ on: side === 'show' }" title="The show: the document. It plays, it is edited here, and it changes only when you mean it to" @click="setSide('show')">show</button>
			<button :class="{ on: side === 'live' }" title="Live: what was on screen, kept without being asked, this session and the ones before. To look at and take from, never changed" @click="setSide('live')">live</button>
		</span>
		<button :class="{ on: stripMode === 'scene' }" title="Every frame the same width: easy to find and move a scene, however short" @click="setStripMode('scene')">by scene</button>
		<button :class="{ on: stripMode === 'time' }" title="A frame as wide as its scene is long: the pacing, and a scene's right edge can be dragged" @click="setStripMode('time')">by time</button>
		<button :class="{ on: stripMode === 'grid' }" title="The matrix: every scene a small cell, row after row, to find one and go to it (double-click or Enter). Scenes are selected, moved, copied and deleted here as in a row; cues, a scene's length by its edge and how it arrives are for the rows. − and + make the cells smaller and bigger" @click="setStripMode('grid')">matrix</button>
		<select :value="stripFrames" class="inact-strip-pick" title="What a frame shows: the sketch's first lines, its picture (taken when it last played, here or on the stage; a sketch not yet played has none and shows its lines), the lines over the picture, or the picture above and the lines under it" @change="setStripFrames($event.target.value)">
			<option value="text">text</option>
			<option value="picture">picture</option>
			<option value="both">both</option>
			<option value="stack">over/under</option>
		</select>
		<button title="Zoom out (also Cmd or Ctrl with the wheel, or a pinch, about the pointer)" @click="strip && strip.zoom(1 / 1.5)">−</button>
		<button title="Zoom in: wider frames (also Cmd or Ctrl with the wheel, or a pinch, about the pointer); the wheel alone scrolls" @click="strip && strip.zoom(1.5)">+</button>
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
		<label class="inact-strip-dur" :title="durFor ? `How long ${durFor} ${durFor.includes(' to ') ? 'stay' : 'stays'}: seconds (12.5), or beats with a b after the number (16b: counted on the tempo, a song's while a MIDI clock runs, and ending on a beat). Enter sets it, empty is the default time. With no scene selected this is the scene that is up` : 'Select a scene to set how long it stays'">stays
			<input v-model="durText" type="text" inputmode="decimal" :disabled="!durFor" :placeholder="String(state.durOf({}))" @focus="durTyping = true; durWas = String(durText ?? '')" @blur="applyDur" @keydown.enter="$event.target.blur()" @keydown.escape="leaveDur" @keydown.stop>
		</label>
		<button :disabled="!stripSel || stripSel.from === undefined" :title="selInBeats ? `The selected scenes' times back in seconds, at the tempo there is now (${Math.round(tempoNow)} bpm)` : `The selected scenes' times in beats: how long each stays to the nearest beat, its cues and its transition to the nearest quarter, at the tempo there is now (${Math.round(tempoNow)} bpm). A scene in beats follows the tempo and ends on a beat`" @click="unitSel">{{ selInBeats ? 'to seconds' : 'to beats' }}</button>
		<button :disabled="!stripSel || stripSel.from === undefined" title="Key (K): a key scene starts from a cleared slate (hush), so it looks the same however it is reached. Others play over whatever is running, as a live-coded change does" @click="strip && strip.toggleKey()">key</button>
		<button :disabled="!stripSel" title="Take out the selected scenes or cue (Delete)" @click="strip && strip.deleteSelection()">delete</button>
		<button :disabled="!stripSel || stripSel.from === undefined || stripSel.to === stripSel.from" title="Crunch: the selected run, one sketch with its numbers changed along the way, becomes one scene: its last version, for as long as the run lasted" @click="crunchSel(false)">crunch</button>
		<button :disabled="!stripSel || stripSel.from === undefined || stripSel.to === stripSel.from" title="Crunch to series: one scene, the first version, with each number that changed played as a series of the values it was set to, when it was set to them" @click="crunchSel(true)">to series</button>
		<button :disabled="!info.hasplay" title="What is on screen written into the scene that is up: a change made by hand becomes the show's only this way" @click="keepSketch">keep</button>
		<button :disabled="!info.canUndo" @click="stripUndo(false)">undo</button>
		<button :disabled="!info.canRedo" @click="stripUndo(true)">redo</button>
		<span class="inact-strip-file">
			<button title="An empty show (undo brings this one back)" @click="state.newShow()">new</button>
			<button title="Open an InAct file as the show, or a zip of a show with its assets (undo brings this one back)" @click="openShow">open</button>
			<button :disabled="!info.hasplay" title="Save the show to its file; a show with no file asks for one" @click="(e) => state.save(e)">save</button>
			<button :disabled="!info.hasplay" title="Save the show to another file, which becomes its file" @click="(e) => state.savePlayer(e)">save as</button>
			<button :disabled="!info.hasplay" title="A zip of the show and the pictures, video and models its sketches load, to take to another machine. What is not stored locally is fetched where it can be. The show's own file stays as it is" @click="saveWithAssets">save with assets</button>
			<span :title="info.dirty ? 'changed since it was saved' : ''">{{ info.filename || (info.hasplay ? 'untitled' : '') }}{{ info.dirty ? ' •' : '' }}</span>
		</span>
		<span class="inact-strip-note">{{ stripNote || 'double-click: go there · drag: move · Shift-click: more · cut, copy, paste work as text' }}</span>
		</template>
	</div>
	<div ref="stripEl" />
	<!-- the list a key scene's box opens: how it arrives -->
	<div v-if="fxMenu" class="inact-fx-menu" :style="{ left: fxMenu.left + 'px', bottom: fxMenu.bottom + 'px' }" @pointerdown.stop @keydown.stop>
		<div class="inact-fx-title">{{ fxMenu.to > fxMenu.from ? `scenes ${fxMenu.from} to ${fxMenu.to} arrive by` : `scene ${fxMenu.from} arrives by` }}</div>
		<button :class="{ on: !fxMenu.name }" title="Nothing of its own: the default in settings (key scenes by ...)" @click="setFx('')">default</button>
		<button v-for="n in fxNames" :key="n" :class="{ on: fxMenu.name === n }" @click="setFx(n)">{{ n }}</button>
		<label title="How long the transition takes: seconds of the show (0.5), or beats with a b after the number (2b). Empty is the transition's own length. Type it, then choose (or Enter for the one lit)">over
			<input v-model="fxMenu.dur" type="text" inputmode="decimal" placeholder="its own" @keydown.enter="setFx(fxMenu.name)" @keydown.escape="closeFxMenu">
		</label>
	</div>
</div>
</Teleport>
</v-container>
</template>

<style scoped>
/* at the foot of the window it is in, clear of the bar: the bar's own row has no room for it */
.inact-strip { position: fixed; left: 0; right: 0; bottom: 0; z-index: 1400; background: #1c1c1c; border-top: 1px solid #555; text-align: left; }
/* the header wraps onto more rows in a narrow window: it was one clipped row, and save and the rest
   of the file buttons at its end could not be reached. Only the note gives way (it is cut short) */
.inact-strip.detached { position: static; border-top: 0; }
.inact-strip-head { font: 12px monospace; color: #ddd; background: #333; padding: 2px 8px; display: flex; flex-wrap: wrap; align-items: center; row-gap: 3px; }
.inact-strip-head > * { flex: none; white-space: nowrap; }
.inact-strip-head button { font: inherit; background: #333; color: #aaa; border: 1px solid #666; padding: 0 6px; margin-right: 6px; }
.inact-strip-head button.on { background: #6cf; border-color: #6cf; color: #111; }
.inact-strip-head button:disabled { color: #555; border-color: #444; }
.inact-strip-head > .inact-strip-note { color: #888; margin-left: 6px; flex: 1 1 8em; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.inact-strip-side { margin-right: 8px; padding-right: 6px; border-right: 1px solid #666; }
.inact-strip-pick { font: inherit; background: #222; color: #ddd; border: 1px solid #666; margin-right: 6px; max-width: 320px; }
.inact-armed { color: #fc6; filter: drop-shadow(0 0 3px #fc6); }
.inact-strip-dur { margin-right: 6px; color: #aaa; }
.inact-strip-dur input { font: inherit; width: 5.5em; background: #222; color: #ddd; border: 1px solid #666; padding: 0 3px; }
.inact-strip-dur input:disabled { color: #555; border-color: #444; }
.inact-fx-menu { position: fixed; z-index: 1600; font: 12px monospace; color: #ddd; background: #2b2b2b; border: 1px solid #f9c; padding: 4px 6px; box-shadow: 0 2px 8px rgba(0,0,0,0.5); white-space: nowrap; }
.inact-fx-title { color: #f9c; margin-bottom: 3px; }
.inact-fx-menu button { font: inherit; background: #333; color: #aaa; border: 1px solid #666; padding: 0 6px; margin-right: 4px; }
.inact-fx-menu button.on { background: #f9c; border-color: #f9c; color: #111; }
.inact-fx-menu label { color: #aaa; margin-left: 4px; }
.inact-fx-menu input { font: inherit; width: 5em; background: #222; color: #ddd; border: 1px solid #666; padding: 0 3px; }
.inact-strip-file { margin-left: 8px; padding-left: 12px; border-left: 1px solid #666; color: #ddd; }
</style>


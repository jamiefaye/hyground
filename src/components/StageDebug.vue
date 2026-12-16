<script setup>
  // The stage's debug window: the runtimes as they stand, a few times a second. A reading only:
  // nothing here changes a Hydra, the show or the parm. What is read, and how, is src/stage-debug.js;
  // the small pictures are src/stage-debug-pictures.js (WebGPU only). Opened from settings (Debug…)
  // into a window of its own (HydraStage toggleDebug), so it sits on the laptop while the stage plays.
  import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
  import { bytesText, createLogTap, secs, stageFacts } from '../stage-debug.js';
  import { createPictures } from '../stage-debug-pictures.js';
  import { ledgerText, pageLedger } from '../ledger.js';

  const props = defineProps({
    // () => { fx, canvas, player, parm, meter, sketch }: the stage's own things, asked for at each reading
    sources: { type: Function, required: true },
  });

  const EVERY = 200;            // ms between readings
  const CW = 192; const CH = 108;
  const facts = shallowRef(null);
  const lines = shallowRef([]);
  const hold = ref(false);      // stand still, to read it
  const pics = ref(true);
  const note = ref('');
  const root = ref(null);
  const logBox = ref(null);
  // the ledger (src/ledger.js): where each frame went, counted only while this window is open
  const ledger = pageLedger();
  const spent = shallowRef(null);
  const graph = ref(null);
  const GROUPS = { stage: '#f9c', monitors: '#9cc7ff', picons: '#7fd18a', strips: '#f2b84b', debug: '#7f858d' };
  const colourOf = g => GROUPS[g] || '#c9a6ff';
  const GPU = '#ff8a80';
  // Every frame a column: the main thread's time stacked by who spent it, the stage's at the foot;
  // the white line is the frame itself (flat on the period when nothing is late), the red one the
  // longest wait for the GPU. The scale is two frame periods.
  function drawGraph (r) {
    const el = graph.value;
    if (!el || !r) return;
    const win = el.ownerDocument.defaultView || window;
    const dpr = win.devicePixelRatio || 1;
    const W = el.clientWidth; const H = el.clientHeight;
    if (!(W > 0 && H > 0)) return;
    if (el.width !== Math.round(W * dpr) || el.height !== Math.round(H * dpr)) { el.width = Math.round(W * dpr); el.height = Math.round(H * dpr); }
    const c = el.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#0e0f11'; c.fillRect(0, 0, W, H);
    const top = r.period * 2; const y = ms => H - Math.min(1, ms / top) * H;
    const n = 240; const cw = W / n; const x0 = (n - r.frames) * cw;
    const cpu = r.rows.filter(x => x.kind === 'cpu'); const gpu = r.rows.filter(x => x.kind === 'gpu');
    for (let i = 0; i < r.frames; i++) {
      let at = 0;
      for (const row of cpu) {
        const v = row.hist[i] || 0;
        if (!(v > 0)) continue;
        c.fillStyle = colourOf(row.group);
        c.fillRect(x0 + i * cw, y(at + v), Math.max(1, cw - 0.5), y(at) - y(at + v));
        at += v;
      }
    }
    const line = (colour, valueAt) => {
      c.strokeStyle = colour; c.lineWidth = 1; c.beginPath();
      for (let i = 0; i < r.frames; i++) { const px = x0 + (i + 0.5) * cw; const py = y(valueAt(i)); if (i) c.lineTo(px, py); else c.moveTo(px, py); }
      c.stroke();
    };
    c.fillStyle = 'rgba(255,255,255,0.35)'; c.fillRect(0, Math.round(y(r.period)), W, 1);
    if (gpu.length) line(GPU, i => Math.max(...gpu.map(g => g.hist[i] || 0)));
    line('#fff', i => r.dts[i] || 0);
    c.fillStyle = '#7f858d'; c.font = '10px ui-monospace, Menlo, monospace'; c.textBaseline = 'top';
    c.fillText(`${top.toFixed(1)} ms`, 3, 2); c.fillText(`${r.period.toFixed(1)} ms: one frame`, 3, y(r.period) + 2);
  }

  let tap = null; let timer = null; let raf = 0; let lastFrame = 0;
  let pictures = null; let picturesDevice = null;
  const cells = new Map();      // 'row:col' -> canvas
  const setCell = (row, col, el) => { if (el) cells.set(`${row}:${col}`, el); else cells.delete(`${row}:${col}`); };

  function hydrasOf (env) { return env.fx ? [env.canvas, ...env.fx.hydras()] : [env.canvas]; }

  function drawPictures (env) {
    const dev = env.canvas && env.canvas.wgslHydra ? env.canvas.wgslHydra.device : null;
    if (!dev || !pics.value) { if (pictures) { pictures.dispose(); pictures = null; picturesDevice = null; } return; }
    if (picturesDevice !== dev) { if (pictures) pictures.dispose(); pictures = createPictures(dev, { cellW: CW, cellH: CH, cols: 4, rows: 3 }); picturesDevice = dev; }
    const want = [];
    hydrasOf(env).forEach((h, row) => {
      if (!h || !h.o) return;
      h.o.forEach((o, col) => { try { const view = o && o.getTexture && o.getTexture(); if (view) want.push({ row, col, view }); } catch (e) { /* an output with no frame yet */ } });
    });
    const bmp = pictures.draw(want);
    if (!bmp) return;
    for (const c of want) {
      const el = cells.get(`${c.row}:${c.col}`);
      const ctx = el && el.getContext('2d');
      if (ctx) ctx.drawImage(bmp, c.col * CW, c.row * CH, CW, CH, 0, 0, el.width, el.height);
    }
    bmp.close();
  }

  function reading () {
    if (hold.value) return;
    let env;
    try { env = props.sources() || {}; } catch (e) { return; }
    facts.value = stageFacts(env);
    if (tap) {
      const box = logBox.value;
      const atEnd = !box || box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
      if (tap.lines.length !== lines.value.length || tap.lines[tap.lines.length - 1] !== lines.value[lines.value.length - 1]) {
        lines.value = tap.lines.slice(-250);
        if (atEnd && box) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
      }
    }
    try { drawPictures(env); } catch (e) { /* a picture never stops a reading */ }
    try { spent.value = ledger.read(); drawGraph(spent.value); } catch (e) { /* nor a graph */ }
  }
  const timedReading = () => ledger.time('debug', reading);    // this window's own cost is in its own count

  // with no compositor nothing of the stage's own counts frames: this window's opener does, here
  function frame (now) {
    try { const env = props.sources() || {}; if (!env.fx && env.meter && lastFrame) env.meter.frame(now - lastFrame); } catch (e) { /* */ }
    if (lastFrame) ledger.frame(now - lastFrame);
    lastFrame = now;
    raf = requestAnimationFrame(frame);
  }

  onMounted(() => {
    tap = createLogTap(console, { skip: /^hydra-/ });   // not the extension's install lines, seven a Hydra
    ledger.start();
    timer = setInterval(timedReading, EVERY);
    raf = requestAnimationFrame(frame);
    reading();
  });
  onBeforeUnmount(() => {
    if (timer) clearInterval(timer);
    if (raf) cancelAnimationFrame(raf);
    if (tap) tap.stop();
    ledger.stop();
    if (pictures) pictures.dispose();
  });

  const clock = t => { const d = new Date(t); const p = (n, w = 2) => String(n).padStart(w, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`; };
  const standing = (f, h) => {
    if (!f || !f.fx) return '';
    if (h.role === 'compositor') return f.fx.flight && f.fx.flight.phase === 'run' ? 'combining' : 'presenting';
    if (h.role === f.fx.on) return f.fx.flight ? 'on screen, going (A)' : 'on screen';
    if (f.fx.flight && h.role === f.fx.flight.to) return 'coming (B)';
    return 'spare, not ticked';
  };
  // the compositor while it only presents a scene: its own outputs are idle and what it last ran is over
  const idle = (f, h) => h.role === 'compositor' && !!f.fx && !f.fx.flight && !!h.code;
  const levelsOf = o => o.levels.map(l => (l.on ? l.level : `(${l.level} off)`)).join(' ');
  const levelsText = o => (!o.levels.length ? 'no chain' : o.levels.length === 1 ? (o.levels[0].level === 0 && o.levels[0].on ? '1 chain' : `1 chain · level ${levelsOf(o)}`) : `levels ${levelsOf(o)}`);
  const outName = (h, o) => (h.role !== 'compositor' ? `o${o.i}` : o.i === 0 ? 'o0 · result' : o.i === 3 ? 'o3 · M' : `o${o.i}`);
  // The compositor's o1 and o2 are shown only when a transition's sketch draws on them (none of the
  // built-ins does): its o0 is the combined picture while a transition runs, its o3 is M
  const outsOf = h => (h.role !== 'compositor' ? h.outputs : h.outputs.filter(o => o.i === 0 || o.i === 3 || o.levels.length));

  // the whole reading and the log as text, to paste somewhere
  async function copy (e) {
    const text = `${JSON.stringify(facts.value, null, 1)}\n\n${ledgerText(spent.value)}\n\n${(tap ? tap.lines : []).map(l => `${clock(l.t)} ${l.level === 'log' ? '' : `${l.level.toUpperCase()} `}${l.text}`).join('\n')}\n`;
    const win = (e && e.view) || window;
    try { await win.navigator.clipboard.writeText(text); note.value = 'copied'; } catch (err) { console.log(text); note.value = 'in the console (the clipboard said no)'; }
    setTimeout(() => { note.value = ''; }, 2500);
  }
  function clearLog () { if (tap) tap.lines.length = 0; lines.value = []; }
</script>

<template>
  <div ref="root" class="dbg">
    <div class="dbg-bar">
      <b>stage</b>
      <template v-if="facts">
        <span v-if="facts.frame" :class="{ bad: facts.frame.fps < 50 }" title="Frames a second, and the longest gap between two of the last frames">{{ facts.frame.fps.toFixed(0) }} fps · worst {{ facts.frame.worst.toFixed(0) }} ms</span>
        <span v-if="facts.frame && facts.frame.cost !== null" title="What the stage's own work took in a frame, on the CPU (the GPU's time is not in it): the scenes' ticks and the compositor's">tick {{ facts.frame.cost.toFixed(1) }} ms · worst {{ facts.frame.costWorst.toFixed(1) }}</span>
        <span v-if="facts.frame && facts.frame.late" class="bad" title="Frames that took more than one and a half of the usual">{{ facts.frame.late }} late of {{ facts.frame.of }}</span>
        <span title="The outputs' textures, reckoned from their size, ring depth and format (every output has its ring whether or not it is drawn to)">about {{ bytesText(facts.bytes) }} of textures</span>
      </template>
      <span class="dbg-gap" />
      <label title="Small pictures of every output (WebGPU only)"><input v-model="pics" type="checkbox"> pictures</label>
      <label title="Stand still, to read it"><input v-model="hold" type="checkbox"> hold</label>
      <button title="This reading and the log, as text on the clipboard" @click="copy">copy</button>
      <span class="dim">{{ note }}</span>
    </div>

    <template v-if="facts">
      <!-- every part has its place whether or not a transition is in flight, so nothing on the line moves -->
      <div v-if="facts.fx" class="dbg-fx">
        <b>fx</b>
        <span class="dbg-pill dbg-fx-name" :class="{ dim: !facts.fx.flight }">{{ facts.fx.flight ? `${facts.fx.flight.name} ${secs(facts.fx.flight.dur)} s · ${facts.fx.flight.phase}` : 'no transition' }}</span>
        <span class="dbg-p"><i :style="{ width: ((facts.fx.flight ? facts.fx.flight.p : 0) * 100).toFixed(1) + '%' }" /></span>
        <span class="dbg-fx-p" :class="{ dim: !facts.fx.flight }">p {{ facts.fx.flight ? secs(facts.fx.flight.p) : '-' }}</span>
        <span class="dbg-fx-wait dim" title="How long the transition ran unseen before it was shown">{{ facts.fx.flight ? `waited ${facts.fx.flight.waited.toFixed(0)} ms` : '' }}</span>
        <span class="dbg-fx-words" :title="facts.fx.words">{{ facts.fx.flight ? `in flight: A = ${facts.fx.on}, B = ${facts.fx.flight.to}` : `on screen: ${facts.fx.on} · spare: ${facts.fx.spare}` }}</span>
      </div>
      <div v-else class="dbg-fx dim"><b>fx</b> off: one Hydra, every scene a cut or over</div>

      <div v-for="(h, row) in facts.hydras" :key="h.role" class="dbg-hydra" :class="{ idle: standing(facts, h).startsWith('spare') }">
        <div class="dbg-head">
          <b class="dbg-role">{{ h.role }}</b>
          <span v-if="facts.fx" class="dbg-pill dbg-standing">{{ standing(facts, h) }}</span>
          <span>{{ h.backend }}{{ h.float ? ' float' : '' }} {{ h.w }}×{{ h.h }}</span>
          <span class="dbg-times" title="Sketch time: Hydra's time, which runs at speed × the show's rate">time {{ secs(h.time) }} · speed {{ secs(h.speed) }} · rate {{ secs(h.rate) }}</span>
          <span v-if="h.bpm !== null">bpm {{ secs(h.bpm, 1) }}</span>
          <span v-if="h.building" class="warn">building</span>
          <span v-if="h.sequence" class="dbg-pill" title="The sketch is a sequence (it yields)">sequence {{ h.sequence }}</span>
          <span v-if="!h.presenting" class="dim" title="Draws its outputs and puts nothing on a canvas">unseen</span>
        </div>
        <div class="dbg-code dim" :title="h.code">{{ idle(facts, h) ? 'no sketch of its own now; the last transition was ' : '' }}{{ h.code || 'no sketch' }}<template v-if="h.codeLines > 1"> … {{ h.codeLines }} lines</template></div>
        <div class="dbg-outs">
          <div v-for="o in outsOf(h)" :key="o.i" class="dbg-out" :class="{ shown: !idle(facts, h) && (h.shown === o.i || h.shown === 'all'), empty: !o.levels.length }" :title="!idle(facts, h) && (h.shown === o.i || h.shown === 'all') ? 'The output this Hydra shows' : ''">
            <canvas v-if="pics && h.backend === 'WebGPU'" :ref="el => setCell(row, o.i, el)" :width="CW" :height="CH" />
            <div class="dbg-out-line">
              <b>{{ outName(h, o) }}</b>
              <span v-if="o.levels.length > 1" class="dbg-pill many" title="More than one chain draws on this output: the picture is all of them, one over the other">{{ o.levels.length }} chains</span>
              <span title="The levels drawn on this output, lowest first; one in brackets is switched off">{{ levelsText(o) }}</span>
              <span v-if="o.depth > 2" title="Frames kept (setDepth)">ring {{ o.depth }}</span>
              <span v-if="o.building" class="warn">building</span>
            </div>
            <div v-if="o.stats" class="dbg-out-line dim" title="measure(): mean light, loop gain">mean {{ secs(o.stats.mean) }} · gain {{ secs(o.stats.gain) }}</div>
          </div>
        </div>
        <!-- every line of a Hydra's box is always there, so nothing below moves when a scene comes or goes -->
        <div class="dbg-play">
          <span v-if="!h.cues.length && !h.players.length" class="dim">nothing playing, no cues</span>
          <span v-if="h.players.length" title="Series being played now">{{ h.players.length }} playing<template v-for="(p, i) in h.players.slice(0, 6)" :key="i"> · {{ secs(p.value) }}{{ p.loop ? ' ↻' : '' }}</template><template v-if="h.players.length > 6"> …</template></span>
          <span v-for="c in h.cues" :key="c.n" class="dbg-pill" :class="{ lit: c.state === 'playing', wait: c.state === 'waiting' }" :title="`cue ${c.n}: pressed ${c.presses} times${c.words ? ' · ' + c.words : ''}`">cue {{ c.n }}{{ c.state ? ' ' + c.state : '' }}{{ c.words ? ' · ' + c.words : '' }}</span>
        </div>
      </div>

      <div class="dbg-ledger">
        <div class="dbg-ledger-head">
          <b>ledger</b>
          <template v-if="spent && spent.frames">
            <span :class="{ bad: spent.head < spent.period * 0.2 }" title="The main thread's time in a frame, everything counted here together, against the display's frame period. What the browser itself does (compositing, drawing 2D canvases, decoding) is not in it">main thread {{ spent.cpu.toFixed(1) }} of {{ spent.period.toFixed(1) }} ms · {{ (spent.cpu / spent.period * 100).toFixed(0) }}% · {{ spent.head.toFixed(1) }} ms to spare</span>
            <span :class="{ bad: spent.late }" title="Frames that came more than half a period late, of the frames counted">{{ spent.late }} late of {{ spent.frames }}</span>
          </template>
          <span class="dim">a column a frame · white: the frame · <i :style="{ color: GPU }">red</i>: the wait for the GPU · scale two frames</span>
        </div>
        <canvas ref="graph" class="dbg-graph" />
        <div v-if="spent" class="dbg-ledger-rows">
          <span v-for="r in spent.rows" :key="r.name" :title="r.kind === 'gpu' ? 'From this Hydra\'s submit until its device had finished everything queued: how far behind the GPU is, other Hydras on the device included. Not a share of the frame, and not added up' : 'Time on the main thread in a frame: the mean, the worst, and the mean as a part of the frame period'">
            <i class="dbg-sw" :style="{ background: r.kind === 'gpu' ? GPU : colourOf(r.group) }" />{{ r.name }} <em>{{ r.mean.toFixed(2) }}</em> <span class="dim">worst {{ r.worst.toFixed(1) }}{{ r.kind === 'cpu' ? ` · ${(r.share * 100).toFixed(0)}%` : '' }}</span>
          </span>
          <span v-if="!spent.rows.length" class="dim">nothing counted yet</span>
        </div>
      </div>

      <div class="dbg-row">
        <div v-if="facts.show" class="dbg-box">
          <b>show</b>
          <span v-if="!facts.show.scenes" class="dim">empty</span>
          <template v-else>
            <span>scene {{ facts.show.index + 1 }} of {{ facts.show.scenes }}</span>
            <span v-if="facts.show.at !== null">{{ secs(facts.show.at, 1) }} of {{ secs(facts.show.dur, 1) }} s</span>
            <span v-if="facts.show.key" class="dbg-pill">key{{ facts.show.fx ? ' · ' + facts.show.fx.name + (facts.show.fx.dur >= 0 ? ' ' + facts.show.fx.dur : '') : '' }}</span>
            <span :class="facts.show.playing ? 'ok' : 'dim'">{{ facts.show.playing ? 'playing' : 'stopped' }}</span>
            <span v-if="facts.show.holding" class="warn">holding</span>
          </template>
          <span title="Show time: the wall clock at the show's rate">show time {{ secs(facts.show.now, 1) }} · rate {{ secs(facts.show.rate) }}</span>
          <span v-if="facts.show.file" class="dim">{{ facts.show.file }}{{ facts.show.changed ? ' •' : '' }}</span>
        </div>
        <div class="dbg-box">
          <b>clock</b>
          <span v-if="facts.clock.bpm !== null">bpm {{ secs(facts.clock.bpm, 1) }} · beat {{ secs(facts.clock.beat, 1) }}</span>
          <span v-else class="dim">no parm yet</span>
          <span v-if="facts.clock.midi" :class="facts.clock.midi.fresh ? 'ok' : 'dim'" title="The MIDI clock: pulses arriving, and whether a song is running">MIDI clock {{ facts.clock.midi.fresh ? secs(facts.clock.midi.bpm, 1) : 'silent' }}{{ facts.clock.midi.running ? ' · song running' : '' }}</span>
        </div>
      </div>

      <div v-if="facts.parm.length" class="dbg-box dbg-parm">
        <b>parm</b>
        <span v-for="s in facts.parm" :key="s.slot" :title="`slot ${s.slot}${s.device ? ' · ' + s.device : ''} · ${secs(s.min)} to ${secs(s.max)}`">{{ s.label || s.slot }} <i>{{ secs(s.value, 3) }}</i></span>
      </div>
    </template>

    <div class="dbg-log-head"><b>log</b> <span class="dim">warnings, errors and hyg's own lines, since this window opened</span><span class="dbg-gap" /><button @click="clearLog">clear</button></div>
    <div ref="logBox" class="dbg-log">
      <div v-for="(l, i) in lines" :key="i" :class="l.level"><span class="dim">{{ clock(l.t) }}</span> {{ l.text }}</div>
      <div v-if="!lines.length" class="dim">nothing yet</div>
    </div>
  </div>
</template>

<style>
.dbg { display: flex; flex-direction: column; gap: 6px; box-sizing: border-box; min-height: 100vh; height: 100vh; overflow: auto; padding: 6px 8px; background: #16181b; color: #d8dade; font: 11px/1.45 ui-monospace, Menlo, monospace; }
.dbg b { color: #fff; font-weight: 600; }
.dbg .dim { color: #7f858d; }
.dbg .warn, .dbg .bad { color: #f2b84b; }
.dbg .ok { color: #7fd18a; }
.dbg button { font: inherit; color: inherit; background: #2a2d32; border: 1px solid #4a4f57; border-radius: 3px; padding: 0 6px; cursor: pointer; }
.dbg label { display: inline-flex; align-items: center; gap: 3px; cursor: pointer; }
.dbg-bar, .dbg-fx, .dbg-head, .dbg-play, .dbg-box, .dbg-log-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
.dbg-gap { flex: 1 1 auto; }
.dbg-pill { box-sizing: border-box; height: 16px; line-height: 14px; padding: 0 5px; border: 1px solid #4a4f57; border-radius: 8px; color: #b9bec6; }
.dbg-pill.many { border-color: #9cc7ff; color: #9cc7ff; }
.dbg-pill.lit { border-color: #7fd18a; color: #7fd18a; }
.dbg-pill.wait { border-color: #f2b84b; color: #f2b84b; }
.dbg-role { flex: 0 0 76px; }
.dbg-standing { flex: 0 0 150px; text-align: center; overflow: hidden; }
.dbg-times { flex: 0 0 270px; overflow: hidden; }
.dbg-fx-name { flex: 0 0 170px; text-align: center; overflow: hidden; }
.dbg-fx-p { flex: 0 0 44px; }
.dbg-fx-wait { flex: 0 0 96px; }
.dbg-fx-words { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dbg-p { display: inline-block; flex: 0 0 120px; width: 120px; height: 6px; background: #2a2d32; border-radius: 3px; overflow: hidden; }
.dbg-p i { display: block; height: 100%; background: #f9c; }
.dbg-hydra { border: 1px solid #33373d; border-radius: 4px; padding: 4px 6px; display: flex; flex-direction: column; gap: 3px; }
.dbg-hydra.idle { opacity: 0.55; }
.dbg-play { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; height: 20px; }
.dbg-head { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; height: 20px; }
.dbg-fx { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; height: 20px; flex: 0 0 auto; }
.dbg-out-line { height: 18px; align-items: center; }
.dbg-code { height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbg-outs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.dbg-out { min-width: 0; border-top: 2px solid transparent; }
.dbg-out.shown { border-top-color: #f9c; }
.dbg-out.empty { opacity: 0.6; }
.dbg-out canvas { display: block; width: 100%; height: auto; background: #000; }
.dbg-out-line { display: flex; flex-wrap: nowrap; overflow: hidden; white-space: nowrap; gap: 0 8px; }
.dbg-row { display: flex; flex-wrap: wrap; gap: 6px; }
.dbg-ledger { border: 1px solid #33373d; border-radius: 4px; padding: 4px 6px; display: flex; flex-direction: column; gap: 3px; flex: 0 0 auto; }
.dbg-ledger-head { display: flex; flex-wrap: nowrap; gap: 0 12px; height: 18px; overflow: hidden; white-space: nowrap; }
.dbg-ledger-head i { font-style: normal; }
.dbg-graph { display: block; width: 100%; height: 110px; }
.dbg-ledger-rows { display: flex; flex-wrap: wrap; gap: 1px 16px; min-height: 18px; }
.dbg-ledger-rows em { font-style: normal; color: #fff; }
.dbg-sw { display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 1px; }
.dbg-box { border: 1px solid #33373d; border-radius: 4px; padding: 3px 6px; flex: 1 1 auto; }
.dbg-parm span i { font-style: normal; color: #9cc7ff; }
.dbg-log { flex: 1 1 120px; min-height: 120px; overflow: auto; border: 1px solid #33373d; border-radius: 4px; padding: 3px 6px; white-space: pre-wrap; word-break: break-word; }
.dbg-log .warn { color: #f2b84b; }
.dbg-log .error { color: #ff8a80; }
</style>

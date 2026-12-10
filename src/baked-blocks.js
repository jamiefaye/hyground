/**
 * The marked blocks hyg writes at the top of a baked sketch, found in a text so an editor can fold
 * them away: the takes (takes.js) and the baked gestures (gesture.js). Pure: no CodeMirror here
 * (fold-baked.js has the editor side), tested in baked-blocks.test.js.
 *
 *   findBlocks(text) -> [{ kind, from, to, summary }]
 *
 * `from` is the end of the block's first line and `to` the end of its last, so a fold over
 * from..to leaves the head marker showing with the summary after it. A head with no end marker
 * is not a block.
 */
const KINDS = [
  { kind: 'takes', head: /^\/\/=== hyg takes v\d+ ===[ \t]*$/, end: /^\/\/=== end takes ===[ \t]*$/ },
  { kind: 'gestures', head: /^\/\/=== hyg baked gestures v\d+ ===[ \t]*$/, end: /^\/\/=== end baked #[0-9a-f]{6} ===[ \t]*$/ },
];

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function summarize (kind, body) {
  if (kind === 'takes') {
    const cues = [...body.matchAll(/^\s*cue\s*\(\s*(\d+)/gm)].map(m => m[1]);
    const series = `${(body.match(/=\s*series\s*\(/g) || []).length} series`;
    return cues.length ? `${cues.length === 1 ? 'cue' : 'cues'} ${cues.join(', ')} \u00b7 ${series}` : series;
  }
  return count((body.match(/^\s*gest\.[A-Za-z0-9_$]+\s*=/gm) || []).length, 'gesture', 'gestures');
}

export function findBlocks (text) {
  const blocks = [];
  const lines = String(text).split('\n');
  let at = 0; let open = null;
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    if (open) {
      if (open.def.end.test(line)) {
        blocks.push({ kind: open.def.kind, from: open.from, to: at + line.length, summary: summarize(open.def.kind, text.slice(open.from, at)) });
        open = null;
      }
    } else {
      const def = KINDS.find(k => k.head.test(line));
      if (def) open = { def, from: at + line.length };
    }
    at += raw.length + 1;
  }
  return blocks;
}

/**
 * The lines a small frame shows of a sketch: its first comment that is the author's (not an InAct
 * header or cue line, not a block's head, not the gallery's licence line), a line saying what cue data it has, then its first
 * lines of code. The blocks' own contents are not shown.
 */
export function frameLines (text, n = 8) {
  text = String(text || '');
  const blocks = findBlocks(text);
  let rest = text;
  for (const b of [...blocks].reverse()) rest = rest.slice(0, b.from) + rest.slice(b.to);
  let note = null; const code = [];
  for (const raw of rest.split('\n')) {
    const ln = raw.trim();
    if (!ln) continue;
    if (ln.startsWith('//')) { if (note === null && !/^\/\/\s*(\+|@|===|licensed\b)/i.test(ln) && ln.replace(/^\/+\s*/, '')) note = ln; continue; }
    if (/^parm\.begin\(/.test(ln)) continue;
    if (code.length < n) code.push(ln);
  }
  const hint = blocks.length ? [`\u25b8 ${blocks.map(b => b.summary.replace(/ \u00b7 \d+ series$/, '')).join(', ')}`] : [];
  return [...(note === null ? [] : [note]), ...hint, ...code].join('\n');
}

/** Is this line (its text) the head of a block? The kind, or null. */
export function headKind (line) {
  const def = KINDS.find(k => k.head.test(String(line).replace(/\r$/, '')));
  return def ? def.kind : null;
}

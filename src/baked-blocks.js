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
 * A sketch as a small frame shows it: each block (takes, gestures) as the one line its fold shows,
 * so the first lines seen are the sketch's own and the line says there is cue data.
 */
export function foldedText (text) {
  text = String(text || '');
  let out = text;
  for (const b of findBlocks(text).reverse()) out = `${out.slice(0, b.from)}\n\u25b8 ${b.summary}${out.slice(b.to)}`;
  return out;
}

/** Is this line (its text) the head of a block? The kind, or null. */
export function headKind (line) {
  const def = KINDS.find(k => k.head.test(String(line).replace(/\r$/, '')));
  return def ? def.kind : null;
}

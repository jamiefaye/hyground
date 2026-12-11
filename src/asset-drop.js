// Files dropped anywhere on the page go into the local asset store (hyv's src/lib/assets.js), each
// under its own file name, which is what a sketch then loads it by: s0.initImage('cat.jpg').
// Only pictures, video and models are taken; a text file dropped on the editor is the editor's.
import { assets } from 'hydra-synth/src/lib/assets.js';

const MODEL = /\.(glb|gltf|obj|mtl|bin)$/i;
/** Is this file one a sketch loads (and not text for the editor)? */
export const isAsset = f => !!f && (/^(image|video)\//.test(f.type || '') || MODEL.test(f.name || ''));

/** What to type to load a stored file. */
export function loadLine (meta) {
  const name = meta.key;
  if (/^video\//.test(meta.type)) return `s0.initVideo('${name}')`;
  if (/^image\//.test(meta.type)) return `s0.initImage('${name}')`;
  if (/\.obj$/i.test(name)) return `loadObj('${name}')`;
  if (/\.glb$/i.test(name)) return `loadGlb('${name}')`;
  return `'${name}'`;
}

export const sizeText = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} kB` : `${n} B`);

/** Store these files and say so. Returns what was stored. */
export async function storeFiles (files, say = () => {}) {
  const take = [...(files || [])].filter(isAsset);
  if (!take.length) return [];
  const stored = await assets.addFiles(take);
  assets.persist();   // (asked once the store has something worth keeping; the browser may say no)
  if (stored.length === 1) say(`${stored[0].key} stored (${sizeText(stored[0].size)}): ${loadLine(stored[0])}`);
  else if (stored.length) say(`${stored.length} files stored: ${stored.map(m => m.key).join(', ')}`);
  if (stored.length < take.length) say(`${take.length - stored.length} of ${take.length} files could not be stored`, true);
  return stored;
}

/** Take asset files dropped on this window. Returns the way to stop. */
export function installAssetDrop (win, say) {
  const has = e => { const t = e.dataTransfer; return !!t && [...(t.types || [])].includes('Files'); };
  const over = (e) => {
    if (!has(e)) return;
    // (the files' names are not known until the drop: any asset type among the items is enough)
    const items = [...(e.dataTransfer.items || [])];
    if (items.length && !items.some(i => i.kind === 'file' && (!i.type || /^(image|video|model)\//.test(i.type) || i.type === 'application/octet-stream'))) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  };
  const drop = (e) => {
    if (!has(e)) return;
    const files = [...e.dataTransfer.files].filter(isAsset);
    if (!files.length) return;
    e.preventDefault(); e.stopPropagation();
    storeFiles(files, say);
  };
  win.addEventListener('dragover', over, true);
  win.addEventListener('drop', drop, true);
  return () => { win.removeEventListener('dragover', over, true); win.removeEventListener('drop', drop, true); };
}

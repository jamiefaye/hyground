// Files dropped anywhere on the page go into the local asset store (hyv's src/lib/assets.js), each
// under its own file name, which is what a sketch then loads it by: s0.initImage('cat.jpg').
// Only pictures, video, models and zips of them are taken (a zip: a library or a pack, asset-pack.js);
// a text file dropped on the editor is the editor's.
import { assets } from 'hydra-synth/src/lib/assets.js';
import { exportAssets, importAssets, importLine } from 'hydra-synth/src/lib/asset-pack.js';
import { memorySink } from 'hydra-synth/src/lib/zip.js';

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

const isZip = f => !!f && (/\.zip$/i.test(f.name || '') || /zip/.test(f.type || ''));

/** A zip of assets (a library, a pack, a folder of pictures zipped) taken into the store. */
export const isZipFile = f => isZip(f);
export async function importZip (file, say = () => {}) {
  try {
    const r = await importAssets(assets, file);
    assets.persist();
    say(`${file.name}: ${importLine(r)}${r.show ? '; it has a show in it (the film strip\'s open loads it)' : ''}`, r.failed.length > 0);
    return r;
  } catch (e) {
    say(`${file.name}: not a zip this reads (${e && e.message})`, true);
    return null;
  }
}

/**
 * The library (or the assets named) written to a zip the user chooses: straight to disk where the
 * browser has a save dialog, so a library with video in it is never held in memory; else a download.
 */
export async function exportZip (win, say = () => {}, { keys = null, show = null, name = 'hydra-assets.zip', prepare = null } = {}) {
  let handle = null;
  if (win.showSaveFilePicker) {
    try { handle = await win.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Zip of assets', accept: { 'application/zip': ['.zip'] } }] }); } catch (e) { if (e && e.name === 'AbortError') return null; }
  }
  try {
    // (what goes in may take a while to work out, a show's assets being fetched: the dialog came
    // first, while the click still counted)
    if (prepare) { const p = await prepare(); if (p) { keys = p.keys; show = p.show; } }
    if (handle) {
      const w = await handle.createWritable();
      const done = await exportAssets(assets, { write: chunk => w.write(chunk) }, { keys, show });
      await w.close();
      say(`${done.files} ${done.files === 1 ? 'file' : 'files'} written to ${handle.name} (${sizeText(done.bytes)})`);
      return { ...done, name: handle.name };
    }
    const sink = memorySink();
    const done = await exportAssets(assets, sink, { keys, show });
    const url = URL.createObjectURL(sink.blob()); const a = win.document.createElement('a');
    a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    say(`${done.files} ${done.files === 1 ? 'file' : 'files'} in ${name} (${sizeText(done.bytes)}), downloaded`);
    return { ...done, name };
  } catch (e) {
    say(`the zip could not be written: ${e && e.message}`, true);
    return null;
  }
}

/** Store these files and say so (a zip among them is taken in as a pack). Returns what was stored. */
export async function storeFiles (files, say = () => {}) {
  for (const z of [...(files || [])].filter(isZip)) await importZip(z, say);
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
    if (items.length && !items.some(i => i.kind === 'file' && (!i.type || /^(image|video|model)\//.test(i.type) || /zip|octet-stream/.test(i.type)))) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  };
  const drop = (e) => {
    if (!has(e)) return;
    const files = [...e.dataTransfer.files].filter(f => isAsset(f) || isZip(f));
    if (!files.length) return;
    e.preventDefault(); e.stopPropagation();
    storeFiles(files, say);
  };
  win.addEventListener('dragover', over, true);
  win.addEventListener('drop', drop, true);
  return () => { win.removeEventListener('dragover', over, true); win.removeEventListener('drop', drop, true); };
}

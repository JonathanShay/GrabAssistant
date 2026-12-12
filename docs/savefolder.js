// The save folder: a folder the user picks once, that Download then saves straight into (no download prompt), as the
// desktop app's save folder does: pictures in it, recordings in its Recordings folder. Chrome and Edge only (the File
// System Access API); elsewhere, and until a folder is chosen, Download downloads as before.
//
// A folder can't be kept in localStorage: the browser's handle to it (and the permission that goes with it) is kept in
// IndexedDB. The browser may ask again, on a later visit, before letting the page write to it.

import { isStarred } from './settings.js';

const DB = 'grab-assistant', STORE = 'kv', KEY = 'save-folder';

export const canChooseFolder = typeof window.showDirectoryPicker === 'function';

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function kv(mode, fn) {
  const d = await db();
  try {
    return await new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r?.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally {
    d.close();
  }
}

let cached; // undefined: not read yet; null: none chosen

/** The chosen folder's handle, or null. */
export async function saveFolder() {
  if (!canChooseFolder) return null;
  if (cached === undefined) {
    try { cached = (await kv('readonly', s => s.get(KEY))) ?? null; } catch { cached = null; }
  }
  return cached;
}

/** Asks for a folder (must be called from a click). Resolves to its handle, or null if the user canceled. */
export async function chooseSaveFolder() {
  let handle;
  try {
    handle = await window.showDirectoryPicker({ id: 'grab-assistant-save', mode: 'readwrite', startIn: 'pictures' });
  } catch (e) {
    if (e?.name === 'AbortError') return null;
    throw e;
  }
  await kv('readwrite', s => s.put(handle, KEY));
  cached = handle;
  return handle;
}

/** Back to downloading. */
export async function forgetSaveFolder() {
  cached = null;
  await kv('readwrite', s => s.delete(KEY));
}

/** Whether the page may write to the folder now, asking the user if it must (must follow a click). */
async function allowed(handle) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

async function exists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch { return false; }
}

/**
 * Saves `blob` as `name` in the save folder (`sub`: a folder inside it, made if missing), never over a file already
 * there: "name (2).png" and so on. Resolves to the path it was saved as ("Folder/Recordings/name.mp4"), or null when
 * there's no save folder or the user didn't allow it (then download instead). Throws if writing failed.
 */
export async function saveToFolder(blob, name, sub = '') {
  const root = await saveFolder();
  if (!root || !(await allowed(root))) return null;
  const dir = sub ? await root.getDirectoryHandle(sub, { create: true }) : root;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  let file = name;
  for (let n = 2; await exists(dir, file); n++) file = `${stem} (${n})${ext}`;
  const fh = await dir.getFileHandle(file, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(blob);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    await dir.removeEntry(file).catch(() => {});   // don't leave the empty file behind
    throw e;
  }
  return [root.name, sub, file].filter(Boolean).join('/');
}

// ------------------------------------------------------------------ what's in it, and clearing out old files
// Grab Assistant's own files only, as the desktop app: those it names "Grab Assistant …", pictures in the folder and
// recordings in its Recordings folder. Anything else there is never touched.

const OWN_PICTURE = /^Grab Assistant .+\.(png|jpe?g)$/i, OWN_RECORDING = /^Grab Assistant .+\.(mp4|gif|webm|m4a)$/i;

/** Whether the page may read the folder now, without asking. */
export async function folderAllowed() {
  const root = await saveFolder();
  return !!root && (await root.queryPermission({ mode: 'readwrite' })) === 'granted';
}

/** Asks the browser to let the page use the folder (from a click). */
export async function allowFolder() {
  const root = await saveFolder();
  return !!root && (await allowed(root));
}

async function ownFiles() {
  const root = await saveFolder();
  if (!root || (await root.queryPermission({ mode: 'readwrite' })) !== 'granted') return null;
  const out = [];
  const scan = async (dir, re, kind) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind !== 'file' || !re.test(name)) continue;
      const f = await h.getFile();
      out.push({ dir, name, kind, size: f.size, modified: f.lastModified, handle: h, key: kind === 'recording' ? `Recordings/${name}` : name });
    }
  };
  await scan(root, OWN_PICTURE, 'picture');
  let rec = null;
  try { rec = await root.getDirectoryHandle('Recordings'); } catch { /* none yet */ }
  if (rec) await scan(rec, OWN_RECORDING, 'recording');
  return out;
}

/** The room Grab Assistant's files take: { pictures: {count, bytes}, recordings: {count, bytes} }, or null if not allowed. */
export async function folderUsage() {
  const files = await ownFiles();
  if (!files) return null;
  const sum = kind => files.filter(f => f.kind === kind).reduce((a, f) => ({ count: a.count + 1, bytes: a.bytes + f.size }), { count: 0, bytes: 0 });
  return { pictures: sum('picture'), recordings: sum('recording') };
}

/** Grab Assistant's files older than `days` (starred ones never are): { files, bytes }, or null if not allowed. */
export async function oldFiles(days) {
  const files = await ownFiles();
  if (!files) return null;
  const before = Date.now() - days * 86400000;
  const old = files.filter(f => f.modified < before && !isStarred(f.key));
  return { files: old, bytes: old.reduce((a, f) => a + f.size, 0) };
}

/**
 * Deletes Grab Assistant's files older than `days` (for good: a page can't use the Recycle Bin). Only when the
 * browser already allows it: never asks. Resolves to { count, bytes } deleted, or null.
 */
export async function cleanUp(days) {
  if (!days) return null;
  const old = await oldFiles(days);
  return old && deleteFiles(old.files);
}

/** History's list: Grab Assistant's own files with their handles ({ dir, name, kind, size, modified, handle, key }), or null if not allowed. */
export const historyFiles = () => ownFiles();

/** All of Grab Assistant's files in the save folder: { files, bytes }, or null if not allowed. */
export async function allOwnFiles() {
  const files = await ownFiles();
  return files && { files, bytes: files.reduce((a, f) => a + f.size, 0) };
}

/** Deletes `files` (from oldFiles or allOwnFiles) for good. Resolves to { count, bytes, failed }. */
export async function deleteFiles(files) {
  let count = 0, bytes = 0;
  for (const f of files) {
    try { await f.dir.removeEntry(f.name); count++; bytes += f.size; } catch { /* in use or gone: leave it */ }
  }
  return { count, bytes, failed: files.length - count };
}

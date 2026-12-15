// The words in History's pictures, so search finds them (the desktop app's src/HistoryText.cs, which uses the
// operating system's own text recognition). A page has none, so this uses Tesseract (Apache-2.0), served from
// grabass.app's own vendor/tesseract folder: nothing is sent anywhere, and nothing is downloaded until someone first
// searches History or presses Hide sensitive text (about 4.4 MB, once: one engine build for this browser, 1.4 MB
// compressed, and the 2.9 MB English model).
//
// Each picture (and a recording's first frame) is read once, newest first, one at a time while History is open and
// the page is otherwise idle; what was found is kept in this browser (IndexedDB), keyed by the file's name, size and
// when it was written, so it's never read twice. Words are kept with their boxes, as fractions of the picture.

const DB = 'grab-assistant-words', STORE = 'read';
const ARMED = 'grab-assistant-read-words';     // set once someone has searched: from then on, reading starts with History
const MIN_CONFIDENCE = 50;
const base = new URL('./vendor/tesseract/', import.meta.url).href;

/** What was read: key → { text, words: [{ t, x, y, w, h }] }. */
const found = new Map();
const queue = [];                 // entries waiting, newest first
const queued = new Set();
const listeners = new Set();
let db = null, loaded = null, engine = null, running = false, paused = true, readingNow = 0;

/** False once it's known this browser can't run the reader. */
export let available = true;

const keyOf = e => `${e.key}|${e.modified}|${e.size}`;
const changed = () => { for (const f of listeners) f(); };

function openDb() {
  return new Promise(resolve => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

/** Reads what earlier visits found (cheap: no reader needed). Resolves when done. */
export function load() {
  return (loaded ??= (async () => {
    db = await openDb();
    if (!db) return;
    await new Promise(resolve => {
      const req = db.transaction(STORE).objectStore(STORE).openCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return resolve(); found.set(c.key, c.value); c.continue(); };
      req.onerror = () => resolve();
    });
  })());
}

function keep(key, value) {
  found.set(key, value);
  try { db?.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key); } catch { /* storage full or gone: kept for this visit */ }
}

/** What was read in `e`, or undefined if it hasn't been read (yet). */
export const wordsOf = e => found.get(keyOf(e));

/** How many are waiting to be read. */
export const pending = () => queue.length + (running ? 1 : 0);

/** True once someone has searched History in this browser: reading then starts when History opens. */
export const armed = () => localStorage.getItem(ARMED) === '1';

/** Calls `f` each time a picture has been read (or the reader turned out not to work). Returns the way to stop. */
export function onChange(f) { listeners.add(f); return () => listeners.delete(f); }

/** Reads the words in any of `entries` not read yet, newest first. Starts the reader (and arms it for next time). */
export async function want(entries) {
  if (!available) return;
  localStorage.setItem(ARMED, '1');
  await load();
  for (const e of [...entries].sort((a, b) => b.modified - a.modified)) {
    const k = keyOf(e);
    if (!found.has(k) && !queued.has(k)) { queued.add(k); queue.push(e); }
  }
  queue.sort((a, b) => b.modified - a.modified);
  paused = false;
  changed();
  pump();
}

/** Stops reading (History closed); want() carries on. The reader is let go, to give its memory back. */
export function pause() {
  paused = true;
  if (!running && !readingNow && engine) { const e = engine; engine = null; e.then(w => w.terminate()).catch(() => {}); }
}

async function reader() {
  return (engine ??= (async () => {
    const mod = await import('./vendor/tesseract/tesseract.esm.min.js');
    const T = mod.default ?? mod;
    return T.createWorker('eng', 1 /* LSTM only */, {
      workerPath: base + 'worker.min.js', corePath: base + 'core/', langPath: base + 'eng', cachePath: 'grab-assistant-tesseract',
    });
  })());
}

const idle = () => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 1500 }) : setTimeout(r, 50)));

async function pump() {
  if (running) return;
  running = true;
  try {
    while (!paused && queue.length) {
      const e = queue.shift();
      const k = keyOf(e);
      if (found.has(k)) { queued.delete(k); continue; }
      await idle();
      let w;
      try { w = await reader(); } catch {
        available = false; queue.length = 0; queued.clear(); engine = null;
        break;
      }
      try { keep(k, await read(w, e)); } catch { /* gone, or not a picture after all: try again another time */ }
      queued.delete(k);   // (only now: while it's being read, want() mustn't queue it again)
      changed();
    }
  } finally {
    running = false;
    changed();
    if (paused) pause();
  }
}

/** The picture (or a recording's first frame), drawn bigger when small: Tesseract reads small screen text better at 2×. */
async function frameOf(e) {
  const file = e.file ?? await e.handle.getFile();
  let source, w, h;
  if (e.kind === 'picture' || /\.gif$/i.test(e.name)) {
    source = await createImageBitmap(file); w = source.width; h = source.height;
  } else {
    const v = document.createElement('video');
    Object.assign(v, { muted: true, preload: 'auto', playsInline: true });
    const url = URL.createObjectURL(file);
    try {
      v.src = url;
      await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; });
      v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
      await new Promise(ok => { v.onseeked = ok; });
      source = v; w = v.videoWidth; h = v.videoHeight;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  const scale = w * h <= 2_000_000 ? 2 : 1;
  const c = new OffscreenCanvas(w * scale, h * scale), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, c.width, c.height);
  source.close?.();
  return { blob: await c.convertToBlob({ type: 'image/png' }), w: c.width, h: c.height };
}

async function read(worker, e) {
  const { blob, w, h } = await frameOf(e);
  const { data } = await worker.recognize(blob, {}, { blocks: true });
  const words = [], lines = [];
  for (const block of data.blocks ?? []) for (const para of block.paragraphs) for (const line of para.lines) {
    const kept = line.words.filter(x => x.confidence >= MIN_CONFIDENCE && /[\p{L}\p{N}]/u.test(x.text));
    if (!kept.length) continue;
    lines.push(kept.map(x => x.text).join(' '));
    for (const x of kept) {
      const b = x.bbox;
      words.push({ t: x.text, x: b.x0 / w, y: b.y0 / h, w: (b.x1 - b.x0) / w, h: (b.y1 - b.y0) / h });
    }
  }
  return { text: lines.join('\n'), words };
}

/**
 * Every word read in `picture` (a canvas or an ImageBitmap), each with its box in the picture's own pixels, by line:
 * [{ words: [{ t, x, y, w, h }] }]. For Hide sensitive text (sensitive.js), so it keeps what search passes over (a lone
 * "@", a word read with little confidence): a word half covered gives too much away. `keep`: the reader stays
 * ready for the next (a recording reads a frame every half second; let go each time, each read started it again, a
 * second or so: liveworker.js). `upscale` false: read as it is (the picture was already sized for reading: postcover.js).
 */
export async function readLines(picture, { keep = false, upscale = true } = {}) {
  readingNow++;
  try {
    const w0 = picture.width, h0 = picture.height;
    const scale = upscale && w0 * h0 <= 2_000_000 ? 2 : 1;   // (small screen text reads better at 2×)
    const c = new OffscreenCanvas(w0 * scale, h0 * scale), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(picture, 0, 0, c.width, c.height);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const { data } = await (await reader()).recognize(blob, {}, { blocks: true });
    const lines = [];
    for (const block of data.blocks ?? []) for (const para of block.paragraphs) for (const line of para.lines) {
      const words = line.words.filter(x => x.text?.trim() && x.confidence >= 20).map(x => ({
        t: x.text.trim(), x: x.bbox.x0 / scale, y: x.bbox.y0 / scale, w: (x.bbox.x1 - x.bbox.x0) / scale, h: (x.bbox.y1 - x.bbox.y0) / scale,
      }));
      if (words.length) lines.push({ words });
    }
    return lines;
  } finally {
    readingNow--;
    if (!keep && paused && !running && !readingNow && engine) pause();   // (History closed meanwhile: let the reader go)
  }
}

/**
 * readLines for a tall picture (a scrolling capture): read in strips `strip` px tall, each overlapping the next by
 * `overlap` (more than a line), and each line kept from the one strip its middle is nearest the middle of. onProgress(0…1)
 * after each strip. A picture not much taller than a strip is read in one go.
 */
export async function readLinesInStrips(picture, { strip = 1200, overlap = 120, onProgress } = {}) {
  const W = picture.width, H = picture.height;
  if (H <= strip * 1.5) { onProgress?.(0); const lines = await readLines(picture); onProgress?.(1); return lines; }
  const step = strip - overlap, n = Math.ceil((H - overlap) / step), out = [];
  for (let i = 0; i < n; i++) {
    const y0 = i * step, y1 = Math.min(H, y0 + strip), last = i === n - 1 || y1 >= H;
    const c = new OffscreenCanvas(W, y1 - y0);
    c.getContext('2d').drawImage(picture, 0, y0, W, y1 - y0, 0, 0, W, y1 - y0);
    const lines = await readLines(c, { keep: !last });
    const lo = i ? y0 + overlap / 2 : 0, hi = last ? H : y1 - overlap / 2;
    for (const line of lines) {
      const top = Math.min(...line.words.map(w => w.y)), bottom = Math.max(...line.words.map(w => w.y + w.h));
      const mid = y0 + (top + bottom) / 2;
      if (mid >= lo && mid < hi) out.push({ words: line.words.map(w => ({ ...w, y: w.y + y0 })) });
    }
    onProgress?.((i + 1) / n);
    if (last) break;
  }
  return out;
}

/** For the tests: read one picture now, without the queue. */
export async function testRead(e) { return read(await reader(), e); }

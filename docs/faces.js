// Faces, for Hide sensitive text (Settings ▸ Hide sensitive text ▸ Faces, off until switched on), as the desktop apps
// find them (mac Faces.swift, src/Faces.cs; wiki/hide-sensitive.md "Faces"): found, then blurred (pixelated in blocks a
// ninth of the face across) rather than covered. Found by MediaPipe's face detector in faceworker.js (vendor/mediapipe,
// served from grabass.app itself, fetched only the first time Faces is used; nothing is sent anywhere).
//
// MediaPipe's detector looks at a 128-pixel copy of what it's given, so a screenshot's faces (a chat's avatars, a
// meeting's tiles, a photo in a page) are too small for it as a whole. It's asked about the whole picture, then tiles of
// 768, 384 and 192 pixels, each overlapping the next by a third (192: for avatars; a recording's frames go without, for
// time). Tiles of one flat color are skipped. A find cut by a tile's inner edge is dropped (the overlap has it whole), the
// same face found more than once is kept once, and each box is grown past the detector's tight one, as the desktop's:
// 18% each side, 32% over the head and 12% under the chin. Only finds it's fairly sure of (0.6 and up): below that, and
// in tiles smaller than 192, the app's own screenshots came back with faces in them. Then each is looked at again, as
// Windows does (findFaces). Faces down to about 40 pixels across are found (a 48-pixel avatar: all eight; 32: two).

import { FACE, findSensitive } from './sensitive.js';
import { readLines } from './words.js';

/** How it looks (tuned on the crew photo, the made-up screenshot and the app's own screenshots: facestest.js). */
const TUNING = { sizes: [768, 384, 192], overlap: 1 / 3, minScore: 0.6, again: [2, 4], againScore: 0.8 };

let worker = null, nextId = 0;
const waiting = new Map();

function ask(image, tiles) {
  if (!worker) {
    worker = new Worker(new URL('./faceworker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); w?.(data); };
    worker.onerror = e => {
      for (const w of waiting.values()) w({ error: e.message || 'the face finder couldn’t start' });
      waiting.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, d => (d.error ? reject(new Error(d.error)) : resolve(d.faces)));
    worker.postMessage({ id, image, tiles }, [image]);
  });
}

/** The tiles of `size` over a W × H picture, overlapping by TUNING.overlap, the last of each row and column at the edge. */
function grid(W, H, size) {
  const step = Math.max(1, Math.round(size * (1 - TUNING.overlap)));
  const along = n => { const at = []; for (let p = 0; ; p += step) { if (p + size >= n) { at.push(Math.max(0, n - size)); break; } at.push(p); } return at; };
  const tiles = [];
  for (const y of along(H)) for (const x of along(W)) tiles.push({ x, y, w: Math.min(size, W), h: Math.min(size, H) });
  return tiles;
}

const area = r => r.w * r.h;
const meet = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const centerIn = (a, b) => a.x + a.w / 2 >= b.x && a.x + a.w / 2 <= b.x + b.w && a.y + a.h / 2 >= b.y && a.y + a.h / 2 <= b.y + b.h;
const sameFace = (a, b) => meet(a, b) / Math.min(area(a), area(b)) > 0.4 || centerIn(a, b) || centerIn(b, a);

/**
 * The faces in `picture` (a canvas, OffscreenCanvas or ImageBitmap): [{ kind: 'face', text: '', r }] in its pixels,
 * grown to cover the whole head. `closer`: the 192-pixel tiles too, for small faces (a picture); a recording's frames go
 * without. Throws when the face finder can't be loaded or run.
 */
export async function findFaces(picture, { closer = true } = {}) {
  const W = picture.width, H = picture.height;
  if (!W || !H) return [];
  const tiles = [{ x: 0, y: 0, w: W, h: H }];
  for (const s of TUNING.sizes) {
    if (s === TUNING.sizes.at(-1) && !closer) continue;
    if (s < Math.max(W, H)) tiles.push(...grid(W, H, s));
  }
  const perTile = await ask(await createImageBitmap(picture), tiles);
  // finds cut by a tile's inner edge dropped (another tile has the face whole), and the doubtful ones
  const finds = [];
  perTile.forEach((faces, i) => {
    const t = tiles[i];
    for (const f of faces) {
      if (f.score < TUNING.minScore) continue;
      const cut = (f.x <= t.x + 1 && t.x > 0) || (f.y <= t.y + 1 && t.y > 0)
        || (f.x + f.w >= t.x + t.w - 1 && t.x + t.w < W) || (f.y + f.h >= t.y + t.h - 1 && t.y + t.h < H);
      if (!cut) finds.push(f);
    }
  });
  // the same face found more than once: kept once, as all the places it was found (a little more to blur, never less)
  finds.sort((a, b) => b.score - a.score);
  const faces = [];
  for (const f of finds) {
    const same = faces.find(k => sameFace(k, f));
    if (!same) { faces.push({ x: f.x, y: f.y, w: f.w, h: f.h }); continue; }
    if (area(f) > area(same) * 2.5 || area(same) > area(f) * 2.5) continue;   // (a much bigger or smaller box: not this face's)
    const x1 = Math.max(same.x + same.w, f.x + f.w), y1 = Math.max(same.y + same.h, f.y + f.h);
    same.x = Math.min(same.x, f.x); same.y = Math.min(same.y, f.y); same.w = x1 - same.x; same.h = y1 - same.y;
  }
  // Each looked at twice more, in squares two and four times its size, and kept only if found again, surely, in both:
  // on the app's own screenshots a line of text, a thumbnail or a round close button came back as a face (0.61 to 0.76),
  // then at most 0.73 in one of the two looks; every real face and avatar 0.87 and up in each.
  if (!faces.length) return [];
  const square = (f, k) => {
    const side = Math.min(Math.max(W, H), Math.round(Math.max(f.w, f.h) * k));
    const x = Math.max(0, Math.min(W - side, Math.round(f.x + f.w / 2 - side / 2)));
    const y = Math.max(0, Math.min(H - side, Math.round(f.y + f.h / 2 - side / 2)));
    return { x, y, w: Math.min(side, W), h: Math.min(side, H) };
  };
  const again = faces.flatMap(f => TUNING.again.map(k => square(f, k)));
  const looked = await ask(await createImageBitmap(picture), again);
  const n = TUNING.again.length;
  const sure = faces.filter((f, i) => looked.slice(i * n, i * n + n)
    .every(look => look.some(k => k.score >= TUNING.againScore && sameFace(f, k))));
  return sure.map(f => {
    const gx = f.w * 0.18, x0 = Math.max(0, Math.floor(f.x - gx)), y0 = Math.max(0, Math.floor(f.y - f.h * 0.32));
    const x1 = Math.min(W, Math.ceil(f.x + f.w + gx)), y1 = Math.min(H, Math.ceil(f.y + f.h * 1.12));
    return { kind: FACE, text: '', r: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
  });
}

/**
 * What Hide sensitive text covers in `picture`: the text read and searched (sensitive.js), and with Faces switched on
 * (not in `off`), the faces, found at the same time, so the wait is the longer of the two (as the desktop's findIn).
 * `read`: how the text is read (readLines, or readLinesInStrips for a tall scrolling capture). Throws when either can't
 * be done (then nothing that wanted covering is kept uncovered: the callers say so).
 */
export async function findToHide(picture, off, own, { read = readLines } = {}) {
  const [lines, faces] = await Promise.all([read(picture), off.includes(FACE) ? [] : findFaces(picture)]);
  return [...findSensitive(lines, off, own), ...faces];
}

/** Whether Faces is switched on (`off`: settings.js hideOff()). */
export const facesOn = off => !off.includes(FACE);

/** The sites the face finder's worker has refused so far (faceworker.js; for facestest.js): MediaPipe's usage figures
 *  go nowhere. Empty when it hasn't been started. */
export function refused() {
  if (!worker) return Promise.resolve([]);
  return new Promise(resolve => {
    const id = ++nextId;
    waiting.set(id, d => resolve(d.refused ?? []));
    worker.postMessage({ id, refused: true });
  });
}

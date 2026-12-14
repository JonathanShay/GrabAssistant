// Following sensitive text along a recording, frame by frame as it's read: the parts of sensitivevideo.js that need
// nothing of the page.

import { overlap } from './sensitive.js';

export const union = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

// A frame's look, coarsely: the average brightness of 64 × 36 cells.
const CW = 64, CH = 36;
let sigCanvas = null;
export function signature(picture) {
  sigCanvas ??= new OffscreenCanvas(CW, CH);
  const g = sigCanvas.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.clearRect(0, 0, CW, CH);
  g.drawImage(picture, 0, 0, CW, CH);
  const d = g.getImageData(0, 0, CW, CH).data, sig = new Uint8Array(CW * CH);
  for (let i = 0; i < sig.length; i++) sig[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
  return sig;
}

/** Whether two frames look the same: no cell changed by more than a little (a word typed in a field shows). */
export function same(a, b) {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 6) return false;
  return true;
}

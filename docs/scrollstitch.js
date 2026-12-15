// Scrolling capture's joining (1.3.1): pictures of the same area, taken as what's in it scrolls, made into one tall
// picture. The Mac's ScrollStitch (mac/Sources/GrabAssistant/ScrollStitch.swift), line for line.
//
// Each picture is placed against the last one placed. Rows the same at the same place at the top and bottom of both are
// a fixed header and footer. Every row between them that isn't plain gets a fingerprint; each row of the last picture
// whose fingerprint is in the new one at most 3 times votes for how far it moved; the distance with the most votes wins
// (frameStep only when too few rows tell: a nearly blank page), then the exact step within ±3 px. Only rows below the
// bottom of what's joined are added, so scrolling back up and down again changes nothing; the header comes once, and
// the footer once, at the end, from the picture that reached furthest down.
import { frameStep, boxLuma, midScaleFor } from './motiontrack.js';

/** The longest picture it makes, in pixels. */
export const MAX_ROWS = 24000;

/** One picture of the area: its pixels (RGBA, as ImageData has them), its brightness at full size and smaller, and each
 *  row's fingerprint (0: a plain row, all one colour, give or take a little). */
export function frameOf(image) {
  const { width: w, height: h, data: px } = image;
  const d = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < d.length; i += 4, j++) d[j] = ((px[i] + px[i + 1] + px[i + 2]) / 3) | 0;
  const full = { w, h, d, q: 1 };
  const m = midScaleFor(w);
  const mid = { ...boxLuma(full, m), q: m };
  const keys = new Array(h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let lo = 255, hi = 0, k1 = 0x811c9dc5, k2 = 0x01000193;
    for (let x = 0; x < w; x++) {
      const v = d[o + x];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      k1 = Math.imul(k1 ^ v, 0x01000193);
      k2 = Math.imul(k2 ^ (v + x), 0x5bd1e995);
    }
    keys[y] = hi - lo <= 6 ? 0 : `${k1 >>> 0}.${k2 >>> 0}`;
  }
  return { px, full, mid, keys };
}

/** Whether anything moved between two pictures (more than 1% of the rows changed: a blinking caret doesn't count). */
export function moved(a, b) {
  const A = a.mid, B = b.mid, most = Math.max(2, (A.h / 100) | 0);
  let changed = 0;
  for (let y = 0; y < A.h; y++) {
    const o = y * A.w;
    let t = 0, n = 0;
    for (let x = 0; x < A.w; x += 2) { t += Math.abs(A.d[o + x] - B.d[o + x]); n++; }
    if (t / n > 1 && ++changed > most) return true;
  }
  return false;
}

export class ScrollStitch {
  /** `first`: ImageData. `edge`: rows at the bottom of each picture never joined from it (a window's rounded corners). */
  constructor(first, { edge = 0 } = {}) {
    this.w = first.width;
    this.h = first.height;
    this.edge = edge;
    this.chunks = [];     // the picture so far, in pieces of rows (RGBA)
    this.joined = 0;      // its rows
    this.offset = 0;      // where the last picture placed starts, in its rows
    this.last = frameOf(first);
    this.footer = null;   // { frame, offset }: the picture that reached furthest down
    this.lastStep = 0;
  }

  /** The picture's height in pixels as it would be if it stopped now. */
  get height() { return this.footer ? this.joined + (this.h - (this.joined - this.footer.offset)) : this.h; }

  /** Places the next picture (ImageData, or a frame from frameOf): 'still', 'lost', 'full' or { moved: d } (negative:
   *  what's in the area went up, as scrolling down does). */
  add(next) {
    const f = next.keys ? next : frameOf(next);
    if (f.full.w !== this.w || f.full.h !== this.h) return 'lost';
    const { top, bottom: band } = this.#bands(this.last.full, f.full);
    if (top + band >= this.h - 8) return 'still';
    const bottom = Math.max(band, Math.min(this.edge, (this.h / 4) | 0));
    let dy;
    const voted = this.#vote(this.last, f, top, bottom);
    if (voted !== null) {
      if (voted === 0) return 'still';   // (most rows where they were: something small changed, not a scroll)
      dy = voted;
    } else {
      dy = frameStep(this.last.mid, f.mid, this.lastStep);
      if (dy === 0) return 'still';
    }
    // To the exact pixel: the step that matches best, near the one found.
    const d0 = Math.round(dy);
    let best = d0, bestCost = Infinity;
    for (let d = d0 - 3; d <= d0 + 3; d++) {
      if (d === 0) continue;
      const c = this.#cost(this.last.full, f.full, d, top, bottom);
      if (c < bestCost) { bestCost = c; best = d; }
    }
    // (a mean difference in brightness above 6 a pixel: no step fits; measured matches are below 1)
    if (bestCost > 6) return 'lost';
    if (this.joined === 0) {
      this.#append(this.last.px, 0, this.h - bottom);
      this.joined = this.h - bottom;
      this.footer = { frame: this.last, offset: 0 };
    }
    this.offset -= best;
    const end = this.offset + this.h - bottom;
    if (end > this.joined) {
      const from = this.joined - this.offset;
      if (from < top) { this.offset += best; return 'lost'; }   // a gap: what came between wasn't seen
      this.#append(f.px, from, this.h - bottom);
      this.joined = end;
      this.footer = { frame: f, offset: this.offset };
    }
    this.last = f;
    this.lastStep = best;
    return this.height >= MAX_ROWS ? 'full' : { moved: best };
  }

  /** The joined picture's pixels (RGBA) and size: what's joined, then the rest of the picture that reached furthest down. */
  pixels() {
    const parts = [...this.chunks];
    if (this.footer) {
      const from = Math.max(0, this.joined - this.footer.offset);
      if (from < this.h) parts.push(this.footer.frame.px.subarray(from * this.w * 4, this.h * this.w * 4));
    } else {
      parts.push(this.last.px);
    }
    const rows = Math.min(MAX_ROWS, parts.reduce((n, p) => n + p.length / (this.w * 4), 0));
    const out = new Uint8ClampedArray(rows * this.w * 4);
    let at = 0;
    for (const p of parts) {
      const n = Math.min(p.length, out.length - at);
      if (n <= 0) break;
      out.set(n === p.length ? p : p.subarray(0, n), at);
      at += n;
    }
    return { data: out, width: this.w, height: rows };
  }

  /** The joined picture, as a canvas. */
  canvas() {
    const { data, width, height } = this.pixels();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    return canvas;
  }

  #append(px, from, to) {
    if (to > from) this.chunks.push(px.slice(from * this.w * 4, to * this.w * 4));
  }

  // The step most rows agree on (nil when fewer than 4 rows agree).
  #vote(a, b, top, bottom) {
    const at = new Map();
    for (let y = top; y < this.h - bottom; y++) {
      const k = b.keys[y];
      if (!k) continue;
      const list = at.get(k);
      if (list) list.push(y); else at.set(k, [y]);
    }
    const votes = new Map();
    for (let y = top; y < this.h - bottom; y++) {
      const k = a.keys[y];
      if (!k) continue;
      const ys = at.get(k);
      if (!ys || ys.length > 3) continue;   // (a row seen often, as a rule, says little)
      for (const y2 of ys) votes.set(y2 - y, (votes.get(y2 - y) || 0) + 1);
    }
    let best = null, n = 0;
    for (const [d, v] of votes) if (v > n || (v === n && Math.abs(d) < Math.abs(best))) { best = d; n = v; }
    return n >= 4 ? best : null;
  }

  // How many rows at the top and at the bottom are the same in both pictures, each at most a third of the height.
  #bands(a, b) {
    const same = y => {
      const o = y * a.w;
      let t = 0, n = 0;
      for (let x = 0; x < a.w; x += 2) { t += Math.abs(a.d[o + x] - b.d[o + x]); n++; }
      return t / n < 1;
    };
    const most = (a.h / 3) | 0;
    let top = 0, bottom = 0;
    while (top < most && same(top)) top++;
    while (bottom < most && same(a.h - 1 - bottom)) bottom++;
    return { top, bottom };
  }

  // The mean difference in brightness between row y of `a` and row y + d of `b`, over the rows between the bands.
  #cost(a, b, d, top, bottom) {
    const lo = Math.max(top, top - d), hi = Math.min(a.h - bottom, a.h - bottom - d);
    if (hi - lo < 8) return Infinity;
    const every = Math.max(1, ((hi - lo) / 240) | 0);
    let t = 0, n = 0;
    for (let y = lo; y < hi; y += every) {
      const oa = y * a.w, ob = (y + d) * b.w;
      for (let x = 0; x < a.w; x += 2) { t += Math.min(48, Math.abs(a.d[oa + x] - b.d[ob + x])); n++; }
    }
    return t / n;
  }
}

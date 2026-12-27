// Hide sensitive text on every recording, as it records (in a worker of its own beside the recording's, liveworker.js:
// coverWorker): the recording is made at full speed with nothing on it, and each frame, as it's encoded, comes here to
// be covered, so by Stop all but the last second or so is done, before anyone gets it. Covered as it recorded on the
// frames themselves instead, text was
// read every half second and the boxes followed the page between reads as best they could in the time a frame allows;
// on a list scrolling at 400 px a second, a third to a half of the frames showed some of what was covered (measured
// 2026-12-12). Here every frame is seen, and nothing is left to chance:
//
//  1. Each frame decoded once (in software: then its pixels are in ordinary memory), its brightness kept small, how far
//     the part that moves moved since the frame before measured, and each cell of it told apart: as it was, scrolled,
//     or neither (motiontrack.js). A cell is "read" when it was read, or when it came, as it was or scrolled, from a
//     cell that was. A part not read (scrolled into view, or changed) is read as soon as it's settled, or within
//     6 frames: only the lines of it not read, each whole (a strip reads in a fraction of the time a whole frame does:
//     235 ms for 1600 × 120, 1953 ms for 1600 × 1000, measured 2026-12-12), by several readers at once; and of
//     those, only the ones not read before: a line the page has scrolled back to, matched pixel for pixel with how it
//     was when it was read, has what was found there carried over instead.
//  2. What each read found, carried from that frame forward and back, frame by frame, as the cells under it came:
//     staying or scrolling with them, put right each frame against how it looked where it was read, and let go where
//     the cells under it didn't come from the frame before (it changed, or went out of sight). A box a frame or two
//     early or late is fine; text showing isn't: each box covers where it was two frames either side as well.
//  3. Only the stretches between keyframes with a box on them decoded and encoded again, with the boxes written into
//     their pixels; the rest kept as it was.

import { midScaleFor, smallScaleFor, lumasOf, frameStep, cellClasses, CB, STAYED, SCROLLED, BLANK, refine } from './motiontrack.js';
import { shapeRow } from './webcamlayout.js';

const SOON = 6;      // frames a part not read may wait for its reading
const AROUND = 2;    // frames either side a box covers too
const SETTLE = 6;    // frames still after moving before the whole frame is read again
const CUT = 0.4;     // a step of more than this much of the frame's height is taken as a cut
const GONE = 30;    // how unlike the text where it was read a box's place may look (the small copies' mean difference, of
                    // 48 at most) before it's taken as not there
const BIG = 2;      // mid-size pixels of a line that may differ much (by more than 40) from how it was read, for it to be
                    // taken as read

/**
 * Covers `held` (the recording's encoded frames, in order: [{ chunk, meta, t, key }], t µs; each's chunk replaced where
 * it's covered) of a W × H recording made with encoder `config` (whose decoderConfig is `decoderConfig`, frames
 * `colorSpace`). `read(bitmap, upscale)` resolves to { found: what's sensitive in a bitmap's pixels ([{ kind, text, r
 * }]), wordH: how tall its words were }; several may
 * be asked at once. `onProgress(0..1)`.
 * Resolves to { boxes, spans, ok }: boxes, for each frame, the boxes on it (the file's pixels); spans, what was found
 * ({ kind, text, r, start, end }, µs); ok false when a stretch couldn't be covered here (it then has to be covered the
 * slow way: livefile.js).
 */
export async function coverAfter({ held, decoderConfig, config, W, H, colorSpace, read, onProgress = () => {}, stats = {} }) {
  const c = startCover({ config, W, H, read, stats, frames: held.length });
  for (const f of held) c.push(f, { decoderConfig, colorSpace });
  return c.finish(onProgress);
}

/**
 * Covering a recording as it's made: startCover({ config, W, H, read, stats, frames }) (as coverAfter's; `frames`, about
 * how many there will be, for the size of each frame's small copy) → { push(f, { decoderConfig, colorSpace }), finish(
 * onProgress) → Promise<{ boxes, spans, ok }> }. push gives it each encoded frame as it comes ({ chunk, meta, t, key },
 * its chunk replaced once it's covered; decoderConfig and colorSpace the first time); everything coverAfter does is
 * done as they come, as far as it can be before the next: looked at, read, and each stretch encoded again once what's
 * after it is known. finish, at Stop: the rest. (Done only after Stop, a 6 s recording at 4096 × 1846 took 4–6 s more
 * to cover: measured 2026-12-13)
 */
export function startCover({ config, W, H, read, stats = {}, frames: expect = 900 }) {
  const held = [];
  let n = Infinity, decoderConfig = null, colorSpace = null, onProgress = () => {}, finishing = false;
  const m = midScaleFor(W);
  let qs = smallScaleFor(W);
  // (every frame's small copy kept, 150 MB at most: for about `expect` frames; beyond, the oldest let go)
  while (expect * Math.ceil(W / qs) * Math.ceil(H / qs) > 150e6) qs += m;
  let smallBytes = 0, smallFrom = 0;
  const ch = Math.max(2, Math.round(Math.ceil(H / m) / 200));           // a cell's height, mid-size rows
  const cellH = ch * m, cellW = W / CB;
  const MARGIN = Math.max(48, Math.round(H * 0.06));                    // rows not read this close together, one part (file px)
  const readK = Math.min(1, Math.sqrt(4e6 / (W * H)));
  const frames = [];   // { t, dy, cls, small }
  const reads = [];   // { i, found (once back), taken, done }
  const heights = [];   // how tall the words read were (the file's pixels), the middle one textH
  let textH = 0;

  // ---- 1. every frame once
  let prevMid = null, lastDy = 0, covered = null, waitingSince = -1, lastEnd = 0, stillRun = 0, movedSince = false;
  const P = stats.part = { copy: 0, luma: 0, step: 0, cells: 0, grab: 0, gap: 0 };
  // ---- what was read, kept to be found again: each piece read, its mid-size pixels, where (mid px), on which frame,
  // whether the page had settled then; and how far the page had scrolled by each frame (file px, the sum of the steps)
  const memory = [], Ys = [];
  let memBytes = 0;
  const remember = (mid, i, p, still, rd) => {
    const q = mid.q, x0 = Math.max(0, Math.floor(p.x0 / q)), x1 = Math.min(mid.w, Math.ceil(p.x1 / q));
    const y0 = Math.max(0, Math.floor(p.y0 / q)), y1 = Math.min(mid.h, Math.ceil(p.y1 / q)), w = x1 - x0;
    if (w <= 0 || y1 <= y0) return;
    const crop = new Uint8Array(w * (y1 - y0));
    for (let y = y0; y < y1; y++) crop.set(mid.d.subarray(y * mid.w + x0, y * mid.w + x1), (y - y0) * w);
    memory.push({ i, x0, x1, y0, y1, w, crop, still, rd, carried: new Map() });
    memBytes += crop.length;
    while (memBytes > 64e6 && memory.length) memBytes -= memory.shift().crop.length;   // (64 MB at most: the oldest let go)
  };
  // the pieces kept that line L ({ xa, xb, ya, yb }, mid px) of frame i was read in, and how far down it's moved since
  // each (file px): [{ S, off }], none if it wasn't. `settledOnly`: only ones read once the page had settled. (All of
  // them, not just the last: the last read of a line had missed a token an earlier one found, and carried over alone,
  // the token showed on every frame after: measured 2026-12-13)
  const recall = (mid, i, L, settledOnly) => {
    const q = mid.q, d = mid.d, mw = mid.w, hits = [];
    for (let k = memory.length - 1; k >= 0; k--) {
      const S = memory[k];
      if (S.i === i || (settledOnly && !S.still) || L.xa < S.x0 - 1 || L.xb > S.x1 + 1) continue;
      const D = Math.round((Ys[i] - Ys[S.i]) / q);
      if (L.ya - D < S.y0 - 3 || L.yb - D > S.y1 + 3) continue;
      const xa = Math.max(L.xa, S.x0), xb = Math.min(L.xb, S.x1);
      let best = null;
      for (let o = D - 3; o <= D + 3; o++) {
        if (L.ya - o < S.y0 || L.yb - o > S.y1) continue;
        let big = 0, sum = 0;
        for (let y = L.ya; y < L.yb && big <= BIG; y++) {
          const fr = y * mw, sr = (y - o - S.y0) * S.w - S.x0;
          for (let x = xa; x < xb; x++) { const dd = Math.abs(d[fr + x] - S.crop[sr + x]); sum += dd; if (dd > 40) big++; }
        }
        const mean = sum / ((L.yb - L.ya) * (xb - xa));
        if (big <= BIG && (!best || mean < best.mean)) best = { mean, o, big };
      }
      if (best && best.mean < 3) hits.push({ S, off: best.o * q });
    }
    return hits;
  };
  // after a cut (where the page went isn't known): the pieces kept, of the same column, that line L of frame i looks as it
  // did in, at any height in them, and how far down it's moved since each (as recall). A height it doesn't fit at stops
  // being compared after a few pixels. (Read on its own after each jump of 1070 px, a phone number the reader missed now
  // and then showed on 21 frames: measured 2026-12-13 on Windows, the same code)
  const recallAnywhere = (mid, i, L) => {
    const q = mid.q, d = mid.d, mw = mid.w, lh = L.yb - L.ya, hits = [];
    for (let k = memory.length - 1; k >= 0; k--) {
      const S = memory[k];
      if (S.i === i || L.xa < S.x0 - 1 || L.xb > S.x1 + 1 || S.y1 - S.y0 < lh) continue;
      const xa = Math.max(L.xa, S.x0), xb = Math.min(L.xb, S.x1);
      let best = null;
      for (let top = S.y0; top + lh <= S.y1; top++) {
        const o = L.ya - top;
        let big = 0, sum = 0;
        for (let y = L.ya; y < L.yb && big <= BIG; y++) {
          const fr = y * mw, sr = (y - o - S.y0) * S.w - S.x0;
          for (let x = xa; x < xb && big <= BIG; x++) { const dd = Math.abs(d[fr + x] - S.crop[sr + x]); sum += dd; if (dd > 40) big++; }
        }
        if (big > BIG) continue;
        const mean = sum / (lh * (xb - xa));
        if (!best || mean < best.mean) best = { mean, o };
      }
      if (best && best.mean < 3) hits.push({ S, off: best.o * q });
    }
    return hits;
  };
  const look = async (vf, i, { mid, small }) => {
    let tp = performance.now(); const lap = k => { const now = performance.now(); P[k] += now - tp; tp = now; };
    if (lastEnd) P.gap += tp - lastEnd;
    const dy = prevMid ? frameStep(prevMid, mid, lastDy) : 0;
    lap('step');
    // (the first frame: only which cells are blank; and so after a step of more than 40% of the frame, taken as a cut:
    // nothing carried across it, all of it read again. A jump that big is measured as a wrong step that still fits,
    // and what's carried goes to the wrong place: the Mac, 2026-12-13; on Windows, recorded at 8 frames a second, a
    // flick at 1070 px a frame left a phone number showing and boxes over the notes)
    let cut = Math.abs(dy) > CUT * H;
    const cls = cellClasses(prevMid ?? mid, mid, dy, ch);
    // (and when the step doesn't fit what the cells say: moved by the step, about as much of the frame as it brought into
    // view is new, and the rest as it was; far more new than that, it's the wrong step. Top to bottom of a page in one
    // frame, 1040 px, was measured as 276 on Windows, and what was carried went 760 px astray: measured 2026-12-13)
    if (prevMid && !cut && Math.abs(dy) >= 0.5) {
      let some = 0, neither = 0;
      for (const k of cls.d) { if (k & BLANK) continue; some++; if (!(k & (STAYED | SCROLLED))) neither++; }
      if (some && neither / some > Math.abs(dy) / H + 0.25) cut = true;
    }
    if (!prevMid || cut) for (let k = 0; k < cls.d.length; k++) cls.d[k] &= BLANK;
    prevMid = mid; lastDy = dy;
    lap('cells');
    frames[i] = { t: held[i].t, dy, cls: cls.d, small, cut };
    smallBytes += small.d.length;
    while (smallBytes > 150e6 && smallFrom < i) { smallBytes -= frames[smallFrom].small.d.length; frames[smallFrom++].small = null; }
    Ys[i] = (i ? Ys[i - 1] : 0) + dy;
    // which cells are read, or came from one that was
    const rows = cls.rows, cov = new Uint8Array(rows * CB), s = dy / cellH;
    if (covered) for (let r = 0; r < rows; r++) for (let b = 0; b < CB; b++) {
      const k = cls.d[r * CB + b];
      let c = (k & BLANK) || ((k & STAYED) && covered[r * CB + b]);
      if (!c && (k & SCROLLED)) {
        const a = Math.floor(r - s + 1e-6), z = Math.ceil(r + 1 - s - 1e-6) - 1;
        c = a >= 0 && z < rows;
        for (let j = a; c && j <= z; j++) c = !!covered[j * CB + b];
      }
      cov[r * CB + b] = c ? 1 : 0;
    }
    covered = cov;
    // the cells not read: read now if they've settled (as they were the frame before), have waited long enough, or
    // it's the first or last frame
    let any = false, settled = true;
    const rowHas = new Uint8Array(rows);
    for (let r = 0; r < rows; r++) for (let b = 0; b < CB; b++) if (!cov[r * CB + b]) {
      any = true; rowHas[r] = 1;
      if (!(cls.d[r * CB + b] & STAYED)) settled = false;
    }
    // and the whole frame read again once the picture has settled after moving (as it was for SETTLE frames), or at the
    // end: what a strip's read missed is found then, and carried back to the frames before. (The reader misses now
    // and then: an email address scrolled into view by a jump, read at two sizes, wasn't found in either, and showed
    // until it scrolled away: measured 2026-12-13)
    let allStill = true;
    for (let k = 0; k < cls.d.length && allStill; k++) if (!(cls.d[k] & (STAYED | BLANK))) allStill = false;
    if (allStill) stillRun++; else { stillRun = 0; if (i > 0) movedSince = true; }
    const whole = movedSince && (stillRun === SETTLE || i === n - 1);
    if (whole) movedSince = false;
    lastEnd = performance.now();
    if (!any && !whole) { waitingSince = -1; return; }
    if (!whole) {
      if (waitingSince < 0) waitingSince = i;
      // (and at once while the page moves: lines brought into view by a quick scroll and taken out again within the 6
      // frames were never read, and showed: measured 2026-12-13)
      if (!(i === 0 || i === n - 1 || settled || Math.abs(dy) >= 0.5 || i - waitingSince >= SOON - 1)) return;
    }
    waitingSince = -1;
    // each run of rows with cells not read (runs closer than 2 × MARGIN taken as one), a part: its lines not read are
    // read. (One part's box around all of them read the whole frame, for a cell at the top and new lines at the
    // bottom.)
    const gapRows = Math.ceil(2 * MARGIN / cellH);
    const parts = [];
    for (let r = 0; r < rows; r++) if (rowHas[r]) {
      const last = parts.at(-1);
      if (last && r - last.r1 <= gapRows) last.r1 = r; else parts.push({ r0: r, r1: r });
    }
    const boxes = parts.map(({ r0, r1 }) => {
      let b0 = CB, b1 = -1;
      for (let r = r0; r <= r1; r++) for (let b = 0; b < CB; b++) if (!cov[r * CB + b]) { b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
      return { x0: Math.max(0, Math.floor(b0 * cellW - W / 4)), x1: Math.min(W, Math.ceil((b1 + 1) * cellW + W / 4)),
        y0: Math.max(0, r0 * cellH - MARGIN), y1: Math.min(H, (r1 + 1) * cellH + MARGIN), r0, r1 };
    });
    // (before the text's size is known, when they come to half the frame or more, the whole frame)
    const area = boxes.reduce((t, b) => t + (b.x1 - b.x0) * (b.y1 - b.y0), 0);
    const all = whole || (!textH && area > 0.5 * W * H);
    if (all) boxes.splice(0, boxes.length, { x0: 0, x1: W, y0: 0, y1: H, r0: 0, r1: rows - 1 });
    const cov0 = cov.slice();   // (which cells weren't read, before these reads)
    if (all) cov0.fill(0);
    // (before any read has said how tall the words are, from how tall the lines of ink are: the first frame read at a
    // guess, twice the size later reads were, missed what they found: measured 2026-12-13)
    // (taken with lines of ink as thin as 3 pixels counted, the size of small text on a big screen at 100%; and 0.77 of
    // it: a line's ink, ascenders to descenders, came to 1.25–1.45 × the words' height its reads gave, and read that
    // much too small, the first frame missed an AWS key: measured 2026-12-13)
    if (!textH) {
      const hs = linesOf(mid, new Uint8Array(rows * CB), rows, cellW, cellH, 8, { y0: 0, y1: H })
        .map(L => (L.yb - L.ya) * mid.q).filter(h => h >= 6 && h <= H / 8).sort((a, b) => a - b);
      if (hs.length >= 3) textH = 0.77 * hs[hs.length >> 1];
    }
    const still = i === 0 || stillRun >= SETTLE;
    const pieces = [];
    for (const part of boxes) {
      for (let r = 0; r < rows; r++) if (r * cellH >= part.y0 - 1 && (r + 1) * cellH <= part.y1 + cellH)
        for (let b = 0; b < CB; b++) if (b * cellW >= part.x0 - 1 && (b + 1) * cellW <= part.x1 + cellW) cov[r * CB + b] = 1;
      // (cut along its empty space first, each piece read on its own: given two columns at once, the reader ran a line
      // of one into the line of the other a little higher or lower, and read "sam.lee@sitezeus.com." as "com": measured
      // 2026-12-13)
      if (!textH) { pieces.push(...cutApart(mid, part, H / 40)); continue; }
      // each line not read: unless it was read before, on a frame where the page was where it is now give or take
      // what it's scrolled since, and looks as it did then (to the pixel, near enough), for what was found there to be
      // carried here. (Scrolled down a page and back up, every line was read twice, on the way up as on the way down;
      // three times, scrolled down again: measured 2026-12-13.) The whole frame read once it's settled reads again
      // what was read only while it moved.
      // (a line cut by the frame's top or bottom while the page moves, left for when it's in whole: its cells stay not
      // read, and its box, once found, is carried back over the frames it was cut on. Read cut, nothing was found in
      // it, and it was never read again: a card number showed on 66 of 362 frames, measured 2026-12-13)
      const lines = linesOf(mid, cov0, rows, cellW, cellH, textH, part).filter(L => {
        // (but after a cut, read now even cut by the edge: nothing found later is carried back across a cut)
        if (allStill || i === n - 1 || cut || (L.ya > 0 && L.yb < mid.h)) return true;
        const r0 = Math.max(0, Math.floor(L.ya * mid.q / cellH)), r1 = Math.min(rows - 1, Math.floor((L.yb * mid.q - 1) / cellH));
        for (let r = r0; r <= r1; r++) for (let b = 0; b < CB; b++) cov[r * CB + b] = cov0[r * CB + b];
        return false;
      });
      const left = [];
      for (const L of lines) {
        let hits = recall(mid, i, L, all);
        if (!hits.length && cut) hits = recallAnywhere(mid, i, L);
        if (!hits.length) { left.push(L); continue; }
        stats.recalled = (stats.recalled ?? 0) + 1;
        for (const hit of hits) {
        let v = hit.S.carried.get(i);
        if (!v) {
          v = { i, found: null, taken: false, lines: [] };
          const S = hit.S;
          v.done = S.rd.done.then(() => {
            const seen = new Set(), out = [];
            for (const { y0, y1, off } of v.lines) for (const x of S.rd.found) {
              if (seen.has(x) || x.r.y + x.r.h <= y0 - off || x.r.y >= y1 - off || x.r.x + x.r.w <= S.x0 * mid.q || x.r.x >= S.x1 * mid.q) continue;
              seen.add(x); out.push({ ...x, r: { ...x.r, y: x.r.y + off } });
            }
            v.found = out;
            ready();
          });
          S.carried.set(i, v);
          reads.push(v);
        }
        v.lines.push({ y0: L.ya * mid.q, y1: L.yb * mid.q, off: hit.off });
        }
      }
      pieces.push(...joinLines(left, mid, textH, W, H));
    }
    // (once a read has said how tall the words are, at the size that makes them about 36 pixels tall, as it is: a big
    // screen's strips were made twice as big again for reading, four times the pixels, and reading took most of
    // Stop's time: measured 2026-12-13)
    // (at two sizes, what either finds kept: read at one, the reader missed one thing or another each time, an AWS key
    // at one size, an email address and a token at another, and none of them read again: measured 2026-12-13)
    const sizes = textH ? [Math.min(2, 36 / textH), Math.min(2, 28 / textH)] : [readK];
    const upscale = !textH;
    // the pieces read a few together, stacked one under another with a line's room between, about 0.4 million pixels
    // at a time: each read has a cost of its own whatever its size. (One by one, 146 reads, 4.8–5.5 s for 6.3–6.4 s
    // recorded; 0.4 million pixels, 44–64 reads, 4.6–5.0 s; 1.5 million, 26–30 reads, 5.5–7.0 s, the readers left
    // idle: measured 2026-12-13, the three in turn)
    const groups = [];
    for (const p of pieces) {
      const g = groups.at(-1), a = (p.x1 - p.x0) * (p.y1 - p.y0) * sizes[0] * sizes[0];
      if (g && g.area + a <= 0.4e6) { g.list.push(p); g.area += a; } else groups.push({ list: [p], area: a });
    }
    for (const { list } of groups) {
      const asks = [];
      for (const k of sizes) {
        const gap = Math.ceil((textH || H / 40) * k);
        const at = [];
        let cw = 0, chh = gap;
        for (const p of list) {
          const bw = Math.max(2, Math.round((p.x1 - p.x0) * k)), bh = Math.max(2, Math.round((p.y1 - p.y0) * k));
          at.push({ p, y: chh, bw, bh });
          cw = Math.max(cw, bw); chh += bh + gap;
        }
        const cut = await Promise.all(at.map(({ p, bw, bh }) => createImageBitmap(vf, p.x0, p.y0, p.x1 - p.x0, p.y1 - p.y0, { resizeWidth: bw, resizeHeight: bh, resizeQuality: 'high' })));
        let bitmap;
        if (cut.length === 1) bitmap = cut[0];
        else {
          const c = new OffscreenCanvas(cw + 2 * gap, chh), g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          at.forEach(({ y }, j) => { g.drawImage(cut[j], gap, y); cut[j].close(); });
          bitmap = c.transferToImageBitmap();
        }
        const one = cut.length === 1, ox = one ? 0 : gap;
        stats.reads = (stats.reads ?? 0) + 1;
        stats.readPx = (stats.readPx ?? 0) + bitmap.width * bitmap.height;
        asks.push(read(bitmap, upscale).then(({ found, wordH }) => {
          if (wordH > 0) { heights.push(wordH / k); heights.sort((a, b) => a - b); textH = heights[heights.length >> 1]; }
          // (each back where it was in the frame, by the piece its middle is in)
          const out = [];
          for (const x of found) {
            const cy = x.r.y + x.r.h / 2 + (one ? at[0].y : 0), e = at.find(e => cy >= e.y && cy < e.y + e.bh);
            if (!e) continue;
            const kx = (e.p.x1 - e.p.x0) / e.bw, ky = (e.p.y1 - e.p.y0) / e.bh;
            out.push({ ...x, r: { x: e.p.x0 + (x.r.x - ox) * kx, y: e.p.y0 + (x.r.y - (one ? 0 : e.y)) * ky, w: x.r.w * kx, h: x.r.h * ky } });
          }
          return out;
        }));
      }
      const rd = { i, found: null, taken: false };
      rd.done = Promise.all(asks).then(lists => { rd.found = lists.flat(); ready(); });
      reads.push(rd);
      for (const p of list) remember(mid, i, p, still, rd);
    }
    P.grab += performance.now() - tp; lastEnd = performance.now();
  };
  // ---- 2. what each read found, carried forward and back: its path, kept (one that reached the last frame looked at
  // so far is carried on again later)
  const rowsN = Math.ceil(Math.ceil(H / m) / ch);
  let avail = 0;   // frames looked at so far
  // the share of a box's cells with something in them (in the frame, not blank) that are `bit`; 0 when none has
  // anything in it (what was there has gone), -1 when none is in the frame. (Blank cells counted, a box whose text had
  // moved away found the white it left "as it was", stayed put, and covered what came there: measured 2026-12-13)
  const share = (cls, r, bit) => {
    const c0 = Math.max(0, Math.floor(r.x / cellW)), c1 = Math.min(CB - 1, Math.floor((r.x + r.w - 1e-6) / cellW));
    const q0 = Math.max(0, Math.floor(r.y / cellH)), q1 = Math.min(rowsN - 1, Math.floor((r.y + r.h - 1e-6) / cellH));
    if (c1 < c0 || q1 < q0) return -1;
    let hit = 0, all = 0;
    for (let q = q0; q <= q1; q++) for (let c = c0; c <= c1; c++) { const k = cls[q * CB + c]; if (k & BLANK) continue; all++; if (k & bit) hit++; }
    return all ? hit / all : 0;
  };
  // whether any of the cells under a box (in the frame) has something in it
  const inked = (cls, r) => {
    const c0 = Math.max(0, Math.floor(r.x / cellW)), c1 = Math.min(CB - 1, Math.floor((r.x + r.w - 1e-6) / cellW));
    const q0 = Math.max(0, Math.floor(r.y / cellH)), q1 = Math.min(rowsN - 1, Math.floor((r.y + r.h - 1e-6) / cellH));
    if (c1 < c0 || q1 < q0) return false;
    for (let q = q0; q <= q1; q++) for (let c = c0; c <= c1; c++) if (!(cls[q * CB + c] & BLANK)) return true;
    return false;
  };
  const pathOf = (R, r0) => {
    const path = new Map([[R, r0]]);
    let open = false;
    for (const dir of [1, -1]) {
      let pos = r0, mode = 0, i = R + dir;
      for (; i >= 0 && i < avail; i += dir) {
        // (the cells that tell how a frame came from the one before it: going on, frame i's; going back, the next's)
        const f = dir > 0 ? frames[i] : frames[i + 1];
        if (f.cut) break;   // (a cut: nothing carried across it)
        const dy = dir * f.dy, still = Math.abs(f.dy) < 0.5;
        const stay = pos, moved = { ...pos, y: pos.y + dy };
        const sS = mode === SCROLLED && !still ? -1 : share(f.cls, dir > 0 ? stay : pos, STAYED);
        const sM = mode === STAYED || still ? -1 : share(f.cls, dir > 0 ? moved : pos, SCROLLED);
        let next, s;
        // (with the page when it moved, unless staying put is clearly better: a box going back from a jump, its text out
        // of the frame the step before, stayed put on the strength of a fifth of its cells, and was carried back to the
        // start a jump away from its text: measured 2026-12-13 on Windows, the same code; a tie goes with the page too: with
        // both 1, cells that look the same moved or not, a box was left where an address had been, the Mac's 4× at 8 a second)
        if (sM > sS || (!still && (sS < 0.5 || sM >= sS))) { next = moved; s = Math.max(sM, 0); } else { next = stay; s = sS; }
        if (!still && !mode && Math.max(sS, sM) >= 0.5 && Math.min(sS, sM) < 0.5) mode = sM > sS ? SCROLLED : STAYED;
        // (only partly in the frame, cut by its top or bottom: the cells under the part in view came into view as it
        // scrolled, so they don't say it was there; it was. A line cut by the bottom edge was read only once it had
        // scrolled in whole, and its top showed uncovered on every frame before: measured 2026-12-13)
        const edge = b => b.y < 0 || b.y + b.h > H;
        // (a box cut by the frame's edge goes with the page whenever it moves, but for a fixed one: the few rows of it in
        // view said little, and a phone number's box stayed at the top while its line moved 600 px down: measured
        // 2026-12-13 on Windows, the same code)
        if (!still && mode !== STAYED && edge(pos)) { next = moved; s = 1; }
        if (s < 0.2 && (edge(moved) || edge(stay)) && !still) { next = moved; s = 1; }
        // (and stays put on a still frame when nothing in view says otherwise: its cells blank. Not when there's ink there
        // that changed: the page jumped by a step the frames' rows didn't give away (a list of even rows, 140 px at once),
        // and a box cut by the top stayed there over the rest of the recording: the Mac's, measured 2026-12-16)
        else if (s < 0.2 && edge(stay) && still && !inked(f.cls, stay)) { next = stay; s = 1; }
        if (s < 0.2) break;   // (it changed, or went out of sight: not there any more)
        if (next.y + next.h <= 0 || next.y >= H) break;
        // put right against how it looked where it was read (when it's wholly in the frame); and if nothing near looks as
        // it did, it isn't there: no box drawn where the page's steps say it went, over whatever came there instead.
        // (Kept where the steps put it, boxes from one card were drawn over the next card's text in a quick scroll:
        // Jonathan's recording, 2026-12-13)
        // (Stopped as soon as it fitted less well than placing it takes, boxes moving by fractions of a pixel were
        // stopped too, and what they covered showed: only when nothing near is anything like it, measured 2026-12-13.)
        if (!edge(next) && frames[R].small && frames[i].small) {
          const at = refine(frames[R].small, frames[i].small, r0, next);
          if (at) next = at;
          else if (!refine(frames[R].small, frames[i].small, r0, next, GONE)) break;
        }
        pos = next;
        path.set(i, pos);
      }
      if (dir > 0 && i === avail && avail < n) open = true;
    }
    const idx = [...path.keys()];
    return { path, open, first: Math.min(...idx), last: Math.max(...idx) };
  };
  const items = [];   // { R, it, path, open, first, last }
  // (a thing found again where one already found covers it on that frame, left out: carried from a read before,
  // every line of a page scrolled back over was found again, and each frame had 18 boxes where 3 would do: measured
  // 2026-12-13)
  const coveredBy = (r, o) => r.x >= o.x - pad && r.y >= o.y - pad && r.x + r.w <= o.x + o.w + pad && r.y + r.h <= o.y + o.h + pad;
  const update = () => {
    for (const rd of reads) if (rd.found && !rd.taken) {
      rd.taken = true;
      for (const it of rd.found) {
        if (items.some(x => x.it.kind === it.kind && x.first <= rd.i && x.last >= rd.i && coveredBy(it.r, x.path.get(rd.i)))) continue;
        items.push({ R: rd.i, it, ...pathOf(rd.i, it.r) });
      }
    }
    for (const x of items) if (x.open) Object.assign(x, pathOf(x.R, x.it.r));
  };
  // (a little round the text, for where it's put to within half a small pixel: never more. Boxes joined with where
  // the text was two frames before and after, and with any they touched, grew over the values beside them, on a still
  // frame too: measured 2026-12-13 on tests/host/sensitive-demo.html, "Jane Doe" and a version number covered)
  const pad = Math.max(3, Math.ceil(qs / 2) + 2);
  // the boxes on frames a to b-1: each thing where it is on that frame; and two frames before it's first there and after
  // it's last there (a box a frame or two early or late is fine; one over something else isn't): carried along with the
  // page if it was moving then (held where it first was, a line scrolling in at the bottom had its box over the line
  // above it, and after a jump boxes showed where their text was going to be: measured 2026-12-13), else where it was
  const at = (x, i) => {
    if (i >= x.first && i <= x.last) return x.path.get(i);
    let p = x.path.get(i < x.first ? x.first : x.last);
    if (!p) return null;
    // (not across a cut)
    if (i < x.first) { for (let j = x.first; j > i && j < n; j--) { if (frames[j].cut) return null; if (Math.abs(frames[j].dy) >= 0.5) p = { ...p, y: p.y - frames[j].dy }; } }
    else for (let j = x.last + 1; j <= i && j < n; j++) { if (frames[j].cut) return null; if (Math.abs(frames[j].dy) >= 0.5) p = { ...p, y: p.y + frames[j].dy }; }
    return p.y + p.h <= 0 || p.y >= H ? null : p;
  };
  const boxesFor = (a, b) => {
    const out = Array.from({ length: b - a }, () => []);
    for (const x of items) {
      if (x.last + AROUND < a || x.first - AROUND >= b) continue;
      for (let i = Math.max(a, x.first - AROUND); i < Math.min(b, x.last + AROUND + 1, avail); i++) {
        const p = at(x, i);
        if (p) out[i - a].push({ x: p.x - pad, y: p.y - pad, w: p.w + 2 * pad, h: p.h + 2 * pad });
      }
    }
    return out;
  };
  // whether boxes `now` (each frame's) all have what they cover (the box less its room) inside boxes `then`: if so, a
  // stretch encoded with `then` needn't be again. (Compared exactly, a read further on finding the same text again a
  // pixel or two off had 5 stretches of 6 encoded twice: measured 2026-12-13)
  const tol = pad;
  const within = (now, then) => now.every((l, i) => l.every(b => then[i].some(o =>
    b.x >= o.x - tol && b.y >= o.y - tol && b.x + b.w <= o.x + o.w + tol && b.y + b.h <= o.y + o.h + tol)));

  // ---- 3. each stretch between keyframes with a box on it encoded again, while later frames are still being looked
  // at: as soon as what's looked at and read reaches a little past it. At the end, any whose boxes changed after all
  // (a read further on found something it shows too) is encoded again. (One after the other, looking took 10.4 s and
  // encoding 10.1 s of a 12 s recording at 3686 × 2304: measured 2026-12-12.)
  const orig = [];
  const list = [];   // the stretches: { a, b } (b Infinity until the next keyframe, or the end, is known)
  const LOOK = SOON + 2 * AROUND + 4;
  let ok = true, framesDone = 0, running = 0, nextStretch = 0;
  const encQueue = [], jobs = [];
  // (in a worker of its own: copying each frame's pixels out and back in took this one's time from looking at the
  // frames, 4.3 s of 18.8 at 3686 × 2304, measured 2026-12-12)
  // (one: a second ran no faster, the graphics card's encoder being what sets the pace: about 30 frames a second at
  // 3686 × 2304, measured 2026-12-13)
  const encoder = encoderWorker();
  const pump = () => {
    while (running < 2 && encQueue.length && ok) {
      const { st, bx } = encQueue.shift();
      running++;
      // (the webcam drawn into each frame, issue #42: the boxes go under it, the camera left as it is)
      const cams = held.slice(st.a, st.b).map(f => f.webcam ? { shape: f.webcam.shape, x: f.webcam.x, y: f.webcam.y, width: f.webcam.width, height: f.webcam.height } : null);
      jobs.push(encoder.run(orig.slice(st.a, st.b), bx, { decoderConfig, config, W, colorSpace, cams: cams.some(Boolean) ? cams : null }, () => { framesDone++; report(); }).then(r => {
        running--;
        if (!r.ok) { ok = false; stats.couldnt = r.why; }
        else { for (let k = 0; k < r.chunks.length; k++) held[st.a + k].chunk = r.chunks[k]; stats.restretched = (stats.restretched ?? 0) + 1; }
        pump();
      }));
    }
  };
  const encode = (st, bx) => {
    st.used = bx;
    if (bx.some(l => l.length)) { encQueue.push({ st, bx }); pump(); }
    else { for (let k = st.a; k < st.b; k++) held[k].chunk = orig[k]; framesDone += st.b - st.a; }
  };
  // (how far along: looking at the frames, and encoding them again, side by side)
  const report = () => { if (finishing) onProgress(Math.min(1, 0.5 * avail / n + 0.5 * framesDone / n)); };
  const ready = () => {
    while (ok && nextStretch < list.length) {
      const st = list[nextStretch], to = Math.min(n, st.b + LOOK);
      if (!isFinite(to) || avail < to) break;
      if (reads.some(rd => rd.i < to && !rd.found)) break;
      update();
      encode(st, boxesFor(st.a, st.b));
      nextStretch++;
    }
  };
  // Each frame's pixels copied out as it's decoded, and its copies made (in two helpers of their own, for a big one:
  // 14 ms a frame at 3686 × 2304, measured 2026-12-12), while the frames before are looked at, in order: three in hand.
  const helpers = m >= 2 ? lumaHelpers(2) : null;
  const inHand = [];
  const take = async () => {
    const x = inHand.shift();
    try { await look(x.vf, x.i, await x.lumas); } finally { x.vf.close(); }
    avail = x.i + 1; report(); ready();
  };
  // the frames as they come
  let wakeSource = null;
  const source = (async function* () {
    for (let i = 0; ; i++) {
      while (i >= held.length && !isFinite(n)) await new Promise(r => { wakeSource = r; });
      if (i >= held.length) return;
      yield held[i];
    }
  })();
  const looking = (async () => {
    try {
      while (!decoderConfig) await new Promise(r => { wakeSource = r; });
      await decodeAll(source, decoderConfig, async (vf, i) => {
        const t = performance.now();
        const px = await copyOut(vf);
        if (!px) throw new Error(`frames of this kind (${vf.format}) can't be read`);
        P.copy += performance.now() - t;
        // the webcam (issue #42): the part of the screen under it put back first, so what's looked at and read is the
        // screen alone, never the camera, the screen under it too. As the desktop apps (Jonathan, 2026-12-26)
        const cam = held[i].webcam;
        let seen = null;
        if (cam?.patch) {
          const cs = vf.colorSpace?.toJSON?.() ?? null;
          putPatch(px, cam.patch, cam, cs);
          cam.patch = null;
          seen = new VideoFrame(px.buf, { format: px.fmt, codedWidth: px.fw, codedHeight: px.fh, layout: px.layout, timestamp: vf.timestamp, ...(cs ? { colorSpace: cs } : {}) });
        }
        const t1 = performance.now();
        const lumas = helpers ? helpers.run(px, W, H, m, qs) : Promise.resolve(lumasOf(px, W, H, m, qs));
        P.luma += performance.now() - t1;
        inHand.push({ vf: seen ?? vf.clone(), i, lumas });
        if (inHand.length >= 3) await take();
      });
      while (inHand.length) await take();
    } finally {
      for (const x of inHand) x.vf.close();
      helpers?.close();
    }
  })();
  looking.catch(() => {});
  const push = (f, given = {}) => {
    decoderConfig ??= given.decoderConfig ?? f.meta?.decoderConfig ?? null;
    colorSpace ??= given.colorSpace ?? null;
    const i = held.length;
    held.push(f); orig.push(f.chunk);
    if (f.key) { if (list.length) list.at(-1).b = i; list.push({ a: i, b: Infinity }); }
    const w = wakeSource; wakeSource = null; w?.();
    ready();
  };
  const finish = async progress => {
    onProgress = progress ?? onProgress; finishing = true;
    const TS = performance.now();
    n = held.length;
    if (list.length) list.at(-1).b = n;
    { const w = wakeSource; wakeSource = null; w?.(); }
    if (!n) { encoder.close(); helpers?.close(); return { boxes: [], spans: [], ok: true }; }
    await looking;
    if (avail !== n) throw new Error(`decoded ${avail} of ${n} frames`);
    report(); ready();
    stats.coverDecodeMs = Math.round(performance.now() - TS);
    await Promise.all(reads.map(rd => rd.done));
    stats.coverReadMs = Math.round(performance.now() - TS) - stats.coverDecodeMs;
    ready();
    // (every stretch now, with all that was read; those whose boxes changed since they were encoded, again)
    update();
    const boxes = boxesFor(0, n);
    while (true) {
      const before = jobs.length;
      await Promise.all(jobs);
      if (jobs.length === before && !encQueue.length && !running) break;
    }
    for (const st of list) {
      if (!ok) break;
      const bx = boxes.slice(st.a, st.b);
      if (within(bx, st.used)) continue;
      stats.again = (stats.again ?? 0) + 1;
      framesDone = Math.max(0, framesDone - (st.b - st.a));
      encode(st, bx);
    }
    while (true) {
      const before = jobs.length;
      await Promise.all(jobs);
      if (jobs.length === before && !encQueue.length && !running) break;
    }
    encoder.close();
    stats.coverEncodeMs = Math.round(performance.now() - TS) - stats.coverDecodeMs - stats.coverReadMs;
    // what was found, for the summary
    const spans = new Map();
    for (const x of items) {
      const key = `${x.it.kind}|${x.it.text}`;
      const start = held[Math.max(0, x.first - AROUND)].t, end = held[Math.min(n - 1, x.last + AROUND) + 1]?.t ?? held[n - 1].t + 1;
      const sp = spans.get(key);
      if (!sp) spans.set(key, { kind: x.it.kind, text: x.it.text, r: x.it.r, start, end });
      else { sp.start = Math.min(sp.start, start); sp.end = Math.max(sp.end, end); }
    }
    onProgress(1);
    return { boxes, spans: [...spans.values()], ok };
  };
  return { push, finish };
}

/**
 * Part `p` ({ x0, x1, y0, y1 }, the file's pixels) of a frame cut along its empty space, by `mid` (its mid-size copy):
 * into bands across where there's a gap taller than 1.5 × textH (text about textH tall), then each band into columns
 * where there's one wider than 3 × textH (wider than a few spaces), and each piece trimmed to what's in it, with a
 * little room. Pieces with nothing in them are left out. Returns [{ x0, x1, y0, y1 }].
 */
function cutApart(mid, p, textH) {
  const q = mid.q, w = mid.w, d = mid.d;
  const mx0 = Math.max(0, Math.floor(p.x0 / q)), mx1 = Math.min(w, Math.ceil(p.x1 / q));
  const my0 = Math.max(0, Math.floor(p.y0 / q)), my1 = Math.min(mid.h, Math.ceil(p.y1 / q));
  const inkRow = (y, a, b) => { let lo = 255, hi = 0; for (let x = a; x < b; x += 2) { const v = d[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo > 24; };
  const inkCol = inkColOf(d, w);
  const room = Math.ceil(0.4 * textH / q), out = [];
  for (const [ya, yb] of runs(my0, my1, y => inkRow(y, mx0, mx1), Math.ceil(1.5 * textH / q)))
    for (const [xa, xb] of columns(mx0, mx1, textRows(ya, yb, y => inkRow(y, mx0, mx1), textH / q), inkCol, textH / q))
      out.push({ x0: Math.max(p.x0, (xa - room) * q), x1: Math.min(p.x1, (xb + room) * q), y0: Math.max(p.y0, (ya - room) * q), y1: Math.min(p.y1, (yb + room) * q) });
  return out;
}

/**
 * The lines of part `p` of a frame (the file's pixels) with cells not read (`cov` 0; rows × CB cells, cellW × cellH):
 * by `mid` (its mid-size copy), each line (a run of rows with ink, apart from the next by a blank row) of each column
 * (apart where there's a gap wider than 3 × textH) with any of its ink in such a cell, whole. [{ xa, xb, ya, yb }]
 * (mid px). (Each part read with room above and below, and a quarter of the width either side, read the lines next to
 * what was new as well, again and again as a page scrolled: measured 2026-12-13)
 */
function linesOf(mid, cov, rows, cellW, cellH, textH, p) {
  const q = mid.q, w = mid.w, d = mid.d;
  const notRead = (x0, x1, y0, y1) => {
    const c0 = Math.max(0, Math.floor(x0 / cellW)), c1 = Math.min(CB - 1, Math.floor((x1 - 1) / cellW));
    const r0 = Math.max(0, Math.floor(y0 / cellH)), r1 = Math.min(rows - 1, Math.floor((y1 - 1) / cellH));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (!cov[r * CB + c]) return true;
    return false;
  };
  // (looked at from 3 × textH beyond the part: a line that reaches into it is wholly in that)
  const reach = 3 * textH;
  const my0 = Math.max(0, Math.floor((p.y0 - reach) / q)), my1 = Math.min(mid.h, Math.ceil((p.y1 + reach) / q));
  const inkRow = (y, a, b) => { let lo = 255, hi = 0; for (let x = a; x < b; x += 2) { const v = d[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo > 24; };
  const inkCol = inkColOf(d, w);
  const out = [];
  // (in bands across first, apart where there's a gap taller than 1.5 × textH, then columns in each: taken across the
  // frame's whole height, a page's coloured header bar gave every column ink, and two columns of text were read as one:
  // measured 2026-12-13)
  for (const [ba, bb] of runs(my0, my1, y => inkRow(y, 0, w), Math.ceil(1.5 * textH / q)))
  for (const [xa, xb] of columns(0, w, textRows(ba, bb, y => inkRow(y, 0, w), textH / q), inkCol, textH / q))
    for (const [ya, yb] of runs(ba, bb, y => inkRow(y, xa, xb), 1))
      // (not a rule across: a line of ink a third as tall as the text, or less; nor one too narrow for anything
      // sensitive, less than 2 × textH wide: a mark, an icon, a word or two at most, as the shortest a value is found
      // by is an IP address's 7 characters, 3.5 × textH or so)
      if (yb - ya > textH / q / 3 && xb - xa >= 2 * textH / q && notRead(xa * q, xb * q, ya * q, yb * q)) out.push({ xa, xb, ya, yb });
  return out;
}

/** Lines (linesOf's) of the same column less than 1.5 × textH apart joined, each with a little room: the pieces to read,
 *  [{ x0, x1, y0, y1 }] (the file's pixels). */
function joinLines(lines, mid, textH, W, H) {
  const q = mid.q, room = Math.ceil(0.4 * textH / q), join = Math.ceil(1.5 * textH / q), out = [];
  let cur = null;
  for (const L of lines) {
    if (cur && L.xa === cur.xa && L.xb === cur.xb && L.ya - cur.yb <= join) cur.yb = L.yb;
    else { if (cur) out.push(cur); cur = { ...L }; }
  }
  if (cur) out.push(cur);
  return out.map(({ xa, xb, ya, yb }) => ({ x0: Math.max(0, (xa - room) * q), x1: Math.min(W, (xb + room) * q), y0: Math.max(0, (ya - room) * q), y1: Math.min(H, (yb + room) * q) }));
}

// the columns of text along from..to, by the ink in rows `ys` of each (inkCol(x, ys); `t`, how tall text is, the same
// pixels): runs of ink apart where there's a gap wider than 3 × t, a thin line of ink (a quarter of t wide, or less:
// a border) taken as a gap. (Two boxes side by side, their borders between, were read as one, and the reader ran a
// line of one into the line beside it: an email address next to "API key" never found, measured 2026-12-13)
function columns(from, to, ys, inkCol, t) {
  const ink = new Uint8Array(to - from);
  for (let k = from; k < to; k++) ink[k - from] = inkCol(k, ys) ? 1 : 0;
  for (const [a, b] of runs(from, to, k => ink[k - from], 1)) if (b - a <= Math.max(1, t / 4)) ink.fill(0, a - from, b - from);
  return runs(from, to, k => ink[k - from], Math.ceil(3 * t));
}

// whether column x of `d` (w wide) has ink in rows `ys`: its darkest and lightest a good deal apart. (Asked for a few
// rows of it as well, so that a box's rounded corner wouldn't count, lines on a background that changed colour were
// read cut short and an email address showed: measured 2026-12-13. The corners joined two columns only with the rows
// taken across the whole frame, which bands now keep from happening.)
function inkColOf(d, w) {
  return (x, ys) => {
    let lo = 255, hi = 0;
    for (const y of ys) { const v = d[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; }
    return hi - lo > 24;
  };
}

// the rows from..to in lines of text (`has`, whether a row has ink): runs of rows with ink taller than a third of `t`
// (how tall text is), so not a rule across (a box's top or bottom border, whose ink in every column under it hid the
// gap between two columns of text: measured 2026-12-13)
function textRows(from, to, has, t) {
  const ys = [];
  for (const [a, b] of runs(from, to, has, 1)) if (b - a > t / 3) for (let y = a; y < b; y++) ys.push(y);
  return ys;
}

// runs of `has` along from..to, apart where the gap is at least `gap`: [[from, to)]
function runs(from, to, has, gap) {
  const out = []; let start = -1, last = -1;
  for (let k = from; k < to; k++) if (has(k)) { if (start < 0 || k - last > gap) { if (start >= 0) out.push([start, last + 1]); start = k; } last = k; }
  if (start >= 0) out.push([start, last + 1]);
  return out;
}

// Every frame of `held` decoded in order (in software), each given to `each(frame, index)` (awaited; the frame is closed
// after), at most two waiting.
async function decodeAll(held, decoderConfig, each) {
  let err = null, done = 0, waiting = 0, chain = Promise.resolve();
  // (waits for the decoder to take one, or a frame to be done with: by their own events. A setTimeout(0) between
  // is 4 ms at least in a busy worker, a frame's worth of time each time)
  let wake = null;
  const kick = () => { const w = wake; wake = null; w?.(); };
  const dec = new VideoDecoder({
    output: vf => {
      const i = done++;
      waiting++;
      chain = chain.then(async () => { try { if (!err) await each(vf, i); } catch (e) { err ??= e; } finally { vf.close(); waiting--; kick(); } });
    },
    error: e => { err ??= e; kick(); },
  });
  dec.ondequeue = kick;
  dec.configure({ ...decoderConfig, hardwareAcceleration: 'prefer-software' });
  for await (const f of held) {
    if (err) break;
    dec.decode(f.chunk);
    while ((dec.decodeQueueSize > 1 || waiting > 1) && !err) await new Promise(r => { wake = r; });
  }
  if (!err) await dec.flush().catch(e => { err ??= e; });
  await chain;
  try { dec.close(); } catch { /* closed */ }
  if (err) throw err;
}

/**
 * startCover in a worker of its own, beside the recording's (so its looking and reading take none of the time the
 * recording's frames and sound need), with its readers (liveworker.js readerPool): coverWorker({ config, W, H, off, own,
 * frames }) → { push(f, { decoderConfig, colorSpace }), finish(onProgress) → Promise<{ boxes, spans, ok, stats }>,
 * close() }. push as startCover's: each encoded frame as it's made; finish replaces the chunks of the frames given
 * that were covered. A recording with the webcam drawn in (issue #42): each frame's `webcam` ({ shape, x, y, width,
 * height: its box; patch: { data (RGBA), width, height }, the screen under it }); the screen alone is looked at and
 * read, and the boxes go under the webcam.
 */
export function coverWorker({ config, W, H, off = [], own = [], frames = 900 }) {
  const src = `import { startCover } from ${JSON.stringify(import.meta.url)};
import { readerPool } from ${JSON.stringify(new URL('./liveworker.js', import.meta.url).href)};
let c = null, pool = null;
const held = [], stats = {};
const chunkOf = x => new EncodedVideoChunk({ type: x.type, timestamp: x.timestamp, duration: x.duration ?? undefined, data: x.data });
const bytesOf = ch => { const b = new ArrayBuffer(ch.byteLength); ch.copyTo(b); return { type: ch.type, timestamp: ch.timestamp, duration: ch.duration, data: b }; };
onmessage = async e => {
  const m = e.data;
  if (m.type === 'start') { pool = readerPool(m.off, m.own); c = startCover({ config: m.config, W: m.W, H: m.H, read: pool.read, stats, frames: m.frames }); return; }
  if (m.type === 'push') { const f = { chunk: chunkOf(m.chunk), t: m.t, key: m.key, orig: null, webcam: m.webcam }; f.orig = f.chunk; held.push(f); c.push(f, m.given); return; }
  if (m.type === 'finish') {
    try {
      const r = await c.finish(p => postMessage({ type: 'progress', value: p }));
      const changed = [], bufs = [];
      held.forEach((f, i) => { if (f.chunk !== f.orig) { const b = bytesOf(f.chunk); changed.push([i, b]); bufs.push(b.data); } });
      postMessage({ type: 'done', boxes: r.boxes, spans: r.spans, ok: r.ok, stats, changed }, bufs);
    } catch (err) { postMessage({ type: 'done', error: err?.message || String(err) }); }
    finally { pool?.close(); }
  }
};`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const w = new Worker(url, { type: 'module' });
  URL.revokeObjectURL(url);
  w.postMessage({ type: 'start', config, W, H, off, own, frames });
  const pushed = [];
  let onProgress = () => {}, done = null, failed = null;
  w.onmessage = e => {
    if (e.data.type === 'progress') onProgress(e.data.value);
    else if (e.data.type === 'done') done?.(e.data);
  };
  w.onerror = e => { failed = new Error(e.message || 'covering failed'); done?.({ error: failed.message }); };
  return {
    push(f, given = {}) {
      if (failed) return;
      pushed.push(f);
      const b = new ArrayBuffer(f.chunk.byteLength); f.chunk.copyTo(b);
      // (the webcam, issue #42: where it was drawn and the part of the screen under it, handed over)
      const cam = f.webcam ?? null;
      w.postMessage({ type: 'push', chunk: { type: f.chunk.type, timestamp: f.chunk.timestamp, duration: f.chunk.duration, data: b }, t: f.t, key: f.key, webcam: cam,
        given: pushed.length === 1 ? given : {} }, cam?.patch ? [b, cam.patch.data.buffer] : [b]);
      if (cam) f.webcam = { ...cam, patch: null };
    },
    async finish(progress) {
      onProgress = progress ?? onProgress;
      const r = await new Promise(res => { done = res; if (failed) res({ error: failed.message }); else w.postMessage({ type: 'finish' }); });
      w.terminate();
      if (r.error) throw new Error(r.error);
      for (const [i, x] of r.changed) pushed[i].chunk = new EncodedVideoChunk({ type: x.type, timestamp: x.timestamp, duration: x.duration ?? undefined, data: x.data });
      return { boxes: r.boxes, spans: r.spans, ok: r.ok, stats: r.stats };
    },
    close: () => w.terminate(),
  };
}

// lumasOf, in `count` workers of their own, in turn: run(px, W, H, m, qs) → Promise<{ mid, small }> (px.buf handed over)
function lumaHelpers(count) {
  const src = `import { lumasOf } from ${JSON.stringify(new URL('./motiontrack.js', import.meta.url).href)};
onmessage = e => {
  const { id, px, W, H, m, qs } = e.data;
  const { mid, small } = lumasOf(px, W, H, m, qs);
  postMessage({ id, mid, small }, [mid.d.buffer, small.d.buffer]);
};`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const waiting = new Map();
  let nextId = 0;
  const ws = Array.from({ length: count }, () => {
    const w = new Worker(url, { type: 'module' });
    w.onmessage = e => { const r = waiting.get(e.data.id); waiting.delete(e.data.id); r?.resolve(e.data); };
    w.onerror = e => { for (const r of waiting.values()) r.reject(new Error(e.message || 'a helper failed')); waiting.clear(); };
    return w;
  });
  URL.revokeObjectURL(url);
  return {
    run: (px, W, H, m, qs) => new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      ws[id % count].postMessage({ id, px, W, H, m, qs }, [px.buf.buffer]);
    }),
    close: () => ws.forEach(w => w.terminate()),
  };
}

// encodeAgain, in a worker of its own: run(chunks, boxes, settings, onFrame) → { ok, why, chunks }
function encoderWorker() {
  const src = `import { encodeAgain } from ${JSON.stringify(import.meta.url)};
// (one encoder for every stretch, one stretch at a time)
const keep = {};
let chain = Promise.resolve();
onmessage = e => { chain = chain.then(async () => {
  const { id, chunks, boxes, settings } = e.data;
  const frames = chunks.map(chunk => ({ chunk }));
  try {
    const r = await encodeAgain(frames, boxes, settings, () => postMessage({ id, frame: true }), keep);
    postMessage({ id, ...r, chunks: r.ok ? frames.map(f => f.chunk) : null });
  } catch (err) { postMessage({ id, ok: false, why: err?.message || String(err) }); }
}); };`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const w = new Worker(url, { type: 'module' });
  URL.revokeObjectURL(url);
  const waiting = new Map();
  let nextId = 0;
  w.onmessage = e => {
    const job = waiting.get(e.data.id);
    if (!job) return;
    if (e.data.frame) { job.onFrame(); return; }
    waiting.delete(e.data.id);
    job.resolve(e.data);
  };
  w.onerror = e => { for (const job of waiting.values()) job.resolve({ ok: false, why: e.message || 'the encoder failed' }); waiting.clear(); };
  return {
    run: (chunks, boxes, settings, onFrame) => new Promise(resolve => {
      const id = nextId++;
      waiting.set(id, { resolve, onFrame });
      w.postMessage({ id, chunks, boxes, settings });
    }),
    close: () => w.terminate(),
  };
}

/** A stretch (from a keyframe to the next) decoded and encoded again with `boxes[i]` written on frame i; its frames'
 *  chunks replaced. { ok, why }. `keep` (an object, kept between calls): the encoder is kept in it for the next
 *  stretch, which then starts on a keyframe of the same encoder. (A new encoder for each stretch took as long to get
 *  going as to encode a second's 15 frames: 1.0 to 1.6 s a stretch at 4096 × 1846, 0.4 s with the encoder kept,
 *  measured 2026-12-13) `cams[i]`: the webcam drawn into frame i (writeBoxes' keep), the boxes going under it. */
export async function encodeAgain(frames, boxes, { decoderConfig, config, W, colorSpace, cams = null }, onFrame, keep = null) {
  const out = [];
  let err = null;
  let wake = null;
  const kick = () => { const w = wake; wake = null; w?.(); };
  const k = keep ?? {};
  if (!k.enc || k.enc.state === 'closed') {
    k.description = null;
    k.enc = new VideoEncoder({
      output: (chunk, meta) => { k.sink?.(chunk); if (meta?.decoderConfig) k.description = meta.decoderConfig.description; },
      error: e => { k.err = e; k.kick?.(); },
    });
    k.enc.ondequeue = () => k.kick?.();
    k.enc.configure(config);
  }
  const enc = k.enc;
  k.sink = chunk => out.push(chunk);
  k.kick = () => { err ??= k.err; kick(); };
  try {
    await decodeAll(frames, decoderConfig, async (vf, i) => {
      const px = await copyOut(vf);
      if (!px) throw new Error(`frames of this kind (${vf.format}) can't be covered`);
      writeBoxes(px, boxes[i], W, cams?.[i] ?? null);
      const nf = new VideoFrame(px.buf, { format: px.fmt, codedWidth: px.fw, codedHeight: px.fh, layout: px.layout, timestamp: vf.timestamp, colorSpace: colorSpace ?? vf.colorSpace?.toJSON?.() });
      enc.encode(nf, { keyFrame: i === 0 });
      nf.close();
      while (enc.encodeQueueSize > 2 && !err) await new Promise(r => { wake = r; });
      onFrame();
    });
    await enc.flush();
  } catch (e) { err ??= e; }
  err ??= k.err;
  if (err || !keep) { try { enc.close(); } catch { /* closed */ } k.enc = null; k.err = null; }
  if (err || out.length !== frames.length) return { ok: false, why: err ? err.message : `encoded ${out.length} of ${frames.length}` };
  // (the same parameter sets as the file's: else this stretch wouldn't play in it)
  if (!sameBytes(k.description, decoderConfig.description)) return { ok: false, why: 'parameter sets differ' };
  for (let i = 0; i < frames.length; i++) frames[i].chunk = out[i];
  return { ok: true };
}

/** A frame's pixels, copied out once (NV12, I420 or RGB as it comes): { buf, layout, fmt, fw, fh }, or null. */
export async function copyOut(frame) {
  const fmt = frame.format;
  if (!['NV12', 'I420', 'RGBA', 'RGBX', 'BGRA', 'BGRX'].includes(fmt)) return null;
  const rect = frame.visibleRect;
  const buf = new Uint8Array(frame.allocationSize({ rect }));
  const layout = await frame.copyTo(buf, { rect });
  return { buf, layout, fmt, fw: rect.width, fh: rect.height };
}

/** Boxes (in a W-wide file's pixels) written into pixels copyOut gave: the Redact marks' dark gray (#16161a). `keep`
 *  ({ shape, x, y, width, height }, the file's pixels): the webcam drawn into the recording (issue #42), whose pixels
 *  are left as they are, so the boxes go under it. */
export function writeBoxes({ buf, layout, fmt, fw, fh }, boxes, W, keep = null) {
  const k = fw / W;
  // the pixels of frame row y the webcam's shape touches: [x0, x1), or null
  const kept = y => {
    if (!keep) return null;
    const yy = Math.floor(y / k) - keep.y;
    if (yy < 0 || yy >= keep.height) return null;
    const r = shapeRow(keep.shape, keep, yy);
    return r && [Math.floor((keep.x + r[0]) * k), Math.ceil((keep.x + r[1]) * k)];
  };
  // fill(from, to) over [x0, x1) of a row less `skip` ([a, b) or null)
  const span = (x0, x1, skip, fill) => {
    if (!skip || skip[1] <= x0 || skip[0] >= x1) { fill(x0, x1); return; }
    if (skip[0] > x0) fill(x0, skip[0]);
    if (skip[1] < x1) fill(skip[1], x1);
  };
  for (const b of boxes) {
    // (in this frame's pixels, even for the colour planes)
    const x0 = Math.max(0, Math.floor((b.x * k) / 2) * 2), y0 = Math.max(0, Math.floor((b.y * k) / 2) * 2);
    const x1 = Math.min(fw, Math.ceil(((b.x + b.w) * k) / 2) * 2), y1 = Math.min(fh, Math.ceil(((b.y + b.h) * k) / 2) * 2);
    if (x1 <= x0 || y1 <= y0) continue;
    if (fmt === 'NV12' || fmt === 'I420') {
      // the box's dark gray in video's own terms: Y 34, colour neutral (128)
      const Y = layout[0];
      for (let y = y0; y < y1; y++) span(x0, x1, kept(y), (a, z) => buf.fill(34, Y.offset + y * Y.stride + a, Y.offset + y * Y.stride + z));
      // (a color sample is two rows and two columns: left alone where the webcam touches any of them)
      const keptUV = y => {
        const a = kept(2 * y), b2 = kept(2 * y + 1);
        if (!a && !b2) return null;
        const lo = Math.min(a?.[0] ?? Infinity, b2?.[0] ?? Infinity), hi = Math.max(a?.[1] ?? -Infinity, b2?.[1] ?? -Infinity);
        return [Math.floor(lo / 2) * 2, Math.ceil(hi / 2) * 2];
      };
      if (fmt === 'NV12') {
        const UV = layout[1];
        for (let y = y0 / 2; y < y1 / 2; y++) span(x0, x1, keptUV(y), (a, z) => buf.fill(128, UV.offset + y * UV.stride + a, UV.offset + y * UV.stride + z));
      } else for (const P of [layout[1], layout[2]])
        for (let y = y0 / 2; y < y1 / 2; y++) span(x0, x1, keptUV(y), (a, z) => buf.fill(128, P.offset + y * P.stride + a / 2, P.offset + y * P.stride + z / 2));
    } else {
      const P = layout[0], px = fmt.startsWith('BGR') ? [0x1a, 0x16, 0x16, 255] : [0x16, 0x16, 0x1a, 255];
      for (let y = y0; y < y1; y++) span(x0, x1, kept(y), (a, z) => { for (let x = a; x < z; x++) buf.set(px, P.offset + y * P.stride + x * 4); });
    }
  }
}

/** The part of the screen under the webcam (`patch`: { data (RGBA), width, height }, issue #42's track 2) put back at
 *  `at` ({ x, y }, the file's pixels) in pixels copyOut gave, in the frame's own colors (`colorSpace`: its matrix and
 *  range), so what's read is the screen alone, never the camera. */
export function putPatch({ buf, layout, fmt, fw, fh }, patch, at, colorSpace) {
  const { data, width: pw, height: ph } = patch;
  const x0 = Math.max(0, at.x), y0 = Math.max(0, at.y), x1 = Math.min(fw, at.x + pw), y1 = Math.min(fh, at.y + ph);
  if (x1 <= x0 || y1 <= y0) return;
  if (fmt === 'NV12' || fmt === 'I420') {
    const m = colorSpace?.matrix, [kr, kb] = m === 'smpte170m' || m === 'bt470bg' ? [0.299, 0.114] : m === 'bt2020-ncl' ? [0.2627, 0.0593] : [0.2126, 0.0722];
    const kg = 1 - kr - kb, full = !!colorSpace?.fullRange;
    const [ys, yo, cs] = full ? [255, 0, 255] : [219, 16, 224];
    const Y = layout[0];
    for (let y = y0; y < y1; y++) {
      const row = Y.offset + y * Y.stride, src = ((y - at.y) * pw - at.x) * 4;
      for (let x = x0; x < x1; x++) {
        const i = src + x * 4;
        buf[row + x] = Math.round(yo + ys * (kr * data[i] + kg * data[i + 1] + kb * data[i + 2]) / 255);
      }
    }
    // (color: each sample from the top-left pixel of its two by two, inside the patch)
    const u0 = Math.ceil(x0 / 2), u1 = Math.floor(x1 / 2), v0 = Math.ceil(y0 / 2), v1 = Math.floor(y1 / 2);
    for (let v = v0; v < v1; v++) for (let u = u0; u < u1; u++) {
      const i = ((2 * v - at.y) * pw + 2 * u - at.x) * 4, r = data[i] / 255, g = data[i + 1] / 255, bl = data[i + 2] / 255;
      const l = kr * r + kg * g + kb * bl;
      const cb = Math.round(128 + cs * (bl - l) / (2 * (1 - kb))), cr = Math.round(128 + cs * (r - l) / (2 * (1 - kr)));
      if (fmt === 'NV12') { const o = layout[1].offset + v * layout[1].stride + 2 * u; buf[o] = cb; buf[o + 1] = cr; }
      else { buf[layout[1].offset + v * layout[1].stride + u] = cb; buf[layout[2].offset + v * layout[2].stride + u] = cr; }
    }
  } else {
    const P = layout[0], bgr = fmt.startsWith('BGR');
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = ((y - at.y) * pw + x - at.x) * 4, o = P.offset + y * P.stride + x * 4;
      buf[o] = data[i + (bgr ? 2 : 0)]; buf[o + 1] = data[i + 1]; buf[o + 2] = data[i + (bgr ? 0 : 2)]; buf[o + 3] = 255;
    }
  }
}

/** Whether two codec descriptions (BufferSource or undefined) hold the same bytes. */
function sameBytes(a, b) {
  if (!a || !b) return !a && !b;
  const x = new Uint8Array(a.buffer ?? a, a.byteOffset ?? 0, a.byteLength), y = new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

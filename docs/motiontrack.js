// How a recording's picture moved from each frame to the next (a page scrolling), for Hide sensitive text on every
// recording (postcover.js: after Stop, frame by frame). Text is read only now and then; in between, what was read is
// carried along with the scroll, and any part of a frame that didn't come from the frame before (scrolled into view,
// or changed) is read too. So every part of every frame is either read or known to be a part that was.
//
// Per frame: its brightness at mid size (about 1600 across at most) and small (about 560 across), each pixel the
// average of the pixels it stands for (one pixel picked of each block, a scroll of a fraction of a block changed the
// small copy all over: thin strokes of text fell in and out of the picked pixels); how far the part that moves moved up
// or down (frameStep); and for each cell of a grid on it, whether that cell is as it was in the frame before (it stayed)
// or as the frame before was that far up or down (it scrolled), or neither (cellClasses).

/** How much smaller the mid-size copy is: about 1600 across at most (a line's digits still tell it from the next). */
export const midScaleFor = W => Math.max(1, Math.ceil(W / 1600));

/** How much smaller the small copy is (kept for every frame): about 560 across at most, and a whole number of times
 *  smaller than the mid-size copy (it's made from that). */
export const smallScaleFor = W => { const m = midScaleFor(W); return m * Math.max(m === 1 ? 2 : 1, Math.ceil(W / (560 * m))); };

/**
 * A frame's brightness, q times smaller, each pixel the average of the q rows it stands for (at two of its columns): from the Y plane of
 * an NV12 or I420 frame the file's own size (`buf`, `layout` as VideoFrame.copyTo gives them), or from `l` (a copy
 * already made, a whole number of times bigger). Row by row, adding rows up first: a third of the time lumaOf takes
 * picking pixels about (3686 × 2304: measured 2026-12-12).
 */
export function boxLuma(src, q) {
  // src: { d, w, h, stride, offset } (a plane, or a copy: stride w, offset 0)
  const { d: sd, w: sw, h: sh } = src, stride = src.stride ?? sw, offset = src.offset ?? 0;
  const w = Math.ceil(sw / q), h = Math.ceil(sh / q), d = new Uint8Array(w * h);
  if (q === 1) { for (let y = 0; y < h; y++) d.set(sd.subarray(offset + y * stride, offset + y * stride + sw), y * w); return { w, h, d }; }
  // (every row of a block, and at most two of its columns: up and down it must be exact, a scroll moves things that
  // way; across, a column is where it was in both frames. Every column too took 15 ms a frame at 3686 × 2304.)
  const per = q >= 3 ? 2 : q, cols = new Int32Array(w * per);
  for (let x = 0; x < w; x++) for (let k = 0; k < per; k++) cols[x * per + k] = Math.min(sw - 1, x * q + Math.floor((k + 0.5) * q / per));
  const acc = new Uint32Array(w * per);
  for (let y = 0; y < h; y++) {
    acc.fill(0);
    const y0 = y * q, y1 = Math.min(sh, y0 + q);
    for (let yy = y0; yy < y1; yy++) { const o = offset + yy * stride; for (let k = 0; k < acc.length; k++) acc[k] += sd[o + cols[k]]; }
    const o = y * w, n = (y1 - y0) * per;
    for (let x = 0; x < w; x++) { let t = 0; for (let k = 0; k < per; k++) t += acc[x * per + k]; d[o + x] = t / n; }
  }
  return { w, h, d };
}

/**
 * A frame's brightness, q times smaller: in the file's pixels (W × H) divided by q, from its own pixels (`buf` with
 * `layout`, as VideoFrame.copyTo gives them, fw × fh, `fmt` NV12, I420 or RGB): an NV12 or I420 frame's Y plane, else
 * the RGB average. Each the average of up to `most` × `most` pixels spread over the block it stands for. Returns
 * { w, h, q, d }.
 */
export function lumaOf(buf, layout, fmt, fw, fh, W, H, q, most = 2) {
  const w = Math.ceil(W / q), h = Math.ceil(H / q);
  const P = layout[0], rgb = !(fmt === 'NV12' || fmt === 'I420');
  const kx = fw / W, ky = fh / H;
  // (full size, a Y plane with no padding at the row ends: that plane itself, no copy)
  if (!rgb && q === 1 && fw === W && fh === H && P.stride === w) return { w, h, q, d: buf.subarray(P.offset, P.offset + w * h) };
  const d = new Uint8Array(w * h);
  const nx = Math.min(most, Math.max(1, Math.round(q * kx))), ny = Math.min(most, Math.max(1, Math.round(q * ky)));
  const cols = new Int32Array(w * nx), rows = new Int32Array(h * ny);
  for (let x = 0; x < w; x++) for (let s = 0; s < nx; s++) cols[x * nx + s] = Math.min(fw - 1, Math.floor((x * q + (s + 0.5) * q / nx) * kx));
  for (let y = 0; y < h; y++) for (let s = 0; s < ny; s++) rows[y * ny + s] = P.offset + Math.min(fh - 1, Math.floor((y * q + (s + 0.5) * q / ny) * ky)) * P.stride;
  const n = nx * ny;
  if (n === 1 && !rgb) {
    for (let y = 0; y < h; y++) { const r = rows[y], o = y * w; for (let x = 0; x < w; x++) d[o + x] = buf[r + cols[x]]; }
    return { w, h, q, d };
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let t = 0;
      for (let sy = 0; sy < ny; sy++) {
        const r = rows[y * ny + sy];
        for (let sx = 0; sx < nx; sx++) {
          const i = r + cols[x * nx + sx] * (rgb ? 4 : 1);
          t += rgb ? (buf[i] + buf[i + 1] + buf[i + 2]) / 3 : buf[i];
        }
      }
      d[o + x] = t / n;
    }
  }
  return { w, h, q, d };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// A difference above this counts as this (a fixed header, a side panel or a blinking cursor in the region doesn't
// outweigh the rest of it)
const CAP = 48;

// `l` four times smaller again (the average of each 4 × 4), made once
function quarterOf(l) {
  if (l.quarter) return l.quarter;
  const w = Math.max(1, l.w >> 2), h = Math.max(1, l.h >> 2), d = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let t = 0;
    for (let sy = 0; sy < 4; sy++) { const o = Math.min(l.h - 1, y * 4 + sy) * l.w; for (let sx = 0; sx < 4; sx++) t += l.d[o + Math.min(l.w - 1, x * 4 + sx)]; }
    d[y * w + x] = t >> 4;
  }
  return (l.quarter = { w, h, q: l.q * 4, d });
}

// rows of `a` that differ from the same rows of `b` (every cs-th column): a row that's the same is space between lines
// (it fits any move) or something that stays put (a fixed header), and says nothing of the scroll either way
function changedRows(a, b, cs) {
  const rows = [];
  for (let y = 0; y < a.h; y++) {
    const o = y * a.w; let t = 0, n = 0;
    for (let x = 0; x < a.w; x += cs) { t += Math.abs(a.d[o + x] - b.d[o + x]); n++; }
    if (t / n > 1.5) rows.push(y);
  }
  return rows;
}

// How well rows `rows` of `a` (every cs-th column) match `b` moved up or down by dy (a fraction: `b`'s rows either side
// blended): the mean capped difference over
// the three in four rows that fit best (a row the move carries under something that stays put doesn't fit; nor one
// that scrolled in from out of sight), or Infinity when under 60% of them land in `b`
function matchRows(a, b, rows, dy, cs) {
  const costs = [];
  const whole = dy === Math.floor(dy), f = dy - Math.floor(dy);
  for (const y of rows) {
    const by = Math.floor(y + dy);
    if (by < 0 || by + (whole ? 0 : 1) >= b.h) continue;
    const oa = y * a.w, ob = by * b.w, ob1 = ob + b.w;
    let t = 0, n = 0;
    if (whole) for (let x = 0; x < a.w; x += cs) { const d = Math.abs(a.d[oa + x] - b.d[ob + x]); t += d < CAP ? d : CAP; n++; }
    else for (let x = 0; x < a.w; x += cs) { const d = Math.abs(a.d[oa + x] - (b.d[ob + x] * (1 - f) + b.d[ob1 + x] * f)); t += d < CAP ? d : CAP; n++; }
    costs.push(t / n);
  }
  if (costs.length < rows.length * 0.6 || !costs.length) return Infinity;
  costs.sort((p, q) => p - q);
  const keep = Math.max(1, Math.ceil(costs.length * 0.75));
  let t = 0; for (let i = 0; i < keep; i++) t += costs[i];
  return t / keep;
}

// The fraction past whole move d where costs c(d-1), c(d), c(d+1) bottom out (a parabola through them), -0.5..0.5
function subpixel(cm, c0, cp) {
  if (!isFinite(cm) || !isFinite(cp)) return 0;
  const den = cm - 2 * c0 + cp;
  return den > 1e-9 ? clamp((cm - cp) / (2 * den), -0.5, 0.5) : 0;
}

/**
 * How far what moves moved up or down from mid-size frame `prev` to `cur` (the same size): in the file's pixels, to a
 * fraction of a pixel; 0 when (almost) nothing changed. `near`: the last step (a scroll changes speed smoothly).
 *
 * Only the rows that changed count (see changedRows), all of them across the whole frame: measured band by band, a band
 * with a fixed header's edge in it had too few of a list's rows to tell one line from the next and measured a move a
 * line off (72 px where it was -40: measured 2026-12-12). Four times smaller first, every move up or down 60% of
 * the frame, and the few that fit best (a list's lines look alike a line apart: the true one is among them); then each
 * at mid size, to choose among them.
 */
export function frameStep(prev, cur, near = 0) {
  const rows = changedRows(prev, cur, 4);
  if (rows.length < Math.max(3, prev.h * 0.02)) return 0;
  const m = prev.q;
  // (at most 160 rows: enough to tell lines apart, and quick)
  const every = (list, k) => list.length > k ? list.filter((_, i) => i % Math.ceil(list.length / k) === 0) : list;
  const pick = every(rows, 160);
  const qa = quarterOf(prev), qb = quarterOf(cur);
  const qrows = every([...new Set(rows.map(y => y >> 2))].filter(y => y < qa.h), 64);
  // (up or down by up to 60% of the frame: by a quarter, a jump of 537 px in 2050 was measured as 162 on Windows, the
  // same code, and a card number and an email address showed: measured 2026-12-13)
  const nearQ = Math.round(near / qa.q), S = Math.max(8, Math.round(qa.h * 0.6));
  const c = new Map();
  const cost = d => { if (!c.has(d)) c.set(d, matchRows(qa, qb, qrows, d, 2)); return c.get(d); };
  const minimaIn = (a, b) => { const out = []; for (let d = a; d <= b; d++) cost(d); for (let d = a; d <= b; d++) { const v = c.get(d); if (isFinite(v) && v <= (c.get(d - 1) ?? Infinity) && v <= (c.get(d + 1) ?? Infinity)) out.push([d, v]); } return out.sort((p, q) => p[1] - q[1]); };
  // near the last step first (a scroll changes speed smoothly): taken when it fits well there and a line's spacing
  // either side doesn't fit as well; else every move up or down 60% of the frame
  // (taken near only when it's clearly the best there: on a page mostly white, a fit a jump off was under the plain
  // limit too, and a 241 px jump was measured as 33: measured 2026-12-13)
  let found = minimaIn(nearQ - 4, nearQ + 4);
  let worst = 0; for (let d = nearQ - 4; d <= nearQ + 4; d++) if (isFinite(c.get(d))) worst = Math.max(worst, c.get(d));
  if (!(found.length && found[0][1] < 6 && found[0][1] < 0.5 * worst)) found = minimaIn(nearQ - S, nearQ + S);
  const minima = found.slice(0, 4).map(([d]) => d);
  if (!minima.includes(nearQ) && isFinite(cost(nearQ))) minima.push(nearQ);
  if (!minima.length) return 0;
  const midC = new Map();
  const at = d => { if (!midC.has(d)) midC.set(d, matchRows(prev, cur, pick, d, 3)); return midC.get(d); };
  // each candidate by its best within 2 pixels of its own place (the nearer the last step, the better, as well: a
  // scroll changes speed smoothly), then around the best. (Each judged at its very place, a step of -1 lost to one of
  // 12 that fit a little better than 0 did, and every box lost its place: measured 2026-12-13 at 3600 × 1632)
  const score = d => at(d) + 0.005 * Math.abs(d * m - near);
  let c0 = minima[0] * 4, c0s = Infinity;
  for (const d0 of minima) for (let d = d0 * 4 - 2; d <= d0 * 4 + 2; d++) { const v = score(d); if (v < c0s) { c0s = v; c0 = d; } }
  let best = null, bestC = Infinity;
  for (let d = c0 - 4; d <= c0 + 4; d++) { const v = score(d); if (v < bestC) { bestC = v; best = d; } }
  if (best === null || !isFinite(bestC)) return 0;
  // to a quarter of a pixel, the rows moved by fractions between (a parabola through the whole moves' costs was a
  // pixel and a half off now and then at 3686 × 2304, and lines of text it carried no longer matched: measured
  // 2026-12-12)
  let fine = best, fineC = at(best);
  for (let f = -0.75; f <= 0.75; f += 0.25) {
    if (f === 0) continue;
    const v = matchRows(prev, cur, pick, best + f, 3);
    if (v < fineC) { fineC = v; fine = best + f; }
  }
  return fine * m;
}

/** The cells: CB across, each cell `ch` mid-size rows high. */
export const CB = 16;
export const STAYED = 1, SCROLLED = 2, BLANK = 4;

/**
 * For each cell of `cur` (mid size), whether it's as `prev` was there (STAYED), as `prev` was `dy` (the file's
 * pixels) higher up (SCROLLED: a scroll down moves content up, dy < 0), both (it's blank, or nothing moved), or neither
 * (0: it changed, or came into view); and BLANK when it's one shade all over (nothing in it to read).
 * Returns { rows, ch, d: Uint8Array(rows × CB) }.
 */
export function cellClasses(prev, cur, dy, ch, T = 6) {
  const rows = Math.ceil(cur.h / ch), d = new Uint8Array(rows * CB);
  const dyM = dy / cur.q, still = Math.abs(dyM) < 0.25;
  const bw = cur.w / CB;
  // the cell [x0, x1) × [y0, y1) against `prev` moved by s (mid-size rows, a fraction blends the rows either side): the
  // mean difference, or Infinity when any of it comes from outside `prev`
  const costAt = (x0, x1, y0, y1, s) => {
    let t = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      const sy = y - s, s0 = Math.floor(sy), f = sy - s0;
      if (s0 < 0 || s0 + 1 >= prev.h) return Infinity;
      const o = y * cur.w, p0 = s0 * prev.w, p1 = p0 + prev.w;
      for (let x = x0; x < x1; x += 2) { t += Math.abs(cur.d[o + x] - (prev.d[p0 + x] * (1 - f) + prev.d[p1 + x] * f)); n++; }
    }
    return n ? t / n : 0;
  };
  for (let r = 0; r < rows; r++) {
    const y0 = r * ch, y1 = Math.min(cur.h, y0 + ch);
    for (let b = 0; b < CB; b++) {
      const x0 = Math.floor(b * bw), x1 = Math.floor((b + 1) * bw);
      let t0 = 0, n = 0, lo = 255, hi = 0;
      for (let y = y0; y < y1; y++) {
        const o = y * cur.w;
        for (let x = x0; x < x1; x += 2) {
          const v = cur.d[o + x];
          if (v < lo) lo = v; if (v > hi) hi = v;
          t0 += Math.abs(v - prev.d[o + x]); n++;
        }
      }
      const a = n ? t0 / n : 0;
      let k = a < T ? STAYED : 0;
      if (still) { if (k) k |= SCROLLED; }
      else {
        // scrolled with the rest; or by half a pixel more or less (lines of text drawn at a fraction of a pixel are each
        // put on whole pixels their own way, and moved a pixel more or less than the next: measured 2026-12-12); or it
        // fits the scroll far better than staying put (such text comes out a little different each frame; content that
        // changed fits neither way)
        const fits = c => c < T || (c < 4 * T && c < 0.5 * a);
        let c = costAt(x0, x1, y0, y1, dyM);
        if (!fits(c) && isFinite(c)) c = Math.min(c, costAt(x0, x1, y0, y1, dyM - 0.5), costAt(x0, x1, y0, y1, dyM + 0.5));
        if (fits(c)) k |= SCROLLED;
      }
      if (hi - lo < 12) k |= BLANK;
      d[r * CB + b] = k;
    }
  }
  return { rows, ch, d };
}

/**
 * Where box `r` (the file's pixels) is in small frame `b`, near where it's thought to be (`at`, the same size): the box
 * as it was in small frame `a` (its brightness there), matched against `b` up and down within ±3 small pixels of `at`.
 * Returns the box there, or null when nothing near fits (covered over, or changed).
 */
export function refine(a, b, r, at, maxCost = 12) {
  const q = a.q;
  const x0 = clamp(Math.floor(r.x / q), 0, a.w - 1), x1 = clamp(Math.ceil((r.x + r.w) / q), x0 + 1, a.w);
  const y0 = clamp(Math.floor(r.y / q), 0, a.h - 1), y1 = clamp(Math.ceil((r.y + r.h) / q), y0 + 1, a.h);
  const off = (at.y - r.y) / q, offX = Math.round((at.x - r.x) / q);
  const cost = d => {
    let t = 0, n = 0, all = 0;
    for (let y = y0; y < y1; y++) {
      const sy = y + off + d, s0 = Math.floor(sy), f = sy - s0;
      all += x1 - x0;
      if (s0 < 0 || s0 + 1 >= b.h) continue;
      const oa = y * a.w, p0 = s0 * b.w, p1 = p0 + b.w;
      for (let x = x0; x < x1; x++) {
        const bx = x + offX;
        if (bx < 0 || bx >= b.w) continue;
        const v = Math.abs(a.d[oa + x] - (b.d[p0 + bx] * (1 - f) + b.d[p1 + bx] * f));
        t += v < CAP ? v : CAP; n++;
      }
    }
    return n < all * 0.6 ? Infinity : t / n;
  };
  const cs = [];
  for (let d = -3; d <= 3; d++) cs.push(cost(d));
  let k = 0; for (let i = 1; i < cs.length; i++) if (cs[i] < cs[k]) k = i;
  if (!isFinite(cs[k]) || cs[k] > maxCost) return null;
  const sub = k > 0 && k < cs.length - 1 ? subpixel(cs[k - 1], cs[k], cs[k + 1]) : 0;
  return { x: at.x, y: at.y + (k - 3 + sub) * q, w: r.w, h: r.h };
}

/**
 * Both copies of a frame from its pixels (copyOut's { buf, layout, fmt, fw, fh }) in a W × H file: { mid, small }
 * (scales m and qs; qs a whole number of times m). Each the average of the rows it stands for (a pick of pixels from
 * each block, text scrolled a little came out different all over, and lines of it that had only scrolled were taken
 * for changed: measured 2026-12-12).
 */
export function lumasOf(px, W, H, m, qs) {
  if ((px.fmt === 'NV12' || px.fmt === 'I420') && px.fw === W && px.fh === H) {
    const b = boxLuma({ d: px.buf, w: W, h: H, stride: px.layout[0].stride, offset: px.layout[0].offset }, m);
    return { mid: { ...b, q: m }, small: { ...boxLuma(b, qs / m), q: qs } };
  }
  return { mid: lumaOf(px.buf, px.layout, px.fmt, px.fw, px.fh, W, H, m, 3), small: lumaOf(px.buf, px.layout, px.fmt, px.fw, px.fh, W, H, qs) };
}

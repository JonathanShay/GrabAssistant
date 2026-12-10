// A decoded video frame's picture as RGBA at any size, read straight from the decoder's own memory (#19). Drawing a
// frame on a canvas instead sends it to the graphics card and back, and that round trip was most of "Make GIF"'s wait.
// Handles plain 8-bit 4:2:0 frames (I420, I420A, NV12) with a colour matrix it knows; anything else returns null and
// the caller draws the frame on a canvas as before.

const LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const MATRIX = { bt709: [0.2126, 0.0722], bt470bg: [0.299, 0.114], smpte170m: [0.299, 0.114] };

/**
 * For each output position along one axis, the source samples that cover it and how much (an area average: each
 * source sample counts by how much of the output pixel it covers; when growing, plain linear between neighbours).
 * Weights are whole numbers out of 256, and every position gets the same number of taps so the loops stay simple.
 */
function axis(src, dst) {
  const scale = src / dst, lists = [];
  let taps = 1;
  for (let o = 0; o < dst; o++) {
    const list = [];
    if (scale > 1) {
      const a = o * scale, b = a + scale;
      for (let s = Math.floor(a); s < b; s++) {
        const cover = Math.min(b, s + 1) - Math.max(a, s);
        if (cover > 1e-6) list.push([Math.min(src - 1, s), cover / scale]);
      }
    } else {
      const c = Math.min(src - 1, Math.max(0, (o + 0.5) * scale - 0.5)), s = Math.min(src - 2, Math.floor(c));
      if (s < 0) list.push([0, 1]);
      else list.push([s, 1 - (c - s)], [s + 1, c - s]);
    }
    taps = Math.max(taps, list.length);
    lists.push(list);
  }
  // Taps are neighbours, so each position keeps only its first (moved back at the far edge so all stay inside).
  const idx = new Int32Array(dst), wt = new Int32Array(dst * taps);
  lists.forEach((list, o) => {
    const first = Math.max(0, Math.min(list[0][0], src - taps));
    idx[o] = first;
    let left = 256;
    list.forEach(([s, w], k) => { const v = k === list.length - 1 ? left : Math.round(w * 256); wt[o * taps + s - first] += v; left -= v; });
  });
  return { idx, wt, taps };
}

/**
 * Resamples one plane (bytes from `off`, rows `stride` apart, samples `step` apart) from sw x sh into out (dw x dh),
 * across then down. `tmp` holds the across pass, 256 times too big; `out` ends 65536 times too big.
 */
function resample(buf, off, stride, step, sh, dw, dh, ax, ay, tmp, out) {
  const xi = ax.idx, xw = ax.wt, xt = ax.taps, yi = ay.idx, yw = ay.wt, yt = ay.taps;
  for (let y = 0; y < sh; y++) {
    const row = off + y * stride, t = y * dw;
    if (xt === 2) for (let x = 0, k = 0; x < dw; x++, k += 2) { const i = row + xi[x] * step; tmp[t + x] = buf[i] * xw[k] + buf[i + step] * xw[k + 1]; }
    else if (xt === 3) for (let x = 0, k = 0; x < dw; x++, k += 3) { const i = row + xi[x] * step; tmp[t + x] = buf[i] * xw[k] + buf[i + step] * xw[k + 1] + buf[i + 2 * step] * xw[k + 2]; }
    else for (let x = 0, k = 0; x < dw; x++, k += xt) { const i = row + xi[x] * step; let v = 0; for (let j = 0; j < xt; j++) v += buf[i + j * step] * xw[k + j]; tmp[t + x] = v; }
  }
  for (let y = 0, k = 0; y < dh; y++, k += yt) {
    const o = y * dw, r0 = yi[y] * dw;
    if (yt === 2) {
      const r1 = r0 + dw, w0 = yw[k], w1 = yw[k + 1];
      for (let x = 0; x < dw; x++) out[o + x] = tmp[r0 + x] * w0 + tmp[r1 + x] * w1;
    } else if (yt === 3) {
      const r1 = r0 + dw, r2 = r1 + dw, w0 = yw[k], w1 = yw[k + 1], w2 = yw[k + 2];
      for (let x = 0; x < dw; x++) out[o + x] = tmp[r0 + x] * w0 + tmp[r1 + x] * w1 + tmp[r2 + x] * w2;
    } else {
      for (let x = 0; x < dw; x++) { let v = 0; for (let j = 0; j < yt; j++) v += tmp[r0 + j * dw + x] * yw[k + j]; out[o + x] = v; }
    }
  }
}

/**
 * A reader for frames shown at w x h. read(frame) resolves to RGBA bytes (a Uint8ClampedArray, as getImageData gives)
 * or null when the frame isn't one it can read.
 */
export function yuvReader(w, h) {
  let raw = null, shape = '', ax, ay, cx, cy, tmp, Y, U, V;
  return async frame => {
    const fmt = frame.format;
    if (fmt !== 'I420' && fmt !== 'I420A' && fmt !== 'NV12') return null;
    if (frame.visibleRect.width < 4 || frame.visibleRect.height < 4) return null;   // too small to need it
    const cs = frame.colorSpace || {};
    const m = MATRIX[cs.matrix || 'bt709'];
    if (!m) return null;
    const size = frame.allocationSize();
    if (!raw || raw.length < size) raw = new Uint8Array(size);
    const layout = await frame.copyTo(raw);
    const sw = frame.visibleRect.width, sh = frame.visibleRect.height, cw = Math.ceil(sw / 2), ch = Math.ceil(sh / 2);
    const key = `${sw}x${sh}`;
    if (key !== shape) {
      shape = key;
      ax = axis(sw, w); ay = axis(sh, h); cx = axis(cw, w); cy = axis(ch, h);
      tmp = new Int32Array(w * Math.max(sh, ch));
      Y = new Int32Array(w * h); U = new Int32Array(w * h); V = new Int32Array(w * h);
    }
    resample(raw, layout[0].offset, layout[0].stride, 1, sh, w, h, ax, ay, tmp, Y);
    if (fmt === 'NV12') {
      resample(raw, layout[1].offset, layout[1].stride, 2, ch, w, h, cx, cy, tmp, U);
      resample(raw, layout[1].offset + 1, layout[1].stride, 2, ch, w, h, cx, cy, tmp, V);
    } else {
      resample(raw, layout[1].offset, layout[1].stride, 1, ch, w, h, cx, cy, tmp, U);
      resample(raw, layout[2].offset, layout[2].stride, 1, ch, w, h, cx, cy, tmp, V);
    }
    const rgba = new Uint8ClampedArray(w * h * 4);   // a new one each time: the caller may hold the last
    const [kr, kb] = m, kg = 1 - kr - kb;
    const full = !!cs.fullRange;
    const K = 1 / 65536, ys = (full ? 1 : 255 / 219) * K, yo = (full ? 0 : 16) * 65536, cs2 = (full ? 1 : 255 / 224) * K;
    const rv = 2 * (1 - kr) * cs2, bu = 2 * (1 - kb) * cs2, gu = 2 * kb * (1 - kb) / kg * cs2, gv = 2 * kr * (1 - kr) / kg * cs2;
    // One 32-bit write a pixel (bytes R, G, B, A in memory on every little-endian machine; anything else writes bytes).
    const px = LITTLE ? new Uint32Array(rgba.buffer) : null;
    convert(Y, U, V, rgba, px, yo, ys, rv, gu, gv, bu);
    return rgba;
  };
}

/** Brightness and colour (65536 times too big, as resample leaves them) to RGBA. */
function convert(Y, U, V, rgba, px, yo, ys, rv, gu, gv, bu) {
  for (let i = 0; i < Y.length; i++) {
    const y = (Y[i] - yo) * ys + 0.5, u = U[i] - 8388608, v = V[i] - 8388608;
    let r = (y + rv * v) | 0, g = (y - gu * u - gv * v) | 0, b = (y + bu * u) | 0;
    r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b;
    if (px) px[i] = 0xFF000000 | (b << 16) | (g << 8) | r;
    else { const j = i * 4; rgba[j] = r; rgba[j + 1] = g; rgba[j + 2] = b; rgba[j + 3] = 255; }
  }
}

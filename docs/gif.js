// Streaming animated-GIF writer tuned for screen content, ported from the desktop app (src/Gif.cs): each frame stores
// only the rectangle that changed, unchanged pixels inside it are transparent, and every colour keeps the same shade
// across frames. Frames that don't change at all just lengthen the previous frame.

class ByteSink {
  constructor() { this.parts = []; this.buf = new Uint8Array(1 << 16); this.len = 0; }
  byte(b) {
    if (this.len === this.buf.length) this.flush();
    this.buf[this.len++] = b;
  }
  bytes(arr) { for (let i = 0; i < arr.length; i++) this.byte(arr[i]); }
  u16(v) { this.byte(v & 255); this.byte((v >> 8) & 255); }
  ascii(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  flush() {
    if (this.len) this.parts.push(this.buf.slice(0, this.len));
    this.len = 0;
  }
  take() { this.flush(); const p = this.parts; this.parts = []; return p; }
}

export class GifEncoder {
  /** Pieces of the file so far (Uint8Arrays), taken by blob(). */
  #out = new ByteSink();
  #w; #h;
  #prev = null;
  #pending = null;          // the last frame's bytes, waiting to learn its delay
  #pendingDelay = 0;
  #pendingTransparent = -1;
  #finished = false;
  #seen = new Map();        // raw RGB -> the RGB it was shown as, kept for the whole animation
  #lut = new Int32Array(1 << 18);
  #lutGen = new Int32Array(1 << 18);
  #gen = 0;
  framesWritten = 0;

  constructor(width, height) {
    this.#w = width;
    this.#h = height;
    const o = this.#out;
    o.ascii('GIF89a');
    o.u16(width);
    o.u16(height);
    o.byte(0x00);   // no global colour table
    o.byte(0x00);   // background index
    o.byte(0x00);   // pixel aspect
    o.bytes([0x21, 0xFF, 0x0B]);   // NETSCAPE2.0: loop forever
    o.ascii('NETSCAPE2.0');
    o.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);
  }

  /** Adds a frame of RGBA bytes (a Uint8ClampedArray from getImageData) shown for delayMs. */
  addFrame(rgba, delayMs) {
    const w = this.#w, h = this.#h;
    if (rgba.length !== w * h * 4) throw new Error('frame size mismatch');
    // RGB as one int per pixel (alpha ignored: screen pixels are opaque).
    const px = new Int32Array(w * h);
    for (let i = 0, j = 0; i < px.length; i++, j += 4) px[i] = (rgba[j] << 16) | (rgba[j + 1] << 8) | rgba[j + 2];
    const prev = this.#prev;

    let x0 = 0, y0 = 0, x1 = w - 1, y1 = h - 1;
    if (prev) {
      x0 = w; y0 = h; x1 = -1; y1 = -1;
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          if (px[row + x] !== prev[row + x]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            y1 = y;
          }
        }
      }
      if (x1 < 0) { this.#pendingDelay += delayMs; return; }   // nothing changed
    }
    this.#flushPending();

    const transparency = prev !== null;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;

    // Colours already encoded keep exactly the shade they were given; only new colours are quantized.
    const maxColors = transparency ? 255 : 256;
    const known = new Set();
    const fresh = new Map();
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const i = row + x;
        if (transparency && px[i] === prev[i]) continue;
        const c = px[i];
        const shown = this.#seen.get(c);
        if (shown !== undefined) known.add(shown);
        else fresh.set(c, (fresh.get(c) || 0) + 1);
      }
    }

    let palette;
    if (known.size < maxColors || fresh.size === 0) {
      palette = [...known].slice(0, maxColors);
      const room = maxColors - palette.length;
      if (fresh.size <= room) palette.push(...fresh.keys());
      else if (room >= 32) {
        const byCount = [...fresh.entries()].sort((a, b) => b[1] - a[1]);
        const exact = Math.min(Math.floor(room / 3), 80);
        for (let i = 0; i < exact; i++) palette.push(byCount[i][0]);
        const tree = new Octree(room - exact);
        for (let i = exact; i < byCount.length; i++) tree.add(byCount[i][0], byCount[i][1]);
        palette.push(...tree.palette().slice(0, room - exact));
      } else {
        const byCount = [...fresh.entries()].sort((a, b) => b[1] - a[1]);
        for (let i = 0; i < room; i++) palette.push(byCount[i][0]);
      }
    } else {
      const tree = new Octree(maxColors);
      for (const c of known) tree.add(c, 1);
      for (const [c, n] of fresh) tree.add(c, n);
      palette = tree.palette().slice(0, maxColors);
    }
    if (palette.length === 0) palette.push(0);
    const indexOf = new Map();
    for (let i = 0; i < palette.length; i++) if (!indexOf.has(palette[i])) indexOf.set(palette[i], i);

    this.#gen++;
    const gen = this.#gen, lut = this.#lut, lutGen = this.#lutGen;
    const approx = c => {
      const key = (((c >> 18) & 0x3F) << 12) | (((c >> 10) & 0x3F) << 6) | ((c >> 2) & 0x3F);
      if (lutGen[key] !== gen) { lut[key] = nearest(palette, c); lutGen[key] = gen; }
      return lut[key];
    };
    for (const c of fresh.keys()) this.#seen.set(c, indexOf.has(c) ? c : palette[approx(c)]);

    const transparentIndex = transparency ? palette.length : -1;
    const entries = palette.length + (transparency ? 1 : 0);
    let bits = 1;
    while ((1 << bits) < entries) bits++;

    const idx = new Uint8Array(bw * bh);
    let k = 0;
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++, k++) {
        const i = row + x;
        if (transparency && px[i] === prev[i]) { idx[k] = transparentIndex; continue; }
        const c = px[i];
        const shown = this.#seen.get(c);
        let pi;
        if (shown !== undefined) {
          pi = indexOf.get(shown);
          if (pi === undefined) pi = approx(shown);
        } else { pi = approx(c); this.#seen.set(c, palette[pi]); }
        idx[k] = pi;
      }
    }

    const ms = new ByteSink();
    ms.byte(0x2C);
    ms.u16(x0); ms.u16(y0); ms.u16(bw); ms.u16(bh);
    ms.byte(0x80 | (bits - 1));   // local colour table
    for (let i = 0; i < (1 << bits); i++) {
      const c = i < palette.length ? palette[i] : 0;
      ms.byte((c >> 16) & 255); ms.byte((c >> 8) & 255); ms.byte(c & 255);
    }
    const minCode = Math.max(2, bits);
    ms.byte(minCode);
    lzw(ms, idx, minCode);
    ms.byte(0x00);

    this.#pending = ms.take();
    this.#pendingDelay = delayMs;
    this.#pendingTransparent = transparentIndex;
    this.#prev = px;
  }

  #flushPending() {
    if (!this.#pending) return;
    const o = this.#out;
    const cs = Math.max(2, Math.round(this.#pendingDelay / 10));
    o.bytes([0x21, 0xF9, 0x04]);
    o.byte((1 << 2) | (this.#pendingTransparent >= 0 ? 1 : 0));   // leave in place; has transparency
    o.u16(Math.min(cs, 65535));
    o.byte(Math.max(0, this.#pendingTransparent));
    o.byte(0x00);
    for (const part of this.#pending) o.bytes(part);
    this.#pending = null;
    this.framesWritten++;
  }

  /** Finishes the file and returns it. */
  finish() {
    if (!this.#finished) {
      this.#finished = true;
      this.#flushPending();
      this.#out.byte(0x3B);
    }
    return new Blob(this.#out.take(), { type: 'image/gif' });
  }
}

function nearest(palette, c) {
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  let best = 0, bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = r - ((p >> 16) & 255), dg = g - ((p >> 8) & 255), db = b - (p & 255);
    const d = dr * dr * 3 + dg * dg * 4 + db * db * 2;
    if (d < bestD) { bestD = d; best = i; if (d === 0) break; }
  }
  return best;
}

function lzw(s, data, minCode) {
  const clear = 1 << minCode, eoi = clear + 1;
  let codeSize = minCode + 1, next = eoi + 1;
  const dict = new Map();
  const block = new Uint8Array(256);
  let blockLen = 0, bitBuf = 0, bitCount = 0;
  const writeBlock = () => { block[0] = blockLen; s.bytes(block.subarray(0, blockLen + 1)); blockLen = 0; };
  const emit = code => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      block[++blockLen] = bitBuf & 255;
      bitBuf >>>= 8;
      bitCount -= 8;
      if (blockLen === 255) writeBlock();
    }
  };
  emit(clear);
  if (data.length === 0) emit(eoi);
  else {
    let prefix = data[0];
    for (let i = 1; i < data.length; i++) {
      const c = data[i];
      const key = (prefix << 8) | c;
      const code = dict.get(key);
      if (code !== undefined) { prefix = code; continue; }
      emit(prefix);
      if (next < 4096) {
        dict.set(key, next++);
        if (next > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(clear);
        dict.clear();
        codeSize = minCode + 1;
        next = eoi + 1;
      }
      prefix = c;
    }
    emit(prefix);
    emit(eoi);
  }
  if (bitCount > 0) { block[++blockLen] = bitBuf & 255; if (blockLen === 255) writeBlock(); }
  if (blockLen > 0) writeBlock();
}

/** Classic octree colour quantizer. */
class Octree {
  #root = newNode();
  #reducible = new Array(9).fill(null);
  #max;
  #leaves = 0;
  constructor(maxColors) { this.#max = maxColors; }

  add(rgb, weight) {
    const r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
    let node = this.#root;
    for (let level = 0; ; level++) {
      if (node.leaf || level === 8) {
        if (!node.leaf) { node.leaf = true; this.#leaves++; }
        node.count += weight; node.r += r * weight; node.g += g * weight; node.b += b * weight;
        break;
      }
      const shift = 7 - level;
      const i = (((r >> shift) & 1) << 2) | (((g >> shift) & 1) << 1) | ((b >> shift) & 1);
      node.kids ??= new Array(8).fill(null);
      let kid = node.kids[i];
      if (!kid) {
        kid = newNode();
        node.kids[i] = kid;
        if (level + 1 < 8) { kid.next = this.#reducible[level + 1]; this.#reducible[level + 1] = kid; }
      }
      node = kid;
    }
    while (this.#leaves > this.#max && this.#reduce()) { /* merge until it fits */ }
  }

  #reduce() {
    for (let level = 7; level >= 1; level--) {
      while (this.#reducible[level]) {
        const node = this.#reducible[level];
        this.#reducible[level] = node.next;
        if (node.dead || node.leaf) continue;
        const removed = collapse(node, node);
        node.kids = null;
        node.leaf = true;
        this.#leaves -= removed - 1;
        return true;
      }
    }
    return false;
  }

  palette() {
    const list = [];
    const walk = n => {
      if (n.leaf) {
        if (n.count > 0) list.push((Math.floor(n.r / n.count) << 16) | (Math.floor(n.g / n.count) << 8) | Math.floor(n.b / n.count));
        return;
      }
      if (!n.kids) return;
      for (const k of n.kids) if (k) walk(k);
    };
    walk(this.#root);
    return list;
  }
}

function newNode() { return { leaf: false, dead: false, count: 0, r: 0, g: 0, b: 0, kids: null, next: null }; }

function collapse(into, n) {
  let leaves = 0;
  if (!n.kids) return 0;
  for (const k of n.kids) {
    if (!k) continue;
    if (k.leaf) { into.count += k.count; into.r += k.r; into.g += k.g; into.b += k.b; leaves++; }
    else leaves += collapse(into, k);
    k.dead = true;
  }
  return leaves;
}

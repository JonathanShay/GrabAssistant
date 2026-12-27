// Record the webcam (issue #42): where it sits, what shape it is, and how it's drawn. The same names, numbers and file
// layout as Windows (src/Webcam.cs: WebcamLayout, WebcamPlacement) and the Mac (WebcamLayout.swift); the shared format
// is in HANDOFF.md's #42 entries (2026-12-26):
//
// - Three video tracks: 1. the recording with the webcam drawn in, on; 2. the part of the screen under the webcam's
//   box, off; 3. the camera's whole picture, off, as tall as side(…), as wide as its shape makes it. Then the sound
//   tracks as before. Tracks 2 and 3 at 60% of the bit rate their size gets, so track 1 carries the most data (Windows'
//   players show the video track with the most).
// - Where the webcam was: moov ▸ udta ▸ gawc, UTF-8 JSON (placement below).
// - Recognized by: three video tracks, the first on, the other two off.
//
// Pictures here are { width, height, px } with px RGBA bytes, rows packed (as ImageData's); a frame is RGBA bytes w×h,
// rows packed. (The desktop apps' are BGRA: nothing here depends on the order of the color bytes.)

/** The corners, as the .grab names them. */
export const CORNERS = ['bottomRight', 'bottomLeft', 'topRight', 'topLeft'];
export const SHAPES = ['circle', 'rectangle'];
const right = c => c === 'bottomRight' || c === 'topRight';
const bottom = c => c === 'bottomRight' || c === 'bottomLeft';

/** C#'s Math.Round (halves to even), so all three make the same numbers. */
export function roundEven(v) {
  const f = Math.floor(v), d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}
const even = v => Math.max(2, roundEven(v) & ~1);
const idiv = (a, b) => Math.trunc(a / b);

/** How far in from the corner: a twelfth of the box's shorter side, at least 8, even. `s`: a number, or a { width, height }. */
export function margin(s) {
  const shorter = typeof s === 'number' ? s : Math.min(s.width, s.height);
  return Math.max(8, idiv(shorter, 12)) & ~1;
}

/**
 * The circle's square side (the size both shapes are measured from) for a recording w×h: a fifth of the width, at most
 * two fifths of the height, at least 48, even, and always inside the recording with its margins.
 */
export function side(w, h) {
  let s = Math.min(idiv(w, 5), idiv(h * 2, 5));
  s = Math.max(48, s);
  s = Math.min(s, Math.min(w, h) - 2 * margin(s));
  return Math.max(2, s & ~1);
}

/** The camera's picture as the third track keeps it: as tall as `side`, as wide as its shape (width ÷ height) makes it. */
export const camSize = (s, aspect) => ({ width: even(s * aspect), height: s });

/** The camera's shape as the third track keeps it (its even size, not the camera's exact one). */
export function keptAspect(s, aspect) { const c = camSize(s, aspect); return c.width / c.height; }

/** The third track's size from 2026-12-27: the camera's own picture, as tall as the camera gives it (at most 1080, at
 *  least `s`), as wide as its shape makes it, so it stays sharp when the editor swaps the two pictures. Every reader fits
 *  the third track to what it draws. As Windows' CamTrackSize and the Mac's camTrackSize. */
export function camTrackSize(s, aspect, cameraHeight) {
  const height = even(Math.max(s, Math.min(cameraHeight || s, 1080)));
  return { width: even(height * aspect), height };
}

/**
 * The webcam's box: a circle's square of `side`, or a rectangle in the camera's shape with the same area (side × √aspect
 * by side ÷ √aspect: 1280x720 with a 16:9 camera, 340x192), times `scale`, even, and made to fit inside a recording w×h
 * with its margins.
 */
export function box(shape, s, aspect, scale, w, h) {
  const k = Math.sqrt(Math.max(0.25, Math.min(4, aspect)));
  let bw = shape === 'circle' ? s : s * k, bh = shape === 'circle' ? s : s / k;
  bw *= scale; bh *= scale;
  // (shrunk, keeping its shape, until it fits with its margins)
  for (let i = 0; i < 60; i++) {
    const m = margin(Math.trunc(Math.min(bw, bh)));
    if (bw + 2 * m <= w && bh + 2 * m <= h) break;
    bw *= 0.95; bh *= 0.95;
  }
  return { width: Math.max(16, even(bw)), height: Math.max(16, even(bh)) };
}

/** A box in a corner of a recording w×h, its margin in: its top left { x, y }. Without `b`: the circle's square. */
export function place(corner, w, h, b) {
  if (!b) { const s = side(w, h); b = { width: s, height: s }; }
  const m = margin(b);
  return { x: right(corner) ? w - m - b.width : m, y: bottom(corner) ? h - m - b.height : m };
}

/** The corner nearest a point of the recording (y down, as its pixels are). */
export function nearest(x, y, w, h) {
  return x >= w / 2 ? (y >= h / 2 ? 'bottomRight' : 'topRight') : (y >= h / 2 ? 'bottomLeft' : 'topLeft');
}

/**
 * Where the webcam is in a copy at source time `t`, by the edit (videoedit.js's webcam): { box: { x, y, width, height },
 * shape, hidden }. As recorded while the edit leaves it alone; otherwise in the edit's shape (or the recorded one) and
 * size, in the edit's corner for the whole recording (or the one nearest where it was recorded).
 */
export function plan(placement, edit, t, w, h) {
  const at = placement.at(t);
  const recorded = { x: at.x, y: at.y, width: placement.box.width, height: placement.box.height };
  const hidden = !!edit?.webcamHiddenAt(t);
  const shape = edit?.webcamShape ?? placement.shape;
  if (!edit || (edit.webcamCorner == null && edit.webcamScale === 1 && shape === placement.shape)) {
    return { box: recorded, shape: placement.shape, hidden };
  }
  // (the camera's shape as the recorder kept it: track 3 may be the camera's own size since 2026-12-27, and its exact
  // shape would make a rectangle a pixel or two off the one recorded)
  const b = box(shape, placement.side, keptAspect(placement.side, placement.aspect), Math.min(2, Math.max(0.5, edit.webcamScale)), w, h);
  const corner = edit.webcamCorner ?? nearest(recorded.x + recorded.width / 2, recorded.y + recorded.height / 2, w, h);
  const p = place(corner, w, h, b);
  return { box: { x: p.x, y: p.y, width: b.width, height: b.height }, shape, hidden };
}

/**
 * Swapped (the camera the whole picture, 2026-12-27): where the screen goes, a rectangle in the recording's own shape,
 * as tall as the webcam's box is at `t` (by the edit: its size), at most half the width, in the corner nearest it; its
 * corners rounded as the webcam's rectangle's are. As Windows' WebcamLayout.ScreenBox and the Mac's screenBox.
 */
export function screenBox(placement, edit, t, w, h) {
  const p = plan(placement, edit, t, w, h);
  let height = even(p.box.height);
  let width = even(height * w / Math.max(1, h));
  const most = Math.floor(w / 2);
  if (width > most) { width = even(most); height = even(width * h / Math.max(1, w)); }
  const corner = nearest(p.box.x + p.box.width / 2, p.box.y + p.box.height / 2, w, h);
  const at = place(corner, w, h, { width, height });
  return { x: at.x, y: at.y, width, height };
}

/** How far inside its box the shape is drawn: the encoder smears a hard edge a pixel or two, and inside the box that's
 *  covered when the part of the screen under it is put back. */
export const INSET = 2;

/** The rectangle's corner radius: slightly rounded, a twelfth of its shorter side, at least 4. */
export const radius = b => Math.max(4, Math.min(b.width, b.height) / 12);

/** How much of a point of the box (from its top left) the shape covers: 1 inside, 0 outside, smoothed over the edge's
 *  last pixel. */
export function coverage(shape, b, x, y) {
  const hw = b.width / 2 - INSET, hh = b.height / 2 - INSET;
  const dx = Math.abs(x + 0.5 - b.width / 2), dy = Math.abs(y + 0.5 - b.height / 2);
  if (shape === 'circle') {
    const r = Math.min(hw, hh), d = Math.sqrt(dx * dx + dy * dy);
    return Math.min(1, Math.max(0, r - d + 0.5));
  }
  const rad = Math.min(radius(b), Math.min(hw, hh));
  const qx = dx - (hw - rad), qy = dy - (hh - rad);
  const outside = Math.sqrt(Math.max(qx, 0) ** 2 + Math.max(qy, 0) ** 2) + Math.min(Math.max(qx, qy), 0) - rad;
  return Math.min(1, Math.max(0, 0.5 - outside));
}

export const inShape = (shape, b, x, y) => coverage(shape, b, x, y) > 0;

/** The pixels of row `y` of the box (from its top) that the shape touches at all: [x0, x1) from the box's left, or null
 *  when it touches none. (What covering leaves alone on the recording's track 1: the camera, edge and all.) */
export function shapeRow(shape, b, y) {
  const mid = Math.floor(b.width / 2);
  if (!inShape(shape, b, mid, y)) return null;
  // (the shape is convex: from the middle out, in on one side of a point and out on the other)
  let lo = 0, hi = mid;   // the first pixel in: lo when it's in already, else in (lo, hi]
  if (!inShape(shape, b, 0, y)) { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (inShape(shape, b, m, y)) hi = m; else lo = m; } lo = hi; }
  return [lo, b.width - lo];
}

// ------------------------------------------------------------------ pictures

export const picture = (width, height, px = new Uint8ClampedArray(width * height * 4)) => ({ width, height, px });

/**
 * The camera's picture for the third track: as big as `to`, cut to its shape from the middle when the camera's differs
 * (each pixel the average of a few samples of the block it stands for), and mirrored, as people see themselves in a
 * mirror (and in the preview). `cam`: RGBA bytes cw×ch, rows packed.
 */
export function camFrame(cam, cw, ch, to, mirror = true) {
  const tw = to.width, th = to.height, o = picture(tw, th), out = o.px;
  const want = tw / th;
  let sw = cw, sh = ch;
  if (cw / ch > want) sw = roundEven(ch * want); else sh = roundEven(cw / want);
  const x0 = idiv(cw - sw, 2), y0 = idiv(ch - sh, 2);
  const k = sw / tw, block = Math.max(1, Math.ceil(k)), step = Math.max(1, idiv(block, 3));
  for (let y = 0; y < th; y++) {
    const sy = y0 + Math.trunc(y * k);
    for (let x = 0; x < tw; x++) {
      const sx = x0 + Math.trunc((mirror ? tw - 1 - x : x) * k);
      let a = 0, b = 0, c = 0, n = 0;
      for (let dy = 0; dy < block; dy += step) {
        const row = Math.min(ch - 1, sy + dy) * cw;
        for (let dx = 0; dx < block; dx += step) {
          const p = (row + Math.min(cw - 1, sx + dx)) * 4;
          a += cam[p]; b += cam[p + 1]; c += cam[p + 2]; n++;
        }
      }
      const o4 = (y * tw + x) * 4;
      out[o4] = idiv(a, n); out[o4 + 1] = idiv(b, n); out[o4 + 2] = idiv(c, n); out[o4 + 3] = 255;
    }
  }
  return o;
}

/** A picture cut to `to`'s shape from its middle and sized to it (bilinear). */
export function fit(pic, to) {
  if (pic.width === to.width && pic.height === to.height) return pic;
  const want = to.width / to.height;
  let sw = pic.width, sh = pic.height;
  if (pic.width / pic.height > want) sw = Math.max(1, roundEven(pic.height * want)); else sh = Math.max(1, roundEven(pic.width / want));
  const x0 = idiv(pic.width - sw, 2), y0 = idiv(pic.height - sh, 2);
  const o = picture(to.width, to.height), src = pic.px, out = o.px;
  const kx = (sw - 1) / Math.max(1, to.width - 1), ky = (sh - 1) / Math.max(1, to.height - 1);
  for (let y = 0; y < to.height; y++) {
    const syf = y0 + y * ky, ya = Math.trunc(syf), yb = Math.min(pic.height - 1, ya + 1), fy = syf - ya;
    for (let x = 0; x < to.width; x++) {
      const sxf = x0 + x * kx, xa = Math.trunc(sxf), xb = Math.min(pic.width - 1, xa + 1), fx = sxf - xa;
      const a = (ya * pic.width + xa) * 4, b = (ya * pic.width + xb) * 4, c = (yb * pic.width + xa) * 4, d = (yb * pic.width + xb) * 4;
      const o4 = (y * to.width + x) * 4;
      for (let k = 0; k < 3; k++) {
        const top = src[a + k] * (1 - fx) + src[b + k] * fx, low = src[c + k] * (1 - fx) + src[d + k] * fx;
        out[o4 + k] = Math.trunc(top * (1 - fy) + low * fy + 0.5);
      }
      out[o4 + 3] = 255;
    }
  }
  return o;
}

/** The webcam drawn into a frame (RGBA w×h): the camera's picture cut to the box's shape from the middle, sized to it,
 *  and drawn in the shape. */
export function draw(cam, shape, b, frame, w, h) {
  const pic = fit(cam, b), src = pic.px, size = { width: b.width, height: b.height };
  for (let y = 0; y < b.height; y++) {
    const fy = b.y + y;
    if (fy < 0 || fy >= h) continue;
    for (let x = 0; x < b.width; x++) {
      const fx = b.x + x;
      if (fx < 0 || fx >= w) continue;
      const a = coverage(shape, size, x, y);
      if (a <= 0) continue;
      const s = (y * b.width + x) * 4, d = (fy * w + fx) * 4;
      if (a >= 1) { frame[d] = src[s]; frame[d + 1] = src[s + 1]; frame[d + 2] = src[s + 2]; }
      else for (let k = 0; k < 3; k++) frame[d + k] = Math.trunc(src[s + k] * a + frame[d + k] * (1 - a));
      frame[d + 3] = 255;
    }
  }
}

/** The part of a frame (RGBA w×h) under the webcam's box (the second track). */
export function patch(frame, w, h, b) {
  const o = picture(b.width, b.height);
  const fx = Math.min(Math.max(b.x, 0), Math.max(0, w - b.width)), bytes = Math.min(b.width, w) * 4;
  for (let y = 0; y < b.height; y++) {
    const fy = Math.min(Math.max(b.y + y, 0), h - 1), from = (fy * w + fx) * 4;
    o.px.set(frame.subarray(from, from + bytes), y * b.width * 4);
  }
  return o;
}

/** A picture put back into a frame at the box's top left (the second track over the first: the screen as recorded). */
export function put(pic, b, frame, w, h) {
  for (let y = 0; y < Math.min(pic.height, b.height); y++) {
    const fy = b.y + y;
    if (fy < 0 || fy >= h) continue;
    const x0 = Math.max(0, b.x), x1 = Math.min(w, b.x + Math.min(pic.width, b.width));
    if (x1 <= x0) continue;
    const from = (y * pic.width + (x0 - b.x)) * 4;
    frame.set(pic.px.subarray(from, from + (x1 - x0) * 4), (fy * w + x0) * 4);
  }
}

// ------------------------------------------------------------------ the placement record

/**
 * Where the webcam was in a recording, over time, and its shape, kept in the MP4 itself: moov ▸ udta ▸ "gawc", UTF-8
 * JSON: `{"version":2,"shape":"rectangle","side":256,"width":340,"height":192,"camera":[340,256],"mirrored":true,
 * "places":[{"t":0,"x":920,"y":512},…]}`: the box's size and each place's top left in the first video track's pixels,
 * the circle's side everything is measured from, the third track's size, "t" in seconds from the start, each place
 * holding until the next. Version 1 (Windows 1.3.4.4 and 1.3.4.5) had no box or camera: a circle in its square.
 */
export class Placement {
  constructor() {
    this.side = 0;
    this.shape = 'circle';
    /** The webcam's box in the recording (the circle's square, or the rectangle). */
    this.box = { width: 0, height: 0 };
    /** The third track's size: the camera's picture. */
    this.cam = { width: 0, height: 0 };
    this.mirrored = true;
    /** [{ at (seconds), x, y }], sorted. */
    this.places = [];
  }

  get aspect() { return this.cam.height > 0 ? this.cam.width / this.cam.height : 1; }

  /** Where the box is (its top left) at `t`. */
  at(t) {
    let p = this.places[0] ? { x: this.places[0].x, y: this.places[0].y } : { x: 0, y: 0 };
    for (const pl of this.places) { if (pl.at <= t) p = { x: pl.x, y: pl.y }; else break; }
    return p;
  }

  json() {
    return JSON.stringify({
      version: 2, shape: this.shape, side: this.side, width: this.box.width, height: this.box.height,
      camera: [this.cam.width, this.cam.height], mirrored: this.mirrored,
      places: this.places.map(p => ({ t: Math.round(p.at * 1000) / 1000, x: p.x, y: p.y })),
    });
  }

  /** Read from its JSON (a string); null if it isn't one. */
  static fromJson(text) {
    let d;
    try { d = JSON.parse(text); } catch { return null; }
    if (!d || !(d.side > 0) || !Array.isArray(d.places) || !d.places.length) return null;
    const p = new Placement();
    p.side = Math.trunc(d.side);
    p.shape = d.shape === 'rectangle' ? 'rectangle' : 'circle';
    p.box = d.width > 0 && d.height > 0 ? { width: Math.trunc(d.width), height: Math.trunc(d.height) } : { width: p.side, height: p.side };
    p.cam = Array.isArray(d.camera) && d.camera.length === 2 && d.camera[0] > 0 && d.camera[1] > 0
      ? { width: Math.trunc(d.camera[0]), height: Math.trunc(d.camera[1]) } : { width: p.side, height: p.side };
    p.mirrored = d.mirrored === true;
    p.places = d.places.filter(q => Number.isFinite(q?.t) && Number.isFinite(q?.x) && Number.isFinite(q?.y))
      .map(q => ({ at: Math.max(0, q.t), x: Math.trunc(q.x), y: Math.trunc(q.y) })).sort((a, b) => a.at - b.at);
    return p.places.length ? p : null;
  }

  /**
   * A finished MP4 (bytes) with the record added: a udta box holding the gawc box, at the end of the moov. The boxes
   * holding it are made larger, and where the media comes after the moov (a file made for streaming), every chunk's
   * offset is moved on by as much. Returns the new bytes (a Uint8Array), or null if the file can't take it.
   */
  writeTo(bytes) {
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const moov = boxes(src, 0, src.length).find(b => b.type === 'moov');
    if (!moov || moov.head !== 8) return null;
    const body = new TextEncoder().encode(this.json());
    const udta = makeBox('udta', makeBox('gawc', body));
    const out = new Uint8Array(src.length + udta.length);
    out.set(src.subarray(0, moov.end), 0);
    out.set(udta, moov.end);
    out.set(src.subarray(moov.end), moov.end + udta.length);
    const v = new DataView(out.buffer);
    const size = moov.end - moov.start + udta.length;
    if (size > 0xffffffff) return null;
    v.setUint32(moov.start, size);
    // media after the moov: its chunk offsets moved on
    if (moov.end < src.length) {
      for (const trak of boxes(out, moov.start + 8, moov.end).filter(b => b.type === 'trak')) {
        const stbl = path(out, trak, ['mdia', 'minf', 'stbl']);
        if (!stbl) continue;
        for (const t of boxes(out, stbl.start + stbl.head, stbl.end)) {
          const at = t.start + t.head;
          if (t.type === 'stco') {
            const n = v.getUint32(at + 4);
            for (let i = 0; i < n; i++) { const o = at + 8 + i * 4, c = v.getUint32(o); if (c >= moov.end) v.setUint32(o, c + udta.length); }
          } else if (t.type === 'co64') {
            const n = v.getUint32(at + 4);
            for (let i = 0; i < n; i++) { const o = at + 8 + i * 8, c = Number(v.getBigUint64(o)); if (c >= moov.end) v.setBigUint64(o, BigInt(c + udta.length)); }
          }
        }
      }
    }
    return out;
  }

  /** The record in an MP4 (bytes), or null. */
  static read(bytes) {
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (const moov of boxes(src, 0, src.length).filter(b => b.type === 'moov')) {
      for (const udta of boxes(src, moov.start + moov.head, moov.end).filter(b => b.type === 'udta')) {
        const g = boxes(src, udta.start + udta.head, udta.end).find(b => b.type === 'gawc' && b.end - b.start < 1 << 20);
        if (g) return Placement.fromJson(new TextDecoder().decode(src.subarray(g.start + g.head, g.end)));
      }
    }
    return null;
  }
}

// ------------------------------------------------------------------ MP4 boxes

/** The boxes in bytes [from, to): [{ type, start, head (8, or 16 with a 64-bit size), end }]. */
export function boxes(bytes, from, to) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
  let at = from;
  while (at + 8 <= to) {
    let size = v.getUint32(at), head = 8;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (size === 1) { if (at + 16 > to) break; size = Number(v.getBigUint64(at + 8)); head = 16; }
    else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    out.push({ type, start: at, head, end: at + size });
    at += size;
  }
  return out;
}

/** The box at the end of `types` inside `parent`, or null. */
function path(bytes, parent, types) {
  let b = parent;
  for (const t of types) {
    b = boxes(bytes, b.start + b.head, b.end).find(x => x.type === t);
    if (!b) return null;
  }
  return b;
}

function makeBox(type, body) {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

/** An MP4's video tracks, in order: [{ enabled, width, height }] (from each track's header). */
export function videoTracks(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(src.buffer, src.byteOffset, src.byteLength), out = [];
  const moov = boxes(src, 0, src.length).find(b => b.type === 'moov');
  if (!moov) return out;
  for (const trak of boxes(src, moov.start + moov.head, moov.end).filter(b => b.type === 'trak')) {
    const hdlr = path(src, trak, ['mdia', 'hdlr']);
    if (!hdlr) continue;
    const h = hdlr.start + hdlr.head;
    if (String.fromCharCode(src[h + 8], src[h + 9], src[h + 10], src[h + 11]) !== 'vide') continue;
    const tkhd = path(src, trak, ['tkhd']);
    if (!tkhd) continue;
    const t = tkhd.start + tkhd.head, wAt = t + (src[t] === 1 ? 88 : 76);
    out.push({ enabled: (src[t + 3] & 1) !== 0, width: Math.round(v.getUint32(wAt) / 65536), height: Math.round(v.getUint32(wAt + 4) / 65536) });
  }
  return out;
}

/** A recording with the webcam kept apart: three video tracks, the first on, the other two off. `tracks`: videoTracks(…). */
export const keptApart = tracks => tracks.length === 3 && tracks[0].enabled && !tracks[1].enabled && !tracks[2].enabled;

// Record the webcam (issue #42), the editor's part: a recording with the webcam kept apart, rebuilt as its edit says
// (as Windows' WebcamScreenSource and WebcamExport, the Mac's WebcamCompose): the screen (track 1 with track 2, the
// part under the webcam's box, put back where it was recorded), then the webcam (track 3) drawn where the plan puts it,
// in its shape, unless it's hidden there. Where the edit leaves the webcam as it was, track 1 is used as it is.
//
// A browser's video element plays only a file's first video track, so tracks 2 and 3 are read here, frame by frame,
// with Mediabunny (followers: each keeps to the time asked for, reading on from where it is, or starting again from
// the nearest key frame after a jump).

import { Placement, videoTracks, keptApart, plan, inShape, draw, CORNERS, INSET, radius, screenBox } from './webcamlayout.js';
export { screenBox };

/** The panel's sizes (Smaller / Larger), as the desktop apps'. */
export const SCALES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const CORNER_NAMES = { topLeft: 'Top left', topRight: 'Top right', bottomLeft: 'Bottom left', bottomRight: 'Bottom right' };
export const cornerName = c => CORNER_NAMES[c] ?? c;
export { CORNERS };

/** The WEBCAM chip's words: "WEBCAM · AS RECORDED", or what the edit does ("WEBCAM · TOP LEFT · 125% · HIDDEN 2×"). */
export function webcamText(edit) {
  if (!edit.webcamChanged) return 'WEBCAM · AS RECORDED';
  const parts = ['WEBCAM'];
  if (edit.webcamCorner) parts.push(cornerName(edit.webcamCorner).toUpperCase());
  if (edit.webcamScale !== 1) parts.push(`${Math.round(edit.webcamScale * 100)}%`);
  if (edit.webcamShape) parts.push(edit.webcamShape.toUpperCase());
  if (edit.webcamHidden.length) parts.push(`HIDDEN ${edit.webcamHidden.length}×`);
  if (edit.webcamSwapped?.length) parts.push(`SWAPPED ${edit.webcamSwapped.length}×`);
  return parts.join(' · ');
}

/** The size one step smaller (by -1) or larger (by 1) than `scale`, among SCALES. */
export function stepScale(scale, by) {
  let now = 0;
  SCALES.forEach((s, i) => { if (Math.abs(s - scale) < Math.abs(SCALES[now] - scale)) now = i; });
  return SCALES[Math.min(SCALES.length - 1, Math.max(0, now + by))];
}

/**
 * Where a kept-apart recording's webcam was, read from its moov box alone (the file's top-level boxes walked with
 * small reads, so a long recording isn't read whole): { placement, tracks } or null for any other recording (a GIF, a
 * WebM, an MP4 without the webcam kept apart or without its placement record).
 */
export async function findWebcam(blob) {
  try {
    let at = 0, first = true;
    while (at + 8 <= blob.size) {
      const head = new Uint8Array(await blob.slice(at, at + 16).arrayBuffer());
      const v = new DataView(head.buffer);
      const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
      if (first && type !== 'ftyp') return null;
      first = false;
      let size = v.getUint32(0), hl = 8;
      if (size === 1) { if (head.length < 16) return null; size = Number(v.getBigUint64(8)); hl = 16; }
      else if (size === 0) size = blob.size - at;
      if (size < hl || at + size > blob.size) return null;
      if (type === 'moov') {
        if (size > 64 << 20) return null;
        const bytes = new Uint8Array(await blob.slice(at, at + size).arrayBuffer());
        const tracks = videoTracks(bytes);
        if (!keptApart(tracks)) return null;
        const placement = Placement.read(bytes);
        return placement ? { placement, tracks } : null;
      }
      at += size;
    }
  } catch { /* not an MP4 we can read */ }
  return null;
}

/**
 * The part of the frame the webcam's drawing touches (coverage above 0) with its box at `box`: a Path2D in the
 * recording's pixels. As the Mac's WebcamLayout.shapePath.
 */
export function shapePath(shape, box) {
  const hw = box.width / 2 - INSET, hh = box.height / 2 - INSET, cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const p = new Path2D();
  if (shape === 'circle') { p.arc(cx, cy, Math.min(hw, hh) + 0.5, 0, Math.PI * 2); return p; }
  const rad = Math.min(radius(box), Math.min(hw, hh)) + 0.5;
  p.roundRect(cx - hw - 0.5, cy - hh - 0.5, (hw + 0.5) * 2, (hh + 0.5) * 2, rad);
  return p;
}

/** Where the webcam is drawn at source time `t` as the edit says (shapePath), or null while it's hidden: what marks
 *  under the webcam (VideoMark.underWebcam) are kept out of. */
export function drawnAt(placement, edit, t, w, h) {
  // (swapped, the webcam isn't over the screen: the screen is the small picture)
  if (edit?.webcamSwappedAt?.(t)) return null;
  const p = plan(placement, edit, t, w, h);
  return p.hidden ? null : shapePath(p.shape, p.box);
}

/** An edit that hides the webcam all through: the screen alone (rebuild puts the part under it back, never the camera). */
export const SCREEN_ALONE = { webcamChanged: true, webcamCorner: null, webcamShape: null, webcamScale: 1, webcamHiddenAt: () => true };

/** Whether the plan at `t` differs from the recording as it is (track 1 then needs no rebuilding). */
export function changes(placement, edit, t, w, h) {
  if (!edit?.webcamChanged) return false;
  if (edit.webcamSwappedAt?.(t)) return true;
  const p = plan(placement, edit, t, w, h), at = placement.at(t);
  return p.hidden || p.shape !== placement.shape || p.box.x !== at.x || p.box.y !== at.y ||
    p.box.width !== placement.box.width || p.box.height !== placement.box.height;
}

/**
 * The picture on `ctx` (track 1's frame at source time `t`, w×h) rebuilt as the edit says: track 2's frame (`patch`, a
 * picture) put back where the webcam was recorded, its outer 3 px blended with track 1 where track 1 shows the screen
 * (outside the shape), so no seam shows where the webcam was; then track 3's (`cam`) drawn where the plan puts it,
 * unless it's hidden then. Only the two boxes are read and written. Whether anything was changed.
 */
export function rebuild(ctx, w, h, placement, edit, t, patch, cam) {
  if (!changes(placement, edit, t, w, h)) return false;
  const at = placement.at(t);
  const rec = { x: at.x, y: at.y, width: placement.box.width, height: placement.box.height };
  const region = b => {
    const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y), x1 = Math.min(w, b.x + b.width), y1 = Math.min(h, b.y + b.height);
    return x1 > x0 && y1 > y0 ? { x0, y0, rw: x1 - x0, rh: y1 - y0 } : null;
  };
  const r = patch && region(rec);
  if (r) {
    const img = ctx.getImageData(r.x0, r.y0, r.rw, r.rh), d = img.data, src = patch.px;
    for (let y = 0; y < Math.min(patch.height, rec.height); y++) {
      const fy = rec.y + y;
      if (fy < r.y0 || fy >= r.y0 + r.rh) continue;
      for (let x = 0; x < Math.min(patch.width, rec.width); x++) {
        const fx = rec.x + x;
        if (fx < r.x0 || fx >= r.x0 + r.rw) continue;
        const edge = Math.min(x, y, rec.width - 1 - x, rec.height - 1 - y);
        const o = ((fy - r.y0) * r.rw + (fx - r.x0)) * 4, i = (y * patch.width + x) * 4;
        if (edge < 3 && !inShape(placement.shape, rec, x, y)) {
          const k = (edge + 1) / 4;
          for (let c = 0; c < 3; c++) d[o + c] = Math.trunc(src[i + c] * k + d[o + c] * (1 - k));
        } else { d[o] = src[i]; d[o + 1] = src[i + 1]; d[o + 2] = src[i + 2]; }
        d[o + 3] = 255;
      }
    }
    ctx.putImageData(img, r.x0, r.y0);
  }
  const p = plan(placement, edit, t, w, h);
  // (swapped: the screen alone here; swapInto draws the camera over it once the marks are on the screen)
  const q = !p.hidden && !edit.webcamSwappedAt?.(t) && cam && region(p.box);
  if (q) {
    const img = ctx.getImageData(q.x0, q.y0, q.rw, q.rh);
    draw(cam, p.shape, { x: p.box.x - q.x0, y: p.box.y - q.y0, width: p.box.width, height: p.box.height }, img.data, q.rw, q.rh);
    ctx.putImageData(img, q.x0, q.y0);
  }
  return true;
}

/** Whether the frame at `t` is swapped: the camera the whole picture (then swapInto, after the marks). */
export const swappedAt = (edit, t) => !!edit?.webcamSwappedAt?.(t);

/**
 * A swapped frame (2026-12-27; as Windows' WebcamLayout.ComposeSwapped and the Mac's WebcamCompose.drawSwapped): `ctx`
 * holds the screen alone with its marks (w×h, the recording's own size or in proportion); the camera (track 3's
 * picture `cam`) is drawn over the whole of it, filling it from the middle, then the screen small in the corner nearest
 * the webcam's, its corners rounded, unless the small picture is hidden then. Marks belong to the screen, so they go
 * small with it. `sw` and `sh` are the recording's own size (where the plan is worked out).
 */
export function swapInto(ctx, w, h, placement, edit, t, cam, sw = w, sh = h) {
  const screen = new OffscreenCanvas(w, h);
  screen.getContext('2d').drawImage(ctx.canvas, 0, 0);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (cam) {
    const pic = new OffscreenCanvas(cam.width, cam.height);
    pic.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(cam.px.buffer, cam.px.byteOffset, cam.px.length), cam.width, cam.height), 0, 0);
    const k = Math.max(w / cam.width, h / cam.height), cw = cam.width * k, ch = cam.height * k;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pic, (w - cw) / 2, (h - ch) / 2, cw, ch);
  } else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); }
  if (!edit.webcamHiddenAt(t)) {
    const b = screenBox(placement, edit, t, sw, sh), s = w / Math.max(1, sw);
    const r = { x: b.x * s, y: b.y * s, width: b.width * s, height: b.height * s };
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.width, r.height, radius(b) * s);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(screen, r.x, r.y, r.width, r.height);
  }
  ctx.restore();
}

/**
 * A decoded frame (a Mediabunny VideoSample) as a picture, its YUV turned into RGB here by the matrix its color space
 * names (BT.709 unless it says BT.601), or null for a format this doesn't read (it's then drawn on a canvas). Why not
 * just draw it: Chrome decodes small frames (the webcam's two tracks) in software, and draws those I420 frames with
 * another matrix than the one they're tagged with, so a saturated color came out wrong (#1e66f5's blue 237, not 245,
 * on this Mac) and the patch showed as a faint square on track 1, which is drawn right. The file holds the same YUV
 * at every size; the desktop apps read it as BT.709.
 */
export async function rgbaOf(sample) {
  let vf = null;
  try {
    vf = sample.toVideoFrame();
    const fmt = vf.format;
    if (fmt !== 'I420' && fmt !== 'NV12') return null;
    const w = vf.visibleRect?.width ?? vf.displayWidth, h = vf.visibleRect?.height ?? vf.displayHeight;
    if (w !== vf.displayWidth || h !== vf.displayHeight) return null;   // (stretched for display: drawn instead)
    const buf = new Uint8Array(vf.allocationSize());
    const planes = await vf.copyTo(buf);
    return yuvToRgba(buf, planes, fmt, w, h, vf.colorSpace);
  } catch { return null; } finally { vf?.close(); }
}

/** I420 or NV12 bytes (with copyTo's plane layout) as a picture, by `cs` (a VideoColorSpace). */
export function yuvToRgba(buf, planes, fmt, w, h, cs) {
  const six = cs?.matrix === 'smpte170m' || cs?.matrix === 'bt470bg';
  const kr = six ? 0.299 : 0.2126, kb = six ? 0.114 : 0.0722, kg = 1 - kr - kb;
  const full = cs?.fullRange === true;
  const ys = full ? 1 / 255 : 1 / 219, yo = full ? 0 : 16, cscale = full ? 1 / 255 : 1 / 224;
  const rv = 2 * (1 - kr) * cscale, bu = 2 * (1 - kb) * cscale;
  const gu = (kb / kg) * bu, gv = (kr / kg) * rv;
  const o = new Uint8ClampedArray(w * h * 4);
  const Y = planes[0], P1 = planes[1], P2 = planes[2];
  for (let y = 0; y < h; y++) {
    const yRow = Y.offset + y * Y.stride, cRow1 = P1.offset + (y >> 1) * P1.stride, cRow2 = fmt === 'I420' ? P2.offset + (y >> 1) * P2.stride : 0;
    for (let x = 0; x < w; x++) {
      const L = (buf[yRow + x] - yo) * ys;
      let u, v;
      if (fmt === 'NV12') { const c = cRow1 + (x >> 1) * 2; u = buf[c] - 128; v = buf[c + 1] - 128; }
      else { u = buf[cRow1 + (x >> 1)] - 128; v = buf[cRow2 + (x >> 1)] - 128; }
      const i = (y * w + x) * 4;
      o[i] = (L + rv * v) * 255 + 0.5;
      o[i + 1] = (L - gu * u - gv * v) * 255 + 0.5;
      o[i + 2] = (L + bu * u) * 255 + 0.5;
      o[i + 3] = 255;
    }
  }
  return { width: w, height: h, px: o };
}

/**
 * One of the webcam's tracks (a Mediabunny video track), frame by frame: `at(t)` resolves to the frame shown at source
 * time `t` as a picture ({ width, height, px }), reading on from the frame it's at, or starting again (from the key
 * frame before t) after a jump back or more than a second and a half ahead. Calls to `at` must not overlap.
 */
export class Follower {
  #it = null; #next = null; #done = false;
  constructor(M, track) {
    this.sink = new M.VideoSampleSink(track);
    this.pic = null;
    this.picT = -1;
    this.canvas = null;
  }

  async #read() {
    if (!this.#it || this.#done) return null;
    const r = await this.#it.next();
    if (r.done) { this.#done = true; return null; }
    return r.value;
  }

  async #take(s) {
    this.picT = s.timestamp;
    const pic = await rgbaOf(s);
    if (pic) { this.pic = pic; s.close(); return; }
    const w = s.displayWidth, h = s.displayHeight;
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = new OffscreenCanvas(w, h);
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    s.draw(this.ctx, 0, 0, w, h);
    this.pic = { width: w, height: h, px: this.ctx.getImageData(0, 0, w, h).data };
    s.close();
  }

  async at(t) {
    const eps = 1e-3;
    if (!this.#it || t < this.picT - eps || t > this.picT + 1.5) {
      await this.#stop();
      this.#it = this.sink.samples(Math.max(0, t));
      this.#done = false;
      const s = await this.#read();
      if (s) await this.#take(s);
      this.#next = await this.#read();
    }
    while (this.#next && this.#next.timestamp <= t + eps) {
      await this.#take(this.#next);
      this.#next = await this.#read();
    }
    return this.pic;
  }

  async #stop() {
    this.#next?.close();
    this.#next = null;
    const it = this.#it;
    this.#it = null;
    try { await it?.return?.(); } catch { /* already over */ }
  }

  dispose() { this.#stop(); }
}

/**
 * The webcam's two kept-apart tracks of `blob`, followed (for the editor's picture): `want(t)` asks for the frames at
 * `t` (read in the background, at most one read at a time, the latest time asked for winning), `onFrames` called once
 * they're in; `frames` the latest read ({ t, patch, cam } or null).
 */
export function webcamFrames(blob, onFrames) {
  let M = null, input = null, patch = null, cam = null, disposed = false, running = false, wanted = null;
  const ready = (async () => {
    M = await import('./vendor/mediabunny/mediabunny.min.js');
    input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
    const vids = await input.getVideoTracks();
    if (vids.length !== 3) throw new Error('not a recording with the webcam kept apart');
    patch = new Follower(M, vids[1]);
    cam = new Follower(M, vids[2]);
  })();
  const self = {
    frames: null,
    failed: null,
    want(t) {
      wanted = t;
      if (running || disposed || self.failed) return;
      if (self.frames && Math.abs(self.frames.t - t) < 1e-4) return;
      running = true;
      (async () => {
        try {
          await ready;
          while (wanted != null && !disposed) {
            const at = wanted;
            wanted = null;
            const p = await patch.at(at), c = await cam.at(at);
            if (disposed) break;
            self.frames = { t: at, patch: p, cam: c };
            onFrames?.();
          }
        } catch (e) { self.failed = e; }
        running = false;
      })();
    },
    dispose() { disposed = true; patch?.dispose(); cam?.dispose(); input?.dispose?.(); },
  };
  return self;
}

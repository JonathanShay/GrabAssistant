// The worker a narrated recording is made in (started by livefile.js): the screen's frames and the microphone's samples
// come here as they're captured, are encoded here, and go into the MP4 here; the page gets the file at Stop. So nothing
// the page does (the editor, a busy tab) holds the recording up: on the page, measured 2026-12-12, covering as it
// recorded took 5 frames a second of 15 and lost a third of the sound; here neither (see livefile.js for the rest).
//
// With Hide sensitive text on every recording, every frame is encoded as it comes, at full speed, and held; and each,
// as it's made, goes to a worker of its own that covers it (postcover.js coverWorker: decoded, looked at, read, and
// encoded again with its boxes, as the recording goes on), so at Stop little is left to do, with the page showing how
// far along that is, before the file is made.

import { coverWorker, encodeAgain } from './postcover.js';
import { shapePath } from './webcamedit.js';
import { mixGetsTopId } from './soundtracks.js';
import * as WL from './webcamlayout.js';

const MAX_WAITING = 2;

export function run() {
  let stopRequested = false, stopDone = null, webcam = null, live = null;
  onmessage = async e => {
    const m = e.data;
    if (m.type === 'stop') {
      // (when Stop was pressed: the last picture held until then, and the sound cut where it ends)
      if (!stopRequested) live?.stopAt((performance.timeOrigin + performance.now()) * 1000);
      stopRequested = true; stopDone?.(); return;
    }
    if (m.type === 'webcam') { webcam?.move(m.corner); return; }
    if (m.type !== 'start') return;
    let coverer = null;
    try {
      const { video, sound, crop, fps, config, cover, thumbH } = m;
      // the webcam (issue #42): drawn into each frame, its two other tracks made alongside
      webcam = m.webcam ? webcamDrawer({ ...m.webcam, W: config.width, H: config.height }) : null;
      // (sized for a minute's frames: beyond, the oldest frames' small copies are let go)
      coverer = cover ? coverWorker({ config, W: config.width, H: config.height, off: cover.off, own: cover.own, frames: fps * 60 }) : null;
      live = await startLiveFile({ config, fps, sound, coverer, webcam, onProgress: p => postMessage({ type: 'progress', value: p }) });
      postMessage({ type: 'ready' });
      // ---- the frames: at most fps a second, the area marked on each (no copy), skipped while the encoder's full
      const thumbs = [], THUMB_MAX = 120;
      const thumbW = Math.max(2, Math.round(thumbH * crop.width / crop.height));
      const thumbCanvas = new OffscreenCanvas(thumbW, thumbH), thumbCtx = thumbCanvas.getContext('2d', { alpha: false });
      let thumbGap = 0.5, nextThumb = 0, firstUs = null, lastUs = -Infinity;
      const gap = 1e6 / fps;
      const reader = video.getReader();
      const stopped = new Promise(res => { stopDone = res; if (stopRequested) res(); });
      let lastRead = 0;
      const T0 = performance.now();
      const frames = (async () => {
        for (;;) {
          const { value: frame, done } = await Promise.race([reader.read(), stopped.then(() => ({ done: true }))]);
          if (done || stopRequested) { frame?.close(); break; }
          // (a stretch of 0.3 s or more with no frame from the browser: kept in the stats, "start+length" in ms)
          { const now = performance.now(); if (lastRead && now - lastRead > 300) (live.stats.gaps ??= []).push(`${Math.round(lastRead - T0)}+${Math.round(now - lastRead)}`); lastRead = now; }
          const t = frame.timestamp;
          if (t - lastUs < gap * 0.9 || live.busy) { if (live.busy) live.stats.framesSkipped++; frame.close(); continue; }
          lastUs = t;
          firstUs ??= t;
          // a small copy now and then, for the editor's strip (every half second; when there are THUMB_MAX, every
          // other one goes and they're kept half as often)
          const at = (t - firstUs) / 1e6;
          // (with the webcam: the frame drawn with it in, which the thumbnail is taken from)
          const drawn = webcam ? webcam.draw(frame, crop, at) : null;
          if (at + 1e-6 >= nextThumb) {
            try {
              if (drawn) thumbCtx.drawImage(drawn.main, 0, 0, thumbW, thumbH);
              else thumbCtx.drawImage(frame, crop.x, crop.y, crop.width, crop.height, 0, 0, thumbW, thumbH);
              thumbs.push({ t: at, image: thumbCanvas.transferToImageBitmap() });
              if (thumbs.length > THUMB_MAX) {
                const kept = thumbs.filter((th, i) => i % 2 === 0 || (th.image.close(), false));
                thumbs.length = 0; thumbs.push(...kept);
                thumbGap *= 2;
              }
              nextThumb = thumbs.at(-1).t + thumbGap;
            } catch { /* (no thumbnail this time) */ }
          }
          if (drawn) {
            frame.close();
            const made = [drawn.main, drawn.patch, drawn.cam].map(c => new VideoFrame(c, { timestamp: t }));
            // (covering: where the webcam was drawn, and the screen under it, for the screen alone to be read)
            const cam = coverer ? { ...webcam.box, shape: webcam.placement.shape, patch: webcam.patchPixels() } : null;
            try { live.add(made[0], t, made.slice(1), cam); } finally { for (const f of made) f.close(); }
            continue;
          }
          const area = new VideoFrame(frame, { visibleRect: crop, timestamp: t });
          frame.close();
          try { live.add(area, t); } finally { area.close(); }
        }
      })();
      await stopped;
      await reader.cancel().catch(() => {});
      await webcam?.stop();
      sound?.port.close();
      await frames;
      const made = await live.finish();
      // (the strip's thumbnails, covered as the frames nearest them were)
      const shown = made.boxes ? coverThumbs(thumbs, made.boxes, made.times, crop.width, made.cams) : thumbs;
      postMessage({ type: 'done', blob: made.blob, spans: made.spans, needsCover: made.needsCover, thumbsCovered: !!made.boxes, stats: live.stats, thumbs: shown },
        shown.map(th => th.image));
    } catch (err) {
      postMessage({ type: 'error', message: err?.message || String(err) });
    } finally {
      coverer?.close();
    }
  };
}

/**
 * The webcam (issue #42; webcamlayout.js has the numbers, the same as the desktop apps'): the camera's frames read as
 * they come (the latest kept), and for each screen frame, three pictures: the frame (the area at the file's size W×H)
 * with the webcam drawn in, in its shape, 2 px inside its box (track 1); the part of the frame under the box before
 * it's drawn (track 2); the camera's whole picture (camTrackSize), mirrored (track 3). The box sits in `corner`
 * until `move(corner)`; where it was is kept in `placement` (moov ▸ udta ▸ gawc at Stop).
 */
function webcamDrawer({ video, shape, corner, aspect, cameraHeight = 0, W, H }) {
  // (the third track at the camera's own size, up to 1080 tall (camTrackSize), 2026-12-27: sharp when the editor swaps it
  // to the whole picture; the box is still made from the shape at the circle's side, as before)
  const side = WL.side(W, H), camSize = WL.camTrackSize(side, aspect, cameraHeight);
  const boxSize = WL.box(shape, side, WL.keptAspect(side, aspect), 1, W, H);
  const placement = new WL.Placement();
  placement.side = side; placement.shape = shape; placement.box = boxSize; placement.cam = camSize; placement.mirrored = true;
  let at = WL.place(corner, W, H, boxSize), lastT = 0, cornerNow = corner;
  const canvas = (w, h) => { const c = new OffscreenCanvas(w, h); return [c, c.getContext('2d', { alpha: false })]; };
  const [main, mainCtx] = canvas(W, H), [patch, patchCtx] = canvas(boxSize.width, boxSize.height), [cam, camCtx] = canvas(camSize.width, camSize.height);
  camCtx.fillStyle = '#000'; camCtx.fillRect(0, 0, camSize.width, camSize.height);
  // the camera: its latest frame drawn into the third track's picture (cut to its shape from the middle, mirrored)
  let latest = null, reading = true;
  const reader = video.getReader();
  const camLoop = (async () => {
    while (reading) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) break;
      latest?.close();
      latest = value;
    }
  })();
  const drawCam = () => {
    if (!latest) return;
    const fw = latest.displayWidth, fh = latest.displayHeight, want = camSize.width / camSize.height;
    let sw = fw, sh = fh;
    if (fw / fh > want) sw = fh * want; else sh = fw / want;
    camCtx.setTransform(-1, 0, 0, 1, camSize.width, 0);
    camCtx.drawImage(latest, (fw - sw) / 2, (fh - sh) / 2, sw, sh, 0, 0, camSize.width, camSize.height);
    camCtx.setTransform(1, 0, 0, 1, 0, 0);
  };
  return {
    placement, side, boxSize, camSize,
    get box() { return { x: at.x, y: at.y, width: boxSize.width, height: boxSize.height }; },
    move(c) {
      if (!WL.CORNERS.includes(c) || c === cornerNow) return;
      cornerNow = c;
      at = WL.place(c, W, H, boxSize);
      if (placement.places.length) placement.places.push({ at: lastT, x: at.x, y: at.y });
    },
    /** The three pictures for a screen frame (`crop`: the area in it) at `t` seconds into the recording. */
    draw(frame, crop, t) {
      lastT = t;
      if (!placement.places.length) placement.places.push({ at: 0, x: at.x, y: at.y });
      mainCtx.drawImage(frame, crop.x, crop.y, crop.width, crop.height, 0, 0, W, H);
      const b = this.box;
      patchCtx.drawImage(main, b.x, b.y, b.width, b.height, 0, 0, b.width, b.height);
      drawCam();
      // the camera's picture cut to the box's shape from the middle, drawn in the shape
      const want = b.width / b.height;
      let sw = camSize.width, sh = camSize.height;
      if (sw / sh > want) sw = sh * want; else sh = sw / want;
      const i = WL.INSET;
      mainCtx.save();
      mainCtx.beginPath();
      if (shape === 'circle') mainCtx.arc(b.x + b.width / 2, b.y + b.height / 2, Math.min(b.width, b.height) / 2 - i, 0, Math.PI * 2);
      else mainCtx.roundRect(b.x + i, b.y + i, b.width - 2 * i, b.height - 2 * i, Math.min(WL.radius(b), (Math.min(b.width, b.height) - 2 * i) / 2));
      mainCtx.clip();
      mainCtx.drawImage(cam, (camSize.width - sw) / 2, (camSize.height - sh) / 2, sw, sh, b.x, b.y, b.width, b.height);
      mainCtx.restore();
      return { main, patch, cam };
    },
    /** The part of the screen under the box on the last frame drawn (track 2's picture): { data (RGBA), width, height }. */
    patchPixels() {
      const d = patchCtx.getImageData(0, 0, boxSize.width, boxSize.height);
      return { data: d.data, width: d.width, height: d.height };
    },
    async stop() {
      reading = false;
      await reader.cancel().catch(() => {});
      await camLoop;
      latest?.close();
      latest = null;
    },
  };
}

/**
 * Readers for sensitive text, several at once, each in a worker of its own (words.js: Tesseract, kept ready), started
 * at once so they're ready by Stop. `read(bitmap, upscale)` resolves to { found: what's sensitive in its pixels
 * ([{ kind, text, r }]), wordH: how tall its words were (the middle one, its pixels) },
 * except kinds in `off`, and your own patterns (`own`, settings.js hideOwn(): a worker can't read the settings) too;
 * given more than there are readers, the rest wait their turn.
 */
export function readerPool(off, own = []) {
  // (up to 8: on a 24-thread machine, with 4 the reads still out once every frame had been looked at took 1.2 s more,
  // of 7.7 s in all; with 8, 0.5 s of 6.8: measured 2026-12-13)
  const N = Math.max(2, Math.min(8, Math.floor((navigator.hardwareConcurrency || 4) / 3)));
  const src = `import { readLines } from ${JSON.stringify(new URL('./words.js', import.meta.url).href)};
import { findSensitive, widenToWords } from ${JSON.stringify(new URL('./sensitive.js', import.meta.url).href)};
onmessage = async e => {
  const { id, bitmap, off, own, upscale } = e.data;
  try {
    const lines = await readLines(bitmap, { keep: true, upscale });
    let found = findSensitive(lines, off, own);
    // (how tall its words were, the middle one: to size the next reads by)
    const hs = lines.flatMap(l => l.words.map(w => w.h)).sort((a, b) => a - b);
    const wordH = hs.length ? hs[hs.length >> 1] : 0;
    if (found.length) {
      const c = new OffscreenCanvas(bitmap.width, bitmap.height), g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(bitmap, 0, 0);
      found = widenToWords(g.getImageData(0, 0, c.width, c.height), found);
    }
    postMessage({ id, found, wordH });
  }
  catch (err) { postMessage({ id, error: err?.message || String(err) }); }
  finally { bitmap.close(); }
};`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const idle = [], queue = [], waiting = new Map();
  let nextId = 0;
  const all = [];
  const give = () => {
    while (idle.length && queue.length) {
      const w = idle.pop(), job = queue.shift();
      waiting.set(job.id, { ...job, w });
      w.postMessage({ id: job.id, bitmap: job.bitmap, off, own, upscale: job.upscale }, [job.bitmap]);
    }
  };
  for (let k = 0; k < N; k++) {
    const w = new Worker(url, { type: 'module' });
    w.onmessage = e => {
      const job = waiting.get(e.data.id); waiting.delete(e.data.id);
      idle.push(w); give();
      if (!job) return;
      if (e.data.error) job.reject(new Error(e.data.error)); else job.resolve({ found: e.data.found, wordH: e.data.wordH });
    };
    w.onerror = e => {
      for (const [id, job] of waiting) if (job.w === w) { waiting.delete(id); job.reject(new Error(e.message || 'the reader failed')); }
    };
    all.push(w);
    // (each started now with something tiny to read: Tesseract takes a second or so to start)
    const c = new OffscreenCanvas(64, 32); c.getContext('2d').fillRect(0, 0, 1, 1);
    const id = nextId++;
    waiting.set(id, { id, resolve() {}, reject() {}, w });
    w.postMessage({ id, bitmap: c.transferToImageBitmap(), off, own }, []);
  }
  URL.revokeObjectURL(url);
  return {
    read: (bitmap, upscale = true) => new Promise((resolve, reject) => { queue.push({ id: nextId++, bitmap, upscale, resolve, reject }); give(); }),
    close() { for (const w of all) w.terminate(); for (const job of queue) job.bitmap.close(); },
  };
}

/** The thumbnails ([{ t (s), image }]) with the boxes on the frame nearest each (`boxes[i]` at `times[i]` µs), under
 *  the webcam where it was drawn on that frame (`cams[i]`: { shape, x, y, width, height }, issue #42). */
function coverThumbs(thumbs, boxes, times, width, cams = null) {
  return thumbs.map(th => {
    let k = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] / 1e6 - th.t) < Math.abs(times[k] / 1e6 - th.t)) k = i;
    const on = boxes[k] ?? [];
    if (!on.length) return th;
    const s = th.image.width / width;
    const c = new OffscreenCanvas(th.image.width, th.image.height), g = c.getContext('2d');
    g.drawImage(th.image, 0, 0);
    th.image.close();
    g.fillStyle = '#16161a';
    const cam = cams?.[k];
    if (cam) {
      const p = new Path2D();
      p.rect(0, 0, 1e5, 1e5);
      p.addPath(shapePath(cam.shape, cam));
      g.setTransform(s, 0, 0, s, 0, 0); g.clip(p, 'evenodd'); g.setTransform(1, 0, 0, 1, 0, 0);
    }
    for (const r of on) {
      const x0 = Math.floor(r.x * s) - 1, y0 = Math.floor(r.y * s) - 1;
      g.fillRect(x0, y0, Math.ceil((r.x + r.w) * s) + 1 - x0, Math.ceil((r.y + r.h) * s) + 1 - y0);
    }
    return { t: th.t, image: c.transferToImageBitmap() };
  });
}

/**
 * Track 2 (the screen under the webcam's box, issue #42) covered: frame i's boxes (`boxes[i]`, the file's pixels) where
 * they're over the box it was in (`cams[i]`), written into it in its own pixels; only the stretches (keyframe to keyframe)
 * with one, the rest kept. `held2`: its encoded frames ({ chunk, meta }), one for each of track 1's, chunks replaced.
 * Whether it could be (else the recording is covered the slow way).
 */
async function coverPatches(held2, boxes, cams, { decoderConfig, config }, stats) {
  if (held2.length !== boxes.length || !decoderConfig) return held2.length === 0;
  const local = cams.map((b, i) => !b ? [] : (boxes[i] ?? []).map(r => ({ x: r.x - b.x, y: r.y - b.y, w: r.w, h: r.h }))
    .filter(r => r.x < b.width && r.y < b.height && r.x + r.w > 0 && r.y + r.h > 0));
  const keep = {};
  try {
    for (let a = 0; a < held2.length;) {
      let b = a + 1;
      while (b < held2.length && held2[b].chunk.type !== 'key') b++;
      if (local.slice(a, b).some(l => l.length)) {
        const r = await encodeAgain(held2.slice(a, b), local.slice(a, b), { decoderConfig, config, W: config.width }, () => {}, keep);
        if (!r.ok) { stats.patchCouldnt = r.why; return false; }
        stats.patchStretches = (stats.patchStretches ?? 0) + 1;
      }
      a = b;
    }
    return true;
  } finally { try { keep.enc?.close(); } catch { /* closed */ } }
}

/**
 * The file being written (in the worker). `config` from pickVideoConfig; `sound` the samples ({ port, sampleRate,
 * zeroMs, layout }: livefile.js soundTap: the microphone, the computer's sound, or both) or null; `coverer` (postcover.js coverWorker) to hide sensitive text.
 * Returns { add(frame, timestampUs), busy, stats, finish() → Promise<{ blob, spans, needsCover, boxes, times }>,
 * cancel() }: add takes a VideoFrame of the area (visibleRect marked; closed by the caller) at its own timestamp; busy
 * says the encoder is full (skip the frame). spans: what was covered ({ kind, text, r, start, end }, seconds, in the
 * file's pixels); boxes[i] the boxes on frame i, at times[i] (µs).
 */
async function startLiveFile({ config, fps, sound, coverer, webcam = null, onProgress }) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
  const video = new M.EncodedVideoPacketSource('avc');
  output.addVideoTrack(video, { frameRate: fps });
  // the webcam (issue #42): the part of the screen under it and the camera's picture, tracks 2 and 3, off, at 60% of the
  // bit rate their size gets (so track 1 carries the most data: Windows' players show that one)
  const extras = [];
  if (webcam) {
    for (const size of [webcam.boxSize, webcam.camSize]) {
      // (never more than 60% of what the recording itself gets: the camera's track may now be bigger than the area)
      const bitrate = Math.round(Math.min(Math.max(2e5, size.width * size.height * fps * 0.1) * 0.6, config.bitrate * 0.6));
      let cfg = null;
      for (const hardwareAcceleration of ['no-preference', 'prefer-software']) {
        const c = { codec: config.codec, width: size.width, height: size.height, bitrate, framerate: fps, hardwareAcceleration, latencyMode: 'realtime', avc: { format: 'avc' } };
        try { if ((await VideoEncoder.isConfigSupported(c)).supported) { cfg = c; break; } } catch { /* next */ }
      }
      if (!cfg) throw new Error(`this browser can't encode the webcam's ${size.width}x${size.height} track`);
      const source = new M.EncodedVideoPacketSource('avc');
      output.addVideoTrack(source, { frameRate: fps, disposition: { default: false } });
      extras.push({ source, cfg });
    }
  }
  // The sound tracks (issue #36, as the desktop apps): the microphone alone, mono at 128 kb/s; the computer's sound
  // alone, stereo at 160 kb/s; both, three: the two mixed (stereo, enabled: what players play), the microphone as
  // recorded (mono, off), the computer's sound as recorded (stereo, off). Each: { source, channels, bitrate, take(data):
  // its channels from the tap's (data: the microphone's, then the computer's left and right) }.
  const layout = sound?.layout ?? (sound ? ['mic'] : []);
  const clip = v => (v > 1 ? 1 : v < -1 ? -1 : v);
  const mixed = (m, c) => { const o = new Float32Array(m.length); for (let i = 0; i < m.length; i++) o[i] = clip(m[i] + c[i]); return o; };
  const plan = layout.length === 2 ? [
    { channels: 2, bitrate: 160000, on: true, take: d => [mixed(d[0], d[1]), mixed(d[0], d[2])] },
    { channels: 1, bitrate: 128000, on: false, take: d => [d[0]] },
    { channels: 2, bitrate: 160000, on: false, take: d => [d[1], d[2]] },
  ] : layout[0] === 'computer' ? [{ channels: 2, bitrate: 160000, on: true, take: d => [d[0], d[1]] }]
    : layout.length ? [{ channels: 1, bitrate: 128000, on: true, take: d => [d[0]] }] : [];
  let audioCodec = null;
  if (plan.length) {
    for (const [codec, name] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
      const ok = (await Promise.all(plan.map(p => AudioEncoder.isConfigSupported({ codec, sampleRate: sound.sampleRate, numberOfChannels: p.channels, bitrate: p.bitrate })
        .then(s => s.supported, () => false)))).every(Boolean);
      if (ok) { audioCodec = { codec, name }; break; }
    }
  }
  const tracks = audioCodec ? plan : [];
  for (const t of tracks) {
    t.source = new M.EncodedAudioPacketSource(audioCodec.name);
    output.addAudioTrack(t.source, plan.length > 1 ? { disposition: { default: t.on } } : {});
  }
  await output.start();

  // Packets go into the file in the order they're given, one at a time.
  let writing = Promise.resolve(), failed = null;
  const write = (source, chunk, meta) => {
    const packet = M.EncodedPacket.fromEncodedChunk(chunk);
    writing = writing.then(() => source.add(packet, meta)).catch(e => { failed ??= e; });
  };
  const stats = { framesIn: 0, framesSkipped: 0, audioIn: 0 };

  // ---- one clock for both: the absolute clock (performance.timeOrigin + performance.now(), µs). A frame's timestamp is
  // on the screen capture's own clock, which isn't always this page's (the browser's test camera's ran from 822 460 s:
  // measured 2026-12-12), so frames are put on it by when the first came. The sound's samples are on the audio
  // thread's clock, put on it by livefile.js (zeroMs: when its sample 0 was).
  const absNow = () => (performance.timeOrigin + performance.now()) * 1000;
  let videoShift = null;
  const onClock = ts => ts + (videoShift ??= absNow() - ts);

  const W = config.width, H = config.height;
  const held = [];   // with coverer: every encoded frame, into the file at Stop ({ chunk, meta, t, key, webcam })
  // (with coverer and the webcam: where it was drawn on each frame as it went in, the frames coming out in the same
  // order; and track 2's frames, held too, its boxes written in at Stop)
  const camsIn = [], held2 = coverer && webcam ? [] : null;
  let decoderConfig2 = null;
  let decoderConfig = null, colorSpace = null;

  // ---- video
  let base = null;   // the first frame, on the page's clock: the file starts there
  let nextKey = 0;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) decoderConfig ??= meta.decoderConfig;
      if (!coverer) { write(video, chunk, meta); return; }
      const f = { chunk, meta, t: chunk.timestamp, key: chunk.type === 'key', webcam: camsIn.shift() ?? null };
      held.push(f);
      coverer.push(f, { decoderConfig, colorSpace });
    },
    error: e => { failed ??= e; },
  });
  encoder.configure(config);
  for (const x of extras) {
    const hold = held2 && x === extras[0];
    x.encoder = new VideoEncoder({ output: (chunk, meta) => {
      if (!hold) { write(x.source, chunk, meta); return; }
      if (meta?.decoderConfig) decoderConfig2 ??= meta.decoderConfig;
      held2.push({ chunk, meta });
    }, error: e => { failed ??= e; } });
    x.encoder.configure(x.cfg);
  }

  // ---- the end: at Stop the last frame is held until Stop was pressed (as the desktop apps do: the screen may not have
  // changed for a while), and no sound goes past where that picture ends (the file's picture ends at its last frame's
  // time: measured 2026-12-30, the track's end at the last frame's timestamp)
  const frameUs = 1e6 / fps;
  let lastT = null, lastIn = null, holdTo = null, soundEnd = null;

  // ---- sound: the samples as they come from the audio thread (1024 at a time), into each track's encoder
  let soundOpen = false;
  for (const t of tracks) {
    t.encoder = new AudioEncoder({ output: (chunk, meta) => write(t.source, chunk, meta), error: e => { failed ??= e; } });
    t.encoder.configure({ codec: audioCodec.codec, sampleRate: sound.sampleRate, numberOfChannels: t.channels, bitrate: t.bitrate });
  }
  if (tracks.length) {
    soundOpen = true;
    sound.port.onmessage = e => {
      if (!soundOpen || base === null) return;   // (before the first frame: the file starts with the first frame)
      const { frame } = e.data;
      // (the channels: an array of them; a tap from before kept-apart sound sent the microphone's alone)
      const data = Array.isArray(e.data.data) ? e.data.data : [e.data.data];
      const at = (sound.zeroMs + frame / sound.sampleRate * 1000) * 1000;
      if (at < base) return;
      // (after Stop: none past where the picture ends, or the file runs on past it and players stop short of the
      // end: HANDOFF, 2026-12-28)
      if (soundEnd !== null && at - base >= soundEnd) { stats.soundCutMs = (stats.soundCutMs ?? 0) + data[0].length / sound.sampleRate * 1000; return; }
      const n = soundEnd === null ? data[0].length : Math.min(data[0].length, Math.ceil((soundEnd - (at - base)) * sound.sampleRate / 1e6));
      for (const t of tracks) {
        const planes = t.take(data);
        const buf = new Float32Array(n * planes.length);
        planes.forEach((p, c) => buf.set(n === p.length ? p : p.subarray(0, n), c * n));
        const ad = new AudioData({ format: 'f32-planar', sampleRate: sound.sampleRate, numberOfFrames: n, numberOfChannels: planes.length, timestamp: at - base, data: buf });
        t.encoder.encode(ad);
        ad.close();
      }
      stats.audioIn++;
    };
  }

  return {
    stats,
    /** The encoder has as many frames waiting as it should: skip this one. */
    get busy() { return encoder.encodeQueueSize >= MAX_WAITING || extras.some(x => x.encoder.encodeQueueSize >= MAX_WAITING); },
    /** A frame of the area (its visibleRect marked), at its own timestamp (µs); with the webcam, `more`: tracks 2 and 3's,
     *  and `cam`, covering: where it was drawn and the screen under it (postcover.js coverWorker's webcam). */
    add(frame, timestamp, more = [], cam = null) {
      if (failed) throw failed;
      if (soundEnd !== null) return;   // (after Stop)
      const at = onClock(timestamp);
      base ??= at;
      const t = Math.max(0, at - base);
      put(frame, t, more, cam);
      // (kept, to be held until Stop)
      if (lastIn) { lastIn.frame.close(); for (const m of lastIn.more) m.close(); }
      lastIn = { frame: frame.clone(), more: more.map(m => m.clone()), cam };
      lastT = t;
    },
    /** Stop was pressed at `absUs` (the absolute clock): where the picture ends, and so the sound. */
    stopAt(absUs) {
      if (soundEnd !== null || base === null || lastT === null) return;
      const tStop = absUs - base;
      holdTo = tStop - lastT >= frameUs ? tStop : null;
      soundEnd = holdTo ?? lastT;
      stats.end = { lastMs: lastT / 1000, stopMs: tStop / 1000, heldToMs: holdTo === null ? null : holdTo / 1000, soundToMs: soundEnd / 1000 };
    },
    /** Stop: the frames still in the encoder, the sound so far, covered if asked, and the file. */
    async finish() {
      // (Stop's time not given, as when the recording ends on its own: the picture ends with the last frame)
      if (soundEnd === null && lastT !== null) soundEnd = lastT;
      if (holdTo !== null && lastIn && !failed) { put(lastIn.frame, holdTo, lastIn.more, lastIn.cam); lastT = holdTo; }
      if (lastIn) { lastIn.frame.close(); for (const m of lastIn.more) m.close(); lastIn = null; }
      return finishFile();
    },
  };

  /** A frame into the file at `t` (µs from its start). */
  function put(frame, t, more, cam) {
    const keyFrame = t >= nextKey;   // a keyframe every second (seeking in the editor decodes from the one before)
    if (keyFrame) nextKey = t + 1e6;
    // (the screen's frames' colour description, for frames made again with boxes: the encoder writes it into the
    // file's parameter sets, so a stretch made again must carry the same, or it won't fit the file)
    // (not with the webcam: its frames are drawn on a canvas, so theirs is RGB's, not what the encoder wrote; a stretch
    // made again then takes the decoded frames' own)
    if (!webcam) colorSpace ??= frame.colorSpace?.toJSON?.() ?? null;
    const f = new VideoFrame(frame, { timestamp: t });
    if (coverer) camsIn.push(cam);
    encoder.encode(f, { keyFrame });
    f.close();
    more.forEach((m, i) => {
      if (!extras[i]) return;
      const g = new VideoFrame(m, { timestamp: t });
      extras[i].encoder.encode(g, { keyFrame });
      g.close();
    });
    stats.framesIn++;
  }

  async function finishFile() {
    // (how long each part takes, in stats.stopMs: Stop is to be quick)
    const t = [performance.now()], mark = () => t.push(performance.now());
    soundOpen = false;   // (the sound up to now; then no more)
    mark();
    await encoder.flush();
    for (const x of extras) await x.encoder.flush();
    mark();
    for (const t of tracks) if (t.encoder.state === 'configured') await t.encoder.flush();
    mark();
    let spans = [], needsCover = false, boxes = null, times = null, cams = null;
    if (coverer && held.length) {
      onProgress(0);
      const c = await coverer.finish(onProgress);
      Object.assign(stats, c.stats);
      performance.mark?.('ga:stop:covered');
      needsCover = !c.ok;
      boxes = c.boxes; times = held.map(f => f.t);
      spans = c.spans.map(s => ({ kind: s.kind, text: s.text, r: s.r, start: s.start / 1e6, end: s.end / 1e6 }));
      for (const f of held) write(video, f.chunk, f.meta);
      // the webcam (issue #42): its boxes under it on track 1 (the cover worker did that), and on track 2, the screen
      // under it, wherever they're over its box, so moved or hidden in the editor, what's under it is covered too
      if (webcam) {
        cams = held.map(f => f.webcam && { shape: f.webcam.shape, x: f.webcam.x, y: f.webcam.y, width: f.webcam.width, height: f.webcam.height });
        if (!c.ok || !(await coverPatches(held2, boxes, cams, { decoderConfig: decoderConfig2, config: extras[0].cfg }, stats))) needsCover = true;
        for (const f of held2) write(extras[0].source, f.chunk, f.meta);
      }
    } else if (held2) for (const f of held2) write(extras[0].source, f.chunk, f.meta);
    mark();
    await writing; mark();
    if (failed) throw failed;
    video.close();
    for (const x of extras) x.source.close();
    for (const t of tracks) t.source.close();
    await output.finalize(); mark();
    const ms = i => Math.round(t[i + 1] - t[i]);
    stats.stopMs = { sound: ms(0), video: ms(1), soundEncoder: ms(2), cover: ms(3), writing: ms(4), file: ms(5) };
    encoder.close();
    for (const x of extras) x.encoder.close();
    for (const t of tracks) t.encoder.close();
    let bytes = new Uint8Array(output.target.buffer);
    if (tracks.length === 3) mixGetsTopId(bytes);   // (the mix gets the highest track ID: Windows' players play that one)
    // the webcam: where it was, added to the finished file (moov ▸ udta ▸ gawc)
    if (webcam?.placement.places.length) bytes = webcam.placement.writeTo(bytes) ?? bytes;
    return { blob: new Blob([bytes], { type: 'video/mp4' }), spans, needsCover, boxes, times, cams };
  }
}

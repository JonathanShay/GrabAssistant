// The worker a narrated recording is made in (started by livefile.js): the screen's frames and the microphone's samples
// come here as they're captured, are encoded here, and go into the MP4 here; the page gets the file at Stop. So nothing
// the page does (the editor, a busy tab) holds the recording up: on the page, measured 2026-12-12, covering as it
// recorded took 5 frames a second of 15 and lost a third of the sound; here neither (see livefile.js for the rest).
//
// With Hide sensitive text on every recording, every frame is encoded as it comes, at full speed, and held; and each,
// as it's made, goes to a worker of its own that covers it (postcover.js coverWorker: decoded, looked at, read, and
// encoded again with its boxes, as the recording goes on), so at Stop little is left to do, with the page showing how
// far along that is, before the file is made.

import { coverWorker } from './postcover.js';
import { mixGetsTopId } from './soundtracks.js';

const MAX_WAITING = 2;

export function run() {
  let stopRequested = false, stopDone = null;
  onmessage = async e => {
    const m = e.data;
    if (m.type === 'stop') { stopRequested = true; stopDone?.(); return; }
    if (m.type !== 'start') return;
    let coverer = null;
    try {
      const { video, sound, crop, fps, config, cover, thumbH } = m;
      // (sized for a minute's frames: beyond, the oldest frames' small copies are let go)
      coverer = cover ? coverWorker({ config, W: config.width, H: config.height, off: cover.off, own: cover.own, frames: fps * 60 }) : null;
      const live = await startLiveFile({ config, fps, sound, coverer, onProgress: p => postMessage({ type: 'progress', value: p }) });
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
          if (at + 1e-6 >= nextThumb) {
            try {
              thumbCtx.drawImage(frame, crop.x, crop.y, crop.width, crop.height, 0, 0, thumbW, thumbH);
              thumbs.push({ t: at, image: thumbCanvas.transferToImageBitmap() });
              if (thumbs.length > THUMB_MAX) {
                const kept = thumbs.filter((th, i) => i % 2 === 0 || (th.image.close(), false));
                thumbs.length = 0; thumbs.push(...kept);
                thumbGap *= 2;
              }
              nextThumb = thumbs.at(-1).t + thumbGap;
            } catch { /* (no thumbnail this time) */ }
          }
          const area = new VideoFrame(frame, { visibleRect: crop, timestamp: t });
          frame.close();
          try { live.add(area, t); } finally { area.close(); }
        }
      })();
      await stopped;
      await reader.cancel().catch(() => {});
      sound?.port.close();
      await frames;
      const made = await live.finish();
      // (the strip's thumbnails, covered as the frames nearest them were)
      const shown = made.boxes ? coverThumbs(thumbs, made.boxes, made.times, crop.width) : thumbs;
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

/** The thumbnails ([{ t (s), image }]) with the boxes on the frame nearest each (`boxes[i]` at `times[i]` µs). */
function coverThumbs(thumbs, boxes, times, width) {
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
    for (const r of on) {
      const x0 = Math.floor(r.x * s) - 1, y0 = Math.floor(r.y * s) - 1;
      g.fillRect(x0, y0, Math.ceil((r.x + r.w) * s) + 1 - x0, Math.ceil((r.y + r.h) * s) + 1 - y0);
    }
    return { t: th.t, image: c.transferToImageBitmap() };
  });
}

/**
 * The file being written (in the worker). `config` from pickVideoConfig; `sound` the samples ({ port, sampleRate,
 * zeroMs, layout }: livefile.js soundTap: the microphone, the computer's sound, or both) or null; `coverer` (postcover.js coverWorker) to hide sensitive text.
 * Returns { add(frame, timestampUs), busy, stats, finish() → Promise<{ blob, spans, needsCover, boxes, times }>,
 * cancel() }: add takes a VideoFrame of the area (visibleRect marked; closed by the caller) at its own timestamp; busy
 * says the encoder is full (skip the frame). spans: what was covered ({ kind, text, r, start, end }, seconds, in the
 * file's pixels); boxes[i] the boxes on frame i, at times[i] (µs).
 */
async function startLiveFile({ config, fps, sound, coverer, onProgress }) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
  const video = new M.EncodedVideoPacketSource('avc');
  output.addVideoTrack(video, { frameRate: fps });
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
  const held = [];   // with coverer: every encoded frame, into the file at Stop ({ chunk, meta, t, key })
  let decoderConfig = null, colorSpace = null;

  // ---- video
  let base = null;   // the first frame, on the page's clock: the file starts there
  let nextKey = 0;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) decoderConfig ??= meta.decoderConfig;
      if (!coverer) { write(video, chunk, meta); return; }
      const f = { chunk, meta, t: chunk.timestamp, key: chunk.type === 'key' };
      held.push(f);
      coverer.push(f, { decoderConfig, colorSpace });
    },
    error: e => { failed ??= e; },
  });
  encoder.configure(config);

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
      const n = data[0].length;
      for (const t of tracks) {
        const planes = t.take(data);
        const buf = new Float32Array(n * planes.length);
        planes.forEach((p, c) => buf.set(p, c * n));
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
    get busy() { return encoder.encodeQueueSize >= MAX_WAITING; },
    /** A frame of the area (its visibleRect marked), at its own timestamp (µs). */
    add(frame, timestamp) {
      if (failed) throw failed;
      const at = onClock(timestamp);
      base ??= at;
      const t = Math.max(0, at - base);
      const keyFrame = t >= nextKey;   // a keyframe every second (seeking in the editor decodes from the one before)
      if (keyFrame) nextKey = t + 1e6;
      // (the screen's frames' colour description, for frames made again with boxes: the encoder writes it into the
      // file's parameter sets, so a stretch made again must carry the same, or it won't fit the file)
      colorSpace ??= frame.colorSpace?.toJSON?.() ?? null;
      const f = new VideoFrame(frame, { timestamp: t });
      encoder.encode(f, { keyFrame });
      f.close();
      stats.framesIn++;
    },
    /** Stop: the frames still in the encoder, the sound so far, covered if asked, and the file. */
    async finish() {
      // (how long each part takes, in stats.stopMs: Stop is to be quick)
      const t = [performance.now()], mark = () => t.push(performance.now());
      soundOpen = false;   // (the sound up to now; then no more)
      mark();
      await encoder.flush(); mark();
      for (const t of tracks) if (t.encoder.state === 'configured') await t.encoder.flush();
      mark();
      let spans = [], needsCover = false, boxes = null, times = null;
      if (coverer && held.length) {
        onProgress(0);
        const c = await coverer.finish(onProgress);
        Object.assign(stats, c.stats);
        performance.mark?.('ga:stop:covered');
        needsCover = !c.ok;
        boxes = c.boxes; times = held.map(f => f.t);
        spans = c.spans.map(s => ({ kind: s.kind, text: s.text, r: s.r, start: s.start / 1e6, end: s.end / 1e6 }));
        for (const f of held) write(video, f.chunk, f.meta);
      }
      mark();
      await writing; mark();
      if (failed) throw failed;
      video.close();
      for (const t of tracks) t.source.close();
      await output.finalize(); mark();
      const ms = i => Math.round(t[i + 1] - t[i]);
      stats.stopMs = { sound: ms(0), video: ms(1), soundEncoder: ms(2), cover: ms(3), writing: ms(4), file: ms(5) };
      encoder.close();
      for (const t of tracks) t.encoder.close();
      const bytes = new Uint8Array(output.target.buffer);
      if (tracks.length === 3) mixGetsTopId(bytes);   // (the mix gets the highest track ID: Windows' players play that one)
      return { blob: new Blob([bytes], { type: 'video/mp4' }), spans, needsCover, boxes, times };
    },
  };
}

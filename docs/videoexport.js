// Saving an edited recording (as the desktop app does, src/VideoEdit.cs Export): the kept stretches, closed up, with
// each mark drawn on the frames it's shown for. An MP4 (or WebM) is read and written with Mediabunny (web/vendor,
// loaded only when saving); a GIF is read with the browser's own image decoder and written with GifEncoder.

import { GifEncoder } from './gif.js';
import { RATE, soundTrack } from './narration.js';
import { yuvReader } from './yuv.js';

const even = v => Math.max(2, Math.floor(v / 2) * 2);

/** The saved copy's size: the recording's, or half of it ("Half size", about a quarter of the file). */
export function outputSize(width, height, half) {
  return half ? { width: even(width / 2), height: even(height / 2) } : { width: even(width), height: even(height) };
}

/**
 * Draws `frame` (the recording's picture at source time `t`) with the marks shown then onto `comp`. Blur reads the
 * recording's own picture (`base`), never marks drawn over it, as on the desktop.
 */
export function compose(compCtx, base, marks, t) {
  compCtx.drawImage(base, 0, 0);
  for (const vm of marks) {
    if (vm.mark.hidden || !vm.visibleAt(t)) continue;
    vm.mark.dropCache?.();
    compCtx.save();
    vm.mark.draw(compCtx, base);
    compCtx.restore();
  }
}

/** A GIF's frames: [{ image (ImageBitmap), start, duration }] in seconds, from the browser's image decoder. */
export async function decodeGif(blob) {
  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: 'image/gif' });
  await decoder.tracks.ready;
  const count = decoder.tracks.selectedTrack.frameCount;
  const frames = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    const duration = Math.max(0.02, (image.duration ?? 100000) / 1e6);
    frames.push({ image: await createImageBitmap(image), start: at, duration });
    image.close();
    at += duration;
  }
  decoder.close();
  return frames;
}

// Lets the page breathe while a long save runs: at most every 50 ms. (A zero-delay timer after every frame costs more
// than it looks: browsers stretch repeated ones to 4 ms, which was seconds on a long recording.)
let breathed = 0;
const tick = () => {
  if (performance.now() - breathed < 50) return;
  return new Promise(r => setTimeout(() => { breathed = performance.now(); r(); }, 0));
};

/**
 * A GifEncoder in a worker, so encoding one frame overlaps reading the next (#19: about a fifth of "Make GIF"'s time
 * was the encoder, the rest reading frames). Made from a small module, not a file of its own, so it also runs on any
 * page that embeds Grab Assistant (as recorder.js does). Falls back to encoding here if the worker can't start.
 */
function gifWriter(width, height) {
  let worker = null;
  try {
    const gifUrl = new URL('./gif.js', import.meta.url).href;
    const src = `import { GifEncoder } from ${JSON.stringify(gifUrl)};
const enc = new GifEncoder(${width}, ${height});
onmessage = e => {
  const m = e.data;
  if (m.rgba) { enc.addFrame(m.rgba, m.delay); postMessage({ type: 'added' }); }
  else postMessage({ type: 'done', blob: enc.finish() });
};`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    worker = new Worker(url, { type: 'module' });
    URL.revokeObjectURL(url);
  } catch { worker = null; }
  if (!worker) {
    const enc = new GifEncoder(width, height);
    return { add: async (rgba, delay) => enc.addFrame(rgba, delay), finish: async () => enc.finish(), close() {} };
  }
  // At most a few frames wait for the worker, so a slow encoder can't pile up the memory of a whole recording.
  let waiting = 0, failed = null, wake = null, done = null;
  const settle = () => { const w = wake; wake = null; w?.(); };
  worker.onmessage = e => {
    if (e.data.type === 'added') { waiting--; settle(); }
    else if (e.data.type === 'done') done?.resolve(e.data.blob);
  };
  worker.onerror = e => { e.preventDefault?.(); failed = new Error('the GIF encoder stopped'); settle(); done?.reject(failed); };
  return {
    async add(rgba, delay) {
      while (waiting >= 3 && !failed) await new Promise(r => { wake = r; });
      if (failed) throw failed;
      waiting++;
      worker.postMessage({ rgba, delay }, [rgba.buffer]);
    },
    finish() {
      if (failed) { worker.terminate(); return Promise.reject(failed); }
      return new Promise((resolve, reject) => {
        done = { resolve: b => { worker.terminate(); resolve(b); }, reject: e => { worker.terminate(); reject(e); } };
        worker.postMessage({});
      });
    },
    /** Stops the worker (after finish, or when the save fails part-way). */
    close() { worker.terminate(); },
  };
}

/** Saves an edited GIF. `frames` from decodeGif. Resolves to a Blob. */
export async function exportGif(frames, edit, { half = false, onProgress = () => {} } = {}) {
  const W = frames[0].image.width, H = frames[0].image.height;
  const size = outputSize(W, H, half);
  const base = new OffscreenCanvas(W, H), baseCtx = base.getContext('2d');
  const comp = new OffscreenCanvas(W, H), compCtx = comp.getContext('2d');
  const out = new OffscreenCanvas(size.width, size.height), outCtx = out.getContext('2d', { willReadFrequently: true });
  outCtx.imageSmoothingQuality = 'high';
  const gif = gifWriter(size.width, size.height);
  const total = edit.outputDuration;
  // Every moment a mark appears or goes, so each piece of a frame shows exactly the marks of its stretch.
  const changes = [...new Set(edit.marks.flatMap(m => [m.start, m.end]))].sort((a, b) => a - b);
  let done = 0;
  try {
    for (const f of frames) {
      const fs = f.start, fe = f.start + f.duration;
      baseCtx.clearRect(0, 0, W, H);
      baseCtx.drawImage(f.image, 0, 0);
      for (const k of edit.kept) {
        const a = Math.max(fs, k.start), b = Math.min(fe, k.end);
        if (b - a < 0.001) continue;
        const cuts = [a, ...changes.filter(c => c > a && c < b), b];
        for (let i = 0; i + 1 < cuts.length; i++) {
          const delayMs = (cuts[i + 1] - cuts[i]) * 1000;
          if (delayMs < 1) continue;
          compose(compCtx, base, edit.marks, cuts[i]);
          outCtx.drawImage(comp, 0, 0, size.width, size.height);
          await gif.add(outCtx.getImageData(0, 0, size.width, size.height).data, delayMs);
          done += delayMs / 1000;
        }
      }
      onProgress(Math.min(1, done / total));
      await tick();
    }
    return await gif.finish();
  } finally {
    gif.close();
  }
}

/** Adds the made sound track `sound` (mono at RATE) from output time a to b. */
async function addSound(M, audio, sound, a, b) {
  const from = Math.round(a * RATE), to = Math.min(sound.length, Math.round(b * RATE));
  if (to <= from) return;
  const sample = new M.AudioSample({ data: sound.slice(from, to), format: 'f32', numberOfChannels: 1, sampleRate: RATE, timestamp: from / RATE });
  await audio.add(sample);
  sample.close();
}

/**
 * Saves an edited MP4 (or WebM) as an MP4, through Mediabunny. Resolves to a Blob. `sound` (from narration.js
 * soundTrack, when the sound was changed) replaces the recording's own; `noSound` (Remove sound) leaves the copy with
 * no sound track at all.
 */
export async function exportVideo(blob, edit, { half = false, onProgress = () => {}, sound = null, noSound = false } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) throw new Error('the recording has no picture');
    const audioTrack = await input.getPrimaryAudioTrack();
    const W = await videoTrack.getDisplayWidth(), H = await videoTrack.getDisplayHeight();
    const size = outputSize(W, H, half);
    const base = new OffscreenCanvas(W, H), baseCtx = base.getContext('2d');
    const comp = new OffscreenCanvas(W, H), compCtx = comp.getContext('2d');
    const out = new OffscreenCanvas(size.width, size.height), outCtx = out.getContext('2d', { alpha: false });
    outCtx.imageSmoothingQuality = 'high';

    const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
    const video = new M.CanvasSource(out, { codec: 'avc', quality: M.QUALITY_HIGH });
    output.addVideoTrack(video, { frameRate: 30 });
    let audio = null;
    if (noSound) sound = null;
    else if (sound || (audioTrack && await audioTrack.canDecode())) {
      audio = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
      output.addAudioTrack(audio);
    }
    await output.start();

    const frames = new M.VideoSampleSink(videoTrack);
    const own = audio && !sound ? new M.AudioSampleSink(audioTrack) : null;
    const total = edit.outputDuration;
    let lastVideo = -1, lastAudioEnd = 0;
    for (const k of edit.kept) {
      // In windows of 2 seconds, picture then its sound, so the file is written as it goes.
      for (let a = k.start; a < k.end; a += 2) {
        const b = Math.min(k.end, a + 2);
        for await (const s of frames.samples(a, b)) {
          const t = s.timestamp;
          if (t < a - 1e-6 || t >= b) { s.close(); continue; }
          baseCtx.clearRect(0, 0, W, H);
          s.draw(baseCtx, 0, 0, W, H);
          const duration = s.duration || 1 / 30;
          s.close();
          const outT = k.out + (t - k.start);
          if (outT <= lastVideo) continue;
          compose(compCtx, base, edit.marks, t);
          outCtx.drawImage(comp, 0, 0, size.width, size.height);
          await video.add(outT, duration);
          lastVideo = outT;
          onProgress(Math.min(1, outT / total));
        }
        if (sound) await addSound(M, audio, sound, k.out + (a - k.start), k.out + (b - k.start));
        if (own) {
          for await (const s of own.samples(a, b)) {
            const t = s.timestamp, end = t + s.duration;
            // A sound sample straddling a window's edge goes in once: with the window it starts in (or, at the start
            // of a kept stretch, the first window it reaches into).
            const inWindow = a === k.start ? end > a && t < b : t >= a && t < b;
            const outT = Math.max(0, k.out + (t - k.start));
            if (!inWindow || outT < lastAudioEnd - 0.005) { s.close(); continue; }
            s.setTimestamp(outT);
            await audio.add(s);
            lastAudioEnd = outT + s.duration;
            s.close();
          }
        }
      }
    }
    video.close();
    audio?.close();
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'video/mp4' });
  } finally {
    input.dispose?.();
  }
}

/**
 * Saves an edited GIF recording that has sound now (a narration) as an MP4: a GIF can't hold sound. `frames` from
 * decodeGif, `sound` from narration.js soundTrack. Resolves to a Blob.
 */
export async function exportGifAsVideo(frames, edit, sound, { half = false, onProgress = () => {} } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const W = frames[0].image.width, H = frames[0].image.height;
  const size = outputSize(W, H, half);
  const base = new OffscreenCanvas(W, H), baseCtx = base.getContext('2d');
  const comp = new OffscreenCanvas(W, H), compCtx = comp.getContext('2d');
  const out = new OffscreenCanvas(size.width, size.height), outCtx = out.getContext('2d', { alpha: false });
  outCtx.imageSmoothingQuality = 'high';
  const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
  const video = new M.CanvasSource(out, { codec: 'avc', quality: M.QUALITY_HIGH });
  output.addVideoTrack(video, { frameRate: 30 });
  const audio = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
  output.addAudioTrack(audio);
  await output.start();
  const total = edit.outputDuration;
  const changes = [...new Set(edit.marks.flatMap(m => [m.start, m.end]))].sort((a, b) => a - b);
  let soundDone = 0;
  for (const f of frames) {
    const fs = f.start, fe = f.start + f.duration;
    baseCtx.fillStyle = '#000';
    baseCtx.fillRect(0, 0, W, H);
    baseCtx.drawImage(f.image, 0, 0);
    for (const k of edit.kept) {
      const a = Math.max(fs, k.start), b = Math.min(fe, k.end);
      if (b - a < 0.001) continue;
      const cuts = [a, ...changes.filter(c => c > a && c < b), b];
      for (let i = 0; i + 1 < cuts.length; i++) {
        if (cuts[i + 1] - cuts[i] < 0.001) continue;
        compose(compCtx, base, edit.marks, cuts[i]);
        outCtx.drawImage(comp, 0, 0, size.width, size.height);
        const outT = k.out + (cuts[i] - k.start), outEnd = k.out + (cuts[i + 1] - k.start);
        await video.add(outT, outEnd - outT);
        // the sound alongside, up to where the picture has got to
        if (outEnd > soundDone) { await addSound(M, audio, sound, soundDone, outEnd); soundDone = outEnd; }
        onProgress(Math.min(1, outEnd / total));
      }
    }
    await tick();
  }
  if (soundDone < total) await addSound(M, audio, sound, soundDone, total);
  video.close();
  audio.close();
  await output.finalize();
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

/**
 * A recording (MP4 or WebM) as an animated GIF, without sound: for apps that take a GIF dragged out of a browser but
 * not a video (Slack's desktop app). `fps` frames a second, at most `maxWidth` wide. Resolves to a Blob.
 */
export async function videoToGif(blob, { fps = 10, maxWidth = 800, onProgress = () => {} } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  let gif = null;
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('the recording has no picture');
    const W = await track.getDisplayWidth(), H = await track.getDisplayHeight();
    const k = Math.min(1, maxWidth / W);
    const w = Math.max(2, Math.round(W * k)), h = Math.max(2, Math.round(H * k));
    const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    gif = gifWriter(w, h);
    const duration = await track.computeDuration();
    const step = 1 / fps;
    let next = 0, held = null;
    // Decoded in software when the browser can: its frames are then in ordinary memory, and yuv.js reads each one
    // there about twice as fast as drawing it on a canvas, which sends it to the graphics card and back (#19).
    const config = await track.getDecoderConfig().catch(() => null);
    const soft = !!config && typeof VideoDecoder === 'function' &&
      !!(await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-software' }).catch(() => null))?.supported;
    const read = yuvReader(w, h);
    const frames = new M.VideoSampleSink(track, soft ? { hardwareAcceleration: 'prefer-software' } : {});
    for await (const s of frames.samples()) {
      const t = s.timestamp;
      if (t + (s.duration || 0) < next) { s.close(); continue; }   // between the GIF's frames
      let data = null;
      if (soft && !s.rotation) {
        const vf = s.toVideoFrame();
        try { data = await read(vf); } catch { data = null; } finally { vf.close(); }
      }
      if (!data) { s.draw(ctx, 0, 0, w, h); data = ctx.getImageData(0, 0, w, h).data; }
      s.close();
      if (held !== null) await gif.add(held.data, Math.max(20, (t - held.t) * 1000));
      held = { data, t };
      next = t + step;
      onProgress(duration ? Math.min(1, t / duration) : 0);
      await tick();
    }
    if (held) await gif.add(held.data, Math.max(20, (duration - held.t) * 1000 || step * 1000));
    return await gif.finish();
  } finally {
    gif?.close();
    input.dispose?.();
  }
}

/**
 * Saves an edited sound recording (Record sound, wish #30) as an M4A: the kept stretches closed up, muted stretches
 * silent. `original` is the recording's own sound (narration.js decodeSound). Resolves to a Blob ('audio/mp4').
 */
export async function exportSound(edit, original, { onProgress = () => {}, sound = null } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
  const audio = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
  output.addAudioTrack(audio);
  await output.start();
  sound ??= soundTrack(edit, original);   // (or the one given: through the sound effects)
  const total = edit.outputDuration;
  // in 10-second pieces, so the progress moves and the page stays responsive
  for (let a = 0; a < total; a += 10) {
    await addSound(M, audio, sound, a, Math.min(total, a + 10));
    onProgress(Math.min(1, (a + 10) / total));
  }
  audio.close();
  await output.finalize();
  return new Blob([output.target.buffer], { type: 'audio/mp4' });
}

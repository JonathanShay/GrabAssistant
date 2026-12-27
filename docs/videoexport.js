// Saving an edited recording (as the desktop app does, src/VideoEdit.cs Export): the kept stretches, closed up, with
// each mark drawn on the frames it's shown for. An MP4 (or WebM) is read and written with Mediabunny (web/vendor,
// loaded only when saving); a GIF is read with the browser's own image decoder and written with GifEncoder.

import { GifEncoder } from './gif.js';
import { RATE } from './narration.js';
import { yuvReader } from './yuv.js';
import { isApart, mixGetsTopId } from './soundtracks.js';
import { findWebcam, Follower, rebuild as rebuildWebcam, changes as webcamChanges, drawnAt, swapInto, swappedAt } from './webcamedit.js';

const even = v => Math.max(2, Math.floor(v / 2) * 2);

/** The saved copy's size: the recording's, or half of it ("Half size", about a quarter of the file). */
export function outputSize(width, height, half) {
  return half ? { width: even(width / 2), height: even(height / 2) } : { width: even(width), height: even(height) };
}

/**
 * Draws `frame` (the recording's picture at source time `t`) with the marks shown then onto `comp`. Blur reads the
 * recording's own picture (`base`), never marks drawn over it, as on the desktop. `webcam`: where the webcam is drawn
 * now (webcamedit.js drawnAt, a Path2D), for a recording with it kept apart: marks under the webcam
 * (VideoMark.underWebcam) are kept out of it, so the webcam is over them.
 */
export function compose(compCtx, base, marks, t, webcam = null) {
  compCtx.drawImage(base, 0, 0);
  for (const vm of marks) {
    if (vm.mark.hidden || !vm.visibleAt(t)) continue;
    vm.mark.dropCache?.();
    compCtx.save();
    if (webcam && vm.underWebcam) {
      const outside = new Path2D();
      outside.rect(-4096, -4096, base.width + 8192, base.height + 8192);
      outside.addPath(webcam);
      compCtx.clip(outside, 'evenodd');
    }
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

/**
 * How the copy's sound is made when the edit changed it (muted stretches, a narration, a kept-apart recording's
 * levels), a window at a time: the recording's own sound tracks (`tracks`, Mediabunny's audio tracks; none for a GIF)
 * decoded only for the window being written, the narration (held already: it was recorded on the page) placed by its
 * segments. Nothing as long as the recording is held. null when there's no sound to make.
 * - A kept-apart recording (soundtracks.js): stereo; the microphone (or, narrated, the narration) in both channels at
 *   its level, the computer's sound as recorded at its; clipped at full scale.
 * - Narrated otherwise: the narration, mono. Else the recording's own sound (its first track), as many channels as it
 *   has (up to two).
 * - Muted stretches silent, whatever the levels.
 * Returns { channels, write(audioSource, a, b) }: the copy's sound from output time a to b, added to `audioSource`.
 */
async function soundPlan(M, tracks, edit) {
  const apart = isApart(tracks);
  const narrated = edit.narrated, n = edit.narration;
  const mic = apart ? tracks[1] : null, computer = apart ? tracks[2] : null;
  const own = !apart && !narrated && tracks.length ? tracks[0] : null;
  for (const t of [mic, computer, own]) if (t && !(await t.canDecode())) throw new Error('this browser can’t read the recording’s sound');
  if (!apart && !narrated && !own) return null;
  const channels = apart ? 2 : narrated ? 1 : Math.min(2, Math.max(1, own.numberOfChannels ?? 1));
  const sinks = new Map([mic, computer, own].filter(Boolean).map(t => [t, new M.AudioSampleSink(t)]));
  const clip = v => (v > 1 ? 1 : v < -1 ? -1 : v);

  /** Adds `track`'s sound from source time s0 to s1 into planes[c][off … off+len), times `gain`, as `want` channels
   *  (mono from stereo: the two averaged; stereo from mono: the same in both). */
  const decodeInto = async (track, s0, s1, planes, off, len, gain) => {
    if (gain === 0) return;
    let buf = null;
    for await (const smp of sinks.get(track).samples(s0, s1)) {
      const frames = smp.numberOfFrames, have = smp.numberOfChannels, sr = smp.sampleRate, ts = smp.timestamp;
      const from = Math.max(0, Math.ceil((ts - s0) * RATE)), to = Math.min(len, Math.ceil((ts + frames / sr - s0) * RATE));
      if (to > from) {
        const ps = [];
        for (let c = 0; c < have; c++) { buf = new Float32Array(frames); smp.copyTo(buf, { planeIndex: c, format: 'f32-planar' }); ps.push(buf); }
        for (let c = 0; c < planes.length; c++) {
          const dst = planes[c];
          for (let i = from; i < to; i++) {
            const j = Math.floor((s0 + i / RATE - ts) * sr);
            if (j < 0 || j >= frames) continue;
            const v = planes.length === 1 && have > 1 ? ps.reduce((a, p) => a + p[j], 0) / have : ps[Math.min(c, have - 1)][j];
            dst[off + i] += v * gain;
          }
        }
      }
      smp.close();
    }
  };
  /** The narration from source time s0 to s1 into every plane at off. */
  const narrationInto = (s0, s1, planes, off, len) => {
    for (const seg of n.segments) {
      const a = Math.max(s0, seg.start), b = Math.min(s1, seg.end);
      if (b <= a) continue;
      const d = off + Math.round((a - s0) * RATE), from = Math.round((seg.offset + (a - seg.start)) * n.rate);
      const cnt = Math.min(Math.round((b - a) * RATE), n.pcm.length - from, off + len - d);
      if (cnt <= 0 || from < 0) continue;
      for (const p of planes) for (let i = 0; i < cnt; i++) p[d + i] += n.pcm[from + i];
    }
  };

  return {
    channels,
    async write(audio, a, b) {
      const iA = Math.round(a * RATE), count = Math.round(b * RATE) - iA;
      if (count <= 0) return;
      const planes = Array.from({ length: channels }, () => new Float32Array(count));
      for (const k of edit.kept) {
        const kEnd = k.out + (k.end - k.start);
        const oa = Math.max(a, k.out), ob = Math.min(b, kEnd);
        if (ob <= oa) continue;
        const s0 = k.start + (oa - k.out), s1 = k.start + (ob - k.out);
        const off = Math.round(oa * RATE) - iA, len = Math.min(count - off, Math.round(ob * RATE) - Math.round(oa * RATE));
        if (len <= 0) continue;
        if (narrated) narrationInto(s0, s1, planes, off, len);
        if (apart) {
          if (!narrated) await decodeInto(mic, s0, s1, planes, off, len, edit.levels.mic);
          await decodeInto(computer, s0, s1, planes, off, len, edit.levels.computer);
        } else if (own) await decodeInto(own, s0, s1, planes, off, len, 1);
        for (const m of edit.muted) {
          const ma = Math.max(s0, m.start), mb = Math.min(s1, m.end);
          if (mb <= ma) continue;
          const z0 = off + Math.round((ma - s0) * RATE), z1 = Math.min(off + len, off + Math.round((mb - s0) * RATE));
          for (const p of planes) p.fill(0, z0, z1);
        }
      }
      const data = new Float32Array(count * channels);
      for (let i = 0, j = 0; i < count; i++) for (let c = 0; c < channels; c++, j++) data[j] = clip(planes[c][i]);
      const sample = new M.AudioSample({ data, format: 'f32', numberOfChannels: channels, sampleRate: RATE, timestamp: iA / RATE });
      await audio.add(sample);
      sample.close();
    },
  };
}

/**
 * Saves an edited MP4 (or WebM) as an MP4, through Mediabunny. Resolves to a Blob. When the edit changed the sound
 * (edit.soundChanged: mutes, a narration, a kept-apart recording's levels), the copy's sound is made from the edit
 * (soundPlan, a window at a time); otherwise the recording's own is copied. `noSound` (Remove sound) leaves the copy
 * with no sound track at all. `keepTracks`: every sound track kept as it is, flags and all (a copy made only to cover
 * sensitive text: a recording with the two sounds kept apart stays so), else one.
 * A recording with the webcam kept apart (issue #42) whose edit changes the webcam: each frame rebuilt from its three
 * video tracks (webcamedit.js), the webcam where the edit puts it; the copy has one video track, as the desktop apps'.
 */
export async function exportVideo(blob, edit, { half = false, onProgress = () => {}, noSound = false, keepTracks = false } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  let followers = null;
  try {
    // (a kept-apart webcam's recording: track 1 is the picture, tracks 2 and 3 what it's rebuilt from)
    // (found even when the edit leaves the webcam alone: the copy is then the first track, the composed picture, alone)
    const found = await findWebcam(blob);
    const webcam = found && (edit.webcamChanged || edit.marks.some(m => m.underWebcam)) ? found : null;
    const vids = found ? await input.getVideoTracks() : [];
    const videoTrack = found && vids.length === 3 ? vids[0] : await input.getPrimaryVideoTrack();
    if (!videoTrack) throw new Error('the recording has no picture');
    followers = webcam && vids.length === 3 ? { patch: new Follower(M, vids[1]), cam: new Follower(M, vids[2]) } : null;
    const allSound = await input.getAudioTracks();
    // (a kept-apart recording's own sound is its first track, the mix: its IDs are swapped, so not the "primary")
    const audioTrack = isApart(allSound) ? allSound[0] : await input.getPrimaryAudioTrack();
    const plan = !noSound && edit.soundChanged ? await soundPlan(M, allSound, edit) : null;
    const apart = keepTracks && !plan && !noSound && isApart(allSound);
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
    // each of the recording's own sound tracks copied: { sink, source, lastEnd } (one, or a kept-apart recording's three)
    const owns = [];
    if (noSound) { /* no sound track */ }
    else if (plan) {
      audio = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
      output.addAudioTrack(audio);
    } else if (apart) {
      for (const t of allSound) {
        if (!(await t.canDecode())) throw new Error('this browser can’t read one of the recording’s sound tracks');
        const source = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
        output.addAudioTrack(source, { disposition: { default: owns.length === 0 } });
        owns.push({ sink: new M.AudioSampleSink(t), source, lastEnd: 0 });
      }
    } else if (audioTrack && await audioTrack.canDecode()) {
      audio = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
      output.addAudioTrack(audio);
      owns.push({ sink: new M.AudioSampleSink(audioTrack), source: audio, lastEnd: 0 });
    }
    await output.start();

    const frames = new M.VideoSampleSink(videoTrack);
    const total = edit.outputDuration;
    let lastVideo = -1;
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
          let cam = null;
          if (followers && webcamChanges(webcam.placement, edit, t, W, H)) {
            const patch = await followers.patch.at(t);
            cam = await followers.cam.at(t);
            if (patch && cam) rebuildWebcam(baseCtx, W, H, webcam.placement, edit, t, patch, cam);
          }
          compose(compCtx, base, edit.marks, t, webcam ? drawnAt(webcam.placement, edit, t, W, H) : null);
          // swapped (2026-12-27): the camera the whole picture, the screen with its marks small in the corner
          if (followers && swappedAt(edit, t)) swapInto(compCtx, W, H, webcam.placement, edit, t, cam);
          outCtx.drawImage(comp, 0, 0, size.width, size.height);
          await video.add(outT, duration);
          lastVideo = outT;
          onProgress(Math.min(1, outT / total));
        }
        if (plan) await plan.write(audio, k.out + (a - k.start), k.out + (b - k.start));
        for (const own of owns) {
          for await (const s of own.sink.samples(a, b)) {
            const t = s.timestamp, end = t + s.duration;
            // A sound sample straddling a window's edge goes in once: with the window it starts in (or, at the start
            // of a kept stretch, the first window it reaches into).
            const inWindow = a === k.start ? end > a && t < b : t >= a && t < b;
            const outT = Math.max(0, k.out + (t - k.start));
            if (!inWindow || outT < own.lastEnd - 0.005) { s.close(); continue; }
            s.setTimestamp(outT);
            await own.source.add(s);
            own.lastEnd = outT + s.duration;
            s.close();
          }
        }
      }
    }
    video.close();
    audio?.close();
    for (const own of owns) if (own.source !== audio) own.source.close();
    await output.finalize();
    const bytes = new Uint8Array(output.target.buffer);
    if (apart) mixGetsTopId(bytes);   // (the mix gets the highest track ID: Windows' players play that one)
    return new Blob([bytes], { type: 'video/mp4' });
  } finally {
    followers?.patch.dispose(); followers?.cam.dispose();
    input.dispose?.();
  }
}

/**
 * Saves an edited GIF recording that has sound now (a narration) as an MP4: a GIF can't hold sound. `frames` from
 * decodeGif; the sound made from the edit (soundPlan: the narration, muted stretches silent). Resolves to a Blob.
 */
export async function exportGifAsVideo(frames, edit, { half = false, onProgress = () => {} } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const plan = await soundPlan(M, [], edit);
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
        if (outEnd > soundDone) { await plan.write(audio, soundDone, outEnd); soundDone = outEnd; }
        onProgress(Math.min(1, outEnd / total));
      }
    }
    await tick();
  }
  if (soundDone < total) await plan.write(audio, soundDone, total);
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
 * silent, a narration in its place; read from `blob` a window at a time (soundPlan). Resolves to a Blob ('audio/mp4').
 */
export async function exportSound(blob, edit, { onProgress = () => {} } = {}) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  try {
    const plan = await soundPlan(M, await input.getAudioTracks(), edit);
    if (!plan) throw new Error('the recording has no sound to save');
    const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
    const audio = new M.AudioSampleSource({ codec: 'aac', quality: M.QUALITY_MEDIUM });
    output.addAudioTrack(audio);
    await output.start();
    const total = edit.outputDuration;
    // in 10-second pieces, so the progress moves and the page stays responsive
    for (let a = 0; a < total; a += 10) {
      await plan.write(audio, a, Math.min(total, a + 10));
      onProgress(Math.min(1, (a + 10) / total));
    }
    audio.close();
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'audio/mp4' });
  } finally {
    input.dispose?.();
  }
}

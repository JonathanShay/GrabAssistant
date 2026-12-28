// Recording an area of a shared screen, window or tab, as the desktop app does (src/Recorder.cs): with the microphone
// on, an MP4 with narration (up to 10 minutes); off, a silent animated GIF (up to 2 minutes). With the computer's sound
// (issue #36) it's an MP4 too; with both, the two mixed and each kept apart as well (three sound tracks, as the desktop
// apps': soundtracks.js; where the browser can't make the file in the worker, MediaRecorder's has only the mix). Frames are cropped to
// the area as they arrive, which keeps working while this tab is in the background (the usual case: the person is
// in the window being recorded). Markers can be dropped while it runs.

import { pickVideoConfig, startLiveWorker } from './livefile.js';

/** Frames a second and the longest recording, by the area's size (the desktop app's choices). */
export function settingsFor(width, height, narrated) {
  const px = width * height;
  return narrated
    ? { fps: px > 4_000_000 ? 15 : px > 2_100_000 ? 24 : 30, limitMs: 10 * 60 * 1000 }
    : { fps: px > 4_000_000 ? 8 : px > 1_500_000 ? 12 : 15, limitMs: 2 * 60 * 1000 };
}

/** The MP4 (or, failing that, WebM) format this browser records, with sound. */
function videoType() {
  for (const t of ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'])
    if (MediaRecorder.isTypeSupported(t)) return t;
  return '';
}

/** Whether this browser can record the way this needs (cropping frames as they arrive). */
export const canRecord = typeof MediaStreamTrackProcessor === 'function' && typeof MediaStreamTrackGenerator === 'function'
  && typeof VideoFrame === 'function' && typeof MediaRecorder === 'function';

/** The microphone, or null with the reason it couldn't be opened. */
export async function openMicrophone() {
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: true }), error: null };
  } catch (e) {
    return { stream: null, error: e?.message || String(e) };
  }
}

/**
 * The camera (Record the webcam, issue #42): `id` the one chosen (a deviceId), else the first; 1280x720 asked for.
 * { stream, error }: null with the reason it couldn't be opened.
 */
export async function openCamera(id = null) {
  const want = { width: { ideal: 1280 }, height: { ideal: 720 } };
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ video: id ? { ...want, deviceId: { exact: id } } : want }), error: null };
  } catch (e) {
    if (id) return openCamera(null);   // (the one chosen isn't connected: the first)
    return { stream: null, error: e?.message || String(e) };
  }
}

/**
 * Starts recording `area` ({x, y, w, h} in the shared picture's pixels) of `stream` (from getDisplayMedia). With `mic`
 * (a getUserMedia stream) or `computer` (the shared stream's sound track) it's an MP4 with that sound (both: mixed),
 * otherwise a GIF. `onUpdate(state)` is called a few times a second
 * ({ elapsedMs, limitMs, level, muted, silent, markers }); `onEnd()` when it stops by itself (the limit, or sharing
 * stopped from the browser). Returns { marker(), stop(onProgress) → Promise<result> }; the result is
 * { blob, type, ext, width, height, durationMs, markers, thumbs, covered? } (covered: with `cover` ({ off }: Hide
 * sensitive text on every recording), a narrated one is read and covered at Stop, before the file is made, with
 * onProgress(0..1) as it is: { spans, thumbsCovered } what was, or { again: true } when it couldn't be and must be covered
 * the slow way; markers in seconds; thumbs, for a narrated one,
 * [{ t, image }]: small pictures of it along the way, for the editor's strip).
 *
 * `webcam` ({ stream (openCamera's), shape 'circle' or 'rectangle', corner: webcamlayout.js's CORNERS }): the webcam
 * drawn into the recording and kept apart (three video tracks and where it was: webcamlayout.js), which makes it an MP4
 * even without sound. Only where the recording is made in the worker (else the result says webcamSkipped). With
 * `cover`, the screen alone is read (the part under the webcam put back), and the boxes go under the webcam on the
 * recording and into the part of the screen under it (liveworker.js, postcover.js), as the desktop apps. The result
 * says webcam: true when it's in. `moveWebcam(corner)` moves it while recording.
 */
export function startRecording({ stream, area, mic = null, computer = null, cover = null, webcam = null, alone = false, onUpdate = () => {}, onEnd = () => {} }) {
  const source = stream.getVideoTracks()[0];
  const camTrack = webcam?.stream?.getVideoTracks()[0] ?? null;
  const camera = camTrack ? { track: camTrack, shape: webcam.shape === 'rectangle' ? 'rectangle' : 'circle', corner: webcam.corner ?? 'bottomRight' } : null;
  let webcamIn = false, webcamWhy = null;   // (why the webcam couldn't be kept, when it couldn't: in the result)
  // The sound: the microphone, the computer's, or both mixed into one track (Web Audio: for the meter, and the file
  // MediaRecorder makes where the worker can't; the worker takes the two apart, livefile.js).
  let mixCtx = null, soundTrack = mic?.getAudioTracks()[0] ?? computer ?? null;
  if (mic && computer) {
    mixCtx = new AudioContext();
    const out = mixCtx.createMediaStreamDestination();
    mixCtx.createMediaStreamSource(mic).connect(out);
    mixCtx.createMediaStreamSource(new MediaStream([computer])).connect(out);
    soundTrack = out.stream.getAudioTracks()[0];
  }
  // (an MP4: with sound, or the webcam, even where it's left out; Record webcam (`alone`: the camera's own pictures as
  // the stream) always, as the desktop apps')
  const narrated = !!soundTrack || !!camTrack || alone;
  // H.264 (and cropping a 4:2:0 frame) wants even sizes and offsets.
  const even = v => Math.max(2, Math.floor(v / 2) * 2);
  const crop = { x: Math.floor(area.x / 2) * 2, y: Math.floor(area.y / 2) * 2, width: even(area.w), height: even(area.h) };
  const { fps, limitMs } = settingsFor(crop.width, crop.height, narrated);
  const frameGapUs = 1e6 / fps;
  const markers = [];
  const startedAt = performance.now();
  let stopping = null, ended = false, lastFrameUs = -Infinity;

  // ---- where the frames go
  let generator = null, writer = null, mediaRecorder = null, chunks = [], gifWorker = null, gifDone = null;
  // Frames sent to the GIF worker and not yet taken. A big area's frames take the worker a while each (5126 × 2420:
  // a second or more), so they'd pile up held open, the stop waiting for all of them. At most one waits; a frame that
  // comes while one does is let go, and the one before shows for longer (the GIF keeps each frame's own time).
  let gifWaiting = 0;
  // A narrated recording is made in a worker, written as it's made by the browser's own encoders (livefile.js,
  // liveworker.js): Stop is then ready in a fraction of a second, whatever the size. Where this browser can't encode
  // it, MediaRecorder records it here (as before).
  let live = null, liveSize = null;
  const startMediaRecorder = () => {
    generator = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = generator.writable.getWriter();
    const type = videoType();
    // A keyframe every second (as the Mac app writes them): left to itself the browser made one every few seconds, or one
    // in a whole minute of a still screen, and every seek in the editor decoded everything since the last one.
    // (Browsers that don't know the option leave it out.)
    mediaRecorder = new MediaRecorder(new MediaStream([generator, soundTrack].filter(Boolean)),
      { ...(type ? { mimeType: type } : {}), videoKeyFrameIntervalDuration: 1000 });
    mediaRecorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    mediaRecorder.start(1000);
  };
  // (which way it's made is known in a moment: until then no frame is taken)
  const decided = (narrated ? pickVideoConfig(crop.width, crop.height, fps).catch(() => null) : Promise.resolve(null)).then(async config => {
    if (stopping) return;
    if (config) {
      try {
        // (the microphone and the computer's sound each on its own: with both, the file keeps them apart as well as mixed)
        live = await startLiveWorker({ track: source, micTrack: mic?.getAudioTracks()[0] ?? null, computerTrack: computer, crop, fps, config, cover, thumbH: THUMB_H, webcam: camera });
        liveSize = { width: config.width, height: config.height };
        webcamIn = !!camera;
        return;
      } catch (e) { live = null; webcamWhy = e?.message || String(e); }   // (it couldn't start here: recorded as before)
      // (the webcam couldn't be kept that way: recorded without it)
      if (camera && !stopping) {
        try {
          live = await startLiveWorker({ track: source, micTrack: mic?.getAudioTracks()[0] ?? null, computerTrack: computer, crop, fps, config, cover, thumbH: THUMB_H });
          liveSize = { width: config.width, height: config.height };
          return;
        } catch { live = null; }
      }
      if (stopping) return;
    }
    if (narrated) startMediaRecorder();
    takeFrames();
  });
  if (!narrated) {
    // The GIF is encoded in a worker, so the page stays smooth. Made from a small module (not a file of its own) so it
    // also runs on any page that embeds Grab Assistant.
    const gifUrl = new URL('./gif.js', import.meta.url).href;
    const src = `import { GifEncoder } from ${JSON.stringify(gifUrl)};
let enc = null, canvas, ctx, held = null;
function add(frame, delay) {
  if (!enc) { enc = new GifEncoder(frame.w, frame.h); canvas = new OffscreenCanvas(frame.w, frame.h); ctx = canvas.getContext('2d', { willReadFrequently: true }); }
  ctx.drawImage(frame.image, 0, 0, frame.w, frame.h);
  frame.image.close();
  enc.addFrame(ctx.getImageData(0, 0, frame.w, frame.h).data, delay);
}
onmessage = e => {
  const m = e.data;
  if (m.type === 'frame') {
    if (held) add(held, Math.max(20, (m.t - held.t) / 1000));
    held = m;
    postMessage({ type: 'took' });
  } else if (m.type === 'finish') {
    // the last frame shows until Stop (m.endT, on the frames' clock), not just a frame's time: a big area's frames come
    // late, and the last one taken was made a while before Stop
    if (held) add(held, Math.max(1000 / ${fps}, (m.endT - held.t) / 1000));
    postMessage({ type: 'done', blob: enc ? enc.finish() : null, frames: enc ? enc.framesWritten : 0 });
  }
};`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    gifWorker = new Worker(url, { type: 'module' });
    URL.revokeObjectURL(url);
    gifDone = new Promise(resolve => {
      gifWorker.onmessage = e => {
        if (e.data.type === 'took') gifWaiting = Math.max(0, gifWaiting - 1);
        else if (e.data.type === 'done') resolve(e.data.blob);
      };
      gifWorker.onerror = e => resolve(null);
    });
  }

  // ---- the frames: cropped as they arrive, at most `fps` a second
  const cropCanvas = new OffscreenCanvas(crop.width, crop.height);
  const cropCtx = cropCanvas.getContext('2d', { alpha: false });
  // A small copy now and then, for the editor's strip of thumbnails: made from the frames on their way to the file, it's
  // ready the moment recording stops. (Made afterwards it meant seeking along the file, and a browser's recording has
  // few keyframes, so each seek decoded everything since the start: seconds for a long one.) Every half second, until
  // there are THUMB_MAX; then every other one goes and they're kept half as often. (A GIF's frames are all in memory.)
  const thumbs = [], THUMB_MAX = 120, THUMB_H = 120;
  let thumbGap = 0.5, nextThumb = 0, firstUs = null;
  const thumbW = Math.max(2, Math.round(THUMB_H * crop.width / crop.height));
  const thumbCanvas = narrated ? new OffscreenCanvas(thumbW, THUMB_H) : null;
  const thumbCtx = thumbCanvas?.getContext('2d', { alpha: false });
  // (made in the worker for a recording made there: liveworker.js)
  const keepThumb = (t, from) => {
    firstUs ??= t;
    const at = (t - firstUs) / 1e6;
    if (at + 1e-6 < nextThumb) return;
    try {
      thumbCtx.drawImage(from, 0, 0, thumbW, THUMB_H);
      thumbs.push({ t: at, image: thumbCanvas.transferToImageBitmap() });
    } catch { return; }
    if (thumbs.length > THUMB_MAX) {
      const kept = thumbs.filter((th, i) => i % 2 === 0 || (th.image.close(), false));
      thumbs.length = 0; thumbs.push(...kept);
      thumbGap *= 2;
    }
    nextThumb = thumbs.at(-1).t + thumbGap;
  };
  // When the first frame came (on this page's clock, and its own timestamp): Stop on the frames' clock, for the GIF's
  // last frame.
  let firstWall = null, firstStamp = null;
  // The frames on this page (a GIF, or MediaRecorder's MP4): cropped onto a canvas as they come.
  let reader = null;
  const takeFrames = () => (async () => {
    reader = new MediaStreamTrackProcessor({ track: source }).readable.getReader();
    try {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done || stopping) { frame?.close(); break; }
        const t = frame.timestamp;
        if (firstWall === null) { firstWall = performance.now(); firstStamp = t; }
        if (t - lastFrameUs < frameGapUs * 0.9) { frame.close(); continue; }
        lastFrameUs = t;
        // Cropped by copying the area onto a canvas the area's size. (Marking the area as the frame's visibleRect
        // instead records black frames: the browser's encoder doesn't honor it.)
        let cropped;
        try {
          cropCtx.drawImage(frame, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
          cropped = new VideoFrame(cropCanvas, { timestamp: t });
        } catch { cropped = null; }
        frame.close();
        if (!cropped) continue;
        if (thumbCtx) keepThumb(t, cropCanvas);
        if (writer) await writer.write(cropped);
        else if (gifWaiting > 1) cropped.close();   // (the worker is behind: see gifWaiting)
        else { gifWaiting++; gifWorker.postMessage({ type: 'frame', image: cropped, t, w: crop.width, h: crop.height }, [cropped]); }
      }
    } catch { /* the stream ended */ }
  })();

  // ---- the sound: how loud (what's recorded); the microphone muted, or nothing but silence from it (a muted or blocked
  // microphone sends pure zeros)
  let audioCtx = null, analyser = null, samples = null, micAnalyser = null, micSamples = null, lastSound = performance.now();
  const micTrack = mic?.getAudioTracks()[0];
  if (soundTrack) {
    audioCtx = new AudioContext();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    audioCtx.createMediaStreamSource(new MediaStream([soundTrack])).connect(analyser);
    samples = new Float32Array(analyser.fftSize);
    if (mic && computer) {
      micAnalyser = audioCtx.createAnalyser();
      micAnalyser.fftSize = 2048;
      audioCtx.createMediaStreamSource(mic).connect(micAnalyser);
      micSamples = new Float32Array(micAnalyser.fftSize);
    }
  }
  const state = () => {
    let level = 0;
    if (analyser) {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0, any = false;
      for (const s of samples) { sum += s * s; if (s !== 0) any = true; }
      level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
      // (silence from the microphone itself, not the mix: the computer's sound would hide it)
      if (micAnalyser) {
        micAnalyser.getFloatTimeDomainData(micSamples);
        any = micSamples.some(s => s !== 0);
      }
      if (any) lastSound = performance.now();
    }
    return {
      elapsedMs: performance.now() - startedAt, limitMs, narrated, level,
      muted: !!micTrack && (micTrack.muted || !micTrack.enabled),
      silent: !!mic && performance.now() - lastSound > 2000,
      markers: markers.length,
    };
  };
  const tick = setInterval(() => {
    const s = state();
    onUpdate(s);
    if (s.elapsedMs >= limitMs) { ended = true; onEnd(); }
  }, 100);
  const onSourceEnded = () => { ended = true; onEnd(); };
  source.addEventListener('ended', onSourceEnded);

  async function stop(onProgress = () => {}) {
    if (stopping) return stopping;
    stopping = (async () => {
      clearInterval(tick);
      source.removeEventListener('ended', onSourceEnded);
      const durationMs = performance.now() - startedAt;
      const endT = firstWall === null ? 0 : firstStamp + (performance.now() - firstWall) * 1000;   // (Stop, on the frames' clock)
      // (performance marks, "ga:…": how long Stop takes, step by step, for the tests and the browser's profiler)
      performance.mark('ga:stop');
      await decided;
      let blob, type, ext, size = { width: crop.width, height: crop.height }, covered = null, liveStats = null;
      if (live) {
        // the worker: its last frames, the file, what was covered, the strip's thumbnails
        const made = await live.stop(onProgress);
        for (const t of stream.getTracks()) t.stop();
        blob = made.blob;
        thumbs.push(...made.thumbs);
        // (hidden as it recorded: what was covered; or, if it couldn't be done that way, to be covered after Stop)
        if (cover) covered = made.needsCover ? { again: true } : { spans: made.spans, thumbsCovered: !!made.thumbsCovered };
        liveStats = made.stats;
        performance.mark('ga:stop:file-made', { detail: made.stats });   // (its counters, for the tests)
        type = 'video/mp4';
        ext = 'mp4';
        size = liveSize;
      } else if (mediaRecorder) {
        try { await reader?.cancel(); } catch { /* already done */ }
        for (const t of stream.getTracks()) t.stop();
        const done = new Promise(r => { mediaRecorder.onstop = r; });
        mediaRecorder.stop();
        await done;
        try { await writer.close(); } catch { /* closed */ }
        type = (mediaRecorder.mimeType || 'video/mp4').split(';')[0];
        ext = type.includes('webm') ? 'webm' : 'mp4';
        blob = new Blob(chunks, { type });
      } else {
        try { await reader?.cancel(); } catch { /* already done */ }
        for (const t of stream.getTracks()) t.stop();
        gifWorker.postMessage({ type: 'finish', endT });
        blob = await gifDone;
        gifWorker.terminate();
        type = 'image/gif';
        ext = 'gif';
      }
      for (const t of mic?.getTracks() ?? []) t.stop();
      for (const t of webcam?.stream?.getTracks() ?? []) t.stop();
      computer?.stop();
      audioCtx?.close();
      mixCtx?.close();
      return { blob, type, ext, ...size, durationMs, markers: [...markers], thumbs, ...(liveStats ? { live: liveStats } : {}), ...(covered ? { covered } : {}),
        ...(webcamIn ? { webcam: true } : {}), ...(camTrack && !webcamIn ? { webcamSkipped: true, ...(webcamWhy ? { webcamWhy } : {}) } : {}), ...(alone ? { cameraAlone: true } : {}) };
    })();
    return stopping;
  }

  return {
    get ended() { return ended; },
    /** Drops a marker now (seconds into the recording). */
    marker() { markers.push(Math.round((performance.now() - startedAt) / 100) / 10); onUpdate(state()); },
    /** The webcam to another corner from now. */
    moveWebcam(corner) { if (webcamIn) live?.moveWebcam(corner); },
    stop,
  };
}

// ---------------------------------------------------------------- sound only (wish #30)

/** The longest sound recording: an hour (AAC at about 16 KB a second: under 60 MB). */
export const SOUND_LIMIT_MS = 60 * 60 * 1000;

/** The format this browser records sound alone in: an M4A (AAC in MP4) where it can, otherwise WebM (Opus). */
function soundType() {
  for (const t of ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'])
    if (MediaRecorder.isTypeSupported(t)) return t;
  return '';
}

/** Whether this browser can record sound alone. */
export const canRecordSound = typeof MediaRecorder === 'function' && !!navigator.mediaDevices?.getUserMedia;

/**
 * Records the microphone alone (Record Sound): no screen, no area. `onUpdate(state)` about 20 times a second
 * ({ elapsedMs, limitMs, level, muted, silent, markers }), so the bar's wave moves smoothly; `onEnd()` when it stops by
 * itself (the hour is up, or the microphone went away). Returns { marker(), stop() → Promise<result> }; the result is
 * { blob, type, ext ('m4a' or 'webm'), durationMs, markers, sound: true }.
 */
export function startSoundRecording({ mic, onUpdate = () => {}, onEnd = () => {} }) {
  const markers = [];
  const startedAt = performance.now();
  const limitMs = SOUND_LIMIT_MS;
  let stopping = null, ended = false;
  const type = soundType();
  const mediaRecorder = new MediaRecorder(new MediaStream(mic.getAudioTracks()), type ? { mimeType: type } : undefined);
  const chunks = [];
  mediaRecorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  mediaRecorder.start(1000);

  const audioCtx = new AudioContext();
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  audioCtx.createMediaStreamSource(mic).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let lastSound = performance.now();
  const micTrack = mic.getAudioTracks()[0];
  const state = () => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0, any = false;
    for (const s of samples) { sum += s * s; if (s !== 0) any = true; }
    if (any) lastSound = performance.now();
    return {
      elapsedMs: performance.now() - startedAt, limitMs, sound: true,
      level: Math.min(1, Math.sqrt(sum / samples.length) * 4),
      muted: !!micTrack && (micTrack.muted || !micTrack.enabled),
      silent: performance.now() - lastSound > 2000,
      markers: markers.length,
    };
  };
  const tick = setInterval(() => {
    const s = state();
    onUpdate(s);
    if (s.elapsedMs >= limitMs) { ended = true; onEnd(); }
  }, 50);
  const onTrackEnded = () => { ended = true; onEnd(); };
  micTrack?.addEventListener('ended', onTrackEnded);

  async function stop(onProgress = () => {}) {
    if (stopping) return stopping;
    stopping = (async () => {
      clearInterval(tick);
      micTrack?.removeEventListener('ended', onTrackEnded);
      const durationMs = performance.now() - startedAt;
      const done = new Promise(r => { mediaRecorder.onstop = r; });
      mediaRecorder.stop();
      await done;
      for (const t of mic.getTracks()) t.stop();
      audioCtx.close();
      const recorded = (mediaRecorder.mimeType || 'audio/mp4').split(';')[0];
      const ext = recorded.includes('webm') ? 'webm' : 'm4a';
      const blob = new Blob(chunks, { type: recorded });
      return { blob, type: recorded, ext, durationMs, markers: [...markers], sound: true };
    })();
    return stopping;
  }

  return {
    get ended() { return ended; },
    marker() { markers.push(Math.round((performance.now() - startedAt) / 100) / 10); onUpdate(state()); },
    stop,
  };
}

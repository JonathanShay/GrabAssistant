// Recording an area of a shared screen, window or tab, as the desktop app does (src/Recorder.cs): with the microphone
// on, an MP4 with narration (up to 10 minutes); off, a silent animated GIF (up to 2 minutes). Frames are cropped to
// the area as they arrive, which keeps working while this tab is in the background (the usual case: the person is
// in the window being recorded). Markers can be dropped while it runs.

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
 * Starts recording `area` ({x, y, w, h} in the shared picture's pixels) of `stream` (from getDisplayMedia). With `mic`
 * (a getUserMedia stream) it's an MP4 with narration, otherwise a GIF. `onUpdate(state)` is called a few times a second
 * ({ elapsedMs, limitMs, level, muted, silent, markers }); `onEnd()` when it stops by itself (the limit, or sharing
 * stopped from the browser). Returns { marker(), stop() → Promise<result> }; the result is
 * { blob, type, ext, width, height, durationMs, markers } (markers in seconds).
 */
export function startRecording({ stream, area, mic = null, onUpdate = () => {}, onEnd = () => {} }) {
  const source = stream.getVideoTracks()[0];
  const narrated = !!mic;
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
  if (narrated) {
    generator = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = generator.writable.getWriter();
    const type = videoType();
    mediaRecorder = new MediaRecorder(new MediaStream([generator, ...mic.getAudioTracks()]), type ? { mimeType: type } : undefined);
    mediaRecorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    mediaRecorder.start(1000);
  } else {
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
  } else if (m.type === 'finish') {
    if (held) add(held, 1000 / ${fps});
    postMessage({ type: 'done', blob: enc ? enc.finish() : null, frames: enc ? enc.framesWritten : 0 });
  }
};`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    gifWorker = new Worker(url, { type: 'module' });
    URL.revokeObjectURL(url);
    gifDone = new Promise(resolve => {
      gifWorker.onmessage = e => { if (e.data.type === 'done') resolve(e.data.blob); };
      gifWorker.onerror = e => resolve(null);
    });
  }

  // ---- the frames: cropped as they arrive, at most `fps` a second
  const cropCanvas = new OffscreenCanvas(crop.width, crop.height);
  const cropCtx = cropCanvas.getContext('2d', { alpha: false });
  const processor = new MediaStreamTrackProcessor({ track: source });
  const reader = processor.readable.getReader();
  (async () => {
    try {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done || stopping) { frame?.close(); break; }
        const t = frame.timestamp;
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
        if (writer) await writer.write(cropped);
        else gifWorker.postMessage({ type: 'frame', image: cropped, t, w: crop.width, h: crop.height }, [cropped]);
      }
    } catch { /* the stream ended */ }
  })();

  // ---- the microphone: how loud, muted, or nothing but silence (a muted or blocked microphone sends pure zeros)
  let audioCtx = null, analyser = null, samples = null, lastSound = performance.now();
  const micTrack = mic?.getAudioTracks()[0];
  if (mic) {
    audioCtx = new AudioContext();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    audioCtx.createMediaStreamSource(mic).connect(analyser);
    samples = new Float32Array(analyser.fftSize);
  }
  const state = () => {
    let level = 0;
    if (analyser) {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0, any = false;
      for (const s of samples) { sum += s * s; if (s !== 0) any = true; }
      if (any) lastSound = performance.now();
      level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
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

  async function stop() {
    if (stopping) return stopping;
    stopping = (async () => {
      clearInterval(tick);
      source.removeEventListener('ended', onSourceEnded);
      const durationMs = performance.now() - startedAt;
      try { await reader.cancel(); } catch { /* already done */ }
      for (const t of stream.getTracks()) t.stop();
      let blob, type, ext;
      if (mediaRecorder) {
        const done = new Promise(r => { mediaRecorder.onstop = r; });
        mediaRecorder.stop();
        await done;
        try { await writer.close(); } catch { /* closed */ }
        type = (mediaRecorder.mimeType || 'video/mp4').split(';')[0];
        ext = type.includes('webm') ? 'webm' : 'mp4';
        blob = new Blob(chunks, { type });
      } else {
        gifWorker.postMessage({ type: 'finish' });
        blob = await gifDone;
        gifWorker.terminate();
        type = 'image/gif';
        ext = 'gif';
      }
      for (const t of mic?.getTracks() ?? []) t.stop();
      audioCtx?.close();
      return { blob, type, ext, width: crop.width, height: crop.height, durationMs, markers: [...markers] };
    })();
    return stopping;
  }

  return {
    get ended() { return ended; },
    /** Drops a marker now (seconds into the recording). */
    marker() { markers.push(Math.round((performance.now() - startedAt) / 100) / 10); onUpdate(state()); },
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

  async function stop() {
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

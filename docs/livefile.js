// A narrated recording written as it's made (recorder.js), in a worker of its own (liveworker.js): each frame straight
// into the browser's own video encoder (WebCodecs VideoEncoder, H.264, hardware first), the microphone into its audio
// encoder (AAC), and both into an MP4 by Mediabunny as they come. So when Stop is pressed only the last frame or two
// are still in the encoder: the file is ready in a fraction of a second, whatever the size. (In the worker, nothing the
// page does holds it up: the frames and the sound come to it straight from the browser.) This file chooses the
// encoder's settings and starts the worker.
//
// Why not MediaRecorder (as before): it takes every frame it's given and encodes in its own time, with no way to see
// how far behind it is. Its H.264 encoder can't take an area wider than 4096 (no H.264 level here does, hardware or
// software: measured 2026-12-12 on Edge, Intel UHD graphics), so a 5088 × 2291 recording was encoded some slower way,
// fell minutes behind, and Stop sat at "Saving…" for over 6 minutes.
//
// - The area is cut out of the screen's frame by marking it on the frame (visibleRect): no copy. (MediaRecorder recorded
//   such frames black; the WebCodecs encoder honors it: decoded back, the area is exactly right.)
// - An area too big for H.264 is scaled down by the encoder to the biggest size it takes (5088 × 2290 → 4096 × 1844):
//   an H.264 MP4 plays everywhere a recording is shared, VP9 or AV1 in an MP4 doesn't.
// - At most two frames wait in the encoder; a frame that comes while it's that busy is skipped (the one before shows a
//   little longer). Measured: H.264 at 4096 × 1844 takes 25–29 frames a second here; a big recording runs at 15.
//
// Hide sensitive text on every recording: nothing is covered while it records (covering as it recorded, frames were
// read every half second and the boxes had to follow the page between reads in the time a frame allows; on a list
// scrolling at 400 px a second, a third to a half of the frames showed some of what was covered: measured 2026-12-12).
// The frames are held, and at Stop read and covered frame by frame before the file is made (postcover.js), the page
// showing how far along it is. A stretch encoded again must match the encoder's own (its parameter sets): if it
// doesn't, or anything fails, the recording says so (needsCover) and app.js covers it after Stop the slow way. Nothing
// is let out uncovered.

/** The sizes to try for an area of w × h: as it is, then scaled down (even sizes) to fit what H.264 encoders take. */
function sizesFor(w, h) {
  const even = v => Math.max(2, Math.round(v / 2) * 2);
  const out = [[even(w), even(h)]];
  for (const [mw, mh] of [[4096, 2304], [3840, 2160], [2560, 1440], [1920, 1080]]) {
    const k = Math.min(1, mw / w, mh / h);
    if (k < 1) out.push([even(w * k), even(h * k)]);
  }
  return out;
}

/**
 * The encoder settings for an area of w × h at fps, or null when this browser can't encode it (then MediaRecorder
 * records, as before). H.264 High, hardware first; the area's own size if it takes it, else the biggest scaled size.
 */
export async function pickVideoConfig(w, h, fps) {
  if (typeof VideoEncoder !== 'function') return null;
  for (const [width, height] of sizesFor(w, h)) {
    // (about 0.1 bit a pixel: screen text stays sharp; 4096 × 1844 at 15 fps is about 11 Mbit/s)
    const bitrate = Math.round(Math.min(40e6, Math.max(2e6, width * height * fps * 0.1)));
    for (const codec of ['avc1.640033', 'avc1.640034', 'avc1.4D4033'])
      for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
        const config = { codec, width, height, bitrate, framerate: fps, hardwareAcceleration, latencyMode: 'realtime', avc: { format: 'avc' } };
        try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* next */ }
      }
  }
  return null;
}

/**
 * Starts the worker the recording's made in (liveworker.js): `track` the shared screen's video track, `micTrack` the
 * microphone's (or null), `computerTrack` the computer's sound (the shared stream's, or null: issue #36; with both, the
 * file keeps them apart as well as mixed, as the desktop apps': soundtracks.js), `crop` the area in the screen's pixels, `config` from pickVideoConfig, `cover` ({ off }) to
 * hide sensitive text as it records (read in the worker), `thumbH` the strip's height.
 * Resolves to { stop(onProgress) → Promise<{ blob, spans, needsCover, thumbsCovered, stats, thumbs }> } once it's taking
 * frames. With `cover`, Stop reads and covers the recording before the file is made: onProgress(0..1) as it does.
 *
 * The screen's frames come to it as a stream (a MediaStreamTrackProcessor's, handed over: a track itself can't be,
 * in Edge 159). The microphone's sound comes from the browser's audio thread (an AudioWorklet), straight to the worker
 * by a channel of their own, so nothing on this page holds it up: through a stream handed over like the frames', with
 * this page busy, a 15 s recording kept 10 s of its sound (measured 2026-12-12).
 */
export async function startLiveWorker({ track, micTrack, computerTrack = null, crop, fps, config, cover = null, thumbH = 120, webcam = null }) {
  // (made from a small module, not a file of its own, so it also runs on a page that embeds Grab Assistant)
  const src = `import { run } from ${JSON.stringify(new URL('./liveworker.js', import.meta.url).href)}; run();`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const worker = new Worker(url, { type: 'module' });
  URL.revokeObjectURL(url);
  // (the default queue: given room for 3 frames, the screen's capture held more of its frames and slowed to a crawl,
  // 10 s of a 15 s recording, measured 2026-12-12)
  const video = new MediaStreamTrackProcessor({ track }).readable;
  // Record the webcam (issue #42; `webcam`: { track, shape, corner }): the camera's frames come to it as the screen's do,
  // and it draws the webcam into each frame and writes the two other tracks (liveworker.js)
  const camVideo = webcam ? new MediaStreamTrackProcessor({ track: webcam.track }).readable : null;
  const camSet = webcam?.track.getSettings?.() ?? {};
  const sound = micTrack || computerTrack ? await soundTap({ mic: micTrack, computer: computerTrack }) : null;
  let readyRes, readyRej, doneRes, doneRej;
  const ready = new Promise((a, b) => { readyRes = a; readyRej = b; });
  const done = new Promise((a, b) => { doneRes = a; doneRej = b; });
  ready.catch(() => {}); done.catch(() => {});
  const end = () => { worker.terminate(); sound?.close(); };
  let progress = () => {};
  worker.onmessage = e => {
    const m = e.data;
    if (m.type === 'ready') readyRes();
    else if (m.type === 'progress') progress(m.value);
    else if (m.type === 'done') { doneRes(m); end(); }
    else if (m.type === 'error') { const err = new Error(m.message); readyRej(err); doneRej(err); end(); }
  };
  worker.onerror = e => { const err = new Error(e.message || 'the recording worker failed'); readyRej(err); doneRej(err); end(); };
  const transfer = [video, ...(sound ? [sound.port] : []), ...(camVideo ? [camVideo] : [])];
  worker.postMessage({ type: 'start', video, sound: sound && { port: sound.port, sampleRate: sound.sampleRate, zeroMs: sound.zeroMs, layout: sound.layout },
    crop, fps, config, cover: cover && { off: cover.off ?? [] }, thumbH,
    // (track 3 as tall as the webcam's circle, not the camera's own size as the desktop apps record it since 2026-12-27:
    // at the camera's size (1280x720 on a 1280x800 area, Chrome's software encoder) the recording came out 7 frames and
    // one track (measured 2026-12-27, Windows agent). `cameraHeight` is there for when that's solved: camTrackSize.)
    webcam: camVideo && { video: camVideo, shape: webcam.shape, corner: webcam.corner, aspect: camSet.width > 0 && camSet.height > 0 ? camSet.width / camSet.height : 16 / 9,
      cameraHeight: 0 } }, transfer);
  await ready;
  return {
    stop(onProgress = () => {}) { progress = onProgress; worker.postMessage({ type: 'stop' }); return done; },
    /** The webcam to another corner from now (its place kept in the file). */
    moveWebcam(corner) { worker.postMessage({ type: 'webcam', corner }); },
  };
}

/**
 * The sound, from the browser's audio thread: an AudioWorklet that sends each 1024 samples down `port` (to hand to the
 * worker), with the number of the first: the microphone mono (its channels averaged), the computer's sound stereo,
 * `layout` saying which ([mic], [computer] or both, mic first). Both come through the one worklet, so they're on one
 * clock, sample for sample (the worker mixes them by that). `zeroMs`: when sample 0 was, on the absolute clock
 * (performance.timeOrigin + performance.now(), ms), so the worker can put it with the frames.
 */
async function soundTap({ mic = null, computer = null }) {
  const layout = [...(mic ? ['mic'] : []), ...(computer ? ['computer'] : [])];
  const ctx = new AudioContext();
  await ctx.resume().catch(() => {});
  const code = `registerProcessor('ga-tap', class extends AudioWorkletProcessor {
  constructor(o) { super(); this.layout = o.processorOptions.layout; this.out = null; this.n = 0; this.first = 0;
    this.width = this.layout.reduce((a, k) => a + (k === 'mic' ? 1 : 2), 0); this.fresh();
    this.port.onmessage = e => { this.out = e.data.port; }; }
  fresh() { this.buf = Array.from({ length: this.width }, () => new Float32Array(1024)); }
  process(inputs) {
    if (!this.out) return true;
    const len = (inputs.find(i => i && i[0]) || [[]])[0].length || 128;
    // the channels this quantum: the microphone's averaged, the computer's left and right (silence where none came)
    const chans = [];
    this.layout.forEach((k, j) => {
      const inp = inputs[j] || [], z = () => new Float32Array(len);
      if (k === 'mic') {
        if (!inp.length) { chans.push(z()); return; }
        const m = new Float32Array(len);
        for (const c of inp) for (let i = 0; i < len; i++) m[i] += c[i] / inp.length;
        chans.push(m);
      } else { chans.push(inp[0] || z(), inp[1] || inp[0] || z()); }
    });
    if (this.n === 0) this.first = currentFrame;
    let i = 0;
    while (i < len) {
      const k = Math.min(len - i, 1024 - this.n);
      for (let c = 0; c < this.width; c++) this.buf[c].set(chans[c].subarray(i, i + k), this.n);
      this.n += k; i += k;
      if (this.n === 1024) {
        this.out.postMessage({ frame: this.first, data: this.buf }, this.buf.map(b => b.buffer));
        this.fresh(); this.n = 0; this.first = currentFrame + i;
      }
    }
    return true;
  }
});`;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  const node = new AudioWorkletNode(ctx, 'ga-tap', { numberOfInputs: layout.length, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', processorOptions: { layout } });
  const sources = [mic, computer].filter(Boolean).map((t, j) => { const src = ctx.createMediaStreamSource(new MediaStream([t])); src.connect(node, 0, j); return src; });
  node.connect(ctx.destination);   // (silent: it writes nothing out; connected so the browser runs it)
  const channel = new MessageChannel();
  node.port.postMessage({ port: channel.port1 }, [channel.port1]);
  // (when the context's time 0 was, on the absolute clock: taken once its clock runs. Taken at once, the output
  // timestamp still said 0 and 0, and the sound was put seconds early: the first 4.5 s of it dropped, measured.)
  for (let i = 0; i < 100 && !(ctx.currentTime > 0 && ctx.getOutputTimestamp().performanceTime > 0); i++) await new Promise(r => setTimeout(r, 10));
  const ts = ctx.getOutputTimestamp();
  const zeroMs = ts.performanceTime > 0
    ? performance.timeOrigin + ts.performanceTime - ts.contextTime * 1000
    : performance.timeOrigin + performance.now() - ctx.currentTime * 1000 - (ctx.baseLatency || 0) * 1000;
  return { port: channel.port2, sampleRate: ctx.sampleRate, zeroMs, layout, close() { try { for (const src of sources) src.disconnect(); node.disconnect(); } catch { /* gone */ } ctx.close().catch(() => {}); } };
}

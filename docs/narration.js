// The sound of an edited recording: a new narration recorded over it, muted stretches, and the sound track the saved
// copy gets. The narration is recorded while the recording plays, and tied to the recording's own time as it goes
// (playback skips the cut stretches), so it lines up wherever playback jumped.

export const RATE = 48000;   // what the saved copy's sound is made at

// Hands the microphone's sound to the page as it arrives, each piece with its place on the audio clock.
const WORKLET = `class C extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0] && inputs[0][0]; if (c) this.port.postMessage({ f: currentFrame, d: c.slice(0) }); return true; }
}
registerProcessor('grab-assistant-narration', C);`;

/**
 * Starts listening to the microphone `stream`. Returns { level() (0–1), now() (the audio clock, in frames),
 * stop() → { pcm, rate, first } }; `first` is the audio clock at pcm[0].
 */
export async function listen(stream) {
  const ctx = new AudioContext({ sampleRate: RATE });
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'grab-assistant-narration');
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  const sink = ctx.createGain();
  sink.gain.value = 0;   // the worklet only runs when connected through to the speakers: silently
  src.connect(node).connect(sink).connect(ctx.destination);
  src.connect(analyser);
  const pieces = [];
  node.port.onmessage = e => pieces.push(e.data);
  if (ctx.state !== 'running') await ctx.resume();
  const buf = new Float32Array(analyser.fftSize);
  return {
    rate: ctx.sampleRate,
    now: () => Math.round(ctx.currentTime * ctx.sampleRate),
    level() {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      return Math.min(1, peak * 1.6);
    },
    async stop() {
      await new Promise(r => setTimeout(r, 60));   // the last pieces in flight
      src.disconnect();
      node.port.onmessage = null;
      await ctx.close();
      if (!pieces.length) return { pcm: new Float32Array(0), rate: ctx.sampleRate, first: 0 };
      const first = pieces[0].f, last = pieces.at(-1);
      const pcm = new Float32Array(last.f + last.d.length - first);
      for (const p of pieces) pcm.set(p.d, p.f - first);
      return { pcm, rate: ctx.sampleRate, first };
    },
  };
}

/**
 * The narration's segments from what playback did while it was recorded: `pairs` [{ frame, t }] (the audio clock and
 * the recording's time, sampled as it played). Each unbroken run of playback is a segment: [{ start, end, offset }].
 */
export function segmentsFrom(pairs, first, rate) {
  const segs = [];
  let cur = null, prev = null;
  for (const p of pairs) {
    const offset = (p.frame - first) / rate;
    const jumped = prev && Math.abs((p.t - prev.t) - (p.frame - prev.frame) / rate) > 0.12;
    if (!cur || jumped) {
      cur = { start: p.t, end: p.t, offset };   // the sound at offset belongs to the moment start
      segs.push(cur);
    }
    cur.end = p.t;
    prev = p;
  }
  return segs.filter(s => s.end - s.start > 0.02 && s.offset >= 0);
}

/**
 * A new take recorded over part of the recording, laid over the narration there was: the take's sound replaces the
 * old from `coverA` to `coverB` (source time: where the take started and where it stopped), and the old narration
 * stays everywhere else. The result keeps only the sound its segments use, in one buffer.
 */
export function mergeTake(old, take, coverA, coverB) {
  const parts = [];
  if (old) {
    for (const s of old.segments) {
      // the old segment's pieces before and after the stretch the take covers
      if (s.start < coverA) parts.push({ pcm: old.pcm, rate: old.rate, start: s.start, end: Math.min(s.end, coverA), offset: s.offset });
      if (s.end > coverB) {
        const from = Math.max(s.start, coverB);
        parts.push({ pcm: old.pcm, rate: old.rate, start: from, end: s.end, offset: s.offset + (from - s.start) });
      }
    }
  }
  for (const s of take.segments) parts.push({ pcm: take.pcm, rate: take.rate, ...s });
  parts.sort((a, b) => a.start - b.start);
  const rate = take.rate;
  const lens = parts.map(p => Math.max(0, Math.min(Math.round((p.end - p.start) * rate), p.pcm.length - Math.round(p.offset * p.rate))));
  const pcm = new Float32Array(lens.reduce((a, n) => a + n, 0));
  const segments = [];
  let at = 0;
  parts.forEach((p, i) => {
    if (lens[i] <= 0) return;
    const from = Math.round(p.offset * p.rate);
    pcm.set(p.pcm.subarray(from, from + lens[i]), at);
    segments.push({ start: p.start, end: p.start + lens[i] / rate, offset: at / rate });
    at += lens[i];
  });
  return { pcm, rate, segments };
}

/** How finely soundSummary measures the sound: a peak and a loudness for every millisecond. */
export const SUMMARY_RATE = 1000;

/**
 * How loud the recording's own sound is along its time, read in one pass and not kept: { peak, rms } (Float32Arrays,
 * one value a millisecond: SUMMARY_RATE), for drawing it (the sound lane, a sound recording's stage). null when it has
 * no sound the browser can read. The sound itself is never held: it's read again as it plays (the media element) or
 * saves (videoexport.js, a window at a time). About 8 kB a second of recording.
 */
export async function soundSummary(blob) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  try {
    const tracks = await input.getAudioTracks();
    // (a recording with its two sounds kept apart: its first track, the mix: soundtracks.js)
    const track = tracks.length === 3 ? tracks[0] : await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return null;
    const n = Math.ceil((await input.computeDuration()) * SUMMARY_RATE) + SUMMARY_RATE;
    const peak = new Float32Array(n), sq = new Float32Array(n), count = new Uint32Array(n);
    let plane = null;
    for await (const s of new M.AudioSampleSink(track).samples()) {
      const frames = s.numberOfFrames, ch = s.numberOfChannels, per = s.sampleRate / SUMMARY_RATE;
      if (!plane || plane.length < frames) plane = new Float32Array(frames);
      const start = s.timestamp * SUMMARY_RATE;
      for (let c = 0; c < ch; c++) {
        s.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < frames; i++) {
          const b = Math.floor(start + i / per);
          if (b < 0 || b >= n) continue;
          const v = plane[i] / ch, a = Math.abs(plane[i]);
          if (a > peak[b]) peak[b] = a;
          if (c === 0) count[b]++;
          sq[b] += v * v * ch;   // (each channel's share of the bucket's loudness)
        }
      }
      s.close();
    }
    const rms = new Float32Array(n);
    for (let b = 0; b < n; b++) rms[b] = count[b] ? Math.sqrt(sq[b] / count[b]) : 0;
    return { peak, rms };
  } catch {
    return null;   // no sound the browser can read
  } finally {
    input.dispose?.();
  }
}

/** How loud the sound is along source time, in `buckets` pieces (0–1): for drawing it on the timeline. */
export function envelope(duration, buckets, sampleAt) {
  const env = new Float32Array(buckets);
  const step = duration / buckets;
  for (let i = 0; i < buckets; i++) {
    let peak = 0;
    for (let j = 0; j < 24; j++) peak = Math.max(peak, Math.abs(sampleAt((i + j / 24) * step)));
    env[i] = Math.min(1, peak * 1.4);
  }
  return env;
}

/** A sample of the narration at source time t (0 where it has none). */
export function narrationAt(n, t) {
  const seg = n.segments.find(s => t >= s.start && t < s.end);
  if (!seg) return 0;
  return n.pcm[Math.round((seg.offset + (t - seg.start)) * n.rate)] ?? 0;
}

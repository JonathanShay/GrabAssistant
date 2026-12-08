// The sound of an edited recording: a new narration recorded over it, muted stretches, and the sound track the saved
// copy gets. The narration is recorded while the recording plays, and tied to the recording's own time as it goes
// (playback skips the cut stretches), so it lines up wherever playback jumped.

export const RATE = 48000;   // what the saved copy's sound is made at (mono)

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

/**
 * The recording's own sound, decoded to mono at RATE: a Float32Array along the recording's time (each piece placed
 * by its own timestamp, so it lines up with the picture even when the sound track starts a little late), or null if
 * it has no sound.
 */
export async function decodeSound(blob) {
  const M = await import('./vendor/mediabunny/mediabunny.min.js');
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return null;
    const out = new Float32Array(Math.ceil((await input.computeDuration()) * RATE) + RATE);
    for await (const s of new M.AudioSampleSink(track).samples()) {
      const n = s.numberOfFrames, ch = s.numberOfChannels, k = RATE / s.sampleRate;
      const plane = new Float32Array(n), mono = new Float32Array(n);
      for (let c = 0; c < ch; c++) {
        s.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) mono[i] += plane[i] / ch;
      }
      const at = Math.round(s.timestamp * RATE), len = Math.round(n * k);
      for (let i = 0; i < len && at + i < out.length; i++) if (at + i >= 0) out[at + i] = mono[Math.min(n - 1, Math.floor(i / k))];
      s.close();
    }
    return out;
  } catch {
    return null;   // no sound the browser can read
  } finally {
    input.dispose?.();
  }
}

/**
 * The saved copy's sound track: mono at RATE, as long as the edited recording. The kept stretches of the narration
 * (when it's in use) or of the recording's own sound (`original`, from decodeSound), with muted stretches silent.
 */
export function soundTrack(edit, original) {
  const out = new Float32Array(Math.ceil(edit.outputDuration * RATE));
  const at = s => Math.round(s * RATE);
  for (const k of edit.kept) {
    if (edit.narrated) {
      const n = edit.narration;
      for (const seg of n.segments) {
        const a = Math.max(k.start, seg.start), b = Math.min(k.end, seg.end);
        if (b <= a) continue;
        const dst = at(k.out + (a - k.start));
        const from = Math.round((seg.offset + (a - seg.start)) * n.rate);
        const len = Math.min(at(b - a), n.pcm.length - from, out.length - dst);
        if (len > 0 && from >= 0) out.set(n.pcm.subarray(from, from + len), dst);
      }
    } else if (original) {
      const from = at(k.start), len = Math.min(at(k.end - k.start), original.length - from, out.length - at(k.out));
      if (len > 0) out.set(original.subarray(from, from + len), at(k.out));
    }
    for (const m of edit.muted) {
      const a = Math.max(k.start, m.start), b = Math.min(k.end, m.end);
      if (b > a) out.fill(0, at(k.out + (a - k.start)), Math.min(out.length, at(k.out + (b - k.start))));
    }
  }
  return out;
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

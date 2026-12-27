// The edits to one recording, as the desktop app keeps them (src/VideoEdit.cs): stretches of time removed (trimmed
// ends and cuts), marks each shown for its own stretch of source time, and markers. Everything else is kept, and
// output time is the source time with the removed stretches closed up. Times are in seconds.
//
// The sound: stretches muted, and a narration recorded over the recording afterwards (which replaces its sound while
// it's in use). Both are held in source time, so a stretch cut later takes its sound with it.

const clamp = (t, max) => Math.min(max, Math.max(0, t));

/** `spans` ([{start, end}], sorted, apart) with [a, b) added, merged with any it touches. */
function addSpan(spans, a, b) {
  const merged = [];
  for (const r of spans) {
    if (r.end < a || r.start > b) { merged.push(r); continue; }
    if (r.start < a) a = r.start;
    if (r.end > b) b = r.end;
  }
  merged.push({ start: a, end: b });
  return merged.sort((x, y) => x.start - y.start);
}

/** `spans` with [a, b) taken out of them (split around it). */
function takeSpan(spans, a, b) {
  const kept = [];
  for (const r of spans) {
    if (r.end <= a || r.start >= b) { kept.push(r); continue; }
    if (r.start < a) kept.push({ start: r.start, end: a });
    if (r.end > b) kept.push({ start: b, end: r.end });
  }
  return kept;
}

/**
 * A mark on the recording: a markup.js mark shown from `start` to `end` (source seconds). `underWebcam`: a recording
 * with the webcam kept apart (issue #42): drawn on the screen, under the webcam (Hide sensitive text's marks, found on
 * the screen alone): wherever the webcam is drawn, it's over the mark. As the desktop apps' edit files hold it.
 */
export class VideoMark {
  constructor(mark, start, end, underWebcam = false) { this.mark = mark; this.start = start; this.end = end; this.underWebcam = underWebcam; }
  clone() { return new VideoMark(this.mark.clone(), this.start, this.end, this.underWebcam); }
  visibleAt(t) { return t >= this.start && t < this.end; }
}

export class VideoEdit {
  #removed = [];   // [{ start, end }], sorted and never overlapping
  #muted = [];     // the same, for silenced stretches
  #webcamHidden = [];   // the same, for where the small picture is hidden (the webcam, or the screen while swapped)
  #webcamSwapped = [];  // the same, for where the two are swapped: the camera the whole picture (2026-12-27)

  constructor(duration) {
    this.duration = duration;
    /** Marks in drawing order. */
    this.marks = [];
    /** Moments tagged while recording or watching (sorted). The saved copy doesn't show them. */
    this.markers = [];
    /**
     * A narration recorded over the recording, or null: { pcm (Float32Array, mono), rate, segments: [{ start, end,
     * offset }] }, each segment a stretch of source time and where its sound starts in pcm (seconds). Never changed
     * once made (copies share it).
     */
    this.narration = null;
    /** With a narration: whether it's the sound (otherwise the original is). */
    this.useNarration = true;
    /** Remove sound: the saved copy has no sound track at all (the mutes and narration are kept, for turning it off). */
    this.noSound = false;
    /**
     * A recording with the microphone and the computer's sound kept apart (issue #36: soundtracks.js): how loud each
     * plays and is saved, 0 to 1. A narration takes the microphone's place (its level is then not used). As the
     * desktop apps' edit files hold it ("levels": { "mic", "computer" }).
     */
    this.levels = { mic: 1, computer: 1 };
    /**
     * A recording with the webcam kept apart (issue #42: webcamlayout.js), as the desktop apps' edit files hold it
     * ("webcam": { "corner", "shape", "scale", "hidden" }): the corner it's moved to for the whole recording (null:
     * where it was recorded, moves and all), its shape in the copy (null: as recorded), and how big it is (1: as
     * recorded; 0.5 to 2). The stretches it's hidden for are `webcamHidden`.
     */
    this.webcamCorner = null;
    this.webcamShape = null;
    this.webcamScale = 1;
  }

  clone() {
    const c = new VideoEdit(this.duration);
    c.#removed = this.#removed.map(r => ({ ...r }));
    c.#muted = this.#muted.map(r => ({ ...r }));
    c.marks = this.marks.map(m => m.clone());
    c.markers = [...this.markers];
    c.narration = this.narration;
    c.useNarration = this.useNarration;
    c.noSound = this.noSound;
    c.levels = { ...this.levels };
    c.#webcamHidden = this.#webcamHidden.map(r => ({ ...r }));
    c.#webcamSwapped = this.#webcamSwapped.map(r => ({ ...r }));
    c.webcamCorner = this.webcamCorner;
    c.webcamShape = this.webcamShape;
    c.webcamScale = this.webcamScale;
    return c;
  }

  // ------------------------------------------------------------------ the sound

  get muted() { return this.#muted; }

  /** Silences [a, b). */
  mute(a, b) {
    if (b < a) [a, b] = [b, a];
    a = clamp(a, this.duration);
    b = clamp(b, this.duration);
    if (b - a < 0.001) return;
    this.#muted = addSpan(this.#muted, a, b);
  }

  /** Brings the sound back in [a, b). */
  unmute(a, b) {
    if (b < a) [a, b] = [b, a];
    this.#muted = takeSpan(this.#muted, a, b);
  }

  isMuted(t) { return this.#muted.some(r => t >= r.start && t < r.end); }

  /** The muted stretch at t, if any. */
  mutedAt(t) { return this.#muted.find(r => t >= r.start && t < r.end) ?? null; }

  /** Whether all of [a, b) is muted. */
  allMuted(a, b) { return this.#muted.some(r => r.start <= a + 1e-6 && r.end >= b - 1e-6); }

  /** Whether the narration is the sound now. */
  get narrated() { return !!this.narration && this.useNarration; }


  /** Whether the sound differs from the recording's own (so saving has to make the sound track itself). */
  get soundChanged() { return this.narrated || this.#muted.length > 0 || this.levelsChanged; }

  /** Whether either level isn't 100% (the LEVELS chip is lit). */
  get levelsChanged() { return this.levels.mic !== 1 || this.levels.computer !== 1; }

  /** A level set (its slider), brought inside 0–1. */
  setLevel(which, v) { this.levels = { ...this.levels, [which]: Math.min(1, Math.max(0, Number(v) || 0)) }; }

  // ------------------------------------------------------------------ the webcam (issue #42)

  /** The stretches (source time) the small picture is hidden for: the webcam (the screen under it showing), or while
   *  swapped the screen (the camera alone). */
  get webcamHidden() { return this.#webcamHidden; }

  /** Whether the webcam differs from how it was recorded (the WEBCAM chip is lit). */
  get webcamChanged() { return this.webcamCorner != null || this.webcamScale !== 1 || this.webcamShape != null || this.#webcamHidden.length > 0 || this.#webcamSwapped.length > 0; }

  /** The stretches (source time) the two pictures are swapped for: the camera the whole picture, the screen small in the
   *  webcam's corner (as the desktop apps' .grab "swapped", 2026-12-27). */
  get webcamSwapped() { return this.#webcamSwapped; }

  /** Swaps the two pictures in [a, b). */
  swapWebcam(a, b) {
    if (b < a) [a, b] = [b, a];
    a = clamp(a, this.duration);
    b = clamp(b, this.duration);
    if (b - a < 0.001) return;
    this.#webcamSwapped = addSpan(this.#webcamSwapped, a, b);
  }

  /** Puts the two pictures back as recorded in [a, b). */
  unswapWebcam(a, b) {
    if (b < a) [a, b] = [b, a];
    this.#webcamSwapped = takeSpan(this.#webcamSwapped, a, b);
  }

  webcamSwappedAt(t) { return this.#webcamSwapped.some(r => t >= r.start && t < r.end); }

  /** Hides the webcam in [a, b). */
  hideWebcam(a, b) {
    if (b < a) [a, b] = [b, a];
    a = clamp(a, this.duration);
    b = clamp(b, this.duration);
    if (b - a < 0.001) return;
    this.#webcamHidden = addSpan(this.#webcamHidden, a, b);
  }

  /** Shows the webcam again in [a, b). */
  showWebcam(a, b) {
    if (b < a) [a, b] = [b, a];
    this.#webcamHidden = takeSpan(this.#webcamHidden, a, b);
  }

  webcamHiddenAt(t) { return this.#webcamHidden.some(r => t >= r.start && t < r.end); }

  /** The size set (the panel's Size), brought inside 0.5–2. */
  setWebcamScale(v) { const n = Number(v); this.webcamScale = Number.isFinite(n) ? Math.min(2, Math.max(0.5, n)) : 1; }

  /** The webcam as recorded: where, how big, its shape, never hidden. */
  webcamAsRecorded() { this.webcamCorner = null; this.webcamShape = null; this.webcamScale = 1; this.#webcamHidden = []; this.#webcamSwapped = []; }

  get removed() { return this.#removed; }

  /** Removes [a, b), merging with removed stretches it touches. */
  remove(a, b) {
    if (b < a) [a, b] = [b, a];
    a = clamp(a, this.duration);
    b = clamp(b, this.duration);
    if (b - a < 0.001) return;
    this.#removed = addSpan(this.#removed, a, b);
  }

  /** Brings back [a, b), splitting removed stretches around it. */
  restore(a, b) {
    if (b < a) [a, b] = [b, a];
    this.#removed = takeSpan(this.#removed, a, b);
  }

  /** Where the kept video begins (after the trimmed start). */
  get trimStart() { const r = this.#removed[0]; return r && r.start === 0 ? r.end : 0; }
  /** Where the kept video stops (before the trimmed end). */
  get trimEnd() { const r = this.#removed.at(-1); return r && r.end === this.duration ? r.start : this.duration; }

  setTrimStart(t) {
    this.restore(0, this.trimStart);
    this.remove(0, clamp(t, this.trimEnd - 0.1));
  }

  setTrimEnd(t) {
    this.restore(this.trimEnd, this.duration);
    let keep = clamp(t, this.duration);
    if (keep < this.trimStart + 0.1) keep = this.trimStart + 0.1;
    this.remove(keep, this.duration);
  }

  isRemoved(t) { return this.#removed.some(r => t >= r.start && t < r.end); }

  /** The removed stretch at t, if any. */
  removedAt(t) { return this.#removed.find(r => t >= r.start && t < r.end) ?? null; }

  /** The kept stretches, each with where it starts in the output: [{ start, end, out }]. */
  get kept() {
    const list = [];
    let at = 0, output = 0;
    for (const r of this.#removed) {
      if (r.start > at) { list.push({ start: at, end: r.start, out: output }); output += r.start - at; }
      at = r.end;
    }
    if (this.duration > at) list.push({ start: at, end: this.duration, out: output });
    return list;
  }

  get outputDuration() { return this.kept.reduce((sum, k) => sum + (k.end - k.start), 0); }

  /** Source time → output time; a removed moment maps to where the cut joins. */
  toOutput(t) {
    let result = 0;
    for (const k of this.kept) {
      if (t < k.start) return k.out;
      if (t < k.end) return k.out + (t - k.start);
      result = k.out + (k.end - k.start);
    }
    return result;
  }

  /** Output time → source time. */
  toSource(output) {
    let last = 0;
    for (const k of this.kept) {
      if (output < k.out + (k.end - k.start)) return k.start + (output - k.out);
      last = k.end;
    }
    return last;
  }

  /** Where playback continues from t: past a removed stretch, if it's in one. */
  skipRemoved(t) {
    for (const r of this.#removed) if (t >= r.start && t < r.end) return r.end;
    return t;
  }

  /** Whether anything has been changed (a fresh edit of a recording has only the markers it was recorded with). */
  get hasEdits() { return this.#removed.length > 0 || this.marks.length > 0 || this.soundChanged || this.noSound || this.webcamChanged; }
}

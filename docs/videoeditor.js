// The edit window for a recording, as on the desktop (src/VideoEditorForm*.cs): the video with the markup tools, and
// a timeline with thumbnails, trim handles, cuts, markers, the sound and a track for each mark. Save writes an edited
// copy (videoexport.js); the recording itself is never changed. The sound can be muted in stretches, or replaced by a
// narration recorded over the recording (narration.js), even a recording made without sound.

import { Tool, TOOLS, PALETTE, SIZES, ToolColors, TextMark, StepMark, RectMark, RectKind, LineMark,
  newDraft, dragDraft, isKeepable, dragHandle, handleAt, nextStep, isLight, colorSizeKey, stepSize, sameTextStyle } from './markup.js';
import { VideoEdit, VideoMark } from './videoedit.js';
import { exportVideo, exportGif, exportGifAsVideo, exportSound, decodeGif, compose, outputSize } from './videoexport.js';
import { listen, segmentsFrom, mergeTake, soundSummary, SUMMARY_RATE, envelope, narrationAt, RATE } from './narration.js';
import { openMicrophone } from './recorder.js';
import { icon } from './icons.js';
import {
  hideButtonOff, hideOwn, toolWidth, setToolWidth, savedTool, setSavedTool, savedToolColors, setSavedToolColors,
  savedTextStyle, setSavedTextStyle,
} from './settings.js';
import { splitButton, openHideKinds, openTextStyle, openLevels, openWebcam, closeFlyout, flyoutOpen } from './flyout.js';
import { findWebcam, webcamFrames, rebuild as rebuildWebcam, changes as webcamChanges, webcamText, stepScale, cornerName, CORNERS, drawnAt, swapInto, swappedAt, screenBox } from './webcamedit.js';
import { apartPlayers } from './soundtracks.js';
import { findInRecording, spansSummary, redactMarks } from './sensitivevideo.js';
import { overlap, FACE } from './sensitive.js';
import { facesOn } from './faces.js';

const MARK_SECONDS = 3;       // how long a new mark shows
const FRAME = 1 / 30;
const HALF_KEY = 'grab-assistant-half-size';
const LOOP_KEY = 'grab-assistant-loop';   // Loop, remembered (as Half size is)
/** Thumbnails made while a recording was made, by its file ([{ t, image }], recorder.js): its strip, at once. */
export const recordedStrips = new WeakMap();
const VIDEO_TOOLS = TOOLS.filter(d => d.tool !== Tool.Crop);
const two = n => String(n).padStart(2, '0');
/** Sizes a canvas if it isn't that size already (setting the size clears it). Whether it changed. */
const setSize = (c, w, h) => { if (c.width === w && c.height === h) return false; c.width = w; c.height = h; return true; };
const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${two(Math.floor(s % 60))}.${Math.floor((s * 10) % 10)}`; };
const short = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${two(s % 60)}`; };

// ------------------------------------------------------------------ players: an MP4/WebM, or a GIF's frames

class VideoPlayer {
  constructor(url) { this.video = document.createElement('video'); this.video.src = url; this.video.playsInline = true; this.video.preload = 'auto'; }
  async ready() {
    const v = this.video;
    if (v.readyState < 1) await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('the recording couldn’t be opened')); });
    // Recordings made in the browser don't say how long they are until the end has been read.
    if (!isFinite(v.duration)) {
      v.currentTime = 1e9;
      await new Promise(r => { const done = () => isFinite(v.duration) && r(); v.ondurationchange = done; v.onseeked = done; setTimeout(r, 3000); });
      v.currentTime = 0;
      await new Promise(r => { v.onseeked = r; setTimeout(r, 1000); });
    }
    if (v.readyState < 2) await new Promise(r => { v.onloadeddata = r; setTimeout(r, 2000); });
    this.duration = v.duration;
    this.width = v.videoWidth;
    this.height = v.videoHeight;
  }
  get time() { return this.video.currentTime; }
  seek(t) { this.video.currentTime = Math.max(0, Math.min(this.duration, t)); }
  get playing() { return !this.video.paused && !this.video.ended; }
  play() { return this.video.play(); }
  pause() { this.video.pause(); }
  get image() { return this.video; }
  dispose() { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); }
}

class GifPlayer {
  #t = 0; #started = 0; #from = 0; #playing = false;
  constructor(frames) {
    this.frames = frames;
    const last = frames.at(-1);
    this.duration = last.start + last.duration;
    this.width = frames[0].image.width;
    this.height = frames[0].image.height;
  }
  async ready() {}
  get time() { return this.#playing ? Math.min(this.duration, this.#from + (performance.now() - this.#started) / 1000) : this.#t; }
  seek(t) { this.#t = Math.max(0, Math.min(this.duration, t)); if (this.#playing) { this.#from = this.#t; this.#started = performance.now(); } }
  get playing() { if (this.#playing && this.time >= this.duration) { this.#t = this.duration; this.#playing = false; } return this.#playing; }
  play() { if (this.#t >= this.duration) this.#t = 0; this.#from = this.#t; this.#started = performance.now(); this.#playing = true; return Promise.resolve(); }
  pause() { this.#t = this.time; this.#playing = false; }
  get image() {
    const t = this.time;
    return (this.frames.find(f => t >= f.start && t < f.start + f.duration) ?? this.frames.at(-1)).image;
  }
  dispose() { for (const f of this.frames) f.image.close?.(); }
}

// ------------------------------------------------------------------ the edit window

export class VideoEditor {
  constructor(root, { onSave, onCancel, canClose, onChange, toast }) {
    this.root = root;
    this.onSave = onSave;
    // (optional) after each change that's an undo step (and its undo or redo): what was made from it is out of date
    this.onChange = onChange;
    this.onCancel = onCancel;
    // (optional) asked before Cancel / Close closes it, with whether there are edits: resolves to false to stay
    this.canClose = canClose;
    this.toast = toast;
    this.stage = root.querySelector('.ve-stage');
    this.canvas = this.stage.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.tl = root.querySelector('.ve-timeline');
    this.tlCanvas = this.tl.querySelector('canvas');
    this.tlCtx = this.tlCanvas.getContext('2d');
    this.colors = new ToolColors(savedToolColors());   // each tool's color last chosen (issue #38)
    this.tool = this.#startTool();
    this.width = toolWidth();   // the size last chosen (issue #38)
    this.half = localStorage.getItem(HALF_KEY) === '1';
    root.querySelector('.ve-half input').checked = this.half;
    this.#buildRail();
    this.#buildPalette();
    this.#wire();
  }

  // ================================================================== opening and closing

  /** Opens `recording` ({ blob, type, ext, width, height, durationMs, markers, name }). */
  async open(recording) {
    closeFlyout();
    this.recording = recording;
    this.half = localStorage.getItem(HALF_KEY) === '1';   // Settings may have changed it
    this.loop = localStorage.getItem(LOOP_KEY) === '1';
    this.width = toolWidth();   // the size last chosen (the picture editor may have chosen another since)
    this.colors = new ToolColors(savedToolColors());   // and the colors and tool
    this.root.querySelector('.ve-half input').checked = this.half;
    this.#reset();
    this.root.querySelector('.ve-name').textContent = recording.name || '';
    this.gif = recording.type === 'image/gif';
    // Sound alone (Record sound, wish #30): no picture to draw on; the stage shows the sound, the strip its shape.
    this.soundOnly = !!recording.sound;
    this.root.classList.toggle('sound-only', this.soundOnly);
    this.root.querySelector('.brand b').textContent = this.soundOnly ? 'Edit sound' : 'Edit recording';
    this.url = URL.createObjectURL(recording.blob);
    this.player = this.gif ? new GifPlayer(await decodeGif(recording.blob)) : new VideoPlayer(this.url);
    await this.player.ready();
    if (this.soundOnly) { this.player.width = 1600; this.player.height = 520; }   // the stage's own shape for the sound
    this.edit = new VideoEdit(this.player.duration);
    this.edit.markers = (recording.markers || []).filter(m => m >= 0 && m <= this.player.duration).sort((a, b) => a - b);
    // How loud the recording's own sound is along it (narration.js soundSummary: a peak and a loudness a millisecond,
    // read in one pass in the background, for drawing it). The sound itself isn't held: the media element plays it,
    // and saving reads it a window at a time. undefined: still reading; null: it has none.
    this.summary = this.gif ? null : undefined;
    if (!this.gif) {
      const owner = this.player;
      soundSummary(recording.blob).then(sum => { if (this.player === owner) { this.summary = sum; this.invalidate(); } });
    }
    // The microphone and the computer's sound kept apart (issue #36: soundtracks.js): each in an audio element of its
    // own (its track copied out, still encoded), played at its level in step with the picture, rather than the mix.
    // undefined: still getting them ready; null: not such a recording.
    this.apart = this.gif || this.soundOnly ? null : undefined;
    if (this.apart === undefined) {
      const owner = this.player;
      apartPlayers(recording.blob).then(a => {
        if (this.player === owner) { this.apart = a; this.#layout(); this.invalidate(); } else a?.dispose();
      });
    }
    // The webcam kept apart (issue #42: webcamedit.js): where it was, and (once the edit changes it) its two tracks
    // followed, the picture rebuilt from them. null: not such a recording (or not known yet).
    this.webcam = null;
    if (!this.gif && !this.soundOnly) {
      const owner = this.player;
      findWebcam(recording.blob).then(w => {
        if (this.player !== owner || !w) return;
        this.webcam = { placement: w.placement, frames: null };
        this.invalidate();
      });
    }
    this.base = new OffscreenCanvas(this.player.width, this.player.height);
    this.baseCtx = this.base.getContext('2d');
    this.comp = new OffscreenCanvas(this.player.width, this.player.height);
    this.compCtx = this.comp.getContext('2d');
    this.setTool(this.#startTool());
    this.#layout();
    this.#makeThumbnails();
    this.#loop();
    this.stage.focus({ preventScroll: true });
  }

  #reset() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.narrating) this.#finishNarrating(false);
    this.#stopNarrationPlayback();
    this.#stopApart();
    this.apart?.dispose?.();
    this.webcam?.frames?.dispose();
    this.webcam = null;
    this.webcamChip = null;
    this.envFor = null;
    this.summary = null;
    this.apart = null;
    this.player?.dispose();
    if (this.url) URL.revokeObjectURL(this.url);
    this.player = null;
    this.undoStack = [];
    this.redoStack = [];
    this.selected = null;        // a VideoMark
    this.selection = null;       // { a, b } on the timeline
    this.selectedMarker = -1;
    this.drag = null;
    this.draft = null;
    this.thumbs = [];
    this.thumbsFor = null;
    this.thumbRun = (this.thumbRun || 0) + 1;   // (a strip still being made stops)
    this.trackScroll = 0;
    this.hideRun = (this.hideRun || 0) + 1;   // (Hide sensitive text still reading stops)
    this.#hidingDone();
    this.#commitText(true);
  }

  close() {
    closeFlyout();
    this.#reset();
  }

  /** Whether the recording open now can be set aside (park): not while it saves or a narration is being taken. */
  get canPark() { return !this.saving && !this.narrating; }

  /**
   * One editor window (app.js): the recording open now set aside, paused, its edit, undo and place kept; the editor is
   * left empty. Resolves to what resume needs to bring it back, or null if it can't be set aside now (canPark).
   */
  park() {
    if (!this.player) return { edit: null };
    if (!this.canPark) return null;
    this.#commitText();
    this.player.pause();
    const kept = { edit: this.edit, undoStack: this.undoStack, redoStack: this.redoStack, time: this.time, summary: this.summary };
    this.close();
    this.recording = null;
    return kept;
  }

  /** Opens `recording` (as open does) and puts back what park kept of it, if anything: the edit, undo and the place. */
  async resume(recording, kept) {
    await this.open(recording);
    if (!kept?.edit || this.recording !== recording) return;
    this.edit = kept.edit;
    this.undoStack = kept.undoStack;
    this.redoStack = kept.redoStack;
    if (kept.summary) this.summary = kept.summary;
    this.seek(kept.time);
    this.#updateChrome();
    this.invalidate();
  }

  get changed() { return this.undoStack.length > 0; }

  async cancel() {
    if (this.saving) return;
    if (this.canClose) { if (!(await this.canClose(this.changed))) return; }
    else if (this.changed && !confirm('Close without saving? Your edits to this recording will be lost.')) return;
    this.player?.pause();
    this.onCancel();
    this.close();
  }

  // ================================================================== undo

  #snapshot() { return { edit: this.edit.clone() }; }

  pushUndo() {
    this.undoStack.push(this.#snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.#updateChrome();
  }

  undo() {
    this.#commitText();
    if (!this.undoStack.length) return;
    this.redoStack.push(this.#snapshot());
    this.edit = this.undoStack.pop().edit;
    this.selected = null;
    this.#updateChrome();
  }

  redo() {
    this.#commitText();
    if (!this.redoStack.length) return;
    this.undoStack.push(this.#snapshot());
    this.edit = this.redoStack.pop().edit;
    this.selected = null;
    this.#updateChrome();
  }

  // ================================================================== tools

  get color() { return this.colors.get(this.tool); }

  /** The tool last picked (issue #38) if this editor has it (no Crop), else Arrow as before. */
  #startTool() { return savedTool(VIDEO_TOOLS.map(d => d.tool), Tool.Arrow); }

  /** A tool picked (the rail, its key): that tool, kept for next time. */
  #pickTool(t) { this.setTool(t); setSavedTool(t); }

  setTool(t) {
    this.#commitText();
    this.tool = t;
    this.root.querySelector('.ve-hint').textContent = this.soundOnly
      ? 'Click the sound to move through it · drag across the timeline to select a stretch'
      : VIDEO_TOOLS.find(d => d.tool === t).hint + ' · new marks show for 3 s';
    for (const b of this.root.querySelectorAll('.ve-rail button')) b.classList.toggle('on', b.dataset.tool === t);
    this.canvas.style.cursor = t === Tool.Select ? 'default' : t === Tool.Text ? 'text' : 'crosshair';
    this.#updatePalette();
  }

  setColor(c) {
    const m = this.selected?.mark;
    if (m?.usesColor && m.color !== c) { this.pushUndo(); this.#selectedNow().mark.color = c; }
    if (this.text) { this.text.color = c; this.#styleTextBox(); }
    this.colors.remember(this.tool, m, c);
    setSavedToolColors(this.colors.saved());
    this.#updatePalette();
  }

  setWidth(w) {
    this.width = w;
    setToolWidth(w);
    const m = this.selected?.mark;
    if (m && m.width !== w) {
      this.pushUndo();
      const now = this.#selectedNow().mark;
      now.width = w;
      if (now instanceof TextMark) now.size = TextMark.sizeForWidth(w);
    }
    if (this.text) { this.text.size = TextMark.sizeForWidth(w); this.#styleTextBox(); }
    this.#updatePalette();
  }

  /** The text look the Text flyout shows: the text being typed, else the text mark selected, else what new text gets. */
  textStyle() {
    if (this.text) return this.text.style;
    return this.selected?.mark instanceof TextMark ? this.selected.mark.style : savedTextStyle();
  }

  /** A look chosen in the Text flyout: for new text from then on, and the text being typed or the text mark selected. */
  setTextStyle(style) {
    setSavedTextStyle(style);
    if (this.text) { this.text.style = style; this.#styleTextBox(); }
    else if (this.selected?.mark instanceof TextMark && !sameTextStyle(this.selected.mark.style, style)) {
      this.pushUndo();
      this.#selectedNow().mark.style = style;
    }
    this.invalidate();
  }

  /** The Text flyout (Shift+T, or the Text button's corner arrow, right-click or a held press). */
  openTextStyle() {
    if (!this.player || this.soundOnly) return;
    const anchor = this.root.querySelector(`.ve-rail button[data-tool="${Tool.Text}"]`);
    openTextStyle(anchor, {
      style: () => this.textStyle(),
      color: () => this.text?.color ?? (this.selected?.mark instanceof TextMark ? this.selected.mark.color : this.colors.get(Tool.Text)),
      set: s => this.setTextStyle(s),
    });
  }

  /** What Hide sensitive text looks for (Shift+S, or its button's corner arrow, right-click or a held press). */
  openHideKinds() {
    if (!this.player || this.soundOnly) return;
    openHideKinds(this.root.querySelector('[data-act="ve-hide-sensitive"]'), { hide: () => this.hideSensitive() });
  }

  /** The selected mark in the current edit (after pushUndo the edit is the same object; marks keep identity). */
  #selectedNow() { return this.selected; }

  // ================================================================== playback

  get time() { return this.player?.time ?? 0; }

  togglePlay() {
    if (!this.player) return;
    this.resumeAfterMark = false;
    this.#commitText();
    if (this.player.playing) { this.player.pause(); this.userPaused = true; return; }
    this.#play();
  }

  /**
   * Marking up a playing recording pauses it while the mark is drawn, moved or typed, then it carries on (as on
   * Windows). Plays again only if it was playing when the mark began, and not while saving, narrating or typing.
   */
  #resumeAfterMark() {
    if (!this.resumeAfterMark) return;
    this.resumeAfterMark = false;
    if (this.saving || this.narrating || this.text || !this.player || this.player.playing) return;
    this.#play();
  }

  /** What Loop plays over and over: the selection (a tenth of a second or more), or the whole kept recording. */
  get #loopSpan() {
    const s = this.selection;
    if (s && Math.abs(s.b - s.a) >= 0.1) return { a: Math.max(this.edit.trimStart, Math.min(s.a, s.b)), b: Math.min(this.edit.trimEnd, Math.max(s.a, s.b)) };
    return { a: this.edit.trimStart, b: this.edit.trimEnd };
  }

  /** Loop on or off (its button beside Play, or Shift+L): kept for next time. */
  toggleLoop() {
    this.loop = !this.loop;
    localStorage.setItem(LOOP_KEY, this.loop ? '1' : '0');
    this.toast(this.loop ? (this.selection && Math.abs(this.selection.b - this.selection.a) >= 0.1 ? 'Loop: the selection plays over and over' : 'Loop: it plays over and over') : 'Loop off');
    this.invalidate();
  }

  /** Plays from where it is (from the start of what's kept when it's at the end, or before it; looping a selection,
   *  from its start when the playhead is outside it). */
  #play() {
    this.userPaused = false;
    let t = this.time;
    const span = this.loop ? this.#loopSpan : null;
    if (span && (t < span.a || t >= span.b - 0.02)) t = span.a;
    if (t >= this.edit.trimEnd - 0.02 || t < this.edit.trimStart) t = this.edit.trimStart;
    this.player.seek(this.edit.skipRemoved(t));
    this.player.play().catch(() => {});
    // The narration plays through Web Audio: start it here, in the click or key press, as browsers want sound started.
    if (this.edit.narrated) this.#soundOut(this.edit.narration.rate);
  }

  /** The audio output for the narration, made (or woken) now; says so if the browser holds it back. */
  #soundOut(rate) {
    if (!this.audioCtx || this.audioCtx.sampleRate !== rate || this.audioCtx.state === 'closed') {
      this.audioCtx?.close();
      this.audioCtx = new AudioContext({ sampleRate: rate });
    }
    const ctx = this.audioCtx;
    if (ctx.state !== 'running') {
      ctx.resume().catch(() => {});
      setTimeout(() => {
        if (this.audioCtx === ctx && ctx.state !== 'running' && this.player?.playing)
          this.toast(`The browser is holding the narration’s sound back (${ctx.state}). Pause and press Play again`, true);
      }, 600);
    }
    return ctx;
  }

  seek(t) {
    if (!this.player) return;
    this.player.pause();
    this.userPaused = true;
    this.player.seek(Math.max(0, Math.min(this.player.duration, t)));
  }

  /** Something may look different: paint over the next frames (and keep painting for `ms`, for whatever follows a
   *  click or a key: a seek landing, a hover fading). Starts the loop if it had stopped. */
  invalidate(ms = 400) {
    this.activeUntil = Math.max(this.activeUntil || 0, performance.now() + ms);
    if (!this.frame && this.player && this.step) this.frame = requestAnimationFrame(this.step);   // (opening: #loop starts it)
  }

  /** Whether the next frame may differ: playing, narrating, dragging, typing, a seek still landing, or just after any
   *  input or background result (invalidate). Otherwise the loop stops, and nothing is painted until something happens. */
  #busy() {
    const p = this.player;
    if (!p) return false;
    if (p.playing || this.narrating || this.drag || this.text || p.video?.seeking) { this.activeUntil = performance.now() + 250; return true; }
    return performance.now() < (this.activeUntil || 0);
  }

  #loop() {
    const step = () => {
      this.frame = 0;
      if (!this.player) return;
      if (this.narrating) this.#narratingFrame();
      // Loop: the media reached its own end and stopped (before a frame saw it there): round again from the start
      if (this.loop && this.wasPlaying && !this.player.playing && !this.userPaused && !this.narrating && !this.saving) {
        const span = this.#loopSpan;
        if (this.time >= Math.min(span.b, this.player.duration) - 0.15) { this.player.seek(this.edit.skipRemoved(span.a)); this.player.play().catch(() => {}); }
      }
      this.wasPlaying = this.player.playing;
      if (this.player.playing) {
        const t = this.time;
        const span = this.loop ? this.#loopSpan : null;
        const toEnd = span ? Math.min(span.b, this.player.duration) : this.edit.trimEnd;
        if (span && (t >= toEnd - 0.005 || (this.edit.isRemoved(t) && this.edit.skipRemoved(t) >= toEnd))) {
          this.player.seek(this.edit.skipRemoved(span.a));   // Loop: back to the start, playing on
        } else if (this.edit.isRemoved(t)) {
          const to = this.edit.skipRemoved(t);
          if (to >= this.edit.trimEnd || to >= this.player.duration) { this.player.pause(); this.player.seek(this.edit.trimEnd); }
          else this.player.seek(to);
        } else if (t >= this.edit.trimEnd) {
          this.player.pause();
          this.player.seek(this.edit.trimEnd);
        }
      }
      this.#previewSound();
      this.#paintStage();
      this.#paintTimeline();
      this.#updateBar();
      if (this.#busy()) this.frame = requestAnimationFrame(step);
    };
    this.step = step;
    this.frame = 0;
    this.invalidate();
  }

  // ================================================================== the sound: playing it as edited

  /** Plays the sound as it will be saved: muted stretches silent, the narration in place of the recording's own. */
  #previewSound() {
    const p = this.player, t = this.time;
    const playing = p.playing && !this.narrating;
    if (p.video) p.video.muted = !!this.narrating || this.edit.noSound || this.edit.narrated || this.edit.isMuted(t) || !!this.apart;
    this.#previewApart(t, playing);
    const n = this.edit.narrated && !this.edit.noSound ? this.edit.narration : null;
    const seg = n && playing && !this.edit.isMuted(t) ? n.segments.find(s => t >= s.start && t < s.end) : null;
    if (!seg) { this.#stopNarrationPlayback(); return; }
    const want = seg.offset + (t - seg.start);
    const now = this.narrPlay;
    if (now && now.seg === seg && Math.abs(now.offset + (now.ctx.currentTime - now.at) - want) < 0.12) return;
    this.#stopNarrationPlayback();
    const ctx = this.#soundOut(n.rate);
    if (this.narrBufferFor !== n) {
      this.narrBuffer = ctx.createBuffer(1, Math.max(1, n.pcm.length), n.rate);
      this.narrBuffer.copyToChannel(n.pcm, 0);
      this.narrBufferFor = n;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.narrBuffer;
    src.connect(ctx.destination);
    src.start(0, Math.min(want, this.narrBuffer.duration), Math.max(0.01, seg.end - t));
    this.narrPlay = { seg, src, ctx, at: ctx.currentTime, offset: want };
  }

  /** A kept-apart recording (soundtracks.js): the microphone and the computer's sound, each in its own audio element at
   *  its level (a narration in the microphone's place), kept in step with the picture as the narration is. */
  #previewApart(t, playing) {
    const a = this.apart;
    if (!a) return;
    if (!playing || this.edit.noSound) { this.#stopApart(); return; }
    const muted = this.edit.isMuted(t);
    a.mic.volume = this.edit.narrated ? 0 : this.edit.levels.mic;
    a.computer.volume = this.edit.levels.computer;
    for (const el of [a.mic, a.computer]) {
      el.muted = muted;
      if (el.paused) { el.currentTime = t; el.play().catch(() => {}); }
      else if (!el.seeking && Math.abs(el.currentTime - t) > 0.15) el.currentTime = t;   // (a cut skipped, or drift)
    }
  }

  #stopApart() {
    const a = this.apart;
    if (!a) return;
    for (const el of [a.mic, a.computer]) if (!el.paused) el.pause();
  }

  // ================================================================== LEVELS (a recording with its two sounds kept apart)

  /** The two sounds are kept apart, and there's sound to set. */
  get #showsLevels() { return !!this.apart && !this.edit.noSound && !this.soundOnly; }

  get #levelsText() {
    const pct = v => `${Math.round(v * 100)}%`;
    return `LEVELS · ${this.edit.narrated ? 'NARRATION' : `MIC ${pct(this.edit.levels.mic)}`} · COMPUTER ${pct(this.edit.levels.computer)}`;
  }

  /** The LEVELS chip, at the sound lane's right end (lit with the accent when either level isn't 100%). */
  #paintLevelsChip(ctx, g) {
    if (!this.#showsLevels) { this.levelsChip = null; return; }
    ctx.save();
    ctx.font = '700 10.5px "Segoe UI", system-ui, sans-serif';
    const text = this.#levelsText, w = ctx.measureText(text).width + 18, h = g.soundH - 6;
    const r = { x: g.x1 - w - 4, y: g.soundY + 3, w, h };
    this.levelsChip = r;
    ctx.fillStyle = this.edit.levelsChanged ? this.#css('--accent') : 'rgba(14,16,22,0.8)';
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, r.h / 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, r.x + r.w / 2, r.y + r.h / 2 + 0.5);
    ctx.restore();
  }

  #onLevelsChip(x, y) { const r = this.levelsChip; return !!r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h; }

  /** The levels' sliders, over the chip: one Undo step for each time it's opened and changed. */
  showLevels() {
    if (!this.#showsLevels || this.saving || this.narrating) return;
    const r = this.levelsChip, box = this.tlCanvas.getBoundingClientRect();
    if (!r) return;
    let pushed = false;
    this.player.pause();
    // (the chip as the anchor: a press on it while open closes the panel, rather than closing and opening it again)
    openLevels({ getBoundingClientRect: () => new DOMRect(box.left + r.x, box.top + r.y, r.w, r.h), setAttribute() {},
      contains: el => el === this.tlCanvas && this.overLevels }, {
      levels: () => this.edit.levels,
      narrated: this.edit.narrated,
      set: (which, v) => {
        if (!pushed) { this.pushUndo(); pushed = true; }
        if (which === 'both') { this.edit.setLevel('mic', 1); this.edit.setLevel('computer', 1); } else this.edit.setLevel(which, v);
        this.#updateChrome();
        this.invalidate();
      },
    });
  }

  // ================================================================== WEBCAM (a recording with the webcam kept apart)

  /** The picture (base, track 1's frame at t) rebuilt as the edit says, where it changes the webcam (webcamedit.js).
   *  The two kept-apart tracks are read in the background; until their frames are in, track 1 shows as it is. */
  #webcamPicture(t) {
    const wc = this.webcam;
    if (!wc || !webcamChanges(wc.placement, this.edit, t, this.base.width, this.base.height)) return;
    if (!wc.frames) wc.frames = webcamFrames(this.recording.blob, () => this.invalidate(100));
    wc.frames.want(t);
    const f = wc.frames.frames;
    if (!f?.patch || !f.cam) return;
    rebuildWebcam(this.baseCtx, this.base.width, this.base.height, wc.placement, this.edit, t, f.patch, f.cam);
  }

  /** The WEBCAM chip, over the picture's top right corner (lit with the accent when the edit changes the webcam). */
  #paintWebcamChip(g) {
    if (!this.webcam || !this.view) { this.webcamChip = null; return; }
    const { k, x, y } = this.view;
    g.save();
    g.font = '700 10.5px "Segoe UI", system-ui, sans-serif';
    const text = webcamText(this.edit), w = g.measureText(text).width + 18, h = 22;
    const r = { x: x + this.base.width * k - w - 10, y: y + 10, w, h };
    this.webcamChip = r;
    g.fillStyle = this.edit.webcamChanged ? this.#css('--accent') : 'rgba(14,16,22,0.8)';
    g.beginPath(); g.roundRect(r.x, r.y, r.w, r.h, r.h / 2); g.fill();
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, r.x + r.w / 2, r.y + r.h / 2 + 0.5);
    g.restore();
  }

  #onWebcamChip(e) {
    const r = this.webcamChip;
    if (!r) return false;
    const box = this.canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  /** The webcam's panel, under the chip: one Undo step for each time it's opened and changed. */
  showWebcam() {
    if (!this.webcam || this.saving || this.narrating) return;
    const r = this.webcamChip, box = this.canvas.getBoundingClientRect();
    if (!r) return;
    this.#commitText();
    this.player.pause();
    let pushed = false;
    // (Swap and Hide: the stretch selected on the timeline, or the whole recording with none)
    const selected = () => !!this.selection && Math.abs(this.selection.b - this.selection.a) >= 0.05;
    const span = () => selected() ? [Math.min(this.selection.a, this.selection.b), Math.max(this.selection.a, this.selection.b)] : [0, this.edit.duration];
    openWebcam({ getBoundingClientRect: () => new DOMRect(box.left + r.x, box.top + r.y, r.w, r.h), setAttribute() {},
      contains: el => el === this.canvas && this.overWebcam }, {
      corners: CORNERS,
      cornerName,
      get: () => {
        const [a, b] = span(), covers = list => list.some(r => r.start <= a && r.end >= b), touches = list => list.some(r => r.end > a && r.start < b);
        const e = this.edit;
        return { corner: e.webcamCorner, scale: e.webcamScale, shape: e.webcamShape, hidden: e.webcamHidden.length, swapped: e.webcamSwapped.length,
          changed: e.webcamChanged, canSwap: !covers(e.webcamSwapped), canUnswap: touches(e.webcamSwapped), canHide: !covers(e.webcamHidden), canShow: touches(e.webcamHidden) };
      },
      canHide: selected,
      act: (what, v) => {
        if (!pushed) { this.pushUndo(); pushed = true; }
        const e = this.edit;
        if (what === 'corner') e.webcamCorner = v;
        else if (what === 'shape') e.webcamShape = v;
        else if (what === 'smaller') e.setWebcamScale(stepScale(e.webcamScale, -1));
        else if (what === 'larger') e.setWebcamScale(stepScale(e.webcamScale, 1));
        else if (what === 'hide') e.hideWebcam(...span());
        else if (what === 'show') e.showWebcam(...span());
        else if (what === 'swap') e.swapWebcam(...span());
        else if (what === 'unswap') e.unswapWebcam(...span());
        else if (what === 'reset') e.webcamAsRecorded();
        this.#updateChrome();
        this.invalidate();
      },
    });
  }

  #stopNarrationPlayback() {
    if (!this.narrPlay) return;
    try { this.narrPlay.src.stop(); } catch { /* already over */ }
    this.narrPlay.src.disconnect();
    this.narrPlay = null;
  }

  /** Whether there's any sound to mute: the narration, or the recording's own (while it's still being read: assume so). */
  get #hasSound() { return this.edit.narrated || this.summary !== null; }

  /** Remove sound: the saved copy has no sound track at all; again, the sound comes back as it was (mutes and all). */
  toggleNoSound() {
    if (!this.player || this.narrating || this.saving) return;
    if (!this.edit.noSound && !this.#hasSound) return;
    this.pushUndo();
    this.edit.noSound = !this.edit.noSound;
    this.toast(this.edit.noSound ? 'Sound removed: no sound track' : 'The sound is back');
  }

  /** Mute the selected stretch, or bring its sound back when all of it is muted (U). */
  toggleMute() {
    const s = this.selection;
    if (!s || s.b - s.a < 0.05 || !this.#hasSound || this.edit.noSound) return;
    this.pushUndo();
    if (this.edit.allMuted(s.a, s.b)) this.edit.unmute(s.a, s.b);
    else this.edit.mute(s.a, s.b);
  }

  /** Original sound or the narration. */
  setNarrationInUse(on) {
    if (!this.edit.narration || this.edit.useNarration === on) return;
    this.pushUndo();
    this.edit.useNarration = on;
  }

  // ================================================================== the sound: narrating

  /** Narrate…: the microphone first, then a panel over the video that starts the take. */
  async narrate() {
    if (!this.player || this.narrating || this.saving || this.edit.noSound) return;
    this.#commitText();
    this.player.pause();
    // From the playhead too, when it's somewhere in the middle: to redo one line without the rest.
    const here = this.edit.skipRemoved(this.time);
    const fromHere = here > this.edit.trimStart + 0.3 && here < this.edit.trimEnd - 0.3 ? here : null;
    const { stream, error } = await openMicrophone();
    if (!stream) { this.toast(`Couldn’t use the microphone: ${error}`, true); return; }
    let listener;
    try { listener = await listen(stream); } catch (e) {
      stream.getTracks().forEach(t => t.stop());
      this.toast(`Couldn’t listen to the microphone: ${e?.message || e}`, true);
      return;
    }
    this.narrating = { phase: 'ready', stream, listener, pairs: [], fromHere };
    this.#showNarratePanel();
  }

  #showNarratePanel() {
    const nr = this.narrating, panel = this.narratePanel;
    panel.hidden = !nr;
    if (!nr) return;
    panel.dataset.phase = nr.phase;
    if (nr.phase !== 'recording') panel.querySelector('.nr-time').textContent = '';   // not the last take's
    const len = fmt(this.edit.outputDuration);
    panel.querySelector('.nr-title').textContent = nr.phase === 'recording' ? 'Narrating' : nr.phase === 'countdown' ? 'Get ready…' : 'Narrate this recording';
    const again = !!this.edit.narration;
    panel.querySelector('.nr-text').textContent = nr.phase === 'ready'
      ? (again
        ? `The recording plays while you talk. Only the stretch you talk over is replaced: stop whenever you like, and the rest of your earlier narration stays.`
        : this.apart
          ? `The recording plays (${len} long) while you talk, with its own sound turned off. What you say takes the microphone’s place, and the computer’s sound plays under it (LEVELS sets how loud). You can switch back to the original any time.`
          : `The recording plays (${len} long) while you talk${this.summary ? ', with its own sound turned off' : ''}. What you say becomes its sound, and you can switch back to ${this.summary ? 'the original' : 'no sound'} any time.${this.gif ? ' A GIF can’t hold sound, so it will save as an MP4.' : ''}`) + ' Headphones help.'
      : nr.phase === 'countdown' ? `Talk when it starts. Stop whenever you like: ${again ? 'the rest of your earlier narration stays' : 'the rest stays quiet'}.`
      : `Stop and keep (Enter) keeps this take${again ? ' over the stretch it covers' : ''} · Cancel (Esc) throws it away${again ? ' and keeps your earlier narration' : ''}`;
    const here = panel.querySelector('[data-nr="here"]');
    here.hidden = nr.phase !== 'ready' || nr.fromHere === null;
    if (!here.hidden) here.lastChild.nodeValue = `From ${fmt(this.edit.toOutput(nr.fromHere))}`;
    panel.querySelector('[data-nr="start"]').lastChild.nodeValue = nr.fromHere === null ? 'Start' : 'From the start';
  }

  #startTake(from = this.edit.trimStart) {
    const nr = this.narrating;
    if (!nr || nr.phase !== 'ready') return;
    nr.from = from;
    nr.phase = 'countdown';
    this.#showNarratePanel();
    let n = 3;
    const num = this.narratePanel.querySelector('.nr-count');
    const tickDown = () => {
      if (this.narrating !== nr) return;
      if (n === 0) {
        nr.phase = 'recording';
        this.#showNarratePanel();
        this.player.seek(nr.from);
        this.player.play().catch(() => {});
        nr.began = performance.now();
        return;
      }
      num.textContent = String(n);
      num.classList.remove('pop'); void num.offsetWidth; num.classList.add('pop');
      n--;
      nr.timer = setTimeout(tickDown, 800);
    };
    tickDown();
  }

  /** Each frame while narrating: the level, the time, and where the recording is (to line the narration up). */
  #narratingFrame() {
    const nr = this.narrating;
    this.narratePanel.querySelector('.nr-meter i').style.width = `${Math.round(nr.listener.level() * 100)}%`;
    if (nr.phase !== 'recording') return;
    if (this.player.playing) {
      nr.pairs.push({ frame: nr.listener.now(), t: this.time });
      this.narratePanel.querySelector('.nr-time').textContent = `${fmt(this.edit.toOutput(this.time))} / ${fmt(this.edit.outputDuration)}`;
    } else if (performance.now() - nr.began > 400) {
      this.#finishNarrating(true);   // it played to the end
    }
  }

  async #finishNarrating(keep) {
    const nr = this.narrating;
    if (!nr || nr.finishing) return;
    nr.finishing = true;
    clearTimeout(nr.timer);
    this.player?.pause();
    const got = await nr.listener.stop().catch(() => null);
    nr.stream.getTracks().forEach(t => t.stop());
    this.narrating = null;
    this.#showNarratePanel();
    if (!keep || !got || nr.pairs.length < 2 || !this.player) return;
    const segments = segmentsFrom(nr.pairs, got.first, got.rate);
    if (!segments.length) { this.toast('Nothing was recorded', true); return; }
    this.pushUndo();
    // The take replaces the narration only where it was recorded: from where it started to where it stopped.
    const coverA = nr.from, coverB = nr.pairs.at(-1).t;
    this.edit.narration = mergeTake(this.edit.narration, { pcm: got.pcm, rate: got.rate, segments }, coverA, coverB);
    this.edit.useNarration = true;
    const secs = segments.reduce((a, s) => a + (s.end - s.start), 0);
    // Say so if the microphone sent nothing (muted, or the wrong one): otherwise it looks recorded but plays silent.
    let peak = 0;
    for (const s of segments) {
      const a = Math.round(s.offset * got.rate), b = Math.min(got.pcm.length, a + Math.round((s.end - s.start) * got.rate));
      for (let i = a; i < b; i++) { const v = Math.abs(got.pcm[i]); if (v > peak) peak = v; }
    }
    if (peak < 0.003) this.toast(`Narration recorded (${fmt(secs)}), but it’s silent: the microphone sent no sound. Is it muted, or another one?`, true);
    else this.toast(`Narration recorded (${fmt(secs)}, loudest ${Math.round(peak * 100)}%). Press Space to hear it`);
    this.seek(this.edit.trimStart);
  }

  // ================================================================== layout and painting: the video

  #layout() {
    const dpr = devicePixelRatio || 1;
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    // A canvas is sized only when its size changes: setting it clears the canvas, even to the same size, and this runs
    // on every edit and resize, between frames, so the stage and the strip flashed blank until the next one.
    let resized = setSize(this.canvas, Math.round(W * dpr), Math.round(H * dpr));
    if (!this.player) return;
    // (no size yet: a sound alone has no picture until open() gives its stage a shape; laid out again then)
    if (!(this.player.width > 0 && this.player.height > 0)) return;
    const pad = 16;
    const k = Math.min((W - pad * 2) / this.player.width, (H - pad * 2) / this.player.height, 1 / dpr * 2);
    this.view = { k, x: (W - this.player.width * k) / 2, y: (H - this.player.height * k) / 2 };
    // The timeline: ruler, strip, and a row per mark (up to six visible; the wheel scrolls through more).
    const rows = Math.min(6, Math.max(1, this.edit?.marks.length ?? 1));
    const h = this.#tlGeom.tracksY + rows * 28 + 6;
    this.tl.style.height = `${h}px`;
    resized = setSize(this.tlCanvas, Math.round(this.tl.clientWidth * dpr), Math.round(h * dpr)) || resized;
    if (this.text) this.#styleTextBox();
    // (resized, so cleared: painted again now, not a frame later)
    if (resized && this.edit && this.base) { this.#paintStage(); this.#paintTimeline(); }
  }

  #toPicture(e) {
    const r = this.canvas.getBoundingClientRect();
    const v = this.#markView;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  }

  /** Swapped at the frame on show (the camera the whole picture, 2026-12-27): where the screen is drawn small, in the
   *  recording's pixels; null as recorded, and while the small screen is hidden. */
  get #swappedBox() {
    const t = this.time;
    if (!this.webcam || !this.base || !swappedAt(this.edit, t) || this.edit.webcamHiddenAt(t)) return null;
    return screenBox(this.webcam.placement, this.edit, t, this.base.width, this.base.height);
  }

  /** Swapped with the small screen hidden at the frame on show: the camera alone, nothing of the screen to draw on. */
  get #screenHidden() { return !!this.webcam && swappedAt(this.edit, this.time) && this.edit.webcamHiddenAt(this.time); }

  /** Where the recording's screen is on the stage: the frame, or while swapped the small screen (marks belong to the
   *  screen: they're drawn, picked and drawn anew there). */
  get #markView() {
    const { k, x, y } = this.view, b = this.#swappedBox;
    return b ? { k: k * b.width / Math.max(1, this.base.width), x: x + b.x * k, y: y + b.y * k } : this.view;
  }

  get hitTol() { return 6 / this.#markView.k; }

  #visibleMarks(t = this.time) { return this.edit.marks.filter(m => m.visibleAt(t)); }

  #paintStage() {
    const g = this.ctx, dpr = devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.player || !this.view) return;
    if (this.soundOnly) { this.#paintSoundStage(g, dpr); return; }
    const { k, x, y } = this.view, t = this.time;
    this.baseCtx.clearRect(0, 0, this.base.width, this.base.height);
    try { this.baseCtx.drawImage(this.player.image, 0, 0, this.base.width, this.base.height); } catch { /* not ready yet */ }
    this.#webcamPicture(t);
    const marks = this.edit.marks.filter(m => !(this.text && m === this.text.vm));
    compose(this.compCtx, this.base, marks, t, this.webcam ? drawnAt(this.webcam.placement, this.edit, t, this.base.width, this.base.height) : null);
    if (this.draft) { this.compCtx.save(); this.draft.draw(this.compCtx, this.base); this.compCtx.restore(); }
    // swapped: the camera the whole picture, the screen (marks and all) small in the corner
    if (this.webcam && swappedAt(this.edit, t))
      swapInto(this.compCtx, this.base.width, this.base.height, this.webcam.placement, this.edit, t, this.webcam.frames?.frames?.cam ?? null);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingQuality = 'high';
    g.drawImage(this.comp, x, y, this.base.width * k, this.base.height * k);
    if (this.edit.isRemoved(t)) {
      g.fillStyle = 'rgba(10,12,18,0.55)';
      g.fillRect(x, y, this.base.width * k, this.base.height * k);
      g.fillStyle = '#fff';
      g.font = '700 14px "Segoe UI", system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText('Cut: not in the saved copy', x + this.base.width * k / 2, y + this.base.height * k / 2);
      g.textAlign = 'left';
    }
    this.#paintWebcamChip(g);
    const sel = this.selected;
    if (sel && sel.visibleAt(t) && !this.text && this.drag?.kind !== 'draw' && !this.#screenHidden) {
      const { k, x, y } = this.#markView;
      const b = sel.mark.bounds;
      g.save();
      g.globalAlpha = 0.9;
      g.strokeStyle = this.#css('--accent');
      g.lineWidth = 1.25;
      g.setLineDash([4, 3]);
      g.strokeRect(x + b.x * k, y + b.y * k, b.w * k, b.h * k);
      g.restore();
      for (const h of sel.mark.handles) {
        g.fillStyle = '#fff';
        g.beginPath(); g.arc(x + h.x * k, y + h.y * k, 5.5, 0, Math.PI * 2); g.fill();
        g.strokeStyle = this.#css('--accent'); g.lineWidth = 2; g.stroke();
      }
    }
  }

  /** The sound's loudness in `buckets` steps along the whole recording (0..1, loudest 1), cached per size. */
  #soundShape(buckets) {
    if (!this.summary) return null;
    const key = `${buckets}`;
    if (this.shapeFor !== this.summary || this.shapeKey !== key) {
      // (each bucket's loudness from the summary's milliseconds in it)
      const rms = this.summary.rms, len = Math.min(rms.length, Math.ceil(this.player.duration * SUMMARY_RATE));
      const env = new Float32Array(buckets);
      let top = 0;
      for (let b = 0; b < buckets; b++) {
        const a = Math.floor(b * len / buckets), e = Math.max(a + 1, Math.floor((b + 1) * len / buckets));
        let sum = 0;
        for (let i = a; i < e; i++) sum += rms[i] * rms[i];
        env[b] = Math.sqrt(sum / (e - a));
        top = Math.max(top, env[b]);
      }
      if (top > 0) for (let b = 0; b < buckets; b++) env[b] = Math.min(1, Math.pow(env[b] / top, 0.8));
      this.shape = env; this.shapeFor = this.summary; this.shapeKey = key;
    }
    return this.shape;
  }

  /**
   * Sound alone, on the stage: the whole recording as tall rounded bars on a soft card. Played (before the playhead)
   * in the accent colors, the rest quiet; cut stretches faded and outlined, muted ones in red; markers as numbered
   * flags; the playhead a bright line. Click or drag on it to move through.
   */
  #paintSoundStage(g, dpr) {
    if (!this.view) return;
    const { k, x, y } = this.view, t = this.time, D = this.player.duration;
    const w = this.player.width * k, h = this.player.height * k;
    if (!(w > 0 && h > 0 && isFinite(x) && isFinite(y))) return;   // (not laid out yet)
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // the card
    g.save();
    g.beginPath(); g.roundRect(x, y, w, h, 18);
    const bg = g.createLinearGradient(x, y, x + w, y + h);
    bg.addColorStop(0, this.#css('--surface')); bg.addColorStop(1, this.#css('--surface-hi'));
    g.fillStyle = bg; g.fill();
    g.strokeStyle = this.#css('--border'); g.lineWidth = 1; g.stroke();
    g.restore();
    const padX = 34, top = y + 54, bh = h - 54 - 40, left = x + padX, width = w - padX * 2;
    // what it is, top left; the time, top right
    g.font = '700 13px "Segoe UI", system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.fillStyle = this.#css('--dim');
    g.fillText('SOUND', left, y + 28);
    g.textAlign = 'right';
    g.fillStyle = this.#css('--text');
    g.font = '800 20px "Segoe UI", system-ui, sans-serif';
    g.fillText(`${fmt(this.edit.toOutput(t))} / ${fmt(this.edit.outputDuration)}`, left + width, y + 28);
    g.textAlign = 'left';
    const slot = 6, n = Math.max(20, Math.floor(width / slot));
    const env = this.#soundShape(n);
    if (!env) {
      g.fillStyle = this.#css('--faint');
      g.font = '600 14px "Segoe UI", system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText(this.summary === null ? 'This recording has no sound' : 'Reading the sound…', left + width / 2, top + bh / 2);
      g.textAlign = 'left';
      return;
    }
    const accent = this.#css('--accent'), px = left + (t / D) * width;
    const accent2 = this.#css('--accent2'), quiet = this.#css('--border');
    const grad = g.createLinearGradient(left, 0, left + width, 0);
    grad.addColorStop(0, accent); grad.addColorStop(1, accent2);
    const sw = width / n, bw = Math.max(1.5, sw - 2);
    for (let i = 0; i < n; i++) {
      const at = (i + 0.5) / n * D, bx = left + i * sw + (sw - bw) / 2;
      const v = Math.max(0.05, env[i]) * bh;
      const cut = this.edit.isRemoved(at), muted = this.edit.isMuted(at);
      g.globalAlpha = cut ? 0.18 : 1;
      g.fillStyle = muted ? 'rgba(255,107,107,0.75)' : bx + bw / 2 <= px ? grad : quiet;
      g.beginPath(); g.roundRect(bx, top + (bh - v) / 2, bw, v, Math.min(bw / 2, 3)); g.fill();
    }
    g.globalAlpha = 1;
    // cut stretches: a dashed outline and what it means
    for (const r of this.edit.removed) {
      const a = left + (r.start / D) * width, b = left + (r.end / D) * width;
      g.save();
      g.setLineDash([5, 4]); g.strokeStyle = this.#css('--faint'); g.lineWidth = 1;
      g.beginPath(); g.roundRect(a, top - 6, b - a, bh + 12, 8); g.stroke();
      g.restore();
      if (b - a > 40) { g.fillStyle = this.#css('--dim'); g.font = '700 11px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('CUT', (a + b) / 2, top + bh + 18); g.textAlign = 'left'; }
    }
    // the selected stretch
    if (this.selection) {
      const a = left + (this.selection.a / D) * width, b = left + (this.selection.b / D) * width;
      g.save(); g.globalAlpha = 0.16; g.fillStyle = accent; g.fillRect(a, top - 6, b - a, bh + 12); g.restore();
    }
    // markers
    g.font = '700 11px "Segoe UI", system-ui, sans-serif';
    this.edit.markers.forEach((m, i) => {
      const mx = left + (m / D) * width;
      g.strokeStyle = 'rgba(245,165,36,0.85)'; g.setLineDash([2, 3]); g.lineWidth = 1;
      g.beginPath(); g.moveTo(mx, top - 4); g.lineTo(mx, top + bh + 4); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#f5a524'; g.beginPath(); g.roundRect(mx - 9, top - 24, 18, 16, 4); g.fill();
      g.fillStyle = '#1b1b1b'; g.textAlign = 'center'; g.fillText(String(i + 1), mx, top - 16); g.textAlign = 'left';
    });
    // the playhead
    g.fillStyle = this.#css('--text');
    g.fillRect(px - 1, top - 10, 2, bh + 20);
    g.beginPath(); g.arc(px, top - 10, 5, 0, Math.PI * 2); g.fill();
    g.textBaseline = 'alphabetic';
  }

  // ================================================================== painting: the timeline

  get #tlGeom() {
    const W = this.tl.clientWidth, pad = 16;
    const soundY = 26 + 58 + 6, soundH = 24;
    return { W, x0: pad, x1: W - pad, ruler: 26, stripY: 26, stripH: 58, soundY, soundH, tracksY: soundY + soundH + 10, rowH: 28 };
  }

  #tx(t) { const g = this.#tlGeom; return g.x0 + (t / this.player.duration) * (g.x1 - g.x0); }
  #tt(x) { const g = this.#tlGeom; return Math.max(0, Math.min(this.player.duration, ((x - g.x0) / (g.x1 - g.x0)) * this.player.duration)); }

  async #makeThumbnails() {
    if (this.soundOnly) { this.thumbs = []; return; }   // the strip shows the sound's shape instead
    const g = this.#tlGeom;
    const aspect = this.player.width / this.player.height;
    const tw = Math.max(24, Math.round(g.stripH * aspect));
    const count = Math.max(1, Math.ceil((g.x1 - g.x0) / tw));
    const th = g.stripH, owner = this.player;
    // Once per recording and number of thumbnails: a resize that keeps the number just draws them wider or narrower.
    // (The editor's first layout and the stage's resize used to make the whole strip twice at once.)
    if (this.thumbsFor === owner && this.thumbCount === count) return;
    this.thumbsFor = owner;
    this.thumbCount = count;
    const run = ++this.thumbRun;
    const live = () => this.thumbRun === run && this.player === owner;
    const times = Array.from({ length: count }, (_, i) => (i + 0.5) / count * owner.duration);
    if (this.gif) {
      this.thumbs = times.map(t => (owner.frames.find(f => t >= f.start && t < f.start + f.duration) ?? owner.frames.at(-1)).image);
      this.invalidate();
      return;
    }
    // Made while it recorded (recorder.js): the nearest to each, at once.
    const made = recordedStrips.get(this.recording.blob);
    if (made?.length) {
      this.thumbs = times.map(t => made.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a).image);
      this.invalidate();
      return;
    }
    // Otherwise read once from the start, decoding each frame once (Mediabunny). Seeking a video to each one instead
    // decoded everything since the last keyframe every time, and a browser's recording may have one in a minute.
    const thumbs = [];
    const add = image => {
      thumbs.push(image);
      this.thumbs = [...thumbs];
      this.invalidate();
    };
    const w = Math.max(2, Math.round(th * 2 * aspect)), h = th * 2;
    try {
      const M = await import('./vendor/mediabunny/mediabunny.min.js');
      const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(this.recording.blob) });
      try {
        const track = await input.getPrimaryVideoTrack();
        if (!track) throw new Error('no picture');
        let last = null;
        for await (const sample of new M.VideoSampleSink(track).samplesAtTimestamps(times.map(t => Math.min(t, owner.duration - 0.05)))) {
          if (!live()) { sample?.close(); return; }
          if (sample) {
            const c = new OffscreenCanvas(w, h);
            sample.draw(c.getContext('2d'), 0, 0, w, h);
            sample.close();
            last = c;
          }
          if (last) add(last);
        }
        if (thumbs.length === count) return;
      } finally { input.dispose?.(); }
    } catch { /* read it the old way, below */ }
    if (!live()) return;
    thumbs.length = 0;
    // A second, silent copy of the video, sought along the recording.
    const v = document.createElement('video');
    v.muted = true;
    v.src = this.url;
    await new Promise(r => { v.onloadeddata = r; setTimeout(r, 3000); });
    for (let i = 0; i < count && live(); i++) {
      v.currentTime = Math.min(owner.duration - 0.05, times[i]);
      await new Promise(r => { v.onseeked = r; setTimeout(r, 1500); });
      const c = new OffscreenCanvas(Math.round(th * aspect), th);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      add(c);
    }
    v.removeAttribute('src');
    v.load();
  }

  /** A theme color as a canvas can use it: the variable's light-dark() resolved by the browser to an rgb() color. */
  #css(name) {
    if (!this.probe) { this.probe = document.createElement('i'); this.probe.hidden = true; this.root.append(this.probe); }
    this.probe.style.color = `var(${name})`;
    return getComputedStyle(this.probe).color;
  }

  #paintTimeline() {
    if (!this.player) return;
    const ctx = this.tlCtx, dpr = devicePixelRatio || 1, g = this.#tlGeom, D = this.player.duration;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const H = this.tl.clientHeight;
    ctx.fillStyle = this.#css('--header');
    ctx.fillRect(0, 0, g.W, H);
    const text = this.#css('--text'), dim = this.#css('--dim'), faint = this.#css('--faint'), accent = this.#css('--accent');

    // ruler
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300];
    const every = steps.find(s => (s / D) * (g.x1 - g.x0) >= 70) ?? 600;
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= D + 1e-6; t += every) {
      const x = this.#tx(t);
      ctx.fillStyle = faint;
      ctx.fillRect(x, 17, 1, 7);
      ctx.fillText(short(t), x + 3, 11);
    }

    // the strip of thumbnails
    const sy = g.stripY, sh = g.stripH;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(g.x0, sy, g.x1 - g.x0, sh, 8); ctx.clip();
    ctx.fillStyle = '#0b0c10';
    ctx.fillRect(g.x0, sy, g.x1 - g.x0, sh);
    const n = this.thumbs.length;
    if (n) {
      const cw = (g.x1 - g.x0) / Math.max(n, this.thumbCount || n);
      for (let i = 0; i < n; i++) ctx.drawImage(this.thumbs[i], g.x0 + i * cw, sy, cw - 1, sh);
    }
    if (this.soundOnly) {   // sound alone: the strip is its shape
      const m = Math.max(20, Math.floor((g.x1 - g.x0) / 4)), env = this.#soundShape(m);
      if (env) {
        const grad = ctx.createLinearGradient(g.x0, 0, g.x1, 0);
        grad.addColorStop(0, '#4c8dff'); grad.addColorStop(1, '#8b5cf6');
        ctx.fillStyle = grad;
        const cw = (g.x1 - g.x0) / m;
        for (let i = 0; i < m; i++) { const v = Math.max(0.06, env[i]) * (sh - 12); ctx.beginPath(); ctx.roundRect(g.x0 + i * cw + 0.5, sy + (sh - v) / 2, Math.max(1, cw - 1.5), v, 1.5); ctx.fill(); }
      }
    }
    // removed stretches: darkened and hatched
    for (const r of this.edit.removed) {
      const a = this.#tx(r.start), b = this.#tx(r.end);
      ctx.fillStyle = 'rgba(10,12,18,0.72)';
      ctx.fillRect(a, sy, b - a, sh);
      ctx.save();
      ctx.beginPath(); ctx.rect(a, sy, b - a, sh); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      for (let x = a - sh; x < b; x += 9) { ctx.beginPath(); ctx.moveTo(x, sy + sh); ctx.lineTo(x + sh, sy); ctx.stroke(); }
      ctx.restore();
    }
    // the selected stretch
    if (this.selection) {
      const a = this.#tx(this.selection.a), b = this.#tx(this.selection.b);
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = accent;
      ctx.fillRect(a, sy, b - a, sh);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(a + 1, sy + 1, b - a - 2, sh - 2);
    }
    ctx.restore();
    this.#paintSound(ctx, g, faint);

    // trim handles
    for (const [t, side] of [[this.edit.trimStart, -1], [this.edit.trimEnd, 1]]) {
      const x = this.#tx(t);
      ctx.fillStyle = '#7c6cf6';
      ctx.beginPath(); ctx.roundRect(side < 0 ? x - 7 : x, sy - 2, 7, sh + 4, 3); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.8)';
      ctx.fillRect(side < 0 ? x - 4 : x + 3, sy + sh / 2 - 8, 1.5, 16);
    }

    // markers: numbered tags above the strip, a dotted line down through it
    this.edit.markers.forEach((m, i) => {
      const x = this.#tx(m);
      ctx.strokeStyle = 'rgba(245,165,36,0.8)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(x, sy); ctx.lineTo(x, H); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = i === this.selectedMarker ? '#ffb340' : '#f5a524';
      ctx.beginPath(); ctx.roundRect(x - 9, 2, 18, 16, 4); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x - 4, 18); ctx.lineTo(x + 4, 18); ctx.lineTo(x, 23); ctx.fill();
      ctx.fillStyle = '#1b1b1b';
      ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), x, 10.5);
      ctx.textAlign = 'left';
    });

    // a track per mark
    const rows = this.edit.marks.slice(this.trackScroll, this.trackScroll + 6);
    rows.forEach((vm, i) => {
      const y = g.tracksY + i * g.rowH;
      const a = this.#tx(vm.start), b = this.#tx(vm.end);
      const m = vm.mark;
      const blur = m instanceof RectMark && (m.kind === RectKind.Blur || m.kind === RectKind.Redact);
      const col = blur ? '#6b7280' : m.color;
      ctx.fillStyle = col;
      ctx.globalAlpha = vm === this.selected ? 1 : 0.85;
      ctx.beginPath(); ctx.roundRect(a, y, Math.max(6, b - a), g.rowH - 6, 6); ctx.fill();
      ctx.globalAlpha = 1;
      if (vm === this.selected) { ctx.strokeStyle = text; ctx.lineWidth = 2; ctx.stroke(); }
      ctx.fillStyle = blur || !isLight(col) ? '#fff' : '#111';
      ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
      const label = markName(m), secs = `${(vm.end - vm.start).toFixed(1)} s`;
      ctx.save(); ctx.beginPath(); ctx.rect(a, y, Math.max(6, b - a), g.rowH - 6); ctx.clip();
      ctx.fillText(label, a + 8, y + (g.rowH - 6) / 2 + 0.5);
      ctx.textAlign = 'right';
      ctx.fillText(secs, b - 8, y + (g.rowH - 6) / 2 + 0.5);
      ctx.textAlign = 'left';
      ctx.restore();
    });
    if (!this.edit.marks.length) {
      ctx.fillStyle = faint;
      ctx.font = '13px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(this.soundOnly ? 'Drag across the timeline to select a stretch: Cut takes it out (Delete), Mute silences it (U). M drops a marker.'
        : 'Pause where something should appear, then draw on the video: each mark gets a track here.', g.x0, g.tracksY + 11);
    }

    // the playhead
    const px = this.#tx(this.time);
    ctx.fillStyle = '#fff';
    ctx.fillRect(px - 1, 20, 2, H - 20);
    ctx.beginPath(); ctx.arc(px, 22, 6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 1; ctx.stroke();
    void accent; void dim;
  }

  /** The sound lane: the sound's shape (the narration in peach, the recording's own in blue), muted stretches hatched. */
  #paintSound(ctx, g, faint) {
    const y = g.soundY, h = g.soundH, D = this.player.duration;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(g.x0, y, g.x1 - g.x0, h, 6); ctx.clip();
    ctx.fillStyle = 'rgba(127,127,140,0.12)';
    ctx.fillRect(g.x0, y, g.x1 - g.x0, h);
    const n = this.edit.narrated ? this.edit.narration : null;
    const source = n ?? this.summary;
    if (source && this.envFor !== source) {
      const buckets = Math.max(50, Math.round((g.x1 - g.x0) / 3));
      this.env = n ? envelope(D, buckets, t => narrationAt(n, t)) : this.#peaks(buckets);
      this.envFor = source;
    }
    if (source && this.env) {
      const bw = (g.x1 - g.x0) / this.env.length;
      const grad = ctx.createLinearGradient(g.x0, 0, g.x1, 0);
      if (n) { grad.addColorStop(0, '#fb923c'); grad.addColorStop(1, '#ec4899'); } else { grad.addColorStop(0, this.#css('--accent')); grad.addColorStop(1, this.#css('--accent2')); }
      ctx.fillStyle = grad;
      for (let i = 0; i < this.env.length; i++) {
        const v = Math.max(0.06, this.env[i]) * (h - 6);
        ctx.fillRect(g.x0 + i * bw, y + (h - v) / 2, Math.max(1, bw - 1), v);
      }
    }
    // the cut stretches are dim here too
    for (const r of this.edit.removed) { ctx.fillStyle = 'rgba(10,12,18,0.6)'; ctx.fillRect(this.#tx(r.start), y, this.#tx(r.end) - this.#tx(r.start), h); }
    // muted: hatched in red, with a muted-speaker mark when there's room
    for (const m of this.edit.muted) {
      const a = this.#tx(m.start), b = this.#tx(m.end);
      ctx.fillStyle = 'rgba(229,72,77,0.28)';
      ctx.fillRect(a, y, b - a, h);
      ctx.save(); ctx.beginPath(); ctx.rect(a, y, b - a, h); ctx.clip();
      ctx.strokeStyle = 'rgba(255,107,107,0.55)'; ctx.lineWidth = 1.5;
      for (let x = a - h; x < b; x += 7) { ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x + h, y); ctx.stroke(); }
      ctx.restore();
      if (b - a > 26) { ctx.fillStyle = '#ff6b6b'; ctx.font = '700 11px "Segoe UI", system-ui, sans-serif'; ctx.fillText('MUTED', a + 6, y + h / 2 + 0.5); }
    }
    if (this.selection) {
      const a = this.#tx(this.selection.a), b = this.#tx(this.selection.b);
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = this.#css('--accent');
      ctx.fillRect(a, y, b - a, h);
      ctx.restore();
    }
    ctx.restore();
    // what it is, on the left
    ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
    if (this.edit.noSound) { this.levelsChip = null; this.#paintNoSound(ctx, g); return; }
    const label = n ? 'NARRATION' : this.summary === undefined ? 'SOUND' : this.summary ? 'ORIGINAL SOUND' : 'NO SOUND · Narrate… to add some';
    const lw = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(10,12,18,0.55)';
    ctx.beginPath(); ctx.roundRect(g.x0 + 4, y + 4, lw, h - 8, 4); ctx.fill();
    ctx.fillStyle = n ? '#ffb38a' : this.summary ? '#a3c2ff' : faint;
    ctx.fillText(label, g.x0 + 10, y + h / 2 + 0.5);
    this.#paintLevelsChip(ctx, g);
  }

  /** The recording's own sound's loudest in `buckets` steps along it (0–1), from the summary's milliseconds. */
  #peaks(buckets) {
    const peak = this.summary.peak, len = Math.min(peak.length, Math.ceil(this.player.duration * SUMMARY_RATE));
    const env = new Float32Array(buckets);
    for (let b = 0; b < buckets; b++) {
      const a = Math.floor(b * len / buckets), e = Math.max(a + 1, Math.floor((b + 1) * len / buckets));
      let top = 0;
      for (let i = a; i < e; i++) if (peak[i] > top) top = peak[i];
      env[b] = Math.min(1, top * 1.4);
    }
    return env;
  }

  /** Remove sound, on the sound lane: the sound it had, faded under a quiet veil, and what saving will do. */
  #paintNoSound(ctx, g) {
    const y = g.soundY, h = g.soundH, w = g.x1 - g.x0;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(g.x0, y, w, h, 6); ctx.clip();
    ctx.fillStyle = this.#css('--surface');
    ctx.fillRect(g.x0, y, w, h);
    ctx.strokeStyle = 'rgba(127,127,140,0.16)'; ctx.lineWidth = 1;
    for (let x = g.x0 - h; x < g.x1; x += 6) { ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x + h, y); ctx.stroke(); }
    ctx.restore();
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(127,127,140,0.55)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(g.x0 + 0.5, y + 0.5, w - 1, h - 1, 6); ctx.stroke();
    ctx.restore();
    // in the middle: the struck-through speaker and what it means
    ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
    const text = 'SOUND REMOVED', sub = ' · the copy you save has no sound track';
    const tw = ctx.measureText(text).width;
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    const sw = w > 520 ? ctx.measureText(sub).width : 0;
    const iw = 16, total = iw + 8 + tw + sw, x = g.x0 + (w - total) / 2, cy = y + h / 2;
    ctx.save();
    ctx.translate(x, cy - 8); ctx.scale(16 / 24, 16 / 24);
    ctx.strokeStyle = this.#css('--text'); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.stroke(new Path2D('M4 9.5h3.5L12 5.5v13l-4.5-4H4z')); ctx.stroke(new Path2D('M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11')); ctx.stroke(new Path2D('M3.5 3.5l17 17'));
    ctx.restore();
    ctx.fillStyle = this.#css('--text');
    ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(text, x + iw + 8, cy + 0.5);
    if (sw) { ctx.fillStyle = this.#css('--dim'); ctx.font = '600 11px "Segoe UI", system-ui, sans-serif'; ctx.fillText(sub, x + iw + 8 + tw, cy + 0.5); }
  }

  // ================================================================== the bar below

  #updateBar() {
    if (!this.player) return;
    const out = this.edit.toOutput(this.time), total = this.edit.outputDuration;
    const bar = this.root.querySelector('.ve-bar');
    bar.querySelector('.ve-time').textContent = `${fmt(out)} / ${fmt(total)}`;
    const marks = this.edit.marks.length, markers = this.edit.markers.length;
    const muted = this.edit.muted.length;
    bar.querySelector('.ve-info').textContent = [
      Math.abs(total - this.player.duration) > 0.05 ? `edited from ${fmt(this.player.duration)}` : null,
      marks ? `${marks} mark${marks === 1 ? '' : 's'}` : null,
      markers ? `${markers} marker${markers === 1 ? '' : 's'}` : null,
      this.edit.noSound ? 'no sound' : this.edit.narrated ? 'narrated' : null,
      muted && !this.edit.noSound ? `${muted} muted` : null,
    ].filter(Boolean).join(' · ');
    const loopBtn = bar.querySelector('[data-act="ve-loop"]');
    loopBtn.classList.toggle('on', !!this.loop);
    loopBtn.setAttribute('aria-pressed', String(!!this.loop));
    const playBtn = bar.querySelector('[data-act="ve-play"]');
    const playing = this.player.playing;
    if (playBtn.dataset.state !== String(playing)) {
      playBtn.dataset.state = String(playing);
      playBtn.innerHTML = playing
        ? '<svg viewBox="0 0 24 24" class="ico"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>'
        : '<svg viewBox="0 0 24 24" class="ico"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
      playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }
    const sel = this.selection;
    bar.querySelector('[data-act="ve-cut"]').disabled = !sel || sel.b - sel.a < 0.05;
    bar.querySelector('[data-act="ve-restore"]').disabled = !sel || !this.edit.removed.some(r => r.end > sel.a && r.start < sel.b);
    const muteBtn = bar.querySelector('[data-act="ve-mute"]');
    const unmute = !!sel && this.edit.allMuted(sel.a, sel.b);
    muteBtn.disabled = !sel || sel.b - sel.a < 0.05 || !this.#hasSound || this.edit.noSound;
    if (muteBtn.lastChild.nodeValue !== (unmute ? 'Unmute' : 'Mute')) muteBtn.lastChild.nodeValue = unmute ? 'Unmute' : 'Mute';
    const nb = bar.querySelector('[data-act="ve-narrate"]');
    const nl = this.edit.narration ? 'Re-narrate…' : 'Narrate…';
    if (nb.lastChild.nodeValue !== nl) nb.lastChild.nodeValue = nl;
    nb.disabled = this.edit.noSound;
    // Remove sound: pressed while the copy is to have no sound; only offered when there's some to remove
    const ns = bar.querySelector('[data-act="ve-nosound"]'), off = this.edit.noSound;
    const nsl = off ? 'Sound removed' : 'Remove sound';
    if (ns.lastChild.nodeValue !== nsl) ns.lastChild.nodeValue = nsl;
    ns.setAttribute('aria-pressed', String(off));
    ns.classList.toggle('on', off);
    ns.disabled = !off && !this.#hasSound;
    ns.title = off ? 'The copy you save will have no sound track. Click to bring the sound back'
      : this.#hasSound ? 'Save the copy with no sound at all: not muted, gone (no sound track). Click again to bring it back'
      : 'This recording has no sound to remove';
    const sw = bar.querySelector('.ve-sound');
    sw.hidden = !this.edit.narration || off;
    if (this.edit.narration) {
      sw.querySelector('[data-sound="original"]').textContent = this.summary === null ? 'No sound' : 'Original';
      for (const b of sw.querySelectorAll('[data-sound]')) b.classList.toggle('on', (b.dataset.sound === 'narration') === this.edit.useNarration);
    }
  }

  #updateChrome() {
    this.onChange?.();
    this.root.querySelector('[data-act="ve-undo"]').disabled = !this.undoStack.length;
    this.root.querySelector('[data-act="ve-redo"]').disabled = !this.redoStack.length;
    this.#layout();
  }

  // ================================================================== pointer: the video

  #stageDown(e) {
    if (!this.player || e.button !== 0) return;
    if (this.soundOnly) { this.#scrubSound(e); this.canvas.setPointerCapture(e.pointerId); this.drag = { kind: 'scrub' }; return; }
    if (this.#onWebcamChip(e)) { e.preventDefault(); if (flyoutOpen('webcam')) closeFlyout(); else this.showWebcam(); return; }
    const hadText = !!this.text;
    // Playing (or it was when the text box this click finishes was opened): carry on once the mark is made. The
    // text is finished without resuming, so it doesn't play for a moment and pause again.
    const resume = this.player.playing || (hadText && this.resumeAfterMark);
    this.stage.focus({ preventScroll: true });
    this.#commitText();
    this.resumeAfterMark = resume;
    this.player.pause();
    const p = this.#toPicture(e), t = this.time;
    this.canvas.setPointerCapture(e.pointerId);
    if (this.edit.isRemoved(t)) { this.toast('This moment is cut: move to a kept part to draw'); this.#resumeAfterMark(); return; }
    // (swapped with the small screen hidden: the camera alone, no screen to draw on)
    if (this.tool !== Tool.Select && this.#screenHidden) { this.toast('The screen is hidden here: show it to draw'); this.#resumeAfterMark(); return; }
    const sel = this.selected;
    if (sel && sel.visibleAt(t)) {
      const h = handleAt(sel.mark, p, this.hitTol);
      if (h >= 0) { this.drag = { kind: 'handle', handle: h, last: p, pushed: false }; return; }
    }
    switch (this.tool) {
      case Tool.Select: {
        const hit = this.#hitMark(p, t);
        this.#select(hit);
        if (hit?.mark instanceof TextMark && e.detail >= 2) { e.preventDefault(); this.#beginText(hit, p); return; }
        this.drag = hit ? { kind: 'move', last: p, pushed: false } : null;
        if (!hit) {
          // The empty frame: a click that only finished the text carries on; otherwise it's a pause (it stays paused).
          if (hadText) this.#resumeAfterMark(); else this.resumeAfterMark = false;
        }
        return;
      }
      case Tool.Text: {
        e.preventDefault();
        const hit = this.#hitMark(p, t);
        if (hit?.mark instanceof TextMark) { this.#select(hit); this.#beginText(hit, p); }
        else if (!hadText) this.#beginText(null, p);
        else this.#resumeAfterMark();   // this click only finished the text
        return;
      }
      case Tool.Step: {
        this.pushUndo();
        const steps = this.edit.marks.map(m => m.mark);
        const vm = this.#newMark(new StepMark(p, nextStep(steps), this.color, this.width), t);
        this.#select(vm);
        this.#resumeAfterMark();
        return;
      }
      default:
        this.draft = newDraft(this.tool, p, this.color, this.width);
        this.drag = { kind: 'draw', down: p };
        this.#select(null);
    }
  }

  /** Sound alone: the stage's wave moves the playhead to where it's clicked (or dragged). */
  #scrubSound(e) {
    const r = this.canvas.getBoundingClientRect(), { k, x } = this.view;
    const left = x + 34, width = this.player.width * k - 68;
    this.player.pause();
    this.seek(Math.max(0, Math.min(1, (e.clientX - r.left - left) / width)) * this.player.duration);
    this.invalidate();
  }

  #stageMove(e) {
    if (this.soundOnly) { if (this.drag?.kind === 'scrub') this.#scrubSound(e); return; }
    if (!this.player) return;
    const p = this.#toPicture(e);
    if (!this.drag) {
      const t = this.time, sel = this.selected;
      let cursor = this.tool === Tool.Select ? 'default' : this.tool === Tool.Text ? 'text' : 'crosshair';
      this.overWebcam = this.#onWebcamChip(e);
      if (this.overWebcam) cursor = 'pointer';
      else if (sel && sel.visibleAt(t) && handleAt(sel.mark, p, this.hitTol) >= 0) cursor = 'move';
      else if (this.tool === Tool.Select && this.#hitMark(p, t)) cursor = 'move';
      this.canvas.style.cursor = cursor;
      return;
    }
    const d = this.drag;
    if (d.kind === 'draw') dragDraft(this.draft, d.down, p, e.shiftKey, 1 / this.#markView.k);
    else if (d.kind === 'move' || d.kind === 'handle') {
      if (!d.pushed) { this.pushUndo(); d.pushed = true; }
      if (d.kind === 'move') this.selected.mark.offset(p.x - d.last.x, p.y - d.last.y);
      else dragHandle(this.selected.mark, d.handle, p, e.shiftKey);
      d.last = p;
    }
  }

  #stageUp() {
    if (this.soundOnly) { this.drag = null; return; }
    const kind = this.drag?.kind;
    if (kind === 'draw') {
      if (isKeepable(this.draft)) {
        this.pushUndo();
        this.#select(this.#newMark(this.draft, this.time));
      }
      this.draft = null;
    }
    this.drag = null;
    // A mark drawn (kept or not), moved or reshaped: carry on if it was playing.
    if (kind === 'draw' || kind === 'move' || kind === 'handle') this.#resumeAfterMark();
  }

  /** A new mark at t, shown for MARK_SECONDS (or until the end), on top. */
  #newMark(mark, t) {
    const end = Math.min(this.player.duration, t + MARK_SECONDS);
    const vm = new VideoMark(mark, Math.min(t, Math.max(0, end - 0.1)), end);
    this.edit.marks.push(vm);
    this.#layout();
    return vm;
  }

  #hitMark(p, t) {
    const marks = this.edit.marks;
    for (let i = marks.length - 1; i >= 0; i--) if (marks[i].visibleAt(t) && marks[i].mark.hit(p, this.hitTol)) return marks[i];
    return null;
  }

  #select(vm) {
    this.selected = vm;
    if (vm) {
      this.width = vm.mark.width;
      const i = this.edit.marks.indexOf(vm);
      if (i >= 0 && (i < this.trackScroll || i >= this.trackScroll + 6)) this.trackScroll = Math.max(0, i - 5);
    }
    this.#updatePalette();
  }

  deleteSelected() {
    if (this.selected) {
      this.pushUndo();
      this.edit.marks = this.edit.marks.filter(m => m !== this.selected);
      this.selected = null;
      this.trackScroll = Math.min(this.trackScroll, Math.max(0, this.edit.marks.length - 6));
      this.#layout();
      return true;
    }
    if (this.selectedMarker >= 0) {
      this.pushUndo();
      this.edit.markers.splice(this.selectedMarker, 1);
      this.selectedMarker = -1;
      return true;
    }
    if (this.selection) { this.cut(); return true; }
    return false;
  }

  // ================================================================== pointer: the timeline

  #tlDown(e) {
    if (!this.player || e.button !== 0) return;
    this.resumeAfterMark = false;
    this.#commitText();
    this.stage.focus({ preventScroll: true });
    const r = this.tlCanvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, g = this.#tlGeom;
    const t = this.#tt(x);
    this.tlCanvas.setPointerCapture(e.pointerId);
    this.player.pause();
    // a marker tag: select it and go there
    if (y < g.stripY) {
      const i = this.edit.markers.findIndex(m => Math.abs(this.#tx(m) - x) <= 9);
      this.selectedMarker = i;
      this.selected = null;
      this.seek(i >= 0 ? this.edit.markers[i] : t);
      this.drag = i >= 0 ? null : { kind: 'scrub' };
      return;
    }
    // the LEVELS chip: its sliders
    if (this.#onLevelsChip(x, y)) { this.tlCanvas.releasePointerCapture?.(e.pointerId); if (flyoutOpen('levels')) closeFlyout(); else this.showLevels(); return; }
    // the strip (and the sound under it): a trim handle, else select a stretch (a click just moves the playhead, or
    // picks a cut, or on the sound a muted stretch)
    if (y < g.soundY + g.soundH + 4) {
      for (const [tt, which] of [[this.edit.trimStart, 'trim-start'], [this.edit.trimEnd, 'trim-end']]) {
        const hx = this.#tx(tt);
        if (which === 'trim-start' ? x >= hx - 10 && x <= hx + 3 : x >= hx - 3 && x <= hx + 10) {
          this.drag = { kind: which, pushed: false };
          return;
        }
      }
      if (e.detail >= 2) { this.#selectBetweenMarkers(t); return; }
      this.drag = { kind: 'range', from: t, x0: x };
      this.selection = null;
      this.selectedMarker = -1;
      this.seek(t);
      return;
    }
    // a mark's track: its ends resize it, the middle moves it
    const row = Math.floor((y - g.tracksY) / g.rowH) + this.trackScroll;
    const vm = this.edit.marks[row];
    if (vm) {
      const a = this.#tx(vm.start), b = this.#tx(vm.end);
      if (x >= a - 6 && x <= Math.max(b, a + 6) + 6) {
        this.#select(vm);
        this.selection = null;
        this.selectedMarker = -1;
        const kind = Math.abs(x - a) <= 6 ? 'mark-start' : Math.abs(x - b) <= 6 ? 'mark-end' : 'mark-move';
        this.drag = { kind, vm, t0: t, start: vm.start, end: vm.end, pushed: false };
        if (!vm.visibleAt(this.time)) this.seek(vm.start);
        return;
      }
    }
    this.#select(null);
  }

  #tlMove(e) {
    if (!this.player) return;
    const r = this.tlCanvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, g = this.#tlGeom;
    const t = this.#tt(x), d = this.drag, D = this.player.duration;
    if (!d) {
      let cursor = 'default';
      this.overLevels = this.#onLevelsChip(x, y);
      if (this.overLevels) cursor = 'pointer';
      else if (y >= g.stripY && y < g.soundY + g.soundH + 4) {
        const near = (tt, side) => { const hx = this.#tx(tt); return side < 0 ? x >= hx - 10 && x <= hx + 3 : x >= hx - 3 && x <= hx + 10; };
        cursor = near(this.edit.trimStart, -1) || near(this.edit.trimEnd, 1) ? 'ew-resize' : 'text';
      } else if (y >= g.tracksY) {
        const vm = this.edit.marks[Math.floor((y - g.tracksY) / g.rowH) + this.trackScroll];
        if (vm) { const a = this.#tx(vm.start), b = this.#tx(vm.end); cursor = Math.abs(x - a) <= 6 || Math.abs(x - b) <= 6 ? 'ew-resize' : x > a && x < b ? 'grab' : 'default'; }
      } else if (y < g.stripY) cursor = 'pointer';
      this.tlCanvas.style.cursor = cursor;
      return;
    }
    const push = () => { if (!d.pushed) { this.pushUndo(); d.pushed = true; } };
    switch (d.kind) {
      case 'scrub': this.seek(t); break;
      case 'range':
        if (Math.abs(x - d.x0) > 3) this.selection = { a: Math.min(d.from, t), b: Math.max(d.from, t) };
        this.seek(t);
        break;
      case 'trim-start': push(); this.edit.setTrimStart(t); this.seek(this.edit.trimStart); break;
      case 'trim-end': push(); this.edit.setTrimEnd(t); this.seek(Math.max(0, this.edit.trimEnd - FRAME)); break;
      case 'mark-start': push(); d.vm.start = Math.max(0, Math.min(t, d.vm.end - 0.1)); this.seek(d.vm.start); break;
      case 'mark-end': push(); d.vm.end = Math.min(D, Math.max(t, d.vm.start + 0.1)); this.seek(Math.max(d.vm.start, d.vm.end - FRAME)); break;
      case 'mark-move': {
        push();
        const len = d.end - d.start;
        const start = Math.max(0, Math.min(D - len, d.start + (t - d.t0)));
        d.vm.start = start; d.vm.end = start + len;
        if (!d.vm.visibleAt(this.time)) this.seek(start);
        break;
      }
    }
  }

  #tlUp(e) {
    const d = this.drag;
    this.drag = null;
    if (d?.kind === 'range' && !this.selection) {
      // A click: on a cut, that cut is picked (to Restore it); elsewhere the playhead just moves there.
      const r = this.tlCanvas.getBoundingClientRect(), g = this.#tlGeom;
      const t = this.#tt(e.clientX - r.left);
      const onSound = e.clientY - r.top >= g.soundY;
      const hit = (onSound && this.edit.mutedAt(t)) || this.edit.removedAt(t);
      if (hit) this.selection = { a: hit.start, b: hit.end };
    }
  }

  /** Double-click: the stretch between the markers (or trims) on either side. */
  #selectBetweenMarkers(t) {
    const edges = [this.edit.trimStart, ...this.edit.markers, this.edit.trimEnd].sort((a, b) => a - b);
    let a = this.edit.trimStart, b = this.edit.trimEnd;
    for (const m of edges) { if (m <= t) a = m; else { b = m; break; } }
    this.selection = { a, b };
  }

  // ================================================================== cuts and markers

  cut() {
    const s = this.selection;
    if (!s || s.b - s.a < 0.05) return;
    this.pushUndo();
    this.edit.remove(s.a, s.b);
    this.selection = null;
    this.seek(this.edit.skipRemoved(s.a));
  }

  restore() {
    const s = this.selection;
    if (!s) return;
    this.pushUndo();
    this.edit.restore(s.a, s.b);
    this.selection = null;
  }

  addMarker() {
    const t = this.time;
    if (this.edit.markers.some(m => Math.abs(m - t) < 0.05)) return;
    this.pushUndo();
    this.edit.markers = [...this.edit.markers, t].sort((a, b) => a - b);
    this.selectedMarker = this.edit.markers.indexOf(t);
  }

  #jumpMarker(dir) {
    const t = this.time, ms = this.edit.markers;
    const to = dir > 0 ? ms.find(m => m > t + 0.01) : [...ms].reverse().find(m => m < t - 0.01);
    if (to !== undefined) { this.seek(to); this.selectedMarker = ms.indexOf(to); }
  }

  #setMarkEdge(which) {
    const vm = this.selected;
    if (!vm) return;
    this.pushUndo();
    const t = this.time;
    if (which === 'start') vm.start = Math.min(t, vm.end - 0.1);
    else vm.end = Math.max(t, vm.start + 0.1);
  }

  // ================================================================== text

  #beginText(existing, p) {
    this.#commitText();
    const box = document.createElement('textarea');
    box.className = 'text-box';
    box.spellcheck = false;
    box.value = existing?.mark.text ?? '';
    box.placeholder = 'Type here';
    this.text = {
      box, vm: existing, pos: existing?.mark.pos ?? p,
      size: existing?.mark.size ?? TextMark.sizeForWidth(this.width),
      color: existing?.mark.color ?? this.color, at: this.time,
      style: existing?.mark.style ?? savedTextStyle(),
    };
    box.addEventListener('input', () => this.#styleTextBox());
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.#commitText(false, true); this.stage.focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.#commitText(true); this.stage.focus(); }
      e.stopPropagation();
    });
    box.addEventListener('blur', () => setTimeout(() => { if (this.text?.box === box) this.#commitText(false, true); }));
    this.stage.append(box);
    this.#styleTextBox();
    box.focus();
    box.select();
  }

  #styleTextBox() {
    const t = this.text;
    if (!t || !this.view) return;
    const { k, x, y } = this.#markView, s = t.box.style;
    const px = Math.max(6, t.size * k);
    s.left = `${x + t.pos.x * k - 2}px`;
    s.top = `${y + t.pos.y * k - 2}px`;
    s.font = TextMark.font(px, t.style);
    s.lineHeight = `${TextMark.lineHeight(px)}px`;
    s.color = t.color;
    s.background = isLight(t.color) ? 'rgb(32,33,38)' : 'rgb(250,250,252)';
    const m = this.ctx;
    m.save();
    m.font = TextMark.font(px, t.style);
    const lines = (t.box.value || 'Type here').split('\n');
    const w = Math.max(...lines.map(l => m.measureText(l + 'W').width));
    m.restore();
    s.width = `${Math.max(90, w + 10)}px`;
    s.height = `${TextMark.lineHeight(px) * lines.length + 6}px`;
  }

  /** Finishes the text being typed (or, `cancel`, drops it). `resume`: the user finished it, so a recording that was
   * playing carries on; otherwise (Escape, or finished by something else) it stays paused. */
  #commitText(cancel = false, resume = false) {
    const t = this.text;
    if (!t) return;
    this.text = null;
    const value = t.box.value.replace(/\s+$/, '');
    t.box.remove();
    if (cancel || !resume) this.resumeAfterMark = false;
    if (cancel) return;
    this.#finishText(t, value);
    if (resume) this.#resumeAfterMark();
  }

  #finishText(t, value) {
    const orig = t.vm;
    if (orig) {
      const m = orig.mark;
      if (value !== m.text || m.color !== t.color || m.size !== t.size || !sameTextStyle(m.style, t.style)) {
        this.pushUndo();
        if (!value) { this.edit.marks = this.edit.marks.filter(x => x !== orig); this.selected = null; this.#layout(); }
        else { m.text = value; m.color = t.color; m.size = t.size; m.style = t.style; }
      }
    } else if (value) {
      this.pushUndo();
      this.#select(this.#newMark(new TextMark(t.pos, value, t.size, t.color, this.width, t.style), t.at));
    }
  }

  // ================================================================== saving

  /**
   * The copy as it stands now, the editor staying open: the recording as made when it was opened straight from
   * recording and nothing's changed (nothing to make), otherwise an edited copy, made with the saving overlay showing
   * how far it's got. Resolves to { blob, type, ext, … } as Save hands on, or null (busy, or it couldn't: said so).
   */
  async makeCopy() {
    if (!this.player || this.saving) return null;
    this.#commitText();
    this.player.pause();
    this.userPaused = true;
    // (a recording with the webcam kept apart is never handed on as it is: its other video tracks are for Grab Assistant,
    // and a player may show one of them instead of the recording; Windows' players play the track with the most data,
    // whatever the file marks. Jonathan: "Copy and Drag both should offer the composed track only".)
    if (this.recording.direct && !this.edit.hasEdits && !(this.half && !this.soundOnly) && !this.webcam) {
      const { direct, name, ...made } = this.recording;
      return { ...made, edited: false };
    }
    this.saving = true;
    const overlay = this.root.querySelector('.ve-saving');
    const bar = overlay.querySelector('progress'), pct = overlay.querySelector('.ve-saving-pct');
    // Saving: Save can't be pressed again, and how far it's got shows as a percentage (never going backwards).
    const save = this.root.querySelector('[data-act="ve-save"]');
    save.disabled = true;
    let shown = 0;
    const progress = p => { shown = Math.max(shown, Math.min(1, p || 0)); bar.value = shown; pct.textContent = `${Math.round(shown * 100)}%`; };
    overlay.hidden = false;
    progress(0);
    const markers = () => this.edit.markers.filter(m => !this.edit.isRemoved(m)).map(m => Math.round(this.edit.toOutput(m) * 10) / 10);
    try {
      const options = { half: this.half, onProgress: progress };
      // (the sound, when the edit changed it: made from the edit as it saves, a window at a time: videoexport.js
      // soundPlan; a recording with its two sounds kept apart, the two at their levels, stereo)
      if (this.soundOnly) {
        const blob = await exportSound(this.recording.blob, this.edit, { onProgress: progress });
        return { blob, type: 'audio/mp4', ext: 'm4a', durationMs: this.edit.outputDuration * 1000, sound: true, edited: true, markers: markers() };
      }
      const blob = this.gif
        ? (this.edit.narrated && !this.edit.noSound ? await exportGifAsVideo(this.player.frames, this.edit, options) : await exportGif(this.player.frames, this.edit, options))
        : await exportVideo(this.recording.blob, this.edit, { ...options, noSound: this.edit.noSound });
      const size = outputSize(this.player.width, this.player.height, this.half);
      return { blob, type: blob.type, ext: blob.type === 'image/gif' ? 'gif' : 'mp4', ...size, durationMs: this.edit.outputDuration * 1000, markers: markers(), edited: true };
    } catch (e) {
      this.toast(`Couldn’t make the edited recording: ${e?.message || e}`, true);
      return null;
    } finally {
      overlay.hidden = true;
      this.saving = false;
      save.disabled = false;
    }
  }

  /** Save: the copy as it stands (makeCopy), handed on, and the editor closed. */
  async save() {
    const r = await this.makeCopy();
    if (!r) return;
    this.onSave(r);
    this.close();
  }

  // ================================================================== keys

  #keyDown(e) {
    if (this.root.hidden || !this.player || this.saving) return;
    if (e.target.closest?.('textarea, input')) return;
    if (this.narrating) {
      // While narrating, only the take's own keys.
      const nr = this.narrating;
      if (e.key === 'Escape') this.#finishNarrating(false);
      else if (e.key === 'Enter' || e.key === ' ') { if (nr.phase === 'ready') this.#startTake(); else if (nr.phase === 'recording') this.#finishNarrating(true); }
      e.preventDefault();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const done = (() => {
      if (e.key === ' ') { this.togglePlay(); return true; }
      if (e.shiftKey && !ctrl && k === 'l') { this.toggleLoop(); return true; }
      if (ctrl && !e.shiftKey && k === 'z') { this.undo(); return true; }
      if (ctrl && (k === 'y' || (e.shiftKey && k === 'z'))) { this.redo(); return true; }
      if (ctrl && k === 's') { this.save(); return true; }
      if (ctrl || e.altKey) return false;
      if (e.key === 'ArrowLeft') { this.seek(this.time - (e.shiftKey ? 1 : FRAME)); return true; }
      if (e.key === 'ArrowRight') { this.seek(this.time + (e.shiftKey ? 1 : FRAME)); return true; }
      if (e.key === 'Delete' || e.key === 'Backspace') return this.deleteSelected();
      if (e.key === 'Escape') { this.selection = null; this.selectedMarker = -1; this.#select(null); this.draft = null; this.drag = null; return true; }
      if (k === 'm') { this.addMarker(); return true; }
      if (e.key === ',') { this.#jumpMarker(-1); return true; }
      if (e.key === '.') { this.#jumpMarker(1); return true; }
      if (e.key === '[') { this.#setMarkEdge('start'); return true; }
      if (e.key === ']') { this.#setMarkEdge('end'); return true; }
      if (k === 'x' && this.selection) { this.cut(); return true; }
      if (k === 'u' && this.selection) { this.toggleMute(); return true; }
      // 1…8 a color, - and = a size smaller or larger (a recording with a picture to draw on)
      const cs = !this.soundOnly && colorSizeKey(e);
      if (cs?.color) { this.setColor(cs.color); return true; }
      if (cs?.size) { this.setWidth(stepSize(this.width, cs.size)); return true; }
      if (!e.shiftKey && !this.soundOnly && k === 's') { this.hideSensitive(); return true; }   // Hide sensitive text
      if (e.shiftKey && !this.soundOnly && k === 's') { this.openHideKinds(); return true; }   // … what it looks for (its flyout)
      if (e.shiftKey && !this.soundOnly && k === 't') { this.openTextStyle(); return true; }   // the Text flyout
      const def = !e.shiftKey && !this.soundOnly && VIDEO_TOOLS.find(d => d.key === k);
      if (def) { this.#pickTool(def.tool); return true; }
      return false;
    })();
    if (done) e.preventDefault();
  }

  // ================================================================== the chrome

  #buildRail() {
    const rail = this.root.querySelector('.ve-rail');
    for (const d of VIDEO_TOOLS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.tool = d.tool;
      b.title = `${d.name} (${d.key.toUpperCase()})`;
      b.setAttribute('aria-label', d.name);
      b.innerHTML = icon(d.tool);
      if (d.tool === Tool.Text) {
        // A split button, as in the picture editor: the corner arrow, a right-click, a held press or Shift+T opens the Text flyout
        b.title = 'Text (T) · font, weight and italic: Shift+T, the corner arrow or a right-click';
        splitButton(b, { act: () => this.#pickTool(d.tool), open: () => this.openTextStyle() });
      } else b.addEventListener('click', () => this.#pickTool(d.tool));
      rail.append(b);
      if (d.tool === Tool.Blur) {
        // Hide sensitive text: not a tool, a button (it reads the recording and covers what it finds, while it shows)
        const h = document.createElement('button');
        h.type = 'button';
        h.className = 'rail-action';
        h.dataset.act = 've-hide-sensitive';
        h.title = 'Hide sensitive text (S): reads the recording and covers email addresses, phone and card numbers, keys and tokens with solid boxes, while they show (and blurs faces, when Settings has Faces on) · what it looks for: Shift+S, the corner arrow or a right-click';
        h.setAttribute('aria-label', 'Hide sensitive text');
        h.innerHTML = icon('redact');
        splitButton(h, { act: () => this.hideSensitive(), open: () => this.openHideKinds() });
        rail.append(h);
      }
    }
  }

  // ================================================================== hide sensitive text

  /**
   * Reads the recording (a frame every half second: sensitivevideo.js) and covers what shouldn't be shared with Redact
   * boxes, each a mark showing while its text does: one Undo step. Pressed again, it only adds what isn't covered yet.
   * As the desktop apps. (On every recording is done before the editor opens: app.js, coverRecording.)
   */
  async hideSensitive() {
    if (!this.player || this.soundOnly || this.hiding) return;
    this.#commitText();
    const run = this.hideRun, owner = this.player;
    const button = this.root.querySelector('[data-act="ve-hide-sensitive"]');
    this.hiding = { button, hint: this.root.querySelector('.ve-hint').textContent };
    button?.classList.add('busy');
    button?.setAttribute('aria-busy', 'true');
    const hint = this.root.querySelector('.ve-hint');
    const looking = facesOn(hideButtonOff()) ? 'sensitive text and faces' : 'sensitive text';
    const say = p => { hint.textContent = `Reading the recording for ${looking}… ${Math.round(p * 100)}%`; };
    say(0);
    try {
      const video = this.gif ? { frames: owner.frames, duration: owner.duration } : { blob: this.recording.blob, duration: owner.duration };
      const spans = await findInRecording(video, hideButtonOff(), { onProgress: say, cancelled: () => this.hideRun !== run, own: hideOwn() });
      if (!spans || this.hideRun !== run) return;
      this.#coverSpans(spans);
    } catch (e) {
      if (this.hideRun === run) this.toast(`Couldn’t read the text in this recording: ${e?.message || e}`, true);
    } finally {
      if (this.hideRun === run) this.#hidingDone();
    }
  }

  #hidingDone() {
    if (!this.hiding) return;
    const { button, hint } = this.hiding;
    this.hiding = null;
    button?.classList.remove('busy');
    button?.removeAttribute('aria-busy');
    this.root.querySelector('.ve-hint').textContent = hint;
  }

  #coverSpans(spans) {
    const covered = (vm, s) => vm.mark instanceof RectMark && vm.mark.kind === (s.kind === FACE ? RectKind.Blur : RectKind.Redact)
      && !vm.mark.hidden && vm.start <= s.start + 0.05 && vm.end >= s.end - 0.05 && overlap(vm.mark.r, s.r) > 0.6;
    const fresh = spans.filter(s => !this.edit.marks.some(vm => covered(vm, s)));
    if (!fresh.length) {
      this.toast(spans.length ? 'Everything it found is covered already'
        : `Found nothing to hide (it looks for email addresses, phone and card numbers, keys and tokens${facesOn(hideButtonOff()) ? ', and faces' : ''})`);
      return;
    }
    this.pushUndo();
    this.edit.marks.push(...redactMarks(fresh));
    this.#select(null);
    this.#updateChrome();
    this.invalidate();
    this.toast(`${spansSummary(fresh)} · Ctrl+Z to undo`);
  }

  #buildPalette() {
    const swatches = this.root.querySelector('.ve-palette .swatches');
    for (const [c, name] of PALETTE) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'swatch'; b.dataset.color = c; b.title = `${name} (${PALETTE.findIndex(p => p[0] === c) + 1})`;
      b.setAttribute('aria-label', name);
      b.style.setProperty('--c', c);
      b.addEventListener('click', () => this.setColor(c));
      swatches.append(b);
    }
    const custom = document.createElement('label');
    custom.className = 'swatch custom';
    custom.title = 'Any color';
    custom.innerHTML = `<input type="color" aria-label="Any color"><span>${icon('plus', 3)}</span>`;
    const input = custom.querySelector('input');
    input.addEventListener('input', () => this.setColor(input.value));
    swatches.append(custom);
    const sizes = this.root.querySelector('.ve-palette .sizes');
    for (const [w, name] of SIZES) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'size'; b.dataset.width = String(w); b.title = `${name} (- smaller, = larger)`;
      b.setAttribute('aria-label', name);
      b.innerHTML = `<i style="--d:${3.5 + w * 1.05}px"></i>`;
      b.addEventListener('click', () => this.setWidth(w));
      sizes.append(b);
    }
  }

  #updatePalette() {
    const m = this.selected?.mark;
    const c = this.text ? this.text.color : m?.usesColor ? m.color : this.color;
    const preset = PALETTE.some(([p]) => p === c);
    for (const b of this.root.querySelectorAll('.ve-palette .swatch[data-color]')) b.classList.toggle('on', b.dataset.color === c);
    const custom = this.root.querySelector('.ve-palette .swatch.custom');
    custom.classList.toggle('on', !preset);
    custom.style.setProperty('--c', preset ? '' : c);
    custom.querySelector('input').value = c;
    const blur = (m instanceof RectMark && m.kind === RectKind.Blur) || (!m && this.tool === Tool.Blur);
    for (const b of this.root.querySelectorAll('.ve-palette .size')) {
      b.classList.toggle('on', Number(b.dataset.width) === this.width);
      b.style.setProperty('--c', blur ? '' : c);
    }
  }

  #wire() {
    // Anything done in the editor may change what's drawn: it paints again (the loop stops when nothing changes).
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerleave', 'wheel', 'click', 'input', 'change', 'keydown', 'keyup', 'focusin', 'focusout'])
      this.root.addEventListener(type, () => this.invalidate(), { capture: true, passive: true });
    // A new look (Settings' theme, the system's light/dark, a host page's theme): the canvases use its colors.
    new MutationObserver(() => this.invalidate()).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-host-theme'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.invalidate());
    const c = this.canvas;
    c.addEventListener('pointerdown', e => this.#stageDown(e));
    c.addEventListener('pointermove', e => this.#stageMove(e));
    c.addEventListener('pointerup', () => this.#stageUp());
    c.addEventListener('pointercancel', () => this.#stageUp());
    const t = this.tlCanvas;
    t.addEventListener('pointerdown', e => this.#tlDown(e));
    t.addEventListener('pointermove', e => this.#tlMove(e));
    t.addEventListener('pointerup', e => this.#tlUp(e));
    t.addEventListener('pointercancel', e => this.#tlUp(e));
    t.addEventListener('wheel', e => {
      if (!this.edit || this.edit.marks.length <= 6) return;
      e.preventDefault();
      this.trackScroll = Math.max(0, Math.min(this.edit.marks.length - 6, this.trackScroll + Math.sign(e.deltaY)));
    }, { passive: false });
    addEventListener('keydown', e => { if (this.player) this.invalidate(); this.#keyDown(e); });
    new ResizeObserver(() => { if (this.player) { this.#layout(); this.#makeThumbnails(); this.invalidate(); } }).observe(this.stage);
    const act = (name, fn) => this.root.querySelector(`[data-act="${name}"]`).addEventListener('click', fn);
    act('ve-undo', () => this.undo());
    act('ve-redo', () => this.redo());
    act('ve-save', () => this.save());
    act('ve-cancel', () => this.cancel());
    act('ve-play', () => this.togglePlay());
    act('ve-loop', () => this.toggleLoop());
    act('ve-marker', () => this.addMarker());
    act('ve-cut', () => this.cut());
    act('ve-restore', () => this.restore());
    act('ve-mute', () => this.toggleMute());
    act('ve-narrate', () => this.narrate());
    act('ve-nosound', () => this.toggleNoSound());
    for (const b of this.root.querySelectorAll('.ve-sound [data-sound]')) b.addEventListener('click', () => this.setNarrationInUse(b.dataset.sound === 'narration'));
    // The narrating panel, over the video.
    const panel = document.createElement('div');
    panel.className = 've-narrate';
    panel.hidden = true;
    panel.innerHTML = `<div class="nr-card">
        <div class="nr-head"><span class="nr-dot"></span><b class="nr-title"></b><span class="nr-time"></span></div>
        <div class="nr-count" aria-live="assertive"></div>
        <p class="nr-text"></p>
        <div class="nr-meter" title="Microphone level"><i></i></div>
        <div class="nr-actions">
          <button type="button" class="secondary" data-nr="cancel" title="Throw this take away (Esc): nothing changes">Cancel</button>
          <button type="button" class="secondary" data-nr="here" hidden>${icon('mic')}From here</button>
          <button type="button" class="primary" data-nr="start">${icon('mic')}Start</button>
          <button type="button" class="primary danger" data-nr="stop">${icon('stop')}Stop and keep</button>
        </div></div>`;
    this.stage.append(panel);
    this.narratePanel = panel;
    panel.querySelector('[data-nr="cancel"]').addEventListener('click', () => this.#finishNarrating(false));
    panel.querySelector('[data-nr="start"]').addEventListener('click', () => this.#startTake());
    panel.querySelector('[data-nr="here"]').addEventListener('click', () => this.#startTake(this.narrating?.fromHere ?? this.edit.trimStart));
    panel.querySelector('[data-nr="stop"]').addEventListener('click', () => this.#finishNarrating(true));
    this.root.querySelector('.ve-half input').addEventListener('change', e => {
      this.half = e.target.checked;
      localStorage.setItem(HALF_KEY, this.half ? '1' : '0');
    });
  }
}

function markName(m) {
  if (m instanceof LineMark) return m.arrow ? 'Arrow' : 'Line';
  if (m instanceof RectMark) return { box: 'Box', ellipse: 'Ellipse', highlight: 'Highlight', blur: 'Blur', redact: 'Redact' }[m.kind];
  if (m instanceof TextMark) return `“${m.text.split('\n')[0].slice(0, 24)}”`;
  if (m instanceof StepMark) return `Step ${m.number}`;
  return 'Pen';
}

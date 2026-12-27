// Hide sensitive text in a recording (after Stop, or the recording editor's button), as the desktop apps do
// (src/SensitiveVideo.cs, mac Sensitive.swift): a frame every half second is read (words.js: the text reader, and
// sensitive.js: the shared patterns), and each thing found becomes a stretch of time with the box that covers it, from
// when it shows to when it goes.
//
// - A frame that looks the same as the last one read (a still screen: most of a screen recording) isn't read again.
// - What's found in the next frame read, of the same kind and in about the same place, carries the stretch on; one
//   miss (a reader's off moment) doesn't end it; two do. Its box is all the places it was (text that moves a little).
// - Each end is padded by the time between frames read: text can appear, or go, between two of them.
// On every recording, a new recording is covered this way before anything gets it (coverRecording: app.js), so one with
// its sensitive text showing is never saved, downloaded or handed to the page.
// - With Faces on, the recording editor's button finds faces in the same frames (faces.js, without its smallest tiles,
//   for time, as the desktop's), each a stretch of its own, blurred. On every recording passes faces over, as the
//   desktop apps' does (it covers text; Settings says so).

import { findSensitive, overlap, shortSummary, FACE, faceBlurWidth } from './sensitive.js';
import { findFaces } from './faces.js';
import { signature, same, union } from './sensitivetrack.js';
import { readLines } from './words.js';
import { VideoEdit, VideoMark } from './videoedit.js';
import { RectMark, RectKind, REDACT_COLOR } from './markup.js';
import { exportVideo, exportGif, decodeGif } from './videoexport.js';
import { findWebcam, Follower, rebuild, SCREEN_ALONE } from './webcamedit.js';

/** How often a frame is read (seconds). */
export const INTERVAL = 0.5;

/**
 * What's sensitive in a recording: `video` is { blob } (an MP4 or WebM, read with Mediabunny) or { frames } (a GIF's,
 * from decodeGif), with its `duration` (seconds). Kinds in `off` are passed over; `own`: your own patterns, looked for
 * too (settings.js hideOwn()). Returns [{ kind, text, r, start, end, underWebcam }]
 * (boxes in the recording's pixels, times in seconds), or null when `cancelled()` says to stop. `onProgress(0..1)`.
 * A recording with the webcam kept apart (issue #42): the screen alone is read (track 1 with track 2, the part under
 * the webcam, put back where it was), never the camera, so nothing in the webcam is covered and the screen under it is
 * looked at too; each span says `underWebcam` (its mark goes under the webcam). As the desktop apps (Jonathan,
 * 2026-12-26).
 */
export async function findInRecording(video, off = [], { onProgress, cancelled, own = [] } = {}) {
  const duration = Math.max(0.001, video.duration);
  let alone = null;   // (the webcam's placement, when the screen alone is read)
  const times = [];
  for (let t = 0; t < duration; t += INTERVAL) times.push(t);
  const samples = [];
  let lastSig = null, lastFound = null;
  const take = async (t, picture) => {
    const sig = signature(picture);
    let found;
    if (lastSig && same(sig, lastSig)) found = lastFound;
    else {
      const [lines, faces] = await Promise.all([readLines(picture), off.includes(FACE) ? [] : findFaces(picture, { closer: false })]);
      found = [...findSensitive(lines, off, own), ...faces];
      lastSig = sig;
      lastFound = found;
    }
    samples.push({ t, found });
    onProgress?.(Math.min(1, (t + INTERVAL) / duration));
  };
  if (video.frames) {
    for (const t of times) {
      if (cancelled?.()) return null;
      const f = video.frames.find(x => t >= x.start && t < x.start + x.duration) ?? video.frames.at(-1);
      await take(t, f.image);
    }
  } else {
    const M = await import('./vendor/mediabunny/mediabunny.min.js');
    const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(video.blob) });
    let patch = null;
    try {
      const webcam = await findWebcam(video.blob);
      const vids = webcam ? await input.getVideoTracks() : [];
      const track = webcam && vids.length === 3 ? vids[0] : await input.getPrimaryVideoTrack();
      if (!track) return [];
      if (webcam && vids.length === 3) { patch = new Follower(M, vids[1]); alone = webcam.placement; }
      const sink = new M.VideoSampleSink(track);
      let i = 0;
      for await (const sample of sink.samplesAtTimestamps(times.map(t => Math.min(t, duration - 0.05)))) {
        const t = times[i++];
        if (cancelled?.()) { sample?.close(); return null; }
        if (!sample) continue;
        const c = new OffscreenCanvas(sample.displayWidth, sample.displayHeight), g = c.getContext('2d', { willReadFrequently: !!patch });
        sample.draw(g, 0, 0, c.width, c.height);
        const at = sample.timestamp;
        sample.close();
        if (patch) {
          // (the screen alone: the part under the webcam put back, from the frame of track 2 shown then)
          const p = await patch.at(at);
          if (p) rebuild(g, c.width, c.height, alone, SCREEN_ALONE, at, p, null);
        }
        await take(t, c);
      }
    } finally { patch?.dispose(); input.dispose?.(); }
  }
  const spans = trackSpans(samples, duration);
  if (alone) for (const s of spans) s.underWebcam = true;
  return spans;
}

/** Redact marks over each stretch, for as long as it shows; a face's a Blur mark (blocks a ninth of the face across).
 *  Found on a kept-apart recording's screen alone (span.underWebcam): under the webcam. */
export const redactMarks = spans => spans.map(s => new VideoMark(s.kind === FACE
  ? new RectMark(s.r, RectKind.Blur, REDACT_COLOR, faceBlurWidth(s.r, 4))
  : new RectMark(s.r, RectKind.Redact, REDACT_COLOR, 1), s.start, s.end, !!s.underWebcam));

/**
 * On every recording (Settings): a new recording `r` ({ blob, type, durationMs }) read and covered before anything else
 * gets it, the editor or the page it's embedded in: resolves to { blob, type, ext, spans }, the recording with what's
 * found drawn over it for as long as it shows (as it was when there's nothing). Throws when it can't be read or covered:
 * then it isn't kept. `onProgress(0..1)`.
 */
export async function coverRecording(r, off = [], onProgress = () => {}, own = []) {
  const gif = r.type === 'image/gif';
  const frames = gif ? await decodeGif(r.blob) : null;
  const duration = gif ? frames.reduce((a, f) => a + f.duration, 0) : r.durationMs / 1000;
  // (faces passed over: on every recording covers text, as the desktop apps' does)
  const spans = await findInRecording(gif ? { frames, duration } : { blob: r.blob, duration }, [...off, FACE], { onProgress: p => onProgress(p * 0.6), own });
  if (!spans.length) { onProgress(1); return { blob: r.blob, type: r.type, ext: r.ext, spans }; }
  const edit = new VideoEdit(duration);
  edit.marks = redactMarks(spans);
  const progress = p => onProgress(0.6 + 0.4 * p);
  // (every sound track kept: a recording with the two sounds kept apart stays so)
  const blob = gif ? await exportGif(frames, edit, { onProgress: progress }) : await exportVideo(r.blob, edit, { onProgress: progress, keepTracks: true });
  onProgress(1);
  return { blob, type: blob.type, ext: blob.type === 'image/gif' ? 'gif' : blob.type.includes('webm') ? 'webm' : 'mp4', spans };
}

/**
 * The thumbnails made while it recorded ([{ t, image }], recorder.js), covered as the recording was (`spans`, in the
 * recording's `width` of pixels): each box drawn on each thumbnail whose moment it shows at, a pixel bigger all round
 * (the thumbnail is smaller, and smoothed). So the editor's strip is there at once, as before, rather than made again by
 * decoding the covered recording from the start (slow for a big one: #strip). The thumbnails as they were are closed.
 */
export function coverThumbs(thumbs, spans, width) {
  return thumbs.map(th => {
    const showing = spans.filter(s => th.t >= s.start && th.t < s.end);
    if (!showing.length) return th;
    const k = th.image.width / width;
    const c = new OffscreenCanvas(th.image.width, th.image.height), g = c.getContext('2d');
    g.drawImage(th.image, 0, 0);
    th.image.close?.();
    g.fillStyle = REDACT_COLOR;
    for (const { r } of showing) {
      const x0 = Math.floor(r.x * k) - 1, y0 = Math.floor(r.y * k) - 1;
      g.fillRect(x0, y0, Math.ceil((r.x + r.w) * k) + 1 - x0, Math.ceil((r.y + r.h) * k) + 1 - y0);
    }
    return { t: th.t, image: c.transferToImageBitmap() };
  });
}

/** The finds of each frame read ([{ t, found }], in time order) as stretches of time, each padded by INTERVAL. */
export function trackSpans(samples, duration) {
  const open = [], done = [];
  const close = s => ({ kind: s.kind, text: s.text, r: s.r, start: Math.max(0, s.first - INTERVAL), end: Math.min(duration, s.last + INTERVAL) });
  for (const { t, found } of samples) {
    const seen = new Set();
    for (const f of found) {
      const i = open.findIndex((s, k) => !seen.has(k) && s.kind === f.kind && Math.max(overlap(s.r, f.r), overlap(f.r, s.r)) > 0.5);
      if (i >= 0) {
        const s = open[i];
        s.r = union(s.r, f.r);
        s.last = t;
        s.misses = 0;
        seen.add(i);
      } else {
        open.push({ kind: f.kind, text: f.text, r: { ...f.r }, first: t, last: t, misses: 0 });
        seen.add(open.length - 1);
      }
    }
    for (let i = open.length - 1; i >= 0; i--) {
      if (seen.has(i)) continue;
      if (++open[i].misses >= 2) { done.push(close(open[i])); open.splice(i, 1); }
    }
  }
  done.push(...open.map(close));
  return done.sort((a, b) => a.start - b.start);
}

/** "Covered 3: card, email, phone" for what was found (short: the editor's notice has little room). */
export const spansSummary = spans => 'C' + shortSummary(spans).slice(1);

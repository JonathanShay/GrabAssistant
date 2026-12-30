// Grab Assistant in the browser: capture the screen (or paste or drop a picture), mark it up, copy it.

import { Editor } from './editor.js';
import { grabScreen, grabScreenAfter, shareForRecording, selectArea, cropCanvas, canvasFromBlob } from './capture.js';
import { startRecording, startSoundRecording, openMicrophone, openCamera, canRecord, canRecordSound } from './recorder.js';
import * as WL from './webcamlayout.js';
import { startScrollCapture, canScrollCapture } from './scrollcapture.js';
import { envelopeOf, placeholderEnvelope, drawWave } from './soundwave.js';
import { VideoEditor, recordedStrips } from './videoeditor.js';
import { videoToGif } from './videoexport.js';
import { icon } from './icons.js';
import { canChooseFolder, saveFolder, chooseSaveFolder, forgetSaveFolder, saveToFolder, cleanUp } from './savefolder.js';
import { settings, applyTheme, shortcutFor, waitForStart, hideOnCapture, hideOnRecording, hideOff, hideOwn, oneWindow, chordParts, isMac, computerSound,
  webcam, setWebcam, webcamShape, setWebcamShape, webcamCamera } from './settings.js';
import { ShotStrip, tileThumb } from './strip.js';
import { readLines, readLinesInStrips } from './words.js';
import { shortSummary, coverAll } from './sensitive.js';
import { findToHide, facesOn } from './faces.js';
import { coverRecording, coverThumbs, spansSummary } from './sensitivevideo.js';
import { SettingsDialog } from './settingsdialog.js';
import { FeedbackDialog } from './feedback.js';
import { History } from './history.js';
import { UsageBar, measureUsage } from './usage.js';
import { showQuickToast } from './quicktoast.js';
import { countdown, countingDown, cancelCountdown } from './countdown.js';
import { applyTheme as applyHostTheme } from './theme.js';
import { licence } from './licence.js';
import { startDragNames, dragUrl, dropDragUrl } from './dragname.js';

startDragNames();

/** The page embedding the editor gave its own look (index.html put it on before anything was drawn): the editor wears
 *  that, not the one chosen in this browser's Settings. */
const hostTheme = (() => { try { return JSON.parse(new URLSearchParams(location.hash.slice(1)).get('theme')); } catch { return null; } })();
// The page's theme, when its license allows (index.html guessed the same; the license's answer may still take it off).
let wearingHostTheme = !!hostTheme?.vars && window.__gaGuess?.theming !== false;
if (wearingHostTheme) applyHostTheme(hostTheme); else applyTheme();

const start = document.querySelector('.start');
/** Opened over another page by embed.js (index.html?embed=1, in a frame). */
const embedded = new URLSearchParams(location.search).has('embed') && window.parent !== window;
const editorRoot = document.querySelector('.editor');
const recPanel = document.querySelector('.recording');
const scrollPanel = document.querySelector('.scrolling');
const resultPanel = document.querySelector('.result');
const veRoot = document.querySelector('.video-editor');
const toastEl = document.querySelector('.toast');
const historyRoot = document.querySelector('.history');
/** History (made further down, unless embedded). */
let historyPanel = null;
/** The usage bars along the bottom of the editors (made further down, unless embedded). */
let usageBars = null;

for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));

let toastTimer = 0, toastGone = 0;
function toast(text, bad = false, action = null) {
  toastEl.textContent = text;
  toastEl.classList.toggle('bad', bad);
  // (a button in it, as One editor window's Bring back: the notice can be clicked while it shows)
  toastEl.classList.toggle('acts', !!action);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-act';
    b.textContent = action.label;
    b.addEventListener('click', () => { clearTimeout(toastTimer); toastEl.classList.remove('show', 'acts'); action.run(); });
    toastEl.append(' ', b);
  }
  // In the browser's top layer (a popover), shown again each time: so it's over Settings and any other dialog open now,
  // not hidden behind it. (A browser without popovers shows it in the page, as before.)
  clearTimeout(toastGone);
  if (toastEl.showPopover) {
    if (toastEl.matches(':popover-open')) toastEl.hidePopover();
    toastEl.showPopover();
  }
  requestAnimationFrame(() => toastEl.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    toastGone = setTimeout(() => { if (toastEl.matches?.(':popover-open')) toastEl.hidePopover(); }, 250);   // (after it fades)
  }, action ? 6000 : bad ? 5000 : 2200);
}

// Opened from another page, Ctrl+S (and Save) hands the picture back to it instead of downloading.
const editor = new Editor(editorRoot, { onCopy: copy, onDownload: embedded ? saveToPage : download, onNew: () => (embedded ? capture() : openNewMenu(editorRoot.querySelector('[data-act="new"]'))), toast, onChange: () => refreshPictureThumb() });

/** Shows one of the page's views: the start page, the editor, a recording in progress, or a finished recording. */
function showView(view) {
  if (view !== resultPanel) result?.stopSound?.();   // a sound recording playing in the result: stopped on leaving it
  if (view !== veRoot && !veRoot.hidden) videoEditor.player?.pause();   // (a recording hidden doesn't play on)
  if (view === editorRoot || view === veRoot) lastEditorView = view;
  else if (view === start) lastEditorView = null;
  for (const v of [start, editorRoot, recPanel, scrollPanel, resultPanel, veRoot]) v.hidden = v !== view;
  if (view !== historyRoot && historyPanel?.visible) historyRoot.hidden = true;
}

// ------------------------------------------------------------------ dragging out
// A browser's own picture drag (an <img> dragged out of the page) is what Slack's desktop app accepts: a file attached
// to a drag by the page, or a video, it refuses (checked). So the editor's header shows the marked-up picture as a
// small picture to drag, kept up to date; and a recording is offered as a GIF to drag. Each is shown at an address
// ending in its file name (dragname.js), so what's dropped is named as a saved file would be, not a random id.

function refreshPictureThumb() {
  // (Kept on the function: the editor may report a change before the lines below have run.)
  const pictureThumb = editorRoot.querySelector('.picture-drag-out img');
  clearTimeout(refreshPictureThumb.timer);
  refreshPictureThumb.timer = setTimeout(() => {
    if (!editor.base) return;
    const shown = editor.render();
    // (One editor window: the tile of the picture on show, as it's marked up)
    const s = currentShot();
    if (s?.kind === 'picture' && !s.doc) { s.thumb = tileThumb(shown, shown.width, shown.height); renderStrip(); }
    shown.toBlob(async b => {
      if (!b) return;
      const was = pictureThumb.getAttribute('src');
      const url = await dragUrl(b, `Grab Assistant ${stamp()}.png`);
      pictureThumb.src = url;
      // (named to the second: made again within the same second, it's the same address, now holding the new picture:
      // letting go of the old one then deleted the new one, and the picture to drag came up empty)
      if (was !== url) dropDragUrl(was);
      // (the same address: the page may go on showing the picture it had there, as when One editor window's strip
      // switches pictures within a second: made again, under the next second's name, once it's turned)
      else setTimeout(refreshPictureThumb, 1020 - (Date.now() % 1000));
    }, 'image/png');
  }, 250);
}
editorRoot.querySelector('.picture-drag-out img').addEventListener('dragend', e => { if (e.dataTransfer?.dropEffect !== 'none') editor.dirty = false; });

const resultDrag = resultPanel.querySelector('.result-drag-out');
const resultGifButton = resultPanel.querySelector('[data-act="result-gif"]');

/** The result view's picture to drag: the GIF itself, or (for an MP4) the GIF made from it, if made yet. */
let resultDragUrl = null;
function showResultDrag() {
  const r = result, gif = r?.type === 'image/gif' ? r.blob : r?.slackGif;
  resultDrag.hidden = !gif;
  if (gif) {
    // Named as its saved copy would be (taken once per recording, so it doesn't change while it's shown).
    r.dragName ??= `Grab Assistant ${stamp()}${r.edited ? ' (edited)' : ''}.gif`;
    (r.dragUrl ??= dragUrl(gif, r.dragName)).then(url => {
      if (result !== r) return;
      if (resultDragUrl && resultDragUrl !== url) dropDragUrl(resultDragUrl);
      resultDragUrl = url;
      resultDrag.querySelector('img').src = url;
    });
  }
  resultDrag.querySelector('.drag-label').textContent = result?.type === 'image/gif' ? 'Drag' : 'Drag GIF';
  resultGifButton.hidden = !result || result.sound || result.type === 'image/gif' || !!result.slackGifUrl;
}

resultGifButton.addEventListener('click', async () => {
  if (!result || result.slackGifUrl) return;
  const r = result;
  if (r.durationMs > 2 * 60 * 1000 && !confirm('This recording is over 2 minutes long, so its GIF will be large and slow to make. Make it anyway?')) return;
  resultGifButton.disabled = true;
  const label = resultGifButton.lastChild;
  try {
    const gif = await videoToGif(r.blob, { onProgress: p => { label.textContent = ` Making GIF… ${Math.round(p * 100)}%`; } });
    r.slackGif = gif;
    r.slackGifUrl = URL.createObjectURL(gif);
    if (result === r) { showResultDrag(); toast(`GIF ready (${fileSize(gif.size)}, no sound): drag it where you want it`); }
  } catch (e) {
    toast(`Couldn’t make the GIF: ${e?.message || e}`, true);
  } finally {
    resultGifButton.disabled = false;
    label.textContent = ' Make GIF';
  }
});
resultDrag.querySelector('img').addEventListener('dragend', e => {
  if (result && e.dataTransfer?.dropEffect !== 'none') { result.downloaded = true; showLast(); }
});

function show(picture) {
  // One editor window: it joins the editor (what was on show is set aside, in the strip), rather than replacing it
  if (stripOn()) {
    adoptOpen();
    if (!parkCurrent()) return;
    shots.push({ kind: 'picture', doc: null, thumb: tileThumb(picture, picture.width, picture.height) });
    current = shots.length - 1;
  } else { shots = []; current = -1; }
  showView(editorRoot);
  usageBars?.picture.opened();
  editor.open(picture);
  refreshPictureThumb();
  renderStrip();
  editorRoot.querySelector('.stage').focus({ preventScroll: true });
}

/** Whether it's all right to replace the picture being edited (with One editor window nothing's replaced: whether what's
 *  on show can be set aside now). */
function mayReplace() {
  if (stripOn()) {
    if (currentShot()?.kind === 'recording' && !currentShot().kept && !videoEditor.canPark) { toast(busyEditing()); return false; }
    return true;
  }
  return editorRoot.hidden || !editor.dirty || confirm(`Replace this picture? Your markup hasn’t been copied or ${savedWord()}.`);
}

// ------------------------------------------------------------------ One editor window
// As the desktop apps' (Settings ▸ Editor): each new capture or recording joins the editor that's open; once there are
// two, a strip of thumbnails along the bottom (strip.js) switches between them. Each picture keeps its own marks, undo
// and view; a recording keeps its edit and its place (it's paused when another is picked). ✕ closes one: a picture comes
// back from the notice; a recording asks first if it hasn't been saved, as Close does.

const strip = new ShotStrip({ onPick: i => pickShot(i), onClose: i => closeShot(i), onDownload: keys => downloadPicked(keys) });
/** What the editor holds: [{ kind: 'picture', doc, thumb } | { kind: 'recording', r, kept, thumb }]. The one on show
 *  (`current`) has no doc or kept: the editor holds it; the others' are set aside (Editor.saveDoc, VideoEditor.park). */
let shots = [], current = -1, lastClosed = null;
/** The editor last shown (the picture editor or the edit window), until the start page is. */
let lastEditorView = null;
const stripOn = () => !embedded && (oneWindow() || shots.length > 1);
const currentShot = () => shots[current] ?? null;
const busyEditing = () => (videoEditor.saving ? 'Wait for the recording to finish saving' : 'Finish the narration first');

function shotLabel(s, i) {
  if (s.kind === 'recording') return `${s.r.sound ? 'Sound' : 'Recording'} ${i + 1} of ${shots.length} · ${clock(s.r.durationMs)}`;
  const b = i === current ? editor.base : s.doc?.base;
  return `Capture ${i + 1} of ${shots.length}${b ? ` · ${b.width} × ${b.height}` : ''}`;
}

function renderStrip() {
  const view = !editorRoot.hidden ? editorRoot : !veRoot.hidden ? veRoot : null;
  strip.render(shots.map((s, i) => ({ key: s, kind: s.kind, thumb: s.thumb, sound: !!s.r?.sound, durationMs: s.r?.durationMs, label: shotLabel(s, i) })),
    current, view);
}

/**
 * The strip's Download N (issue #46): each picked capture or recording downloaded (or saved to the folder chosen) as
 * its own file, as its own Download would give it: a picture with its marks; the recording on show as its Download
 * makes it (makeCopy); one set aside made from its kept edit; a recording with the webcam kept apart always as the
 * composed picture alone, never as recorded. Named as saved files are, " (2)" and on within the same second.
 */
async function downloadPicked(keys) {
  const list = keys.filter(s => shots.includes(s));
  if (!list.length) return;
  const used = new Set();
  const nameFor = (stem, ext) => {
    let name = `${stem}.${ext}`;
    for (let n = 2; used.has(name); n++) name = `${stem} (${n}).${ext}`;
    used.add(name);
    return name;
  };
  let done = 0, failed = 0;
  toast(`Getting ${list.length} ready to download…`);
  for (const s of list) {
    try {
      const shown = s === currentShot() && (s.kind === 'picture' ? !s.doc : !s.kept);
      if (s.kind === 'picture') {
        const canvas = shown ? editor.flatten() : renderDoc(s.doc);
        const blob = await pngBlob(canvas);
        if (await deliver(blob, nameFor(`Grab Assistant ${stamp()}`, 'png'))) { done++; if (shown) editor.dirty = false; else s.doc.dirty = false; }
        else failed++;
        continue;
      }
      const made = shown ? await videoEditor.makeCopy() : await recordingCopy(s);
      if (!made) { failed++; continue; }
      if (await deliver(made.blob, nameFor(`Grab Assistant ${stamp()}${made.edited ? ' (edited)' : ''}`, made.ext), 'Recordings')) { done++; s.r.downloaded = true; }
      else failed++;
    } catch (e) {
      failed++;
      console.warn('Download of a picked capture failed:', e);
    }
  }
  showLast();
  toast(failed ? `${done} of ${list.length} ${savedWord()} – ${failed} couldn’t be` : `${done} ${savedWord()}, each as its own file`, failed > 0);
}

/** A picture set aside (Editor.saveDoc) drawn with its marks, at full size, as Editor.render draws the one on show. */
function renderDoc(doc) {
  const out = document.createElement('canvas');
  out.width = doc.base.width;
  out.height = doc.base.height;
  const g = out.getContext('2d');
  g.drawImage(doc.base, 0, 0);
  for (const m of doc.marks) if (!m.hidden) { g.save(); m.draw(g, doc.base); g.restore(); }
  return out;
}

/** A recording set aside, as its Download would give it, from its kept edit (VideoEditor.makeCopy's choices, at full
 *  size): as recorded when nothing's changed, unless the webcam is kept apart (then its composed picture alone). */
async function recordingCopy(s) {
  const r = s.r, edit = s.kept?.edit ?? null;
  const changed = !!edit?.hasEdits;
  const ex = await import('./videoexport.js');
  if (r.sound) {
    if (!changed) return { blob: r.blob, ext: r.ext, edited: false };
    return { blob: await ex.exportSound(r.blob, edit), ext: 'm4a', edited: true };
  }
  if (r.type === 'image/gif') {
    if (!changed) return { blob: r.blob, ext: 'gif', edited: false };
    const frames = await ex.decodeGif(r.blob);
    try {
      const blob = edit.narrated && !edit.noSound ? await ex.exportGifAsVideo(frames, edit) : await ex.exportGif(frames, edit);
      return { blob, ext: blob.type === 'image/gif' ? 'gif' : 'mp4', edited: true };
    } finally { for (const f of frames) f.image.close?.(); }
  }
  const { findWebcam } = await import('./webcamedit.js');
  const apart = !!(await findWebcam(r.blob));
  if (!changed && !apart) return { blob: r.blob, ext: r.ext, edited: false };
  const { VideoEdit } = await import('./videoedit.js');
  const blob = await ex.exportVideo(r.blob, edit ?? new VideoEdit((r.durationMs || 0) / 1000), { noSound: !!edit?.noSound });
  return { blob, ext: 'mp4', edited: changed };
}

/** Switched on with something already open (and nothing in the strip yet): that's the first in it. */
function adoptOpen() {
  if (shots.length) return;
  if (lastEditorView === editorRoot && editor.base) {
    shots.push({ kind: 'picture', doc: null, thumb: tileThumb(editor.render(), editor.base.width, editor.base.height) });
    current = 0;
  } else if (lastEditorView === veRoot && soundDirect && result && videoEditor.player) {
    shots.push({ kind: 'recording', r: result, kept: null, thumb: null });
    current = 0;
    recordingThumb(shots[0]);
  }
}

/** Sets the one on show aside, so another can be shown. False (and says why) if it can't be now: a recording saving. */
function parkCurrent() {
  const s = currentShot();
  if (!s) return true;
  if (s.kind === 'picture') {
    if (!s.doc && editor.base) {
      s.thumb = tileThumb(editor.render(), editor.base.width, editor.base.height) ?? s.thumb;
      s.doc = editor.saveDoc();
    }
    return true;
  }
  if (s.kept) return true;
  const kept = videoEditor.park();
  if (!kept) { toast(busyEditing()); return false; }
  s.kept = kept;
  soundDirect = false;
  forgetEditorGif();
  return true;
}

/** Shows shots[i] (set aside: the one on show has been parked, or is gone). */
async function showShot(i) {
  const s = shots[i];
  if (!s) return;
  current = i;
  if (s.kind === 'picture') {
    showView(editorRoot);
    if (s.doc) { editor.loadDoc(s.doc); s.doc = null; }
    refreshPictureThumb();
    renderStrip();
    editorRoot.querySelector('.stage').focus({ preventScroll: true });
    return;
  }
  result = s.r;
  showLast();
  soundDirect = true;
  forgetEditorGif();
  showView(veRoot);
  renderStrip();
  const kept = s.kept;
  s.kept = null;
  try {
    await videoEditor.resume({ ...s.r, direct: true, name: recordingName(s.r) }, kept);
    offerGifDrag();
    labelSoundEditor();
  } catch (e) {
    toast(`Couldn’t open the recording to edit: ${e?.message || e}`, true);
  }
}

function pickShot(i) {
  if (i === current || !shots[i] || !parkCurrent()) return;
  showShot(i);
}

/** Back to what's on show in the editor (after a recording or capture that didn't happen), else the start page. */
function showHome() {
  const s = currentShot();
  if (!stripOn() || !s) {
    // (what was open stays open: a capture or recording started from it and then not made goes back to it)
    const back = lastEditorView === editorRoot ? (editor.base ? editorRoot : null) : lastEditorView === veRoot && videoEditor.player ? veRoot : null;
    showView(back ?? start);
    return;
  }
  if (s.kind === 'picture' ? s.doc : s.kept) { showShot(current); return; }
  showView(s.kind === 'picture' ? editorRoot : veRoot);
  renderStrip();
}

/** ✕ on a tile. A picture: closed, and the notice brings it back. A recording: closed (asked first, as Close asks). */
async function closeShot(i) {
  const s = shots[i];
  if (!s) return;
  if (s.kind === 'recording') {
    const shown = i === current && !s.kept;
    if (shown && !videoEditor.canPark) { toast(busyEditing()); return; }
    if (!(await mayCloseRecording(s.r, shown ? videoEditor.changed : !!s.kept?.undoStack?.length))) return;
    i = shots.indexOf(s);   // (the list may have changed while it asked)
    if (i < 0) return;
    if (i === current && !s.kept) { videoEditor.close(); soundDirect = false; forgetEditorGif(); }
    removeShot(i);
    return;
  }
  if (i === current && !s.doc) {
    s.thumb = tileThumb(editor.render(), editor.base.width, editor.base.height) ?? s.thumb;
    s.doc = editor.saveDoc();
  }
  lastClosed = { shot: s, at: i };
  removeShot(i);
  toast('Capture closed', false, { label: 'Bring it back', run: bringBack });
}

/** Takes shots[i] out of the strip (set aside already, or done with); the one next to it is shown if it was on show. */
function removeShot(i) {
  const was = i === current;
  shots.splice(i, 1);
  if (!shots.length) { current = -1; renderStrip(); showView(start); return; }
  if (was) showShot(Math.min(i, shots.length - 1));
  else { if (i < current) current--; renderStrip(); }
}

/** The notice's Bring it back: the picture closed last, back where it was, on show. */
function bringBack() {
  const c = lastClosed;
  lastClosed = null;
  if (!c || shots.includes(c.shot) || !parkCurrent()) return;
  const at = Math.min(c.at, shots.length);
  shots.splice(at, 0, c.shot);
  if (at <= current) current++;
  showShot(at);
}

/** A recording's tile picture: its first thumbnail (made as it recorded), else a frame of it. None for sound alone. */
async function recordingThumb(s) {
  const r = s.r;
  if (r.sound) return;
  try {
    const made = recordedStrips.get(r.blob);
    if (made?.length) { const im = made[0].image; s.thumb = tileThumb(im, im.width, im.height); }
    else if (r.type === 'image/gif') {
      const img = new Image();
      img.src = r.url;
      await img.decode();
      s.thumb = tileThumb(img, img.naturalWidth, img.naturalHeight);
    } else {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.src = r.url;
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; setTimeout(res, 4000); });
      v.currentTime = 0.2;
      await new Promise(res => { v.onseeked = res; setTimeout(res, 2000); });
      if (v.videoWidth) s.thumb = tileThumb(v, v.videoWidth, v.videoHeight);
      v.removeAttribute('src');
      v.load();
    }
  } catch { /* no picture: the tile shows its length alone */ }
  if (shots.includes(s)) renderStrip();
}

/** Asked before a recording in the strip is closed (✕), as Close asks: not handed on yet, or edited. */
async function mayCloseRecording(r, changed) {
  if (!r.downloaded) {
    const choice = await ask(`You haven’t ${savedWord()} this ${r.sound ? 'sound recording' : 'recording'}${changed ? ' (Download hands it on as it was made, without your edits)' : ''}.` +
      (r === result ? ' It stays under Last recording on the start page until you record again or leave this page.' : ''), 'Close');
    if (choice === 'cancel') return false;
    if (choice === 'download') await downloadRecording(r);
    else r.letGo = true;   // (asked already: a new recording replacing it under Last recording doesn't ask again)
    return true;
  }
  return !changed || confirm('Close without saving? Your edits to this recording will be lost.');
}

// ------------------------------------------------------------------ getting a picture

const canCapture = !!navigator.mediaDevices?.getDisplayMedia;
if (!canCapture) {
  for (const b of document.querySelectorAll('[data-act="capture"], [data-act="capture-delayed"], [data-act="new"]')) b.disabled = true;
  document.querySelector('.start .why').textContent = 'This browser can’t capture the screen. Paste or drop a picture instead.';
}

async function capture() {
  if (!canCapture || !mayReplace()) return;
  let shot;
  try {
    shot = await grabScreen();
  } catch (e) {
    toast(`Couldn’t capture the screen: ${e.message}`, true);
    return;
  }
  if (!shot) return;
  const area = await selectArea(shot);
  if (!area) return;
  const whole = area.x === 0 && area.y === 0 && area.w === shot.width && area.h === shot.height;
  await showCaptured(whole ? shot : cropCanvas(shot, area));
}

/** A new capture into the editor; with Hide sensitive text on every capture, read first. `onReading(share)`: a tall one
 *  (a scrolling capture) is read in strips, and says how far along it is (the caller shows it). */
async function showCaptured(pic, { onReading } = {}) {
  if (!hideOnCapture()) { show(pic); copyCaptured(false); return; }
  // Hide sensitive text on every capture (Settings): read first, so it opens covered (locked) and nothing can be copied,
  // downloaded or saved from it before then. One that can't be read isn't kept.
  const off = hideOff();
  if (!onReading) toast(facesOn(off) ? 'Reading the capture for sensitive text and faces…' : 'Reading the capture for sensitive text…');
  let found;
  try { found = await findToHide(pic, off, hideOwn(), { read: onReading ? p => readLinesInStrips(p, { onProgress: onReading }) : readLines }); }
  catch (e) { toast(`The capture wasn’t kept: its text couldn’t be read to hide what’s sensitive (${e?.message || e})`, true); return; }
  show(pic);
  editor.coverFound(found, { auto: true });
  copyCaptured(found.length > 0);
}

/** A capture just opened: on the clipboard at once, as it's shown (covered), so Capture needn't be followed by Copy (as on
 *  Windows and the Mac). The browser may not allow it here (the page not in front, or the click that started it too long
 *  ago): then it says so quietly, and Copy still works. `saying`: a note about what was covered is showing; it stays. */
async function copyCaptured(saying) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(editor.flatten()) })]);
    if (!saying) toast('Copied to clipboard');
  } catch {
    if (!saying) toast('In the editor · press Copy to put it on the clipboard');
  }
}

document.querySelector('.start [data-act="capture"]').addEventListener('click', capture);

/** Capture in 3 seconds (as on Windows and the Mac): share a screen, window or tab, then a 3, 2, 1 (here, and in the
 *  tab's title) before its frame is taken: time to hover over something for its tooltip, or open a menu. Then the area
 *  is chosen here, as for Capture. */
async function captureDelayed() {
  if (!canCapture || countingDown() || !mayReplace()) return;
  const title = document.title;
  let shot;
  try {
    shot = await grabScreenAfter(stream => countdown(3, { track: stream.getVideoTracks()[0], label: 'Capturing in', background: true }));
  } catch (e) {
    toast(`Couldn’t capture the screen: ${e.message}`, true);
    return;
  }
  if (!shot) return;
  // Taken: the page may still be behind the window that was captured (a page can't bring itself forward).
  if (document.hidden || !document.hasFocus()) {
    document.title = `Captured · choose the area · ${title}`;
    const back = () => { document.title = title; removeEventListener('focus', back); };
    addEventListener('focus', back);
  }
  const area = await selectArea(shot);
  document.title = title;
  if (!area) return;
  const whole = area.x === 0 && area.y === 0 && area.w === shot.width && area.h === shot.height;
  await showCaptured(whole ? shot : cropCanvas(shot, area));
}
document.querySelector('.start [data-act="capture-delayed"]').addEventListener('click', captureDelayed);

// ------------------------------------------------------------------ capturing a scrolling area

let scrolling = null;
if (!canCapture || !canScrollCapture) {
  const sb = document.querySelector('.start [data-act="scroll"]');
  sb.disabled = true;
  sb.title = 'This browser can’t capture a scrolling area. Grab Assistant does it in Chrome and Edge.';
}

/** Capture a scrolling area: share a window or screen, choose the part that scrolls, then scroll it while its frames are
 *  joined into one tall picture (you scroll: a page can't scroll another app). Done, the shortcut again, or the browser's
 *  Stop sharing opens it in the editor, as a capture. */
async function scrollCapture() {
  if (scrolling) { finishScrolling(); return; }
  if (!canCapture || !canScrollCapture || recording || !mayReplace()) return;
  let shared;
  try {
    shared = await shareForRecording({ audio: false });   // (pictures only: no sound to offer)
  } catch (e) {
    toast(`Couldn’t share the screen: ${e.message}`, true);
    return;
  }
  if (!shared) return;
  const area = await selectArea(shared.still, { scroll: true });
  if (!area || shared.stream.getVideoTracks()[0]?.readyState !== 'live') { for (const t of shared.stream.getTracks()) t.stop(); return; }
  const heightText = scrollPanel.querySelector('.scroll-height'), warn = scrollPanel.querySelector('.scroll-warn');
  heightText.textContent = 'Starting…';
  warn.hidden = true;
  showView(scrollPanel);
  document.title = 'Scrolling capture';
  document.body.dataset.gaBusy = '1';
  scrolling = startScrollCapture({
    stream: shared.stream, area,
    onUpdate: st => {
      heightText.textContent = `${st.height.toLocaleString()} px`;
      warn.hidden = !(st.lost || st.full);
      warn.textContent = st.full ? 'As long as it goes: press Done' : 'Lost its place: scroll back up a little';
    },
    onEnd: () => finishScrolling(),
  });
}

async function finishScrolling(keep = true) {
  if (!scrolling) return;
  const s = scrolling;
  scrolling = null;
  if (!keep) { s.cancel(); endScrolling(); return; }
  // Done can take a while (the joining, and with Hide sensitive text on every capture, reading it all): the card says
  // what's happening, with a bar, until the editor opens.
  const status = scrollPanel.querySelector('.scroll-height'), bar = scrollPanel.querySelector('.scroll-progress i');
  const say = (text, share) => {
    status.textContent = text;
    bar.parentElement.classList.toggle('busy', share == null);
    bar.style.width = share == null ? '' : `${Math.round(share * 100)}%`;
    document.title = text;
  };
  scrollPanel.classList.add('finishing');
  scrollPanel.querySelector('.scroll-warn').hidden = true;
  say('Putting it together…', null);
  await painted();
  const pic = s.finish();
  if (pic && hideOnCapture()) {
    say('Reading it for sensitive text…', 0);
    await painted();
  }
  if (pic) await showCaptured(pic, { onReading: share => say(`Reading it for sensitive text… ${Math.round(share * 100)}%`, share) });
  endScrolling(!!pic && !editorRoot.hidden);
}

/** The card back as it was, and the start page unless the editor opened. */
function endScrolling(opened = false) {
  scrollPanel.classList.remove('finishing');
  delete document.body.dataset.gaBusy;
  document.title = pageTitle;
  if (!opened) showHome();
}

/** After the page has drawn what was just changed. */
const painted = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

document.querySelector('.start [data-act="scroll"]').addEventListener('click', scrollCapture);
scrollPanel.querySelector('[data-act="scroll-done"]').addEventListener('click', () => finishScrolling(true));
scrollPanel.querySelector('[data-act="scroll-cancel"]').addEventListener('click', () => finishScrolling(false));

/** The Copy to clipboard shortcut: capture, choose the area, and straight onto the clipboard, no editor. */
async function captureToClipboard() {
  if (!canCapture) return;
  let shot;
  try {
    shot = await grabScreen();
  } catch (e) {
    toast(`Couldn’t capture the screen: ${e.message}`, true);
    return;
  }
  if (!shot) return;
  const area = await selectArea(shot);
  if (!area) return;
  const whole = area.x === 0 && area.y === 0 && area.w === shot.width && area.h === shot.height;
  const pic = whole ? shot : cropCanvas(shot, area);
  // Hide sensitive text on every capture (Settings): read first, then copied covered; Edit opens it as it was, with the
  // boxes on it, locked. One that can't be read isn't copied.
  let copied = pic, note = null, found = [];
  if (hideOnCapture()) {
    try { found = await findToHide(pic, hideOff(), hideOwn()); }
    catch (e) { toast(`Not copied: its text couldn’t be read to hide what’s sensitive (${e?.message || e})`, true); return; }
    if (found.length) { copied = coverAll(pic, found); note = shortSummary(found); }
  }
  const edit = () => { show(pic); if (found.length) editor.coverFound(found, { auto: true }); };
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(copied) })]);
    // As on Windows: what was copied, and Edit for a few seconds, should it want marking up after all.
    showQuickToast(copied, { note, onEdit: () => { if (mayReplace()) edit(); } });
  } catch (e) {
    if (!mayReplace()) return;
    edit();
    toast(`Couldn’t copy (${e.message}), so here it is in the editor`, true);
  }
}

// ------------------------------------------------------------------ recording

const MIC_KEY = 'grab-assistant-mic';
const two = n => String(n).padStart(2, '0');
const clock = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${two(s % 60)}`; };
const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`; };
let recording = null, result = null;
const pageTitle = document.title;

if (!canCapture || !canRecord) {
  const rb = document.querySelector('.start [data-act="record"]');
  rb.disabled = true;
  rb.title = 'This browser can’t record the screen. Grab Assistant records in Chrome and Edge.';
}
if (!canRecord) {
  const wb = document.querySelector('.start [data-act="record-webcam"]');
  wb.disabled = true;
  wb.title = 'This browser can’t record. Grab Assistant records in Chrome and Edge.';
}

/** Record: share a screen, window or tab, choose the area (and the microphone), and record until Stop. */
async function record() {
  if (!canCapture || !canRecord || recording) return;
  if ((!editorRoot.hidden || !veRoot.hidden) && !mayReplace()) return;
  // A recording not downloaded yet would be replaced: say so first (not one in One editor window's strip: it stays).
  if (result && !result.downloaded && !inStrip(result) && !result.letGo) {
    const choice = await ask(`The last recording hasn’t been ${savedWord()}, and a new one replaces it.`, 'Record again');
    if (choice === 'cancel') return;
    if (choice === 'download') downloadResult();
  }
  let shared;
  try {
    shared = await shareForRecording({ audio: computerSound() });
  } catch (e) {
    toast(`Couldn’t share the screen: ${e.message}`, true);
    return;
  }
  if (!shared) return;
  // The computer's sound (issue #36): there if "Share audio" was on in the browser's picker, and then recorded unless S
  // leaves it out.
  const sound = shared.stream.getAudioTracks()[0] ?? null;
  const area = await selectArea(shared.still, { record: true, mic: localStorage.getItem(MIC_KEY) === '1', shared: !!sound, offered: computerSound(),
    webcam: webcam(), webcamShape: webcamShape() });
  if (!area) { for (const t of shared.stream.getTracks()) t.stop(); return; }
  localStorage.setItem(MIC_KEY, area.mic ? '1' : '0');
  // (W and Shift+W are kept for later recordings, as the desktop apps keep them)
  if (area.webcam !== webcam()) setWebcam(area.webcam);
  if (area.webcamShape !== webcamShape()) setWebcamShape(area.webcamShape);
  // (left out: let go at once, so it isn't held or recorded)
  const computer = area.computer ? sound : null;
  if (sound && !computer) { sound.stop(); shared.stream.removeTrack(sound); }
  let mic = null;
  if (area.mic) {
    const opened = await openMicrophone();
    if (!opened.stream) toast(`Couldn’t open a microphone (${opened.error}), so this recording ${computer ? 'has only the computer’s sound' : 'is a silent GIF'}.`, true);
    mic = opened.stream;
  }
  // The webcam (issue #42): the camera chosen in Settings (the first if it isn't connected), its preview on the panel
  let cam = null;
  if (area.webcam) {
    const opened = await openCamera(webcamCamera().id);
    if (!opened.stream) toast(`Couldn’t open a camera (${opened.error}), so this recording doesn’t have the webcam.`, true);
    else cam = opened.stream;
  }
  if (shared.stream.getVideoTracks()[0]?.readyState !== 'live') {
    for (const t of [...(mic?.getTracks() ?? []), ...(cam?.getTracks() ?? [])]) t.stop();
    toast('Sharing stopped before the recording started.', true);
    return;
  }
  // 3, 2, 1 (as on the desktop): nothing's recorded until it's done, so it isn't in the recording. Canceled, the
  // screen and the microphone are let go and nothing is recorded.
  const release = () => { hideWebcamCard(); for (const t of [...shared.stream.getTracks(), ...(mic?.getTracks() ?? []), ...(cam?.getTracks() ?? [])]) t.stop(); };
  // (as the desktop apps' Ready bar says it)
  const what = cam ? (mic && computer ? 'MP4 with narration, the computer’s sound and the webcam' : mic ? 'MP4 with narration and the webcam'
      : computer ? 'MP4 with the computer’s sound and the webcam' : 'MP4 with the webcam')
    : mic && computer ? 'MP4 with narration and the computer’s sound' : mic ? 'MP4 with narration' : computer ? 'MP4 with the computer’s sound' : 'silent GIF';
  document.querySelector('.rec-what').textContent = `${Math.round(area.w)} × ${Math.round(area.h)} · ${what}`;
  recPanel.classList.toggle('narrated', !!(mic || computer));
  let webcamCorner = 'bottomRight';
  if (cam) showWebcamCard(cam, area, area.webcamShape, webcamCorner, c => { webcamCorner = c; recording?.moveWebcam?.(c); });
  recPanel.classList.remove('sound');
  // Wish #10: with Wait for Start (the default), nothing starts until Start (or the record shortcut again), so the screen
  // being shared can be set up first.
  if (waitForStart()) {
    const go = await readyToRecord(shared.stream.getVideoTracks()[0]);
    if (!go) {
      const stopped = shared.stream.getVideoTracks()[0]?.readyState !== 'live';
      release();
      showHome();
      if (stopped) toast('Sharing stopped before the recording started.', true);
      return;
    }
  }
  if (!(await countdown(3, { track: shared.stream.getVideoTracks()[0] }))) {
    const stopped = shared.stream.getVideoTracks()[0]?.readyState !== 'live';
    release();
    showHome();
    if (stopped) toast('Sharing stopped before the recording started.', true);
    return;
  }
  showView(recPanel);
  // The camera's track ended while waiting (unplugged, taken by another app): it can't be recorded then, so it's opened
  // again (the one chosen, or the first). If that fails too, the ended one is passed on as before: the recording is
  // still an MP4, without the webcam, and says so (webcamSkipped). (In the browser tests, headless Chrome's fake camera
  // ends about 2.7 s after it's opened, now and then, and is gone: "Requested device not found", 2026-12-27.)
  if (cam && cam.getVideoTracks()[0]?.readyState !== 'live') {
    const again = await openCamera(webcamCamera().id);
    if (again.stream) {
      for (const t of cam.getTracks()) t.stop();
      cam = again.stream;
      console.warn('Grab Assistant: the camera stopped before the recording started, so it was opened again');
      showWebcamCard(cam, area, area.webcamShape, webcamCorner, c => { webcamCorner = c; recording?.moveWebcam?.(c); });
    } else console.warn('Grab Assistant: the camera stopped before the recording started and couldn’t be opened again:', again.error);
  }
  // (Hide sensitive text on every recording: a narrated one is covered as it records, so Stop stays quick)
  const cover = hideOnRecording() ? { off: hideOff(), own: hideOwn() } : null;
  recording = startRecording({ stream: shared.stream, area, mic, computer, cover, onUpdate: showRecording, onEnd: () => stopRecording(),
    webcam: cam && { stream: cam, shape: area.webcamShape, corner: webcamCorner } });
  document.body.dataset.gaBusy = '1';   // the icon keeps still while recording (iconmotion.js)
}

/** Record sound (wish #30): the microphone alone, no screen and no area. A 3, 2, 1 to get ready, then the bar with the
 *  sound's live wave, markers (M) and Stop; saved as an M4A. */
async function recordSound() {
  if (!canRecordSound || recording) return;
  if ((!editorRoot.hidden || !veRoot.hidden) && !mayReplace()) return;
  if (result && !result.downloaded && !inStrip(result) && !result.letGo) {
    const choice = await ask(`The last recording hasn’t been ${savedWord()}, and a new one replaces it.`, 'Record sound');
    if (choice === 'cancel') return;
    if (choice === 'download') downloadResult();
  }
  const opened = await openMicrophone();
  if (!opened.stream) { toast(`Couldn’t open a microphone: ${opened.error}`, true); return; }
  const mic = opened.stream;
  const release = () => { for (const t of mic.getTracks()) t.stop(); };
  document.querySelector('.rec-what').textContent = `Sound only · ${mic.getAudioTracks()[0]?.label || 'microphone'}`;
  recPanel.classList.add('narrated', 'sound');
  soundLevels.length = 0;
  if (!(await countdown(3, { track: mic.getAudioTracks()[0] }))) { release(); recPanel.classList.remove('sound'); showHome(); return; }
  showView(recPanel);
  recording = startSoundRecording({ mic, onUpdate: showRecording, onEnd: () => stopRecording() });
  document.body.dataset.gaBusy = '1';
}

/**
 * Record webcam (2026-12-27, as the desktop apps'): the camera alone, no screen. The camera chosen in Settings opens with
 * the microphone; its live picture shows on the recording panel, a 3, 2, 1, then the camera is recorded into an MP4 at
 * its own size (at most 1080 tall), mirrored as the preview is, the microphone as its sound. The shortcut again stops
 * it (or, during the 3, 2, 1, cancels). It opens in the editor like any recording; it's never covered (no screen).
 */
let cameraAlone = null;
async function recordWebcam() {
  if (!canRecord || recording) return;
  if ((!editorRoot.hidden || !veRoot.hidden) && !mayReplace()) return;
  if (result && !result.downloaded && !inStrip(result) && !result.letGo) {
    const choice = await ask(`The last recording hasn’t been ${savedWord()}, and a new one replaces it.`, 'Record webcam');
    if (choice === 'cancel') return;
    if (choice === 'download') downloadResult();
  }
  const openedCam = await openCamera(webcamCamera().id);
  if (!openedCam.stream) { toast(`Couldn’t open a camera: ${openedCam.error}`, true); return; }
  const cam = openedCam.stream;
  const openedMic = await openMicrophone();
  if (!openedMic.stream) toast(`Couldn’t open a microphone (${openedMic.error}), so this recording of the webcam has no sound.`, true);
  const mic = openedMic.stream;
  // the camera's pictures, mirrored (as people see themselves in a mirror, and as the webcam is in a screen recording)
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.srcObject = cam;
  try { await video.play(); } catch { /* shown once it plays */ }
  let w = video.videoWidth || cam.getVideoTracks()[0]?.getSettings?.().width || 1280, h = video.videoHeight || cam.getVideoTracks()[0]?.getSettings?.().height || 720;
  if (h > 1080) { w = Math.round(w * 1080 / h); h = 1080; }
  w = Math.max(2, Math.floor(w / 2) * 2); h = Math.max(2, Math.floor(h / 2) * 2);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d');
  const paint = () => { g.setTransform(-1, 0, 0, 1, w, 0); g.drawImage(video, 0, 0, w, h); };
  paint();
  const timer = setInterval(paint, 1000 / 30);   // (not requestAnimationFrame: it stops while the tab is in the background)
  const stream = canvas.captureStream(30);
  const preview = recPanel.querySelector('.rec-camera');
  preview.srcObject = cam;
  preview.hidden = false;
  preview.play().catch(() => {});
  cameraAlone = () => {
    clearInterval(timer);
    for (const t of [...cam.getTracks(), ...stream.getTracks(), ...(mic?.getTracks() ?? [])]) t.stop();
    preview.hidden = true;
    preview.srcObject = null;
    cameraAlone = null;
  };
  document.querySelector('.rec-what').textContent = `${w} × ${h} · the webcam${mic ? ' with narration' : ''}`;
  recPanel.classList.toggle('narrated', !!mic);
  recPanel.classList.remove('sound');
  soundLevels.length = 0;
  showView(recPanel);
  if (!(await countdown(3, { track: cam.getVideoTracks()[0] }))) { cameraAlone?.(); showHome(); return; }
  recording = startRecording({ stream, area: { x: 0, y: 0, w, h }, mic, alone: true, onUpdate: showRecording, onEnd: () => stopRecording() });
  document.body.dataset.gaBusy = '1';
}

/** The unplayed part of a sound's bars: the theme's faint color, softened (resolved, as a canvas needs). */
function restColor() {
  const probe = document.createElement('i');
  probe.style.color = 'color-mix(in srgb, var(--faint) 62%, transparent)';
  probe.hidden = true;
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
}

/** The bar's live wave: the last few seconds of loudness, newest at the right, scrolling left as it records. */
const soundLevels = [];
function paintLiveWave() {
  const c = recPanel.querySelector('.rec-wave');
  const dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // the newest at the right (marked ◀), scrolling left: the last few seconds of the recording's loudness
  const n = Math.max(2, Math.floor(w / 3)), from = Math.max(0, soundLevels.length - n);
  const env = Float32Array.from(soundLevels.slice(from), v => Math.min(1, Math.pow(v, 0.7) * 1.15));
  const padded = new Float32Array(n);
  padded.set(env, n - env.length);
  drawWave(ctx, padded, { x: 0, y: 0, w, h, gap: 2, colors: { from: '#4c8dff', to: '#8b5cf6', rest: 'transparent' } });
}

/**
 * The webcam's place on the recording panel (issue #42): the area drawn small, with the camera's live picture where the
 * recording will have it, in its shape. Click a corner, drag it there, or use the arrow keys: `onCorner(corner)`.
 */
let webcamCard = null;
function showWebcamCard(stream, area, shape, corner, onCorner) {
  hideWebcamCard();
  const el = recPanel.querySelector('.rec-webcam'), box = el.querySelector('.rw-area'), video = el.querySelector('video');
  const w = Math.max(2, Math.floor(area.w / 2) * 2), h = Math.max(2, Math.floor(area.h / 2) * 2);
  const set = stream.getVideoTracks()[0]?.getSettings?.() ?? {};
  const aspect = set.width > 0 && set.height > 0 ? set.width / set.height : 16 / 9;
  const side = WL.side(w, h), size = WL.box(shape, side, WL.keptAspect(side, aspect), 1, w, h);
  // (at most 220 wide and 150 tall, in the area's shape)
  const k = Math.min(220 / w, 150 / h);
  box.style.width = `${Math.round(w * k)}px`; box.style.height = `${Math.round(h * k)}px`;
  video.className = shape;
  video.style.width = `${size.width * k}px`; video.style.height = `${size.height * k}px`;
  video.style.borderRadius = shape === 'circle' ? '' : `${WL.radius(size) * k}px`;
  video.srcObject = stream;
  video.play().catch(() => {});
  const place = c => { const p = WL.place(c, w, h, size); video.style.left = `${p.x * k}px`; video.style.top = `${p.y * k}px`; };
  const choose = c => { box.classList.remove('dragging'); place(c); if (c !== corner) { corner = c; onCorner(c); } };
  place(corner);
  let drag = null;
  const at = e => { const r = box.getBoundingClientRect(); return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }; };
  const down = e => { if (e.button !== 0) return; box.setPointerCapture(e.pointerId); drag = at(e); };
  const move = e => {
    if (!drag) return;
    const p = at(e);
    box.classList.add('dragging');
    video.style.left = `${Math.min(w - size.width, Math.max(0, p.x - size.width / 2)) * k}px`;
    video.style.top = `${Math.min(h - size.height, Math.max(0, p.y - size.height / 2)) * k}px`;
  };
  const up = e => { if (!drag) return; drag = null; const p = at(e); choose(WL.nearest(p.x, p.y, w, h)); };
  const key = e => {
    const right = corner.endsWith('Right'), bottom = corner.startsWith('bottom');
    const to = { ArrowLeft: [false, bottom], ArrowRight: [true, bottom], ArrowUp: [right, false], ArrowDown: [right, true] }[e.key];
    if (!to) return;
    e.preventDefault();
    choose(`${to[1] ? 'bottom' : 'top'}${to[0] ? 'Right' : 'Left'}`);
  };
  box.addEventListener('pointerdown', down); box.addEventListener('pointermove', move); box.addEventListener('pointerup', up); box.addEventListener('keydown', key);
  el.hidden = false;
  webcamCard = () => {
    box.removeEventListener('pointerdown', down); box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up); box.removeEventListener('keydown', key);
    video.pause(); video.srcObject = null;
    el.hidden = true;
  };
}
function hideWebcamCard() { webcamCard?.(); webcamCard = null; }

/** Shows the recording panel waiting for Start; resolves true for Start (or the record shortcut), false for Cancel or
 *  when sharing stops. */
let readyAnswer = null;
function readyToRecord(track) {
  return new Promise(resolve => {
    const done = go => {
      readyAnswer = null;
      track?.removeEventListener('ended', ended);
      recPanel.classList.remove('waiting');
      document.title = pageTitle;
      resolve(go);
    };
    const ended = () => done(false);
    readyAnswer = done;
    track?.addEventListener('ended', ended);
    recPanel.classList.add('waiting');
    document.querySelector('.rec-time').textContent = 'Ready to record';
    document.title = 'Ready to record';
    showView(recPanel);
    recPanel.querySelector('[data-act="ready-start"]').focus();
  });
}
recPanel.querySelector('[data-act="ready-start"]').addEventListener('click', () => readyAnswer?.(true));
recPanel.querySelector('[data-act="ready-cancel"]').addEventListener('click', () => readyAnswer?.(false));

function showRecording(st) {
  if (st.sound) { soundLevels.push(st.level); if (soundLevels.length > 600) soundLevels.splice(0, soundLevels.length - 600); paintLiveWave(); }
  document.querySelector('.rec-time').textContent = clock(st.elapsedMs);
  document.querySelector('.rec-limit').textContent = `of ${clock(st.limitMs)}`;
  document.querySelector('.rec-meter i').style.width = `${Math.round(st.level * 100)}%`;
  const warn = document.querySelector('.rec-warn');
  warn.hidden = !(st.muted || st.silent);
  warn.textContent = st.muted ? 'The microphone is muted' : 'No sound from the microphone';
  document.querySelector('.rec-markers').textContent = st.markers ? `${st.markers} marker${st.markers === 1 ? '' : 's'}` : '';
  document.title = `● ${clock(st.elapsedMs)} · Recording`;
}

async function stopRecording() {
  if (!recording) return;
  const rec = recording;
  recording = null;
  delete document.body.dataset.gaBusy;
  document.querySelector('[data-act="stop"]').disabled = true;
  document.querySelector('.rec-time').textContent = 'Saving…';
  // (with Hide sensitive text on every recording, it's read and covered now, before the file is made: how far along,
  // in the words the desktop apps' bars use)
  const r = await rec.stop(p => {
    document.querySelector('.rec-time').textContent = `Covering… ${Math.round(p * 100)}%`;
    document.querySelector('.rec-meter i').style.width = `${Math.round(p * 100)}%`;
  });
  performance.mark('ga:stop:recording-made');
  // (for the browser tests, which define window.__gaTest: the recording as made, before anything hands it on; Download
  // gives a webcam recording's composed picture alone, and they look at all three tracks)
  if (window.__gaTest && typeof window.__gaTest === 'object') window.__gaTest.recording = { blob: r.blob, webcam: !!r.webcam, webcamSkipped: !!r.webcamSkipped, webcamWhy: r.webcamWhy ?? null, live: r.live ?? null, type: r.type };
  hideWebcamCard();
  cameraAlone?.();   // (Record webcam: the camera let go, its preview gone)
  if (r.webcamSkipped) { toast('This browser couldn’t record the webcam, so this recording doesn’t have it.', true); if (r.webcamWhy) console.warn('Grab Assistant: the webcam wasn’t recorded:', r.webcamWhy); }
  // Hide sensitive text on every recording: read and covered before anything gets it (the editor, a download, the page
  // it's embedded in), so one with its sensitive text showing is never kept. One that can't be read isn't kept at all.
  let covered = r.covered?.spans ?? null, notKept = null;
  // (covered as it recorded, its thumbnails too; otherwise (a GIF, or it couldn't be), covered now)
  if (covered && r.thumbs?.length && !r.covered.thumbsCovered) r.thumbs = coverThumbs(r.thumbs, covered, r.width);
  if (hideOnRecording() && !covered && !r.sound && !r.cameraAlone && r.blob?.size) {
    const said = document.querySelector('.rec-time');
    try {
      const c = await coverRecording(r, hideOff(), p => { said.textContent = `Covering… ${Math.round(p * 100)}%`; }, hideOwn());
      if (c.blob !== r.blob) {
        r.blob = c.blob; r.type = c.type; r.ext = c.ext;
        // (its thumbnails, covered the same way: the strip is there at once)
        if (r.thumbs?.length) r.thumbs = coverThumbs(r.thumbs, c.spans, r.width);
      }
      covered = c.spans;
    } catch (e) {
      notKept = e?.message || String(e);
    }
  }
  // (its thumbnails, made while it recorded, go to the editor by the file, not along with the result)
  if (r.thumbs?.length && r.blob) recordedStrips.set(r.blob, r.thumbs);
  delete r.thumbs;
  recPanel.classList.remove('sound');
  document.querySelector('[data-act="stop"]').disabled = false;
  document.title = pageTitle;
  if (notKept) { toast(`The recording wasn’t kept: its text couldn’t be read to hide what’s sensitive (${notKept})`, true); showHome(); return; }
  if (!r.blob || !r.blob.size) { toast('The recording couldn’t be made.', true); showHome(); return; }
  if (covered) setTimeout(() => toast(covered.length ? spansSummary(covered) : 'Nothing sensitive found in the recording'), 0);
  if (!embedded) { await editRecording(r); performance.mark('ga:stop:editor-open'); return; }   // (straight into the editor, as the desktop apps: no card in between)
  showResult(r);
}

/**
 * A recording, straight into the editor (as the desktop apps do: no card in between): a screen recording or a sound
 * (wish #30), playing there. It's the last recording (the start page links back to it); Save (or Download) hands it on,
 * as edited or as made; Make GIF makes one to drag into a chat; Close asks first if it hasn't been handed on.
 */
async function editRecording(r) {
  // One editor window: it joins the strip beside the captures (or, already there, is picked)
  if (stripOn()) {
    const have = shots.findIndex(s => s.kind === 'recording' && (s.r === r || s.r.blob === r.blob));
    if (have >= 0) { if (have === current) showHome(); else pickShot(have); return; }
    adoptOpen();
    if (!parkCurrent()) { keepResult(r); return; }   // (a recording saving: this one waits under Last recording)
    keepResult(r);
    const s = { kind: 'recording', r: result, kept: null, thumb: null };
    shots.push(s);
    recordingThumb(s);
    await showShot(shots.length - 1);
    usageBars?.video.opened();
    return;
  }
  shots = []; current = -1;
  if (r !== result) keepResult(r);
  forgetEditorGif();   // (one made for an earlier recording)
  soundDirect = true;
  showView(veRoot);
  renderStrip();
  try {
    await videoEditor.open({ ...result, direct: true, name: recordingName(result) });
    await offerGifDrag();
    labelSoundEditor();
    usageBars?.video.opened();
  } catch (e) {
    toast(`Couldn’t open the recording to edit: ${e?.message || e}`, true);
    soundDirect = false;
    labelSoundEditor();
    showView(start);
  }
}
// (whether the editor has a recording opened straight into it: its Close, Download and GIF; named for the sound's
// first, it's any recording's now)
let soundDirect = false;

/** What the edit window's header calls a recording. */
const recordingName = r => (r.sound ? `${r.edited ? 'edited · ' : ''}${clock(r.durationMs)} of sound` : r.edited ? 'edited recording' : `${r.width} × ${r.height}`);

/** A silent recording is a GIF already: there to drag at once (as the card had it), until it's edited. */
async function offerGifDrag() {
  if (result?.type !== 'image/gif') return;
  const name = `Grab Assistant ${stamp()}.gif`, blob = result.blob;
  const url = await dragUrl(blob, name);
  if (soundDirect && result?.blob === blob && !editorGif) { editorGif = { blob, name, url }; showEditorGif(); } else dropDragUrl(url);
}

/** Whether `r` is one of One editor window's recordings. */
const inStrip = r => shots.some(s => s.r === r);

/** The edit window's header, for a recording opened straight into it: Close, Make GIF (or Drag GIF), and Save or Download
 *  (as the folder); otherwise Cancel and Save, as before. */
function labelSoundEditor() {
  const close = veRoot.querySelector('[data-act="ve-cancel"]'), save = veRoot.querySelector('[data-act="ve-save"]');
  close.textContent = soundDirect ? 'Close' : 'Cancel';
  const label = soundDirect && !folderName ? 'Download' : 'Save';
  if (save.lastChild.nodeValue !== label) save.lastChild.nodeValue = label;
  save.title = !soundDirect ? 'Save an edited copy (Ctrl+S)'
    : folderName ? `Save it in ${folderName}/Recordings, with your edits (Ctrl+S)` : 'Download it, with your edits (Ctrl+S)';
  showEditorGif();
}

// ------------------------------------------------------------------ Make GIF and Drag GIF, in the editor's header
// (for a screen recording opened straight into it: what the card offered, for chat apps that won't take a video from a
// browser). Made from it as it is (with its edits); any edit after that, and the GIF is made again when asked.
const veGif = veRoot.querySelector('[data-act="ve-gif"]'), veDrag = veRoot.querySelector('.ve-drag-out');
let editorGif = null;   // { blob, url (to drag), name }, until the recording changes
function forgetEditorGif() {
  if (editorGif?.url) dropDragUrl(editorGif.url);
  editorGif = null;
}
function showEditorGif() {
  const offered = soundDirect && result && !result.sound;
  veGif.hidden = !offered || !!editorGif;
  veDrag.hidden = !offered || !editorGif;
  if (editorGif && !veDrag.hidden) veDrag.querySelector('img').src = editorGif.url;
}
veGif.addEventListener('click', async () => {
  if (!result || editorGif) return;
  if (result.durationMs > 2 * 60 * 1000 && !confirm('This recording is over 2 minutes long, so its GIF will be large and slow to make. Make it anyway?')) return;
  veGif.disabled = true;
  const label = veGif.lastChild;
  try {
    const copy = await videoEditor.makeCopy();
    if (!copy) return;
    const gif = copy.type === 'image/gif' ? copy.blob
      : await videoToGif(copy.blob, { onProgress: p => { label.textContent = ` Making GIF… ${Math.round(p * 100)}%`; } });
    const name = `Grab Assistant ${stamp()}${copy.edited ? ' (edited)' : ''}.gif`;
    editorGif = { blob: gif, name, url: await dragUrl(gif, name) };
    showEditorGif();
    toast(`GIF ready (${fileSize(gif.size)}, no sound): drag it where you want it`);
  } catch (e) {
    toast(`Couldn’t make the GIF: ${e?.message || e}`, true);
  } finally {
    veGif.disabled = false;
    label.textContent = ' Make GIF';
  }
});
veDrag.querySelector('img').addEventListener('dragend', e => {
  if (result && e.dataTransfer?.dropEffect !== 'none') { result.downloaded = true; showLast(); }
});

/** Keeps `r` as the last recording (the start page's link back to it), without showing it. */
function keepResult(r) {
  result?.forgetSound?.();
  if (result?.url && !inStrip(result)) URL.revokeObjectURL(result.url);   // (one in the strip still plays from it)
  if (result?.slackGifUrl) URL.revokeObjectURL(result.slackGifUrl);
  result = { ...r, url: URL.createObjectURL(r.blob) };
  showLast();
}

/** A file's size as people read it: 840 KB, 3.2 MB (1 MB = 1024 × 1024 bytes, as Windows and the desktop app show it). */
function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A finished recording: play it, then Download it (or, opened from another page, Save it back to the page). */
function showResult(r) {
  result?.forgetSound?.();
  if (result?.url) URL.revokeObjectURL(result.url);
  if (result?.slackGifUrl) URL.revokeObjectURL(result.slackGifUrl);
  result = { ...r, url: URL.createObjectURL(r.blob) };
  const media = resultPanel.querySelector('.result-media');
  media.innerHTML = '';
  resultPanel.classList.toggle('sound', !!r.sound);
  if (r.sound) {
    soundCard(media, result);
    showLast();
    showResultDrag();
    resultPanel.querySelector('.result-info').textContent =
      `${r.edited && !r.opened ? 'Edited · ' : ''}Sound${r.durationMs ? ` · ${clock(r.durationMs)}` : ''} · ${r.ext.toUpperCase()} · ${fileSize(r.blob.size)}` +
      (r.markers.length ? ` · ${r.markers.length} marker${r.markers.length === 1 ? '' : 's'}` : '');
    showView(resultPanel);
    return;
  }
  const el = r.type === 'image/gif' ? new Image() : document.createElement('video');
  el.src = result.url;
  if (el.tagName === 'VIDEO') { el.controls = true; el.playsInline = true; }
  el.alt = 'The recording';
  media.append(el);
  showLast();
  showResultDrag();
  // (One opened from History: what it is, not how it was made.)
  resultPanel.querySelector('.result-info').textContent =
    `${r.edited && !r.opened ? 'Edited · ' : ''}${r.width} × ${r.height}${r.durationMs ? ` · ${clock(r.durationMs)}` : ''} · ${r.type === 'image/gif' ? 'GIF' : r.ext.toUpperCase() + (r.edited || r.opened ? '' : ' with narration')} · ${fileSize(r.blob.size)}` +
    (r.markers.length ? ` · ${r.markers.length} marker${r.markers.length === 1 ? '' : 's'}` : '');
  showView(resultPanel);
}

/**
 * A sound recording, played on its own wave (wish #30): a big round play button, the whole recording's shape (played
 * part in the accent colors), its markers, and the time. Click or drag on the wave to move through it; Space plays.
 */
function soundCard(media, r) {
  media.insertAdjacentHTML('beforeend', `
    <div class="sound-card">
      <button type="button" class="sound-play" aria-label="Play" title="Play or pause (Space)">${icon('play')}</button>
      <div class="sound-body">
        <canvas class="sound-wave" role="slider" aria-label="Position" tabindex="0"></canvas>
        <div class="sound-times"><span class="sound-at">0:00</span><span class="sound-len">${clock(r.durationMs)}</span></div>
      </div>
    </div>`);
  const audio = new Audio(r.url);
  audio.preload = 'auto';
  const card = media.querySelector('.sound-card'), canvas = card.querySelector('canvas'), play = card.querySelector('.sound-play');
  card.dataset.src = r.url;   // (what's playing: for the browser test)
  let env = null;
  envelopeOf(r.blob, 160).then(e => { env = e ?? placeholderEnvelope(r.ext + r.blob.size, 160); paint(); });
  const dur = () => (isFinite(audio.duration) && audio.duration > 0 ? audio.duration : r.durationMs / 1000) || 1;
  const paint = () => {
    const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || !env) return;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const p = audio.currentTime / dur(), markers = (r.markers || []).map(m => m / dur());
    drawWave(ctx, env, { w, h, progress: p, gap: 2.5, markers, colors: { from: '#4c8dff', to: '#8b5cf6', rest: restColor() } });
    card.querySelector('.sound-at').textContent = clock(audio.currentTime * 1000);
    canvas.setAttribute('aria-valuenow', String(Math.round(audio.currentTime)));
  };
  let raf = 0;
  const loop = () => { paint(); if (!audio.paused) raf = requestAnimationFrame(loop); };
  const setPlaying = on => {
    play.innerHTML = icon(on ? 'pause' : 'play');
    play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    card.classList.toggle('playing', on);
  };
  audio.addEventListener('play', () => { setPlaying(true); cancelAnimationFrame(raf); loop(); });
  audio.addEventListener('pause', () => { setPlaying(false); paint(); });
  audio.addEventListener('ended', () => { setPlaying(false); paint(); });
  audio.addEventListener('loadedmetadata', () => { card.querySelector('.sound-len').textContent = clock(dur() * 1000); canvas.setAttribute('aria-valuemax', String(Math.round(dur()))); paint(); });
  play.addEventListener('click', () => { if (audio.paused) audio.play(); else audio.pause(); });
  const seek = e => { const b = canvas.getBoundingClientRect(); audio.currentTime = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * dur(); paint(); };
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); seek(e); });
  canvas.addEventListener('pointermove', e => { if (canvas.hasPointerCapture(e.pointerId)) seek(e); });
  canvas.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); audio.currentTime = Math.max(0, Math.min(dur(), audio.currentTime + (e.key === 'ArrowLeft' ? -5 : 5))); paint(); }
    else if (e.key === ' ') { e.preventDefault(); play.click(); }
  });
  new ResizeObserver(paint).observe(canvas);
  // the theme changing (the system's, or Settings'): drawn again in its colors
  const schemes = matchMedia('(prefers-color-scheme: dark)');
  schemes.addEventListener('change', paint);
  const themeWatch = new MutationObserver(paint);
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });

  r.stopSound = () => { audio.pause(); cancelAnimationFrame(raf); };
  r.forgetSound = () => { r.stopSound(); schemes.removeEventListener('change', paint); themeWatch.disconnect(); };
  r.audio = audio;
}

function downloadResult() { return downloadRecording(result); }

async function downloadRecording(r) {
  if (!r) return;
  if (!(await deliver(r.blob, `Grab Assistant ${stamp()}${r.edited ? ' (edited)' : ''}.${r.ext}`, 'Recordings', r.url))) return;
  r.downloaded = true;
  showLast();
}

/** The start page's link back to the last recording (kept until the next one, or until this page is left). */
function showLast() {
  const last = document.querySelector('.start .last');
  last.hidden = !result || embedded;
  if (!result) return;
  last.querySelector('.last-info').textContent =
    `· ${clock(result.durationMs)} ${result.type === 'image/gif' ? 'GIF' : result.ext.toUpperCase()}${result.downloaded ? '' : ` · not ${savedWord()} yet`}`;
}

/**
 * Asks about a recording that hasn't been downloaded: `text`, then Cancel, `confirmLabel` and Download. Resolves to
 * 'cancel', 'confirm' or 'download' (Escape is Cancel).
 */
function ask(text, confirmLabel) {
  const dlg = document.querySelector('dialog.ask');
  dlg.querySelector('.ask-text').textContent = text;
  dlg.querySelector('[data-role="confirm"]').textContent = confirmLabel;
  dlg.returnValue = 'cancel';
  dlg.showModal();
  dlg.querySelector('[value="download"]').focus();
  return new Promise(resolve => dlg.addEventListener('close', () => resolve(dlg.returnValue || 'cancel'), { once: true }));
}

/** Close: back to the start page. The recording stays under Last recording, but if it hasn't been downloaded, say so. */
async function closeResult() {
  if (result && !result.downloaded) {
    const choice = await ask(`You haven’t ${savedWord()} this recording. It stays under Last recording on the start page until you record again or leave this page.`, 'Close');
    if (choice === 'cancel') return;
    if (choice === 'download') downloadResult();
  }
  showView(start);
}

// Edit: the recording in the edit window; Save comes back here with the edited copy (the recording is kept as it was).
const videoEditor = new VideoEditor(veRoot, {
  toast,
  onSave: r => {
    if (!soundDirect) { showResult(r); return; }
    // a recording opened straight into the editor: handed on now (saved or downloaded), then the start page (with One
    // editor window, it leaves the strip and the one beside it is shown: the editor closes it once this returns)
    soundDirect = false;
    forgetEditorGif();
    labelSoundEditor();
    const i = currentShot()?.kind === 'recording' ? current : -1;
    keepResult(r);
    if (i >= 0) setTimeout(() => removeShot(i)); else showView(start);
    downloadResult();
  },
  onCancel: () => {
    const direct = soundDirect;
    soundDirect = false; forgetEditorGif(); labelSoundEditor();
    if (direct && currentShot()?.kind === 'recording') { const i = current; setTimeout(() => removeShot(i)); return; }   // (One editor window)
    showView(direct ? start : resultPanel);
  },
  // an edit: a GIF made before is out of date (made again when asked)
  onChange: () => { if (editorGif) { forgetEditorGif(); showEditorGif(); } },
  // Close (a sound opened straight into it), if the recording hasn't been handed on yet: Download it, Close or stay
  canClose: async changed => {
    if (soundDirect && result && !result.downloaded) {
      const choice = await ask(`You haven’t ${savedWord()} this ${result.sound ? 'sound recording' : 'recording'}${changed ? ' (Download hands it on as it was made, without your edits: Save does, with them)' : ''}. ` +
        'It stays under Last recording on the start page until you record again or leave this page.', 'Close');
      if (choice === 'cancel') return false;
      if (choice === 'download') await downloadResult();
      else if (inStrip(result)) result.letGo = true;   // (One editor window: as ✕ does)
      return true;
    }
    return !changed || confirm('Close without saving? Your edits to this recording will be lost.');
  },
});
resultPanel.querySelector('[data-act="result-edit"]').addEventListener('click', async () => {
  if (!result) return;
  const keep = result;
  soundDirect = false;
  labelSoundEditor();
  showView(veRoot);
  try {
    await videoEditor.open({ ...keep, name: recordingName(keep) });
    usageBars?.video.opened();
  } catch (e) {
    toast(`Couldn’t open the recording to edit: ${e?.message || e}`, true);
    showView(resultPanel);
  }
});

document.querySelector('.start [data-act="record"]').addEventListener('click', record);
document.querySelector('.start [data-act="record-sound"]').addEventListener('click', recordSound);
document.querySelector('.start [data-act="record-webcam"]').addEventListener('click', recordWebcam);
document.querySelector('[data-act="stop"]').addEventListener('click', stopRecording);
document.querySelector('[data-act="marker"]').addEventListener('click', () => recording?.marker());
resultPanel.querySelector('[data-act="result-download"]').addEventListener('click', downloadResult);
resultPanel.querySelector('[data-act="record-again"]').addEventListener('click', record);
resultPanel.querySelector('[data-act="result-done"]').addEventListener('click', closeResult);
document.querySelector('[data-act="last-recording"]').addEventListener('click', e => {
  e.preventDefault();
  if (!result) return;
  if (!embedded) editRecording(result); else showView(resultPanel);
});
addEventListener('keydown', e => {
  if (recording && !recPanel.hidden && (e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); recording.marker(); }
});

/** A recording saved earlier (History): in the finished-recording view, to play, edit or make a GIF of. */
async function openRecordingFile(file) {
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  const type = file.type || (ext === 'gif' ? 'image/gif' : ext === 'webm' ? 'video/webm' : ext === 'm4a' ? 'audio/mp4' : 'video/mp4');
  const url = URL.createObjectURL(file);
  let width = 0, height = 0, durationMs = 0;
  try {
    if (type === 'image/gif') {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      width = img.naturalWidth; height = img.naturalHeight;
    } else {
      const v = document.createElement('video');
      v.preload = 'metadata';
      await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = rej; v.src = url; });
      width = v.videoWidth; height = v.videoHeight; durationMs = isFinite(v.duration) ? v.duration * 1000 : 0;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
  // Sound alone (Record sound): an M4A, or a WebM with no picture
  const sound = ext === 'm4a' || (type !== 'image/gif' && !width);
  const r = { blob: file, type, ext, width, height, durationMs, markers: [], opened: true, downloaded: true, sound };
  if (!embedded) editRecording(r); else showResult(r);
}

async function openBlob(blob) {
  if (!mayReplace()) return;
  try {
    show(await canvasFromBlob(blob));
  } catch {
    toast('That picture couldn’t be opened.', true);
  }
}

addEventListener('paste', e => {
  if (e.target.closest?.('textarea, input') || document.querySelector('dialog[open]')) return;
  const item = [...(e.clipboardData?.items ?? [])].find(i => i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  openBlob(item.getAsFile());
});

addEventListener('dragover', e => {
  if ([...(e.dataTransfer?.items ?? [])].some(i => i.kind === 'file')) { e.preventDefault(); document.body.classList.add('dropping'); }
});
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', e => {
  document.body.classList.remove('dropping');
  const file = [...(e.dataTransfer?.files ?? [])].find(f => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();
  openBlob(file);
});

const fileInput = document.querySelector('.start input[type="file"]');
fileInput.addEventListener('change', () => { if (fileInput.files[0]) openBlob(fileInput.files[0]); fileInput.value = ''; });

// ------------------------------------------------------------------ getting it out

function pngBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('the picture couldn’t be made'))), 'image/png'));
}

async function copy() {
  if (!editor.base) return;
  try {
    // The picture is made while the clipboard waits, so the click still counts as the user's own.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(editor.flatten()) })]);
    editor.dirty = false;
    toast('Copied · paste it anywhere');
  } catch (e) {
    toast(`Couldn’t copy (${e.message}). Download it instead.`, true);
  }
}

async function download() {
  if (!editor.base) return;
  const blob = await pngBlob(editor.flatten());
  if (await deliver(blob, `Grab Assistant ${stamp()}.png`)) editor.dirty = false;
}

// ------------------------------------------------------------------ the save folder
// Chosen on the start page: Download (then called Save) writes straight into it, pictures in it and recordings in its
// Recordings folder, as the desktop app does. Until one is chosen, or where the browser can't, it downloads as before.

let folderName = null;
const folderLine = start.querySelector('.save-folder');
const savedWord = () => (folderName ? 'saved' : 'downloaded');

/**
 * Saves `blob` in the save folder (in its `sub` folder), or downloads it as `name` (from `url` if it already has
 * one). Says which in a toast. Resolves to false if it couldn't.
 */
async function deliver(blob, name, sub = '', url = null) {
  let note = '';
  if (folderName && !embedded) {
    try {
      const path = await saveToFolder(blob, name, sub);
      if (path) {
        toast(`Saved to ${path}`);
        if (settings.deleteAfterDays) cleanUp(settings.deleteAfterDays).catch(() => {});
        if (historyPanel?.visible) historyPanel.refresh();
        measureUsage();
        return true;
      }
      note = ` (the browser didn’t allow saving to ${folderName})`;
    } catch (e) {
      toast(`Couldn’t save to ${folderName}: ${e?.message || e}`, true);
      return false;
    }
  }
  const a = document.createElement('a');
  a.href = url ?? URL.createObjectURL(blob);
  historyPanel?.refresh();
  a.download = name;
  a.click();
  if (!url) setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`Downloaded${note}`);
  return true;
}

/** Shows the save folder (or downloads) on the start page, and names the buttons Save or Download to match. */
async function refreshFolder() {
  folderName = embedded ? null : (await saveFolder())?.name ?? null;
  folderLine.hidden = embedded || !canChooseFolder;
  folderLine.querySelector('.folder-where').textContent = folderName ?? 'your downloads';
  folderLine.querySelector('.folder-where').classList.toggle('chosen', !!folderName);
  folderLine.querySelector('[data-act="choose-folder"]').textContent = folderName ? 'Change' : 'Choose a folder';
  folderLine.querySelector('.folder-forget').hidden = !folderName;
  const label = folderName ? 'Save' : 'Download';
  for (const b of document.querySelectorAll('.editor [data-act="download"], [data-act="result-download"], dialog.ask [value="download"]'))
    b.lastChild.nodeValue = label;
  editorRoot.querySelector('[data-act="download"]').title = folderName ? `Save as PNG in ${folderName} (Ctrl+S)` : 'Download as PNG (Ctrl+S)';
  resultPanel.querySelector('[data-act="result-download"]').title = folderName ? `Save in ${folderName}/Recordings` : '';
  labelSoundEditor();
  showLast();
}

folderLine.querySelector('[data-act="choose-folder"]').addEventListener('click', async e => {
  e.preventDefault();
  try {
    if (await chooseSaveFolder()) { await refreshFolder(); toast(`Saving to ${folderName}`); }
  } catch (err) {
    toast(`Couldn’t use that folder: ${err?.message || err}`, true);
  }
});
folderLine.querySelector('[data-act="forget-folder"]').addEventListener('click', async e => {
  e.preventDefault();
  await forgetSaveFolder();
  await refreshFolder();
  toast('Downloading again');
});
refreshFolder();

// Settings keeps files only so long: tidy up as the page opens (only if the browser already lets it look).
if (!embedded && settings.deleteAfterDays) {
  cleanUp(settings.deleteAfterDays).then(r => { if (r?.count) toast(`Tidied up: ${r.count} file${r.count === 1 ? '' : 's'} older than ${settings.deleteAfterDays} days deleted`); }).catch(() => {});
}

// ------------------------------------------------------------------ settings and shortcuts

// Make a wish / Report a problem (from the start page, and Settings → About). The picture being edited can go with it.
const feedbackDialog = new FeedbackDialog({
  currentPicture: async () => (editorRoot.hidden || !editor.base ? null
    : await new Promise(resolve => editor.render().toBlob(resolve, 'image/png'))),
});
for (const kind of ['wish', 'problem']) {
  for (const a of document.querySelectorAll(`[data-act="${kind}"]`)) a.addEventListener('click', e => { e.preventDefault(); feedbackDialog.open(kind); });
}
const settingsDialog = new SettingsDialog({ toast, fileSize, onFolderChange: refreshFolder, onOpenHistory: () => openHistory(),
  onFeedback: kind => setTimeout(() => feedbackDialog.open(kind), 180) });
for (const b of document.querySelectorAll('[data-act="settings"]')) b.addEventListener('click', () => settingsDialog.open());

// History (history.js): what's been saved in the save folder. It opens over whatever's showing, and closing it goes back.
historyPanel = embedded ? null : new History(historyRoot, {
  toast, fileSize, onFolderChange: refreshFolder,
  onOpenPicture: async file => { if (mayReplace()) await openBlob(file); else historyRoot.hidden = false; },
  onOpenRecording: file => openRecordingFile(file),
  onCapture: () => capture(),
  onClose: () => { if ([start, editorRoot, recPanel, resultPanel, veRoot].every(v => v.hidden)) showView(start); },
  onDeleted: () => measureUsage(),
});
function openHistory() {
  if (!historyPanel) return;
  if (recording) { toast('Stop the recording first'); return; }
  if (!historyPanel.visible && !mayLeaveRecording()) return;
  if (historyPanel.visible) { historyPanel.close(); return; }
  historyPanel.open().then(() => usageBars?.history.opened());
}
for (const b of document.querySelectorAll('[data-act="history"]')) b.addEventListener('click', openHistory);

// How full the save folder is, along the bottom of each editor (usage.js), against Settings' Maximum size.
const usageOptions = {
  onManage: () => settingsDialog.open('storage'),
  onHistory: () => openHistory(),
  onTidied: r => { toast(`Tidied up: ${r.count} file${r.count === 1 ? '' : 's'} deleted (${fileSize(r.bytes)})`); historyPanel?.refresh(); },
};
usageBars = embedded ? null : { picture: new UsageBar(editorRoot, usageOptions), video: new UsageBar(veRoot, usageOptions), history: new UsageBar(historyRoot, usageOptions) };

// The keyboard shortcuts (Settings), ahead of the editors' own keys. They work while this page is in front.
addEventListener('keydown', e => {
  if (embedded || e.repeat) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ',') {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!document.querySelector('dialog[open]')) settingsDialog.open();
    return;
  }
  if (document.querySelector('dialog[open], .select-overlay')) return;
  if (e.target.closest?.('input, textarea, [contenteditable], .text-box')) return;
  const which = shortcutFor(e);
  if (!which) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (which === 'marker') { recording?.marker(); return; }
  if (which === 'scroll') { if (scrolling || mayLeaveRecording()) scrollCapture(); return; }
  if (scrolling) return;
  if (which === 'record' && readyAnswer) { readyAnswer(true); return; }   // waiting for Start: the shortcut starts
  if ((which === 'record' || which === 'sound' || which === 'webcam') && countingDown()) { cancelCountdown(); return; }   // pressed again during 3, 2, 1: not after all
  if (which === 'history') { openHistory(); return; }
  if ((which === 'record' || which === 'sound' || which === 'webcam') && recording) { stopRecording(); return; }
  if (recording) return;
  if (!mayLeaveRecording()) return;
  if (which === 'record') record();
  else if (which === 'sound') recordSound();
  else if (which === 'webcam') recordWebcam();
  else if (which === 'capture') capture();
  else captureToClipboard();
}, true);

// ------------------------------------------------------------------ the start page's quip

const QUIPS = [
  'Don’t get caught with your pants down.',
  'Less fumbling around. More pointing at things.',
  'Cover your assets.',
  'It’s not the size of your screenshot. It’s how you mark it up.',
  'Grab whatever catches your eye.',
  'Quick in, quick out. Everybody’s satisfied.',
  'Get a firm, professional grip on your screen.',
  'Show a little. Blur the rest.',
  'No strings attached. Just arrows.',
  'Go on, get a little handsy. Consent required.',
  'Your screen, minus the wardrobe malfunctions.',
  'Box it in. Point it out. Pass it around.',
  'Size it up, then show it off.',
];
{
  const box = start.querySelector('.quip');
  let n = 0, paused = false;
  box.addEventListener('pointerenter', () => { paused = true; });
  box.addEventListener('pointerleave', () => { paused = false; });
  // With motion reduced (Windows' Animation effects off, say), the quips still change: they just don't slide.
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  setInterval(() => {
    if (paused || document.hidden || start.hidden) return;
    n = (n + 1) % QUIPS.length;
    const old = box.querySelector('span:not(.out)');
    if (still.matches) { old.textContent = QUIPS[n]; return; }
    {
      const next = document.createElement('span');
      next.className = 'in';
      next.textContent = QUIPS[n];
      box.append(next);
      requestAnimationFrame(() => requestAnimationFrame(() => { next.className = ''; old.className = 'out'; }));
      setTimeout(() => old.remove(), 700);
    }
  }, 4200);
}

addEventListener('beforeunload', e => {
  if (recording || (!veRoot.hidden && videoEditor.changed)
      || (!embedded && ((!editorRoot.hidden && editor.dirty) || (result && !result.downloaded)))
      || shots.some(s => s.doc?.dirty || (s.kind === 'recording' && (!s.r.downloaded || s.kept?.undoStack?.length)))) e.preventDefault();
});

// ------------------------------------------------------------------ embedded in another page (embed.js)

// The page took the picture (of itself) and hands it over by message; Close hands control back.
function closeEmbedded() {
  if (!editorRoot.hidden && editor.dirty && !confirm('Close Grab Assistant? Your markup hasn’t been copied or downloaded.')) return;
  window.parent.postMessage({ type: 'grab-assistant:close' }, '*');
}

/** Save: the marked-up picture goes back to the page that opened the editor, which closes it. */
async function saveToPage() {
  if (!editor.base) return;
  const canvas = editor.flatten();
  const picture = await pngBlob(canvas);
  editor.dirty = false;
  // The marks as data go with it only when the site's license includes the capture packet (Pro and up): decided here,
  // so the page can't turn it on.
  const annotations = embedded && (await licence).packet ? editor.describeMarks() : undefined;
  window.parent.postMessage({ type: 'grab-assistant:save', picture, width: canvas.width, height: canvas.height, annotations }, '*');
}

/** Embedded on a site whose license has no video: says so, until OK. */
function noVideoHere() {
  return new Promise(resolve => {
    const box = document.createElement('div');
    box.className = 'licence-note';
    box.setAttribute('role', 'alertdialog');
    box.innerHTML = `<div><b>Video isn't available here</b><p>This site can take pictures, but not record videos.</p>
      <button type="button" class="primary">OK</button></div>`;
    document.body.append(box);
    const ok = box.querySelector('button');
    ok.focus();
    ok.addEventListener('click', () => { box.remove(); resolve(); });
  });
}

if (embedded) {
  document.body.classList.add('embedded');
  start.hidden = true;
  editorRoot.querySelector('[data-act="close"]').addEventListener('click', closeEmbedded);
  editorRoot.querySelector('[data-act="save"]').addEventListener('click', saveToPage);
  resultPanel.querySelector('[data-act="result-save"]').addEventListener('click', () => {
    if (!result) return;
    window.parent.postMessage({ type: 'grab-assistant:save', picture: result.blob, kind: result.type === 'image/gif' ? 'gif' : 'video',
      width: result.width, height: result.height, durationMs: result.durationMs, markers: result.markers }, '*');
  });
  resultPanel.querySelector('[data-act="result-close"]').addEventListener('click', () => window.parent.postMessage({ type: 'grab-assistant:close' }, '*'));
  // The license's answer (licence.js): tell the page (its button follows), say what's wrong in the console, and take off
  // what the guess allowed but the license doesn't.
  licence.then(v => {
    window.parent.postMessage({ type: 'grab-assistant:licence', licence: v }, '*');
    if (v.message) console[v.status === 'dev' ? 'info' : 'warn'](`Grab Assistant: ${v.message}`);
    if (!v.white_label && document.documentElement.classList.contains('unbranded')) {
      document.documentElement.classList.remove('unbranded');
      document.title = 'Grab Assistant';
      document.querySelector('link[rel="icon"]').href = 'grab-assistant-icon.png';
    }
    if (!v.theming && wearingHostTheme) {
      const root = document.documentElement;
      for (const k of Object.keys(hostTheme.vars)) root.style.removeProperty(k);
      root.style.colorScheme = '';
      delete root.dataset.hostTheme;
      wearingHostTheme = false;
      applyTheme();
      editor.invalidate();
    }
  });
  addEventListener('message', async e => {
    if (e.source !== window.parent) return;
    const type = e.data?.type;
    // The page changed its look (GrabAssistant.theme(), or its own light/dark switch): the editor follows at once.
    if (type === 'grab-assistant:theme' && e.data.theme?.vars) {
      if (!(await licence).theming) return;
      wearingHostTheme = true;
      applyHostTheme(e.data.theme); editor.invalidate(); return;
    }
    if (type === 'grab-assistant:choose-area' && e.data.picture instanceof Blob) {
      // Recording: the page shared itself; the area (and microphone) are chosen here, then the page records. Only with
      // a license that includes video (Pro and up): the page can't get round this, as it's decided here.
      if (!(await licence).video) {
        await noVideoHere();
        window.parent.postMessage({ type: 'grab-assistant:close' }, '*');
        return;
      }
      let still;
      try { still = await canvasFromBlob(e.data.picture); } catch { window.parent.postMessage({ type: 'grab-assistant:close' }, '*'); return; }
      const area = await selectArea(still, { record: true, mic: !!e.data.mic, camera: false });
      window.parent.postMessage(area ? { type: 'grab-assistant:area', area } : { type: 'grab-assistant:close' }, '*');
      return;
    }
    if (type === 'grab-assistant:review' && e.data.recording?.blob instanceof Blob) {
      showResult(e.data.recording);
      return;
    }
    if (type !== 'grab-assistant:picture' || !(e.data.picture instanceof Blob)) return;
    let shot;
    try {
      shot = await canvasFromBlob(e.data.picture);
    } catch {
      window.parent.postMessage({ type: 'grab-assistant:close' }, '*');
      return;
    }
    const area = await selectArea(shot);
    if (!area) { window.parent.postMessage({ type: 'grab-assistant:close' }, '*'); return; }
    const whole = area.x === 0 && area.y === 0 && area.w === shot.width && area.h === shot.height;
    show(whole ? shot : cropCanvas(shot, area));
  });
  window.parent.postMessage({ type: 'grab-assistant:ready' }, '*');
}

// ------------------------------------------------------------------ New: capture or record, from either editor
// The editors' New opens this menu: Capture, Capture scrolling area, Record screen and Record sound, as the start page
// has them, with their shortcuts. So a recording can follow a capture (and the other way round) without going back to
// the start page. With One editor window, what's open stays in the strip; without it, what's made takes its place.

/** Whether the recording in the edit window can be left for something new: it can't while it saves or narrates; with
 *  edits, and no One editor window to keep them, it asks first. Fine when the edit window isn't showing. */
function mayLeaveRecording() {
  if (veRoot.hidden) return true;
  if (!videoEditor.canPark) { toast(busyEditing()); return false; }
  if (stripOn() || !videoEditor.changed) return true;
  return confirm('Leave this recording? Your edits to it will be lost (the recording itself stays under Last recording on the start page). Switch on One editor window in Settings to keep both.');
}

const shortcutLabel = id => {
  const c = settings.shortcuts[id];
  if (!c) return '';
  const parts = chordParts(c);
  return isMac ? parts.map((p, i) => (i < parts.length - 1 ? p.split(' ')[0] : p)).join('') : parts.join('+');
};

let newMenu = null;
function closeNewMenu() {
  if (!newMenu) return;
  newMenu.el.remove();
  newMenu.button.setAttribute('aria-expanded', 'false');
  removeEventListener('pointerdown', newMenu.outside, true);
  removeEventListener('keydown', newMenu.keys, true);
  newMenu = null;
}
function openNewMenu(button) {
  if (newMenu) { const same = newMenu.button === button; closeNewMenu(); if (same) return; }
  const items = [
    { id: 'capture', label: 'Capture', ico: 'camera', can: canCapture, run: capture },
    { id: 'capture-delayed', label: 'Capture in 3 seconds', ico: 'timer', can: canCapture, run: captureDelayed },
    { id: 'scroll', label: 'Capture scrolling area', ico: 'scroll', can: canCapture && canScrollCapture, run: scrollCapture },
    { id: 'record', label: 'Record screen', ico: 'record', can: canCapture && canRecord, run: record },
    { id: 'sound', label: 'Record sound', ico: 'wave', can: canRecordSound, run: recordSound },
    { id: 'webcam', label: 'Record webcam', ico: 'camera', can: canRecord, run: recordWebcam },
  ];
  const el = document.createElement('div');
  el.className = 'new-menu';
  el.setAttribute('role', 'menu');
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.dataset.new = it.id;
    b.disabled = !it.can;
    if (!it.can) b.title = 'This browser can’t do this. Grab Assistant does it in Chrome and Edge.';
    b.innerHTML = `${icon(it.ico)}<span class="new-label">${it.label}</span><kbd class="new-key">${shortcutLabel(it.id)}</kbd>`;
    b.addEventListener('click', () => { closeNewMenu(); if (mayLeaveRecording()) it.run(); });
    el.append(b);
  }
  document.body.append(el);
  const r = button.getBoundingClientRect(), w = el.offsetWidth;
  el.style.top = `${r.bottom + 6}px`;
  el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.right - w))}px`;
  button.setAttribute('aria-expanded', 'true');
  const outside = e => { if (!el.contains(e.target) && e.target !== button && !button.contains(e.target)) closeNewMenu(); };
  const keys = e => {
    const list = [...el.querySelectorAll('button:not(:disabled)')], at = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeNewMenu(); button.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopImmediatePropagation();
      list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (e.key === 'Tab') closeNewMenu();
  };
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', keys, true);
  newMenu = { el, button, outside, keys };
  el.querySelector('button:not(:disabled)')?.focus();
}
veRoot.querySelector('[data-act="ve-new"]').addEventListener('click', e => openNewMenu(e.currentTarget));
for (const b of document.querySelectorAll('.new-btn')) b.insertAdjacentHTML('beforeend', `<span class="new-caret">${icon('chevron', 2.4)}</span>`);

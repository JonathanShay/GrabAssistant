// Getting a picture in: the screen (through the browser's own picker), and the area of it to keep.
import { themeColor } from './theme.js';

/**
 * Asks the browser for a screen, window or tab, takes one frame of it and stops sharing at once. Resolves to a canvas
 * with the frame, or null when the picker was canceled. Must be called from a click or key press.
 */
export async function grabScreen() {
  const stream = await share();
  if (!stream) return null;
  try {
    return await stillFrom(stream);
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

/**
 * Capture in 3 seconds: asks for a screen, window or tab, lets the browser bring a picked window or tab to the front,
 * and takes its frame once `wait(stream)` resolves true (a countdown: time to hover over something for its tooltip, or
 * open a menu). Resolves to the canvas, or null when the picker or the wait was canceled. From a click or key press.
 */
export async function grabScreenAfter(wait) {
  const stream = await share({ stayInFront: false });
  if (!stream) return null;
  try {
    if (!(await wait(stream))) return null;
    return await frameNow(stream);
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

/** The stream's frame as it is now, even with this page behind another window (where a video element may not play):
 *  straight from the track where the browser can, else through a video. */
async function frameNow(stream) {
  const track = stream.getVideoTracks()[0];
  if (track && 'ImageCapture' in window) {
    try {
      const bmp = await new ImageCapture(track).grabFrame();
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
      return canvas;
    } catch { /* the video below */ }
  }
  return stillFrom(stream);
}

/**
 * Asks the browser for a screen, window or tab to record, and keeps sharing it. Resolves to { stream, still } (still: a
 * canvas with the first frame, to choose the area on), or null when the picker was canceled. From a click or key press.
 */
export async function shareForRecording({ audio = true } = {}) {
  // (with the computer's sound offered: the picker's "Share audio" decides whether there is any; issue #36)
  const stream = await share({ audio });
  if (!stream) return null;
  try {
    return { stream, still: await stillFrom(stream) };
  } catch (e) {
    for (const track of stream.getTracks()) track.stop();
    throw e;
  }
}

/** The browser's picker: a screen, window or tab (not this one: it would only show Grab Assistant). Null if canceled.
 *  `stayInFront`: this page stays in front of a picked window or tab (false: the browser brings that one forward). */
async function share({ stayInFront = true, audio = false } = {}) {
  const controller = 'CaptureController' in window ? new CaptureController() : undefined;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      // The computer's sound (Record the computer's sound, issue #36): a tab's sound, or on Windows and ChromeOS the
      // whole system's; this page's own left out. A Mac's browser shares only a tab's sound.
      audio: audio ? { restrictOwnAudio: true, suppressLocalAudioPlayback: false } : false,
      ...(audio ? { systemAudio: 'include' } : {}),
      selfBrowserSurface: 'exclude',
      ...(controller ? { controller } : {}),
    });
  } catch (e) {
    if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return null;   // canceled
    throw e;
  }
  // Stay in front after a window or tab is picked, to choose the area (and mark the picture up) straight away.
  // (Throws for a whole screen, whose focus never moves.)
  try { if (stayInFront) controller?.setFocusBehavior('no-focus-change'); } catch { /* a screen, or not supported */ }
  return stream;
}

/** The stream's current frame, as a canvas. */
export async function stillFrom(stream) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  await nextFrame(video);
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  video.srcObject = null;
  return canvas;
}

/** Waits until the video has a frame to show (its first one can arrive a moment after it starts playing). */
function nextFrame(video) {
  return new Promise(resolve => {
    const done = () => (video.videoWidth > 0 ? resolve() : setTimeout(done, 30));
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => done());
    else setTimeout(done, 100);
  });
}

/** Loads an image file or clipboard image into a canvas. */
export async function canvasFromBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

/**
 * Shows `picture` over the whole page, frozen, for an area to be dragged out (as the desktop app does over the
 * screen). Resolves to the area in picture pixels ({x, y, w, h}), the whole picture after a click without a drag or
 * Enter, or null after Escape. With { record: true } it's the area to record, and (as on the desktop) a microphone
 * switch sits in the hint: on, an MP4 with narration; off, a silent GIF. Its choice comes back as the area's `mic`.
 * Beside it, the computer's sound (S, issue #36): on when `shared` (the browser's picker had "Share audio" on), S
 * leaving it out of this recording; `offered` false when Settings doesn't offer it. Its choice comes back as `computer`.
 * Then the webcam (W, issue #42; Shift+W its shape): `webcam` and `webcamShape` ('circle' or 'rectangle') to start
 * with, their choices back as `webcam` and `webcamShape`; `camera` false leaves the chip out (the embed has no webcam).
 */
export function selectArea(picture, { record = false, mic = false, shared = false, offered = true, scroll = false, webcam = false, webcamShape = 'circle', camera = true } = {}) {
  if (!camera) webcam = false;
  let computer = shared;
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.className = 'select-overlay';
    root.innerHTML = scroll
      ? `<canvas></canvas><div class="select-hint">Scrolling capture · <b>Drag</b> the part that scrolls · <b>Click</b> or <b>Enter</b> takes all of it · <b>Esc</b> cancels</div>`
      : record
      ? `<canvas></canvas><div class="select-hint"><b>Drag</b> the area to record · <b>Click</b> or <b>Enter</b> records all of it · <b>Esc</b> cancels
         <button type="button" class="mic-chip" title="Microphone (M): on records an MP4 with your narration, off a silent GIF"></button>
         <button type="button" class="mic-chip sound-chip"></button>
         ${camera ? '' : '<!--'}<button type="button" class="mic-chip webcam-chip" title="The webcam (W): on puts you in a corner of the recording, kept apart so the editor can move, resize or hide you. Shift+W: a circle or a rectangle"></button>${camera ? '' : '-->'}</div>`
      : `<canvas></canvas><div class="select-hint"><b>Drag</b> the area to keep · <b>Click</b> or <b>Enter</b> keeps all of it · <b>Esc</b> cancels</div>`;
    document.body.append(root);
    const chip = root.querySelector('.mic-chip:not(.sound-chip):not(.webcam-chip)'), soundChip = root.querySelector('.sound-chip');
    const camChip = root.querySelector('.webcam-chip');
    const showMic = () => {
      if (!chip) return;
      chip.classList.toggle('on', mic);
      // (with the computer's sound or the webcam on, the other chips leave out what the recording becomes: an MP4 anyway)
      chip.innerHTML = computer || webcam ? (mic ? '● Mic on <kbd>M</kbd>' : '○ Mic off <kbd>M</kbd>')
        : mic ? '● Mic on · MP4 with narration <kbd>M</kbd>' : '○ Mic off · silent GIF <kbd>M</kbd>';
      camChip?.classList.toggle('on', webcam);
      if (camChip) camChip.innerHTML = webcam ? `● Webcam on: ${webcamShape} <kbd>W</kbd>` : '○ Webcam off <kbd>W</kbd>';
      soundChip.classList.toggle('on', computer);
      soundChip.classList.toggle('unshared', !shared);
      soundChip.innerHTML = !offered ? '○ Computer’s sound off in Settings' : !shared ? '○ Computer’s sound not shared'
        : computer ? (webcam ? '● Computer’s sound on <kbd>S</kbd>' : `● Computer’s sound on · MP4${mic ? ' with both' : ''} <kbd>S</kbd>`) : '○ Computer’s sound left out <kbd>S</kbd>';
      soundChip.title = !offered ? 'Settings ▸ Recording ▸ Record the computer’s sound is off, so the browser didn’t offer to share sound'
        : shared ? 'The computer’s sound (S): on records what’s playing, mixed with your narration if the microphone is on. S leaves it out of this recording'
        : 'No sound was shared. To record the computer’s sound, record again and turn on “Share audio” in the browser’s picker. (On a Mac, the browser can share only a tab’s sound.)';
    };
    const flipSound = () => { if (shared) { computer = !computer; showMic(); } };
    const flipWebcam = shape => { if (shape) webcamShape = webcamShape === 'rectangle' ? 'circle' : 'rectangle'; else webcam = !webcam; showMic(); };
    chip?.addEventListener('click', e => { e.stopPropagation(); mic = !mic; showMic(); });
    soundChip?.addEventListener('click', e => { e.stopPropagation(); flipSound(); });
    camChip?.addEventListener('click', e => { e.stopPropagation(); flipWebcam(e.shiftKey); });
    for (const c of [chip, soundChip, camChip]) c?.addEventListener('pointerdown', e => e.stopPropagation());
    showMic();
    const canvas = root.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    let view = { x: 0, y: 0, k: 1 }, down = null, rect = null;

    const layout = () => {
      const dpr = devicePixelRatio || 1, W = innerWidth, H = innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      const k = Math.min(W / picture.width, H / picture.height, 1 / dpr);
      view = { k, x: (W - picture.width * k) / 2, y: (H - picture.height * k) / 2 };
      draw();
    };
    const toPicture = e => ({
      x: Math.min(picture.width, Math.max(0, (e.clientX - view.x) / view.k)),
      y: Math.min(picture.height, Math.max(0, (e.clientY - view.y) / view.k)),
    });
    const draw = () => {
      const dpr = devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0b0c10';
      ctx.fillRect(0, 0, innerWidth, innerHeight);
      const pw = picture.width * view.k, ph = picture.height * view.k;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(picture, view.x, view.y, pw, ph);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(view.x, view.y, pw, ph);
      if (!rect) return;
      const sx = view.x + rect.x * view.k, sy = view.y + rect.y * view.k, sw = rect.w * view.k, sh = rect.h * view.k;
      ctx.drawImage(picture, rect.x, rect.y, rect.w, rect.h, sx, sy, sw, sh);
      const accent = themeColor('--accent');
      for (let i = 3; i >= 1; i--) {
        ctx.globalAlpha = [0, 0.47, 0.22, 0.09][i];
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2.2 + i * 2;
        ctx.strokeRect(sx, sy, sw, sh);
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(sx, sy, sw, sh);
      const label = `${Math.round(rect.w)} × ${Math.round(rect.h)}`;
      ctx.font = `700 12px "Segoe UI", system-ui, sans-serif`;
      const tw = ctx.measureText(label).width + 16;
      let lx = sx, ly = sy + sh + 8;
      if (ly + 24 > innerHeight) ly = sy - 32;
      lx = Math.min(Math.max(4, lx), innerWidth - tw - 4);
      ctx.fillStyle = 'rgba(17,18,22,0.92)';
      ctx.beginPath(); ctx.roundRect(lx, ly, tw, 24, 7); ctx.fill();
      ctx.fillStyle = '#edeef1';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + 8, ly + 12.5);
    };
    const finish = result => {
      removeEventListener('resize', layout);
      removeEventListener('keydown', onKey, true);
      root.remove();
      resolve(result);
    };
    const whole = () => ({ x: 0, y: 0, w: picture.width, h: picture.height, mic, computer, webcam, webcamShape });
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(whole()); }
      else if (record && (e.key === 'm' || e.key === 'M')) { e.preventDefault(); mic = !mic; showMic(); }
      else if (record && !scroll && (e.key === 's' || e.key === 'S')) { e.preventDefault(); flipSound(); }
      else if (record && !scroll && camChip && (e.key === 'w' || e.key === 'W')) { e.preventDefault(); flipWebcam(e.shiftKey); }
    };

    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      down = toPicture(e);
      rect = null;
    });
    canvas.addEventListener('pointermove', e => {
      if (!down) return;
      const p = toPicture(e);
      rect = { x: Math.min(down.x, p.x), y: Math.min(down.y, p.y), w: Math.abs(p.x - down.x), h: Math.abs(p.y - down.y) };
      draw();
    });
    canvas.addEventListener('pointerup', () => {
      if (!down) return;
      down = null;
      const r = rect && { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h), mic, computer, webcam, webcamShape };
      finish(r && r.w * view.k >= 4 && r.h * view.k >= 4 ? r : whole());
    });
    canvas.addEventListener('contextmenu', e => { e.preventDefault(); finish(null); });   // right-click backs out
    addEventListener('resize', layout);
    addEventListener('keydown', onKey, true);
    layout();
  });
}

/** A copy of the area `r` of `canvas`. */
export function cropCanvas(canvas, r) {
  const out = document.createElement('canvas');
  out.width = r.w;
  out.height = r.h;
  out.getContext('2d').drawImage(canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return out;
}

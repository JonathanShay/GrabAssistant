// Getting a picture in: the screen (through the browser's own picker), and the area of it to keep.

/**
 * Asks the browser for a screen, window or tab, takes one frame of it and stops sharing at once. Resolves to a canvas
 * with the frame, or null when the picker was cancelled. Must be called from a click or key press.
 */
export async function grabScreen() {
  const controller = 'CaptureController' in window ? new CaptureController() : undefined;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
      selfBrowserSurface: 'exclude',   // not this tab: it would only show Grab Assistant
      ...(controller ? { controller } : {}),
    });
  } catch (e) {
    if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return null;   // cancelled
    throw e;
  }
  // Stay in front after a window or tab is picked, so the picture can be marked up and copied straight away.
  // (Throws for a whole screen, whose focus never moves.)
  try { controller?.setFocusBehavior('no-focus-change'); } catch { /* a screen, or not supported */ }

  try {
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
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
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
 * Enter, or null after Escape.
 */
export function selectArea(picture) {
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.className = 'select-overlay';
    root.innerHTML = `<canvas></canvas><div class="select-hint"><b>Drag</b> the area to keep · <b>Click</b> or <b>Enter</b> keeps all of it · <b>Esc</b> cancels</div>`;
    document.body.append(root);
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
      for (let i = 3; i >= 1; i--) {
        ctx.strokeStyle = `rgba(76,141,255,${[0, 0.47, 0.22, 0.09][i]})`;
        ctx.lineWidth = 2.2 + i * 2;
        ctx.strokeRect(sx, sy, sw, sh);
      }
      ctx.strokeStyle = '#4c8dff';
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
    const whole = () => ({ x: 0, y: 0, w: picture.width, h: picture.height });
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(whole()); }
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
      const r = rect && { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) };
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

// Capture a scrolling area (1.3.1), on the web: a window or screen is shared and an area of it chosen; then, while you
// scroll what's there, its frames are joined into one tall picture (scrollstitch.js). A page can't scroll another app,
// so here you always scroll (the desktop apps can scroll by themselves). Frames are read with MediaStreamTrackProcessor,
// as a recording reads them, so it goes on while this tab is in the background.
import { ScrollStitch } from './scrollstitch.js';

export const canScrollCapture = typeof MediaStreamTrackProcessor === 'function' && typeof OffscreenCanvas === 'function';

/**
 * Starts joining `area` ({x, y, w, h}, in the shared frames' pixels) of `stream` as it scrolls. onUpdate({ height, lost,
 * full }) as it goes; onEnd() when sharing stops. Returns { finish(): a canvas (or null), cancel() }; either ends sharing.
 */
export function startScrollCapture({ stream, area, onUpdate = () => {}, onEnd = () => {} }) {
  const track = stream.getVideoTracks()[0];
  const w = Math.max(1, Math.round(area.w)), h = Math.max(1, Math.round(area.h));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  // (a window's rounded corners at the bottom of each frame: joined only from the last; 24 points at 2×)
  const edge = 48;
  let stitch = null, lostCount = 0, full = false, stopped = false, lastAt = 0;

  const ended = () => { if (!stopped) onEnd(); };
  track.addEventListener('ended', ended);

  (async () => {
    for (;;) {
      let next;
      try { next = await reader.read(); } catch { break; }
      if (next.done) break;
      const frame = next.value;
      const now = performance.now();
      // (about ten a second: enough for a hand scrolling, and the joining keeps up)
      if (stopped || full || now - lastAt < 90) { frame.close(); if (stopped) break; continue; }
      lastAt = now;
      ctx.drawImage(frame, area.x, area.y, area.w, area.h, 0, 0, w, h);
      frame.close();
      const image = ctx.getImageData(0, 0, w, h);
      if (!stitch) { stitch = new ScrollStitch(image, { edge }); onUpdate({ height: stitch.height, lost: false, full: false }); continue; }
      const step = stitch.add(image);
      if (step === 'lost') lostCount++;
      else if (step !== 'still') lostCount = 0;
      if (step === 'full') full = true;
      onUpdate({ height: stitch.height, lost: lostCount > 0, full });
    }
    if (!stopped) ended();
  })();

  const stop = () => {
    stopped = true;
    track.removeEventListener('ended', ended);
    reader.cancel().catch(() => {});
    for (const t of stream.getTracks()) t.stop();
  };
  return {
    finish() { stop(); return stitch ? stitch.canvas() : null; },
    cancel() { stop(); },
  };
}

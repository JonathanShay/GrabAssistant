// Finds faces for Hide sensitive text (faces.js asks; this answers), with MediaPipe's face detector (Apache-2.0), served
// from grabass.app's own vendor/mediapipe folder and run here, off the page's thread.
//
// Nothing leaves the browser. MediaPipe looks at the picture on the device, but it also sends Google figures about how
// it's used (a POST to odml.pa.googleapis.com every minute, with no option to turn it off: its NOTICE says so). So
// before it's loaded, this worker's network is shut to everything but grabass.app itself: fetch, XMLHttpRequest and
// sendBeacon refuse any other address. MediaPipe's logger then fails once and stops (it gives up after an error).

const home = self.location.origin;
const allowed = u => { try { return new URL(String(u), self.location.href).origin === home; } catch { return false; } };
const turnedAway = [];   // (the addresses refused: facestest.js asks for them, to check the shutters hold)
const refused = u => {
  let where; try { where = new URL(String(u), self.location.href).origin; } catch { where = String(u); }
  turnedAway.push(where);
  return new TypeError(`Grab Assistant keeps this to itself: ${where} refused`);
};
const realFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = typeof input === 'string' || input instanceof URL ? input : input?.url;
  return allowed(url) ? realFetch(input, init) : Promise.reject(refused(url));
};
if (self.XMLHttpRequest) {
  const open = self.XMLHttpRequest.prototype.open;
  self.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (!allowed(url)) throw refused(url);
    return open.call(this, method, url, ...rest);
  };
}
if (self.navigator?.sendBeacon) self.navigator.sendBeacon = () => false;
// (WebSocket and EventSource: MediaPipe uses neither; shut anyway)
self.WebSocket = undefined;
self.EventSource = undefined;

// MediaPipe writes its notes as errors ("INFO: Created TensorFlow Lite XNNPACK delegate for CPU."): kept out of the
// console, where they'd look like something had gone wrong. Real errors still show.
const consoleError = console.error.bind(console);
console.error = (...a) => { if (typeof a[0] === 'string' && /^(INFO|I\d{4})[: ]/.test(a[0])) return; consoleError(...a); };

const base = new URL('./vendor/mediapipe/', import.meta.url).href;
let detector = null;

async function load() {
  // imported only now, after the network is shut (a static import would run before the lines above)
  const { FilesetResolver, FaceDetector } = await import('./vendor/mediapipe/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(base + 'wasm', true);
  return FaceDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: base + 'blaze_face_short_range.tflite', delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.5,
  });
}

// { id, image: ImageBitmap, tiles: [{ x, y, w, h }] } → { id, faces: [[{ x, y, w, h, score }], …] } (one list a tile,
// in the image's pixels), or { id, error }. { id, refused: true } → { id, refused: [origins refused so far] }.
self.onmessage = async ({ data: { id, image, tiles, refused: asked } }) => {
  if (asked) { self.postMessage({ id, refused: turnedAway }); return; }
  try {
    detector ??= await load();
    const faces = [];
    const probe = new OffscreenCanvas(16, 16).getContext('2d', { willReadFrequently: true });
    for (const t of tiles) {
      // one flat color (a sidebar, an empty page): no face there, and nothing to ask about
      probe.drawImage(image, t.x, t.y, t.w, t.h, 0, 0, 16, 16);
      const px = probe.getImageData(0, 0, 16, 16).data;
      let lo = 255, hi = 0;
      for (let i = 0; i < px.length; i += 4) { const v = (px[i] * 3 + px[i + 1] * 6 + px[i + 2]) / 10; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo < 12) { faces.push([]); continue; }
      const c = new OffscreenCanvas(t.w, t.h);
      c.getContext('2d').drawImage(image, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h);
      const found = detector.detect(c).detections ?? [];
      faces.push(found.filter(d => d.boundingBox).map(d => ({
        x: t.x + d.boundingBox.originX, y: t.y + d.boundingBox.originY, w: d.boundingBox.width, h: d.boundingBox.height,
        score: d.categories?.[0]?.score ?? 0,
      })));
    }
    image.close?.();
    self.postMessage({ id, faces });
  } catch (e) {
    image?.close?.();
    self.postMessage({ id, error: String(e?.message || e) });
  }
};

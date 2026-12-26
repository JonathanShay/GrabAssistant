# MediaPipe, for Hide sensitive text's Faces (web/faces.js, web/faceworker.js)

Served from grabass.app itself (never a CDN), and only fetched the first time someone uses Hide sensitive text with
Faces switched on (Settings ▸ Hide sensitive text ▸ Faces, off until switched on).

| File | From | License |
|---|---|---|
| `vision_bundle.mjs` | npm `@mediapipe/tasks-vision` 1.5.0 (source map left out) | Apache-2.0 (`LICENSE`; notices in `NOTICE`) |
| `wasm/vision_wasm_module_internal.{js,wasm}` | the same package's `wasm/` (the ES module build: the worker is a module worker; the other builds left out) | Apache-2.0 |
| `blaze_face_short_range.tflite` | Google's model store, `storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/` (last changed 2023-04-26) | Apache-2.0 (MediaPipe's models) |

Checked when they were taken (2026-12-26): the package's SHA-512 matched npm's (`xO/MMBsBGxJAdFMWOh4B95tPC4sP1p7q…`); the
model's MD5 matched the store's (`o91uwxclKQdwuXzsDL+UyQ==`), SHA-256
`b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f`.

Downloaded once per browser when Faces is first used: the engine (13.8 MB, about 4 MB compressed), the bundle (164 KB)
and the model (224 KB).

**MediaPipe sends Google usage figures** (its `NOTICE` says so: "MediaPipe Tasks APIs send metrics about the
performance and utilization"): every detector starts a logger that POSTs to `https://odml.pa.googleapis.com/v1/log` a
minute later, with no option to turn it off. Pictures aren't sent, but Grab Assistant says nothing leaves the browser,
so `faceworker.js` shuts its worker's network to everything but grabass.app before MediaPipe is loaded. The logger's
request is refused, and it gives up. Measured 2026-12-26: without that, the worker fetched the log address 60 seconds
after it started; with it, refused. `tests/browser/facestest.js` checks it each run (the worker reports what it
refused).

Updating: `npm pack @mediapipe/tasks-vision` in a scratch folder, check its integrity against `npm view … dist.integrity`,
and copy the same files. Then search the new bundle for web addresses (`grep -o 'https\?://[^"]*' vision_bundle.mjs`):
anything new besides the log address and the CDN (unused: the worker always gives its own folder) needs looking at.
Run `facestest.js`.

# Tesseract, for History's word search (web/words.js)

Served from grabass.app itself (never a CDN), and only fetched the first time someone searches History.

| File | From | Licence |
|---|---|---|
| `tesseract.esm.min.js`, `worker.min.js` | npm `tesseract.js` 7.0.0 `dist/` (source maps left out) | Apache-2.0 (`LICENSE.md`; bundled notices in `*.LICENSE.txt`) |
| `core/tesseract-core-{relaxedsimd-lstm,simd-lstm,lstm}.wasm.js` | npm `tesseract.js-core` 7.0.0 (the LSTM-only builds; a browser loads the one its WebAssembly supports) | Apache-2.0 (`core/LICENSE`) |
| `eng/eng.traineddata.gz` | npm `@tesseract.js-data/eng` 1.0.0, `4.0.0_best_int/` (Tesseract's `tessdata_best`, integer) | MIT (the package); the model is Tesseract's, Apache-2.0 |

Downloaded once per browser: one core (3.8 MB, 1.4 MB compressed) and the model (2.9 MB). Updating: `npm pack` the
three packages in a scratch folder and copy the same files; tesseract.js and tesseract.js-core must share a major
version.

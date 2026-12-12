// Runs a recording's sound through its effects, off the page: Hard Tune and Conference Call, the GAVST plugins' own
// sound code built for the web (WebAssembly, GAVST web/build.ps1). Each is loaded the first time it's used, and not at
// all otherwise. The sound comes back as long as it went in, each effect's delay taken off, as the desktop apps do.
//   in:  { id, chain: [{ kind, settings }], pcm (Float32Array, mono), rate }
//   out: { id, pcm, packets } — packets: Conference Call's packets (the first one in the chain), one byte each in
//        order (0 none, 1 received, 2 lost, 3 late), 20 ms apart: what its window's history shows as the sound plays

const modules = {};
const load = kind => (modules[kind] ??= import(`./${kind}.js`).then(m => m.default()));

/** The Conference Call settings, in its order (SPEC.md): codec … bypass. */
const CC_ORDER = ['codec', 'bad', 'bitrate', 'loss', 'burst', 'jitter', 'buffer', 'suppress', 'seed', 'bypass'];

const BLOCK = 960;   // one 20 ms packet at 48 kHz: Conference Call's history is read after each

async function run(fx, pcm, rate, wantPackets) {
  const M = await load(fx.kind);
  const ht = fx.kind === 'hardtune';
  const alloc = ht ? M._ht_alloc : M._cc_alloc, release = ht ? M._ht_release : M._cc_release;
  const s = fx.settings;
  let h, latency;
  if (ht) {
    h = M._ht_new(rate);
    M._ht_set(h, s.key | 0, s.scale | 0, Math.fround(s.speed), Math.fround(s.mix));
    latency = M._ht_latency();
  } else {
    h = M._cc_new(rate);
    CC_ORDER.forEach((name, id) => M._cc_set(h, id, s[name] | 0));
    latency = M._cc_latency(h);
  }
  const inP = alloc(BLOCK * 4), outP = alloc(BLOCK * 4), histP = ht ? 0 : alloc(100 * 4);
  const total = pcm.length + latency;
  const out = new Float32Array(pcm.length);
  const packets = wantPackets && !ht ? new Uint8Array(Math.ceil(total / BLOCK)) : null;
  try {
    for (let at = 0, k = 0; at < total; at += BLOCK, k++) {
      const len = Math.min(BLOCK, total - at);
      const heap = M.HEAPF32;   // (again each time: the memory may have grown)
      heap.fill(0, inP / 4, inP / 4 + BLOCK);
      if (at < pcm.length) heap.set(pcm.subarray(at, Math.min(pcm.length, at + len)), inP / 4);
      (ht ? M._ht_process : M._cc_process)(h, inP, outP, len);
      // what comes out `latency` samples late lands at its own time
      const from = at - latency;
      const src = M.HEAPF32.subarray(outP / 4, outP / 4 + len);
      for (let i = Math.max(0, -from); i < len && from + i < out.length; i++) out[from + i] = src[i];
      if (packets) {
        M._cc_history(h, histP);
        packets[k] = M.HEAP32[histP / 4 + 99];
      }
    }
  } finally {
    release(inP); release(outP);
    if (histP) release(histP);
    (ht ? M._ht_free : M._cc_free)(h);
  }
  return { pcm: out, packets };
}

self.onmessage = async ({ data }) => {
  const { id, chain, rate } = data;
  try {
    let pcm = data.pcm, packets = null;
    for (const fx of chain) {
      const r = await run(fx, pcm, rate, !packets);
      pcm = r.pcm;
      packets ??= r.packets;
    }
    self.postMessage({ id, pcm, packets }, [pcm.buffer, ...(packets ? [packets.buffer] : [])]);
  } catch (e) {
    self.postMessage({ id, error: String(e?.message || e) });
  }
};

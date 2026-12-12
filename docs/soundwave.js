// Sound recordings (wish #30) drawn as their sound: the shape of the whole recording as bars (for the result, History's
// tiles and Quick Look), and the live wave while recording. The desktop apps draw the same (src/SoundWave.cs,
// mac SoundWave.swift).

/** The recording's loudness in `buckets` even steps (0..1, the loudest bucket 1), or null when it can't be read (or is
 *  too long to read quickly: over 40 MB, about 40 minutes). */
export async function envelopeOf(blob, buckets = 120) {
  if (!blob || blob.size > 40 * 1024 * 1024) return null;
  try {
    // decoded at 8 kHz: plenty for a picture of it, a sixth of the memory
    const buf = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await blob.arrayBuffer());
    const d = buf.getChannelData(0), per = Math.max(1, Math.floor(d.length / buckets));
    const out = new Float32Array(buckets);
    let top = 0;
    for (let b = 0; b < buckets; b++) {
      let sum = 0;
      const a = b * per, e = Math.min(d.length, a + per);
      for (let i = a; i < e; i++) sum += d[i] * d[i];
      out[b] = Math.sqrt(sum / Math.max(1, e - a));
      top = Math.max(top, out[b]);
    }
    if (top > 0) for (let b = 0; b < buckets; b++) out[b] = Math.min(1, out[b] / top);
    return out;
  } catch { return null; }
}

/** A gentle made-up shape (the same for the same name), for a recording too long to read quickly. */
export function placeholderEnvelope(seed = '', buckets = 120) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const out = new Float32Array(buckets);
  for (let i = 0; i < buckets; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const r = ((h >>> 0) % 1000) / 1000;
    out[i] = 0.25 + 0.45 * Math.abs(Math.sin(i * 0.21 + r)) + 0.2 * r;
  }
  return out;
}

/**
 * Draws `env` as rounded bars across (x, y, w, h) of `ctx`: the part before `progress` (0..1) in the accent gradient,
 * the rest faint; markers (fractions 0..1) as small flags above. `colors`: { from, to, rest }.
 */
export function drawWave(ctx, env, { x = 0, y = 0, w, h, progress = 1, colors, markers = [], gap = 2 } = {}) {
  if (!env?.length) return;
  const n = env.length, slot = w / n, bw = Math.max(1, slot - gap), r = Math.min(bw / 2, 3);
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, colors.from); grad.addColorStop(1, colors.to);
  const cut = x + w * progress;
  for (let i = 0; i < n; i++) {
    const v = Math.max(0.07, env[i]) * h, bx = x + i * slot + (slot - bw) / 2;
    ctx.fillStyle = bx + bw / 2 <= cut ? grad : colors.rest;
    ctx.beginPath(); ctx.roundRect(bx, y + (h - v) / 2, bw, v, r); ctx.fill();
  }
  for (const m of markers) {
    const mx = x + w * m;
    ctx.fillStyle = '#f5a524';
    ctx.fillRect(mx - 0.75, y, 1.5, h);
    ctx.beginPath(); ctx.moveTo(mx, y); ctx.lineTo(mx + 7, y + 3.5); ctx.lineTo(mx, y + 7); ctx.fill();
  }
}

/** A picture of a sound recording for History's tiles: its wave on the tile's own quiet card. Resolves to a Blob (PNG). */
export async function soundThumbnail(blob, name, { width = 320, height = 200 } = {}) {
  const c = new OffscreenCanvas(width, height), ctx = c.getContext('2d');
  // its bars, on a quiet card of its own (dark, as a video's frames usually are, so it sits well among them)
  const env = (await envelopeOf(blob, 44)) ?? placeholderEnvelope(name, 44);
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#23243a'); bg.addColorStop(1, '#2b1f3a');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
  drawWave(ctx, env, { x: width * 0.08, y: height * 0.22, w: width * 0.84, h: height * 0.56, progress: 1, gap: 3,
    colors: { from: '#4c8dff', to: '#8b5cf6', rest: '#4c8dff' } });
  return c.convertToBlob({ type: 'image/png' });
}

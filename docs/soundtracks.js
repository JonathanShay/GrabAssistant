// A recording with the microphone and the computer's sound kept apart (issue #36), as the desktop apps make them:
// three sound tracks, in this order: the two mixed (stereo, enabled: what every player plays), the microphone as
// recorded (mono, switched off), the computer's sound as recorded (stereo, switched off). That's how one is known:
// three sound tracks, the first enabled, the others not. The mix also gets the highest track ID (Windows' players play
// the sound track with the highest ID, whatever the flags say: HANDOFF.md 2026-12-25).
//
// The editor plays the two apart at their levels (VideoEdit.levels: the LEVELS chip), a narration in the microphone's
// place, and a saved copy has one sound track: the two at their levels (stereo), or the narration in both channels
// with the computer's sound under it (videoexport.js soundPlan). A muted stretch is silent whatever the levels.
// No sound is held decoded: it's read as it plays, and a window at a time as it saves. wiki/sound.md.

const mediabunny = () => import('./vendor/mediabunny/mediabunny.min.js');

/** Whether `tracks` (Mediabunny's audio tracks, in the file's order) are a kept-apart recording's three. */
export const isApart = tracks => tracks.length === 3 && tracks[0].disposition?.default !== false
  && tracks[1].disposition?.default === false && tracks[2].disposition?.default === false;

/**
 * For playing the two sounds kept apart in `blob`: { mic, computer } (audio elements, each playing one track copied
 * out as it was encoded: nothing decoded ahead, the browser reads each as it plays; about 1 MB a minute each), and
 * dispose(). null when it isn't such a recording, or this browser can't play the tracks.
 */
export async function apartPlayers(blob) {
  const M = await mediabunny();
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(blob) });
  const urls = [];
  try {
    const tracks = await input.getAudioTracks();
    if (!isApart(tracks)) return null;
    const players = [];
    for (const track of [tracks[1], tracks[2]]) {
      const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
      const source = new M.EncodedAudioPacketSource(track.codec);
      output.addAudioTrack(source);
      await output.start();
      const decoderConfig = await track.getDecoderConfig();
      let first = true;
      for await (const packet of new M.EncodedPacketSink(track).packets()) {
        await source.add(packet, first ? { decoderConfig } : undefined);
        first = false;
      }
      source.close();
      await output.finalize();
      const url = URL.createObjectURL(new Blob([output.target.buffer], { type: 'audio/mp4' }));
      urls.push(url);
      const el = new Audio();
      el.preload = 'auto';
      el.src = url;
      players.push(el);
    }
    const [mic, computer] = players;
    if (!mic.canPlayType('audio/mp4')) throw new Error('can’t play these here');
    return {
      mic, computer,
      dispose() { for (const el of players) { el.pause(); el.removeAttribute('src'); el.load(); } for (const u of urls) URL.revokeObjectURL(u); },
    };
  } catch {
    for (const u of urls) URL.revokeObjectURL(u);
    return null;
  } finally {
    input.dispose?.();
  }
}

// ------------------------------------------------------------------ the mix's track ID

/** The boxes in `u8` from `start` to `end`: [{ type, at (the box's start), body (its contents' start), end }]. */
function boxes(u8, start, end) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [];
  for (let p = start; p + 8 <= end;) {
    let size = dv.getUint32(p), body = p + 8;
    const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); body = p + 16; } else if (size === 0) size = end - p;
    if (size < 8 || p + size > end) break;
    out.push({ type, at: p, body, end: p + size });
    p += size;
  }
  return out;
}

/**
 * In a finished MP4 (`u8`, changed in place) with three sound tracks flagged on, off, off and not fragmented: swaps the
 * track IDs (tkhd) of the mix and of the sound track with the highest ID, so the mix has the highest (Windows' players
 * play that one). Anything else is left alone. Nothing else in these files refers to the IDs (no tref; trex only when
 * fragmented). Returns whether it swapped. As the Mac's Mp4Tracks.mixGetsTopID and Windows' Mp4Tracks.SetSoundEnabled.
 */
export function mixGetsTopId(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const moov = boxes(u8, 0, u8.length).find(b => b.type === 'moov');
  if (!moov) return false;
  const kids = boxes(u8, moov.body, moov.end);
  if (kids.some(b => b.type === 'mvex')) return false;
  const sounds = [];
  for (const trak of kids.filter(b => b.type === 'trak')) {
    const parts = boxes(u8, trak.body, trak.end);
    const tkhd = parts.find(b => b.type === 'tkhd'), mdia = parts.find(b => b.type === 'mdia');
    const hdlr = mdia && boxes(u8, mdia.body, mdia.end).find(b => b.type === 'hdlr');
    if (!tkhd || !hdlr) continue;
    const handler = String.fromCharCode(...u8.subarray(hdlr.body + 8, hdlr.body + 12));
    if (handler !== 'soun') continue;
    const version = u8[tkhd.body], idAt = tkhd.body + 4 + (version === 1 ? 16 : 8);
    sounds.push({ enabled: (dv.getUint32(tkhd.body) & 1) === 1, idAt, id: dv.getUint32(idAt) });
  }
  if (sounds.length !== 3 || !sounds[0].enabled || sounds[1].enabled || sounds[2].enabled) return false;
  const top = sounds.reduce((a, b) => (b.id > a.id ? b : a));
  if (top === sounds[0]) return false;
  dv.setUint32(sounds[0].idAt, top.id);
  dv.setUint32(top.idAt, sounds[0].id);
  return true;
}

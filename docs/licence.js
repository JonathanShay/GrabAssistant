// The embed's licence, as the editor frame sees it. The frame is served from grabass.app, so the page around it can't
// reach in: it decides, from the site it is really on (location.ancestorOrigins; the referrer where a browser has no
// ancestorOrigins), whether the white label, the page's colours and video recording are allowed.
// index.html's first script already guessed (from the copy kept here, or hopefully when there's a key) so nothing
// flashes; `licence` is the real answer.

const params = new URLSearchParams(location.search);
export const KEY = (params.get('key') || '').trim();
export const HOST_ORIGIN = (() => {
  if (location.ancestorOrigins?.length) return location.ancestorOrigins[0];
  try { return document.referrer ? new URL(document.referrer).origin : ''; } catch { return ''; }
})();

const STORE = `grab-assistant-licence:${KEY}|${HOST_ORIGIN}`;
const FRESH_MS = 6 * 3600 * 1000;   // asked again after this; the copy still covers grabass.app being unreachable
const FREE = { status: 'free', white_label: false, theming: false, video: false, packet: false };
/** grabass.app can't be reached and there's no copy: a key gets the benefit of the doubt (a paying customer never
 *  gets the badge because of our outage); no key is Free. */
const UNREACHABLE = { status: 'unverified', white_label: true, theming: true, video: true, packet: true };

/** localhost, 127.0.0.1 and *.local: everything is on there (as grabass.app answers), even when it can't be asked. */
function devHost() {
  try { const h = new URL(HOST_ORIGIN).hostname; return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost') || h.endsWith('.local'); } catch { return false; }
}

function kept() {
  try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; }
}

/** The answer: from grabass.app (and kept), or the kept copy if it's fresh, or the best guess when it can't be asked. */
export const licence = (async () => {
  const copy = kept();
  if (copy && Date.now() - copy.at < FRESH_MS) return copy.v;
  try {
    const url = new URL('/api/licence', location.href);
    url.searchParams.set('key', KEY);
    url.searchParams.set('origin', HOST_ORIGIN);
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const v = await r.json();
    try { localStorage.setItem(STORE, JSON.stringify({ at: Date.now(), v })); } catch { /* storage off */ }
    return v;
  } catch {
    return copy?.v ?? (KEY || devHost() ? UNREACHABLE : FREE);
  }
})();

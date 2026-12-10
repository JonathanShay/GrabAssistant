// Pictures offered to drag out of the page (the editor's marked-up picture, a recording's GIF), at addresses that end
// in their real file names, so a picture dropped into a chat or a folder arrives as "Grab Assistant 2026-12-10
// 12.00.00.png" rather than a random id. The browser's own picture drag is kept (Slack's desktop app takes only that);
// only the address changes. sw.js serves …/drag/<name> from a cache this fills. Where the service worker can't run
// (the first visit, before it takes over; a browser that doesn't allow it in a frame), the picture keeps a blob:
// address: it still drags, under a made-up name.

const CACHE = 'grab-assistant-drag';
const base = new URL('./', import.meta.url);

/** Starts the service worker, and clears pictures left from an earlier visit. */
export function startDragNames() {
  if (!('serviceWorker' in navigator) || !('caches' in self)) return;
  caches.delete(CACHE).catch(() => {});
  navigator.serviceWorker.register(new URL('sw.js', base), { scope: base.pathname }).catch(() => {});
}

/** An address to show `blob` at for dragging out, named `name`. Give it back to dropDragUrl when it's replaced. */
export async function dragUrl(blob, name) {
  if (navigator.serviceWorker?.controller && 'caches' in self) {
    try {
      const url = new URL('drag/' + encodeURIComponent(name), base).href;
      await (await caches.open(CACHE)).put(url, new Response(blob, { headers: { 'content-type': blob.type } }));
      return url;
    } catch { /* fall back to a blob: address */ }
  }
  return URL.createObjectURL(blob);
}

/** Lets go of an address from dragUrl. */
export function dropDragUrl(url) {
  if (!url) return;
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  else if ('caches' in self) caches.open(CACHE).then(c => c.delete(url)).catch(() => {});
}

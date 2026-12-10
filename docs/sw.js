// Serves the pictures offered to drag out of the page under their real file names (…/drag/<file name>), from the cache
// the page fills (dragname.js). A browser names a dragged picture after its address, and a blob: address is a random
// id, so without this a picture dropped into a chat or a folder arrives as "d1adea3b-….png". Every other request is
// left alone.

const CACHE = 'grab-assistant-drag';
const DRAG = new URL('./drag/', self.location).pathname;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(DRAG)) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request)).then(r => r || new Response('', { status: 404 })));
});

// Only public build assets may survive a session. Account and API requests
// always use the browser's normal network path.
const ASSET_CACHE = 'shoptantra-public-assets-v2';
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.delete('shoptantra-shell-v1').then(() => clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      (!url.pathname.startsWith('/_next/static/') && !url.pathname.startsWith('/images/'))) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok && !response.redirected && !/private|no-store/i.test(response.headers.get('cache-control') || '') &&
          !response.headers.get('content-type')?.includes('text/html')) {
        const copy = response.clone();
        event.waitUntil(caches.open(ASSET_CACHE).then(cache => cache.put(request, copy)).catch(() => {}));
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request, {cacheName: ASSET_CACHE});
      if (cached) return cached;
      throw error;
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

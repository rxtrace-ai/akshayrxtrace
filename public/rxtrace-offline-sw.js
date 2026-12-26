const CACHE_NAME = 'rxtrace-packline-shell-v1';
const OFFLINE_PATH = '/offline-pack-line';

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'CACHE_URLS' || !Array.isArray(event.data.urls)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(event.data.urls.filter((value) => typeof value === 'string').map(async (value) => {
      const url = new URL(value, self.location.origin);
      if (url.origin !== self.location.origin) return;
      const allowed = url.pathname === OFFLINE_PATH || (url.pathname.startsWith('/_next/static/') && /\.(?:js|css)$/.test(url.pathname));
      if (!allowed) return;
      try { const response = await fetch(url.href, { credentials: 'same-origin' }); if (response.ok) await cache.put(url.href, response.clone()); } catch { /* keep the previously cached shell */ }
    }));
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const isShell = url.pathname === OFFLINE_PATH;
  const isStaticAsset = url.pathname.startsWith('/_next/static/') && /\.(?:js|css)$/.test(url.pathname);
  if (!isShell && !isStaticAsset) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (isStaticAsset) {
      const cached = await cache.match(event.request);
      if (cached) return cached;
    }
    try {
      const response = await fetch(event.request);
      if (response.ok) await cache.put(event.request, response.clone());
      return response;
    } catch {
      const cached = await cache.match(event.request) || await cache.match(OFFLINE_PATH);
      return cached || new Response('RxTrace Offline Pack-Line is not available offline yet. Open it once while connected.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});

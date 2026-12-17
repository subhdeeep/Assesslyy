/* Assessly PWA service worker.
 * Only the public app shell and fingerprinted static assets are cached.
 * API responses, authenticated data, uploads and user files are never cached.
 */
const SHELL_CACHE = 'assessly-shell-v1';
const ASSET_CACHE = 'assessly-assets-v1';
const APP_SHELL = ['/offline.html', '/manifest.webmanifest', '/icons/assessly-192.png', '/icons/assessly-512.png', '/icons/assessly-maskable-512.png', '/icons/apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('assessly-') && ![SHELL_CACHE, ASSET_CACHE].includes(key))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API, authentication, uploaded files or private user content.
  if (/^\/(api|uploads|storage|files)(\/|$)/i.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        return response;
      } catch {
        const cache = await caches.open(SHELL_CACHE);
        return (await cache.match('/offline.html')) || Response.error();
      }
    })());
    return;
  }

  // Vite's production assets are content-hashed, so cache-first is safe here.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith((async () => {
      const cache = await caches.open(ASSET_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic') {
        await cache.put(request, response.clone());
        const keys = await cache.keys();
        if (keys.length > 80) await cache.delete(keys[0]);
      }
      return response;
    })());
    return;
  }

  // Cache only the app's public icons and web manifest.
  if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic') await cache.put(request, response.clone());
      return response;
    })());
  }
});

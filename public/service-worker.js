const CACHE_NAME = 'sonic-app-shell-v2';
const APP_SHELL = [
  './',
  './manifest.json',
  './sonic-symbol.svg',
  './sonic-wordmark.svg',
  './sonic-pwa-icon.svg',
  './sonic-pwa-icon-192.png',
  './sonic-pwa-icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('sonic-app-shell-') && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(async response => {
        if (response.ok) {
          await caches.open(CACHE_NAME).then(cache => cache.put('./', response.clone()));
        }
        return response;
      }).catch(async () => (await caches.match('./')) || Response.error())
    );
    return;
  }

  if (!['script', 'style', 'image', 'font', 'manifest'].includes(request.destination)) return;

  event.respondWith(
    caches.match(request).then(cached => {
      const network = fetch(request).then(async response => {
        if (response.ok) await caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
        return response;
      }).catch(() => cached || Response.error());
      return cached || network;
    })
  );
});

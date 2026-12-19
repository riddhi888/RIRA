/// <reference lib="webworker" />

interface PrecacheEntry {
  url: string;
  revision: string | null;
}

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

const CACHE_NAME = 'mbf-shell-v1';

self.addEventListener('install', (event) => {
  const manifestEntries = self.__WB_MANIFEST;
  const urlsToCache = (Array.isArray(manifestEntries) ? manifestEntries : [])
    .map((entry) => (typeof entry === 'string' ? entry : entry.url))
    .filter((url) => url && !url.startsWith('/api/'));

  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(urlsToCache).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && !k.startsWith('google-fonts') && !k.startsWith('gstatic-fonts'))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  if (
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com'
  ) {
    event.respondWith(
      caches.open('google-fonts-cache').then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      })
    );
    return;
  }

  if (url.origin === self.location.origin && req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match('/index.html')) || Response.error();
      })
    );
  }
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload: {
    title?: string;
    body?: string;
    icon?: string;
    badge?: string;
    tag?: string;
    data?: { characterId?: string; url?: string };
  } = {};

  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'MY BEST FRIEND', body: event.data.text() };
  }

  const title = payload.title || 'MY BEST FRIEND';
  const body = payload.body || 'Sent you a message';
  const characterId = payload.data?.characterId || 'male';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: payload.icon || '/pwa-192x192.png',
      badge: payload.badge || '/pwa-192x192.png',
      tag: payload.tag || `mbf-${characterId}`,
      renotify: true,
      data: {
        characterId,
        url: payload.data?.url || `/?chat=${characterId}`,
      },
    } as NotificationOptions)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data || {}) as { characterId?: string; url?: string };
  const characterId = data.characterId || 'male';
  const targetUrl = data.url || `/?chat=${characterId}`;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            client.postMessage({
              type: 'OPEN_CHARACTER_CHAT',
              characterId,
            });
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});

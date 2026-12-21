/// <reference lib="webworker" />

interface PrecacheEntry {
  url: string;
  revision: string | null;
}

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

const CACHE_PREFIX = 'rira-shell-';
const LEGACY_CACHE_PREFIXES = ['mbf-shell-', 'workbox-precache-'];
const PUSH_META_CACHE = 'rira-push-meta';
const PUSH_CLIENT_ID_URL = '/__rira_push_client_id__';
const PRESERVED_CACHES = new Set(['google-fonts-cache', 'gstatic-fonts-cache', PUSH_META_CACHE]);

function hashManifest(entries: Array<PrecacheEntry | string>): string {
  const serialized = JSON.stringify(entries);
  let hash = 2166136261;
  for (let i = 0; i < serialized.length; i += 1) {
    hash ^= serialized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const rawManifest = self.__WB_MANIFEST;
const MANIFEST_ENTRIES: Array<PrecacheEntry | string> = Array.isArray(rawManifest)
  ? rawManifest
  : [];

const CACHE_VERSION = MANIFEST_ENTRIES.length > 0 ? hashManifest(MANIFEST_ENTRIES) : 'dev';
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;

function normalizePrecacheUrl(rawUrl: string): string {
  return new URL(rawUrl, self.location.origin).href;
}

function isNetworkOnlyPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/sw.js' ||
    pathname === '/dev-sw.js' ||
    pathname === '/registerSW.js' ||
    pathname === '/manifest.webmanifest'
  );
}

function isCriticalAsset(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname.endsWith('.html') ||
    pathname.endsWith('.js') ||
    pathname.endsWith('.mjs') ||
    pathname.endsWith('.css')
  );
}

async function precacheAppShell(): Promise<void> {
  if (MANIFEST_ENTRIES.length === 0) {
    return;
  }

  const urlsToCache = Array.from(
    new Set(
      MANIFEST_ENTRIES.map((entry) => (typeof entry === 'string' ? entry : entry.url))
        .filter(Boolean)
        .map((url) => normalizePrecacheUrl(url))
        .filter((href) => {
          const parsed = new URL(href);
          return parsed.origin === self.location.origin && !isNetworkOnlyPath(parsed.pathname);
        })
    )
  );

  const cache = await caches.open(CACHE_NAME);

  // Bypass HTTP cache when installing a new version so stale HTML/JS/CSS are never re-saved.
  const criticalTasks: Promise<void>[] = [];
  const optionalTasks: Promise<void>[] = [];

  for (const href of urlsToCache) {
    const pathname = new URL(href).pathname;
    const task = async () => {
      const response = await fetch(new Request(href, { cache: 'reload' }));
      if (!response.ok) {
        throw new Error(`Failed to precache ${pathname}: HTTP ${response.status}`);
      }
      await cache.put(href, response);
    };

    if (isCriticalAsset(pathname)) {
      criticalTasks.push(task());
    } else {
      optionalTasks.push(task().catch(() => undefined));
    }
  }

  await Promise.all([...criticalTasks, ...optionalTasks]);
}

async function cleanupOldCaches(): Promise<void> {
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter((key) => {
        if (key === CACHE_NAME || PRESERVED_CACHES.has(key)) return false;
        return (
          key.startsWith(CACHE_PREFIX) ||
          LEGACY_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))
        );
      })
      .map((key) => caches.delete(key))
  );
}

async function getCachedIndexHtml(): Promise<Response | undefined> {
  const cache = await caches.open(CACHE_NAME);
  return (
    (await cache.match(normalizePrecacheUrl('/index.html'))) ||
    (await cache.match(normalizePrecacheUrl('/')))
  );
}

self.addEventListener('install', (event) => {
  // Wait safely when an existing service worker is already active so the user can trigger Update Now.
  event.waitUntil(precacheAppShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(cleanupOldCaches().then(() => self.clients.claim()));
});

async function saveStoredClientId(clientId: string): Promise<void> {
  if (!clientId || typeof clientId !== 'string') return;
  try {
    const cache = await caches.open(PUSH_META_CACHE);
    await cache.put(
      new Request(new URL(PUSH_CLIENT_ID_URL, self.location.origin).href),
      new Response(clientId.trim(), { headers: { 'Content-Type': 'text/plain' } })
    );
  } catch {
    // ignore storage failures
  }
}

async function readStoredClientId(): Promise<string | null> {
  try {
    const cache = await caches.open(PUSH_META_CACHE);
    const res = await cache.match(new URL(PUSH_CLIENT_ID_URL, self.location.origin).href);
    if (!res) return null;
    const text = (await res.text()).trim();
    return text.length >= 3 ? text : null;
  } catch {
    return null;
  }
}

async function clearStoredClientId(): Promise<void> {
  try {
    const cache = await caches.open(PUSH_META_CACHE);
    await cache.delete(new URL(PUSH_CLIENT_ID_URL, self.location.origin).href);
  } catch {
    // ignore
  }
}

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string; clientId?: string } | undefined;
  if (!data?.type) return;

  if (data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }

  if (data.type === 'SET_PUSH_CLIENT_ID' && typeof data.clientId === 'string') {
    event.waitUntil(saveStoredClientId(data.clientId));
    return;
  }

  if (data.type === 'CLEAR_PUSH_CLIENT_ID') {
    event.waitUntil(clearStoredClientId());
    return;
  }

  if (data.type === 'CHECK_CACHE_VERSION' && event.ports?.[0]) {
    event.ports[0].postMessage({ cacheName: CACHE_NAME, version: CACHE_VERSION });
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  if (url.origin === self.location.origin && isNetworkOnlyPath(url.pathname)) {
    if (url.pathname === '/api/' || url.pathname.startsWith('/api/')) {
      return;
    }
    event.respondWith(fetch(req, { cache: 'no-store' }));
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

  if (url.origin !== self.location.origin) {
    return;
  }

  // Navigations: always prefer fresh HTML from the network, falling back to cached shell offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then(async (response) => {
          if (response.ok && MANIFEST_ENTRIES.length > 0) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(normalizePrecacheUrl('/index.html'), response.clone());
          }
          return response;
        })
        .catch(async () => {
          return (await getCachedIndexHtml()) || Response.error();
        })
    );
    return;
  }

  // Hashed Vite build assets (/assets/*): Cache-First within the active build's versioned cache.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh.ok) {
          cache.put(req, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  // Other same-origin static files (icons, unhashed assets): Network-First with cache fallback.
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then(async (response) => {
        if (response.ok && MANIFEST_ENTRIES.length > 0) {
          const cache = await caches.open(CACHE_NAME);
          cache.put(req, response.clone());
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match(req)) || Response.error();
      })
  );
});

function normalizeCharacterId(raw: unknown): 'male' | 'female' {
  return raw === 'female' ? 'female' : 'male';
}

function toSameOriginUrl(rawPath: string | undefined, fallbackPath: string): string {
  try {
    const candidate = new URL(rawPath || fallbackPath, self.location.origin);
    if (candidate.origin === self.location.origin) {
      return candidate.href;
    }
  } catch {
    // fall through
  }
  return new URL(fallbackPath, self.location.origin).href;
}

self.addEventListener('push', (event) => {
  let payload: {
    title?: string;
    body?: string;
    icon?: string;
    badge?: string;
    tag?: string;
    timestamp?: number;
    data?: { characterId?: string; url?: string };
  } = {};

  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { title: 'RIRA', body: event.data.text() };
      } catch {
        payload = { title: 'RIRA', body: 'Sent you a message' };
      }
    }
  }

  const characterId = normalizeCharacterId(payload.data?.characterId);
  const defaultTitle = characterId === 'female' ? 'RIRA — Female Chat' : 'RIRA — Male Chat';
  const title = (typeof payload.title === 'string' && payload.title.trim()) || defaultTitle;
  const body = (typeof payload.body === 'string' && payload.body.trim()) || 'Sent you a message';
  const icon = toSameOriginUrl(payload.icon, '/pwa-192x192.png');
  const badge = toSameOriginUrl(payload.badge, '/pwa-192x192.png');
  const targetUrl = toSameOriginUrl(payload.data?.url, `/?chat=${characterId}`);

  event.waitUntil(
    self.registration
      .showNotification(title, {
        body,
        icon,
        badge,
        tag: payload.tag || `rira-${characterId}`,
        renotify: true,
        silent: false,
        timestamp: typeof payload.timestamp === 'number' ? payload.timestamp : Date.now(),
        vibrate: [180, 80, 180],
        data: {
          characterId,
          url: targetUrl,
        },
      } as NotificationOptions)
      .catch(() => undefined)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data || {}) as { characterId?: string; url?: string };
  const characterId = normalizeCharacterId(data.characterId);
  const targetUrl = toSameOriginUrl(data.url, `/?chat=${characterId}`);

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          let isSameOrigin = false;
          try {
            isSameOrigin = new URL(client.url).origin === self.location.origin;
          } catch {
            isSameOrigin = false;
          }
          if (isSameOrigin && 'focus' in client) {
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
      .catch(() => undefined)
  );
});

function base64UrlToUint8ArraySw(base64String: string): Uint8Array<ArrayBuffer> {
  const cleaned = base64String.trim();
  const padding = '='.repeat((4 - (cleaned.length % 4)) % 4);
  const base64 = (cleaned + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

self.addEventListener('pushsubscriptionchange', (event) => {
  const subEvent = event as unknown as ExtendableEvent & {
    oldSubscription?: PushSubscription;
    newSubscription?: PushSubscription;
  };

  subEvent.waitUntil(
    (async () => {
      const clientId = await readStoredClientId();
      if (!clientId) return;

      let nextSub: PushSubscription | undefined = subEvent.newSubscription;
      if (!nextSub) {
        let applicationServerKey: BufferSource | undefined =
          subEvent.oldSubscription?.options?.applicationServerKey || undefined;
        try {
          const keyRes = await fetch('/api/push/vapid-public-key', { cache: 'no-store' });
          if (keyRes.ok) {
            const keyData = (await keyRes.json()) as { publicKey?: string };
            if (keyData.publicKey) {
              applicationServerKey = base64UrlToUint8ArraySw(keyData.publicKey);
            }
          }
        } catch {
          // fall back to oldSubscription's applicationServerKey if available
        }

        if (!applicationServerKey) return;
        nextSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
      }

      const subJson = nextSub.toJSON();
      if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) return;

      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId,
          subscription: {
            endpoint: subJson.endpoint,
            expirationTime: subJson.expirationTime ?? null,
            keys: {
              p256dh: subJson.keys.p256dh,
              auth: subJson.keys.auth,
            },
          },
        }),
      });

      const oldEndpoint = subEvent.oldSubscription?.endpoint;
      if (oldEndpoint && oldEndpoint !== subJson.endpoint) {
        await fetch('/api/push/unsubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, endpoint: oldEndpoint }),
        }).catch(() => undefined);
      }
    })().catch(() => undefined)
  );
});

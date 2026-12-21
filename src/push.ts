export interface PushSupportStatus {
  supported: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isStandalone: boolean;
  needsIOSHomeScreenInstall: boolean;
  permission: NotificationPermission | 'unsupported';
  isSubscribed: boolean;
}

const DEFAULT_API_TIMEOUT_MS = 10_000;
const SW_READY_TIMEOUT_MS = 10_000;
const PERMISSION_TIMEOUT_MS = 15_000;
const SUBSCRIBE_TIMEOUT_MS = 12_000;
const STATUS_TIMEOUT_MS = 4_000;
const PUSH_META_CACHE = 'rira-push-meta';
const PUSH_CLIENT_ID_URL = '/__rira_push_client_id__';

let inFlightSubscribe: Promise<{
  ok: boolean;
  reason?: string;
  subscriptionsCount?: number;
}> | null = null;

async function persistClientIdForServiceWorker(
  clientId: string,
  reg?: ServiceWorkerRegistration
): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(PUSH_META_CACHE);
      await cache.put(
        new Request(new URL(PUSH_CLIENT_ID_URL, window.location.origin).href),
        new Response(clientId.trim(), { headers: { 'Content-Type': 'text/plain' } })
      );
    }
    const targetWorker = reg?.active || navigator.serviceWorker?.controller;
    targetWorker?.postMessage({ type: 'SET_PUSH_CLIENT_ID', clientId });
  } catch {
    // non-fatal
  }
}

async function clearClientIdForServiceWorker(reg?: ServiceWorkerRegistration): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(PUSH_META_CACHE);
      await cache.delete(new URL(PUSH_CLIENT_ID_URL, window.location.origin).href);
    }
    const targetWorker = reg?.active || navigator.serviceWorker?.controller;
    targetWorker?.postMessage({ type: 'CLEAR_PUSH_CLIENT_ID' });
  } catch {
    // non-fatal
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_API_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data: T | null; rawError?: string }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...init,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: T | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        return {
          ok: false,
          status: res.status,
          data: null,
          rawError: 'Server returned an unexpected non-JSON response.',
        };
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      data: parsed,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out. Check your connection and try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const cleaned = base64String.trim();
  const padding = '='.repeat((4 - (cleaned.length % 4)) % 4);
  const base64 = (cleaned + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBuffersEqual(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const viewA = new Uint8Array(a);
  if (viewA.byteLength !== b.byteLength) return false;
  for (let i = 0; i < viewA.byteLength; i += 1) {
    if (viewA[i] !== b[i]) return false;
  }
  return true;
}

function detectEnvironment() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (typeof navigator !== 'undefined' &&
      navigator.platform === 'MacIntel' &&
      navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
  const isSecure =
    typeof window !== 'undefined' &&
    (window.isSecureContext ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');
  const supported =
    typeof window !== 'undefined' &&
    isSecure &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;

  return {
    isIOS,
    isAndroid,
    isStandalone,
    needsIOSHomeScreenInstall: isIOS && !isStandalone,
    supported,
  };
}

async function waitForWorkerActivation(
  worker: ServiceWorker,
  timeoutMs: number
): Promise<void> {
  if (worker.state === 'activated') return;
  if (worker.state === 'redundant') {
    throw new Error('Service worker failed to activate. Reload the app and try again.');
  }

  await withTimeout(
    new Promise<void>((resolve, reject) => {
      const onStateChange = () => {
        if (worker.state === 'activated') {
          worker.removeEventListener('statechange', onStateChange);
          resolve();
        } else if (worker.state === 'redundant') {
          worker.removeEventListener('statechange', onStateChange);
          reject(new Error('Service worker became redundant. Reload the app and try again.'));
        }
      };
      worker.addEventListener('statechange', onStateChange);
      if (worker.state === 'activated') {
        worker.removeEventListener('statechange', onStateChange);
        resolve();
      }
    }),
    timeoutMs,
    'Service worker did not activate in time. Reload the app and try again.'
  );
}

async function ensureServiceWorkerReady(
  timeoutMs = SW_READY_TIMEOUT_MS
): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Service workers are not supported in this browser.');
  }

  let reg = await withTimeout(
    navigator.serviceWorker.getRegistration(),
    STATUS_TIMEOUT_MS,
    'Timed out checking service worker registration.'
  ).catch(() => undefined);

  if (!reg) {
    const swUrl = import.meta.env.DEV ? '/dev-sw.js?dev-sw' : '/sw.js';
    const swType: WorkerType = import.meta.env.DEV ? 'module' : 'classic';
    try {
      reg = await withTimeout(
        navigator.serviceWorker.register(swUrl, {
          scope: '/',
          type: swType,
          updateViaCache: 'none',
        }),
        timeoutMs,
        'Service worker registration timed out. Reload the app and try again.'
      );
    } catch (err) {
      throw new Error(
        err instanceof Error
          ? err.message
          : 'Could not register service worker for push notifications.'
      );
    }
  }

  if (reg.active?.state === 'activated') {
    return reg;
  }

  const pendingWorker = reg.installing || reg.waiting;
  if (pendingWorker) {
    if (pendingWorker === reg.waiting) {
      // Safe fallback only when no controller is currently managing the page.
      if (!navigator.serviceWorker.controller) {
        pendingWorker.postMessage({ type: 'SKIP_WAITING' });
      }
    }
    await waitForWorkerActivation(pendingWorker, timeoutMs);
    return reg;
  }

  return withTimeout(
    navigator.serviceWorker.ready,
    timeoutMs,
    'Service worker did not activate in time. Refresh the page and try again.'
  );
}

async function requestNotificationPermissionSafely(): Promise<NotificationPermission> {
  if (Notification.permission !== 'default') {
    return Notification.permission;
  }

  // Some older browsers return undefined and use the callback form instead of a Promise.
  const permissionPromise = new Promise<NotificationPermission>((resolve, reject) => {
    try {
      const maybePromise = Notification.requestPermission((result) => {
        resolve(result);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (err) {
      reject(err);
    }
  });

  return withTimeout(
    permissionPromise,
    PERMISSION_TIMEOUT_MS,
    'Notification permission prompt timed out. Check Chrome notification settings and try again.'
  );
}

function formatSubscribeError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError') {
      return 'Notification permission was denied. Allow notifications in browser site settings and try again.';
    }
    if (err.name === 'InvalidStateError') {
      return 'Existing push registration is out of sync. Please tap Enable Push again.';
    }
    if (err.name === 'AbortError') {
      return 'Push service rejected the subscription. Check your internet connection and Google Play Services (on Android), then try again.';
    }
    if (err.name === 'NotSupportedError') {
      return 'Web Push is not supported on this device/browser configuration.';
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Failed to enable push notifications. Please try again.';
}

export async function getPushStatus(): Promise<PushSupportStatus> {
  const env = detectEnvironment();
  if (!env.supported) {
    return {
      ...env,
      permission: 'unsupported',
      isSubscribed: false,
    };
  }

  let isSubscribed = false;
  try {
    const reg = await withTimeout(
      navigator.serviceWorker.getRegistration(),
      STATUS_TIMEOUT_MS,
      'SW lookup timed out'
    );
    if (reg?.pushManager) {
      const existing = await withTimeout(
        reg.pushManager.getSubscription(),
        STATUS_TIMEOUT_MS,
        'Push subscription lookup timed out'
      );
      isSubscribed = Boolean(existing);
    }
  } catch {
    isSubscribed = false;
  }

  let permission: NotificationPermission | 'unsupported' = 'default';
  try {
    permission = Notification.permission;
  } catch {
    permission = 'unsupported';
  }

  return {
    ...env,
    permission,
    isSubscribed,
  };
}

async function performSubscribeToWebPush(
  clientId: string,
  allowPermissionPrompt: boolean
): Promise<{ ok: boolean; reason?: string; subscriptionsCount?: number }> {
  const env = detectEnvironment();
  if (!env.supported) {
    return {
      ok: false,
      reason: env.needsIOSHomeScreenInstall
        ? 'On iPhone/iPad, tap Share -> Add to Home Screen first, then open the installed app to enable push notifications.'
        : 'Web Push notifications require HTTPS and a supported browser (Chrome on Android, Safari 16.4+ PWA on iOS, or desktop Chrome/Edge/Firefox).',
    };
  }

  try {
    // Request permission FIRST while the click user gesture is still active (required on Android Chrome).
    let permission = Notification.permission;
    if (permission === 'default') {
      if (!allowPermissionPrompt) {
        return { ok: false, reason: 'Permission not yet granted.' };
      }
      permission = await requestNotificationPermissionSafely();
    }
    if (permission !== 'granted') {
      return {
        ok: false,
        reason:
          permission === 'denied'
            ? 'Notifications are blocked in your browser site settings. Allow notifications for this site and try again.'
            : 'Notification permission was not granted.',
      };
    }

    // Fetch fresh VAPID public key from server (never cached) and ensure SW is ready in parallel.
    const [keyResp, reg] = await Promise.all([
      fetchJsonWithTimeout<{ publicKey?: string; error?: string }>(
        '/api/push/vapid-public-key',
        { method: 'GET' },
        DEFAULT_API_TIMEOUT_MS
      ),
      ensureServiceWorkerReady(SW_READY_TIMEOUT_MS),
    ]);

    if (!keyResp.ok || !keyResp.data?.publicKey) {
      return {
        ok: false,
        reason:
          keyResp.data?.error ||
          keyResp.rawError ||
          'Could not retrieve server Web Push key.',
      };
    }

    let applicationServerKey: Uint8Array<ArrayBuffer>;
    try {
      applicationServerKey = urlBase64ToUint8Array(keyResp.data.publicKey);
      // Uncompressed P-256 public keys are always 65 bytes starting with 0x04.
      if (applicationServerKey.byteLength !== 65 || applicationServerKey[0] !== 0x04) {
        throw new Error('Invalid VAPID key format.');
      }
    } catch {
      return {
        ok: false,
        reason: 'Server returned an invalid Web Push public key.',
      };
    }

    if (!reg.pushManager) {
      return {
        ok: false,
        reason: 'Push Manager is unavailable in this service worker.',
      };
    }

    let subscription = await withTimeout(
      reg.pushManager.getSubscription(),
      STATUS_TIMEOUT_MS,
      'Timed out reading existing push subscription.'
    );

    if (!allowPermissionPrompt && !subscription) {
      // Do not silently re-create a subscription if the user explicitly unsubscribed.
      return { ok: false, reason: 'No active push subscription.' };
    }

    // If an old subscription exists for a different VAPID key, replace it cleanly.
    if (
      subscription &&
      subscription.options?.applicationServerKey &&
      !arrayBuffersEqual(subscription.options.applicationServerKey, applicationServerKey)
    ) {
      await withTimeout(
        subscription.unsubscribe(),
        STATUS_TIMEOUT_MS,
        'Timed out clearing outdated push subscription.'
      ).catch(() => undefined);
      subscription = null;
    }

    if (!subscription) {
      subscription = await withTimeout(
        reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        }),
        SUBSCRIBE_TIMEOUT_MS,
        'Creating push subscription timed out. Please try again.'
      );
    }

    const subJson = subscription.toJSON();
    if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
      return {
        ok: false,
        reason: 'Browser returned an incomplete push subscription.',
      };
    }

    const subResp = await fetchJsonWithTimeout<{
      ok?: boolean;
      subscriptionsCount?: number;
      error?: string;
    }>(
      '/api/push/subscribe',
      {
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
      },
      DEFAULT_API_TIMEOUT_MS
    );

    if (!subResp.ok || !subResp.data?.ok) {
      return {
        ok: false,
        reason:
          subResp.data?.error ||
          subResp.rawError ||
          'Failed to register push subscription on server.',
      };
    }

    await persistClientIdForServiceWorker(clientId, reg);

    return {
      ok: true,
      subscriptionsCount: subResp.data.subscriptionsCount ?? 1,
    };
  } catch (err) {
    return {
      ok: false,
      reason: formatSubscribeError(err),
    };
  }
}

export function subscribeToWebPush(
  clientId: string
): Promise<{ ok: boolean; reason?: string; subscriptionsCount?: number }> {
  if (inFlightSubscribe) {
    return inFlightSubscribe;
  }
  const task = performSubscribeToWebPush(clientId, true).finally(() => {
    inFlightSubscribe = null;
  });
  inFlightSubscribe = task;
  return task;
}

export async function syncExistingPushSubscription(clientId: string): Promise<void> {
  const env = detectEnvironment();
  if (!env.supported || Notification.permission !== 'granted') return;
  if (inFlightSubscribe) return;
  const task = performSubscribeToWebPush(clientId, false).finally(() => {
    inFlightSubscribe = null;
  });
  inFlightSubscribe = task;
  await task.catch(() => undefined);
}

export async function unsubscribeFromWebPush(
  clientId: string
): Promise<{ ok: boolean; reason?: string }> {
  const env = detectEnvironment();
  if (!env.supported) return { ok: true };

  try {
    const reg = await withTimeout(
      navigator.serviceWorker.getRegistration(),
      STATUS_TIMEOUT_MS,
      'Timed out locating service worker.'
    ).catch(() => undefined);

    const sub = reg?.pushManager
      ? await withTimeout(
          reg.pushManager.getSubscription(),
          STATUS_TIMEOUT_MS,
          'Timed out locating push subscription.'
        ).catch(() => null)
      : null;

    if (sub) {
      const endpoint = sub.endpoint;
      await withTimeout(
        sub.unsubscribe(),
        STATUS_TIMEOUT_MS,
        'Timed out unsubscribing from push notifications.'
      );
      await fetchJsonWithTimeout(
        '/api/push/unsubscribe',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, endpoint }),
        },
        DEFAULT_API_TIMEOUT_MS
      ).catch(() => undefined);
    }

    await clearClientIdForServiceWorker(reg);

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Error
          ? err.message
          : 'Failed to disable push notifications.',
    };
  }
}

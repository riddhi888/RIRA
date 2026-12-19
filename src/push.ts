export interface PushSupportStatus {
  supported: boolean;
  isIOS: boolean;
  isStandalone: boolean;
  needsIOSHomeScreenInstall: boolean;
  permission: NotificationPermission | 'unsupported';
  isSubscribed: boolean;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function detectEnvironment() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (typeof navigator !== 'undefined' &&
      navigator.platform === 'MacIntel' &&
      navigator.maxTouchPoints > 1);
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
  const supported =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;

  return {
    isIOS,
    isStandalone,
    needsIOSHomeScreenInstall: isIOS && !isStandalone,
    supported,
  };
}

async function getReadyServiceWorker(timeoutMs = 8000): Promise<ServiceWorkerRegistration> {
  const readyPromise = navigator.serviceWorker.ready;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    setTimeout(() => {
      reject(new Error('Service worker did not activate in time. Refresh the page and try again.'));
    }, timeoutMs);
  });
  return Promise.race([readyPromise, timeoutPromise]);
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
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.pushManager) {
      const existing = await reg.pushManager.getSubscription();
      isSubscribed = Boolean(existing);
    }
  } catch {
    isSubscribed = false;
  }

  return {
    ...env,
    permission: Notification.permission,
    isSubscribed,
  };
}

export async function subscribeToWebPush(
  clientId: string
): Promise<{ ok: boolean; reason?: string; subscriptionsCount?: number }> {
  const env = detectEnvironment();
  if (!env.supported) {
    return {
      ok: false,
      reason: env.needsIOSHomeScreenInstall
        ? 'On iPhone/iPad, tap Share -> Add to Home Screen first, then open the installed app to enable push notifications.'
        : 'Web Push notifications are not supported in this browser.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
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

  const keyRes = await fetch('/api/push/vapid-public-key');
  const keyData = (await keyRes.json()) as { publicKey?: string; error?: string };
  if (!keyRes.ok || !keyData.publicKey) {
    return {
      ok: false,
      reason: keyData.error || 'Could not retrieve server Web Push key.',
    };
  }

  const reg = await getReadyServiceWorker();
  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
    });
  }

  const subJson = subscription.toJSON();
  const subRes = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId,
      subscription: {
        endpoint: subJson.endpoint,
        expirationTime: subJson.expirationTime ?? null,
        keys: subJson.keys,
      },
    }),
  });

  const subData = (await subRes.json()) as { ok?: boolean; subscriptionsCount?: number; error?: string };
  if (!subRes.ok) {
    return {
      ok: false,
      reason: subData.error || 'Failed to register push subscription on server.',
    };
  }

  return {
    ok: true,
    subscriptionsCount: subData.subscriptionsCount ?? 1,
  };
}

export async function unsubscribeFromWebPush(clientId: string): Promise<void> {
  const env = detectEnvironment();
  if (!env.supported) return;

  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe();
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, endpoint }),
    }).catch(() => undefined);
  }
}

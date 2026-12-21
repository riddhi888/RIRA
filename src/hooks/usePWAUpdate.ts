import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const MIN_CHECK_GAP_MS = 15 * 1000;

export function usePWAUpdate() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);

  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const swUrlRef = useRef<string | null>(null);
  const updateSwFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const lastCheckAtRef = useRef<number>(0);
  const userTriggeredReloadRef = useRef(false);
  const didReloadRef = useRef(false);
  const fallbackTimerRef = useRef<number | null>(null);

  const safeReload = useCallback(() => {
    if (didReloadRef.current) return;
    didReloadRef.current = true;
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    window.location.reload();
  }, []);

  const checkForUpdates = useCallback(async (force = false) => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    if (!navigator.onLine) return;

    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < MIN_CHECK_GAP_MS) {
      return;
    }
    lastCheckAtRef.current = now;

    const reg =
      registrationRef.current || (await navigator.serviceWorker.getRegistration().catch(() => null));
    if (!reg) return;
    registrationRef.current = reg;

    // If a new worker is already waiting (e.g. downloaded before app reopened), surface the prompt.
    if (reg.waiting && navigator.serviceWorker.controller) {
      setNeedRefresh(true);
      return;
    }

    const swUrl = swUrlRef.current || reg.active?.scriptURL || reg.installing?.scriptURL;
    if (swUrl && !reg.installing) {
      try {
        const res = await fetch(swUrl, {
          cache: 'no-store',
          headers: {
            'cache-control': 'no-cache',
            pragma: 'no-cache',
          },
        });
        if (res.status === 200) {
          await reg.update();
        }
      } catch {
        // Offline or transient network failure; skip silently.
      }
    } else {
      await reg.update().catch(() => undefined);
    }

    if (reg.waiting && navigator.serviceWorker.controller) {
      setNeedRefresh(true);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const handleControllerChange = () => {
      if (userTriggeredReloadRef.current) {
        safeReload();
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        setNeedRefresh(true);
      },
      onNeedReload() {
        if (userTriggeredReloadRef.current) {
          safeReload();
        } else {
          setNeedRefresh(true);
        }
      },
      onRegisteredSW(swUrl, registration) {
        swUrlRef.current = swUrl;
        if (registration) {
          registrationRef.current = registration;
          if (registration.waiting && navigator.serviceWorker.controller) {
            setNeedRefresh(true);
          }
          // Check immediately whenever the app opens.
          void checkForUpdates(true);
        }
      },
      onRegisterError() {
        // Keep app running normally if SW registration fails in restricted contexts.
      },
    });

    updateSwFnRef.current = updateSW;

    // Also inspect any existing registration immediately in case an update is already waiting.
    void navigator.serviceWorker
      .getRegistration()
      .then((existing) => {
        if (!existing) return;
        registrationRef.current = existing;
        if (existing.waiting && navigator.serviceWorker.controller) {
          setNeedRefresh(true);
        }
        existing.addEventListener('updatefound', () => {
          const installing = existing.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              setNeedRefresh(true);
            }
          });
        });
      })
      .catch(() => undefined);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdates(false);
      }
    };

    const handleFocus = () => {
      void checkForUpdates(false);
    };

    const handleOnline = () => {
      void checkForUpdates(true);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    const intervalId = window.setInterval(() => {
      void checkForUpdates(false);
    }, UPDATE_CHECK_INTERVAL_MS);

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      window.clearInterval(intervalId);
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };
  }, [checkForUpdates, safeReload]);

  const applyUpdate = useCallback(async () => {
    setIsUpdating(true);
    userTriggeredReloadRef.current = true;

    const reg =
      registrationRef.current ||
      ('serviceWorker' in navigator
        ? await navigator.serviceWorker.getRegistration().catch(() => null)
        : null);

    try {
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      if (updateSwFnRef.current) {
        await updateSwFnRef.current(true);
      }
    } catch {
      // Fall through to safe fallback reload below.
    }

    // Fallback in case the waiting worker already activated externally or controllerchange did not fire.
    fallbackTimerRef.current = window.setTimeout(() => {
      safeReload();
    }, 2500);
  }, [safeReload]);

  const dismissUpdate = useCallback(() => {
    setNeedRefresh(false);
  }, []);

  return {
    needRefresh,
    isUpdating,
    applyUpdate,
    dismissUpdate,
    checkForUpdates,
  };
}

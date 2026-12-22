'use client';

import { useEffect } from 'react';
import { keepNotificationsCurrent } from '@/data/api';

/** At most once a minute: the check reads two small API answers. */
const MIN_GAP_MS = 60_000;

/**
 * Renders nothing. When the app opens or comes back to the screen, it makes sure the server still
 * holds this browser's current notification address, for a device that turned notifications on
 * here (iPhones change or drop it without telling the page). It never asks the person anything.
 */
export function NotificationsKeeper() {
  useEffect(() => {
    let last = 0;
    const check = () => {
      if (Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      void keepNotificationsCurrent();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
    };
  }, []);
  return null;
}

'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { watchInstallPrompt } from '@/lib/install';
import { workerRegistration } from '@/lib/push-client';

let checkedFirstPage = false;
const STARTED = 'dashlamp-app-started';

/**
 * Renders nothing. Three small jobs that make the web app behave like an app on a phone:
 *
 * 1. Back goes to the Queue. If this page is the first app page this tab or launch has shown (opened
 *    from a notification or a link), the Queue is put underneath it, so the Back button returns to
 *    the Queue instead of leaving the app.
 * 2. Keeps the browser's one-tap install offer for the Settings page.
 * 3. Registers the worker once per page load (Chrome offers to install an app that has one) and
 *    asks it to update on load and each time the app returns to the screen.
 */
export function AppKeeper() {
  const router = useRouter();
  const pathname = usePathname() ?? '/app';
  /** Where the person was going, while the Queue is being put underneath it. */
  const pending = useRef<string | null>(null);

  useEffect(() => {
    watchInstallPrompt();
    if (!('serviceWorker' in navigator && window.isSecureContext)) return;
    // The worker holds the notification options, and a browser checks for a new one only about once a
    // day on its own. Ask on load and whenever the app comes back to the screen; the new worker takes
    // over at once (skipWaiting and clients.claim in sw.js) without closing this page.
    const check = () => {
      void workerRegistration()
        .then((reg) => reg.update())
        .catch(() => undefined);
    };
    check();
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  useEffect(() => {
    if (checkedFirstPage) return;
    checkedFirstPage = true;
    // The first app page this tab (or this launch of the installed app) has shown. A reload keeps the marker.
    let first = true;
    try {
      first = window.sessionStorage.getItem(STARTED) === null;
      window.sessionStorage.setItem(STARTED, '1');
    } catch {
      first = window.history.length <= 1;
    }
    if (!first || pathname === '/app') return;
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    pending.current = here;
    router.replace('/app');
  }, [pathname, router]);

  // Once the Queue is in place, go forward to the page that was asked for: Back then lands on the Queue.
  useEffect(() => {
    if (pending.current && pathname === '/app') {
      const to = pending.current;
      pending.current = null;
      router.push(to);
    }
  }, [pathname, router]);

  return null;
}

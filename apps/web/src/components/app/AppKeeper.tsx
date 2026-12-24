'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { moveStep, startMove, type Move } from '@/lib/back-to-queue';
import { watchInstallPrompt } from '@/lib/install';
import { workerRegistration } from '@/lib/push-client';

let checkedFirstPage = false;
/** The longest the app stays without input if the move never finishes. */
const MOVE_LIMIT_MS = 8_000;
const STARTED = 'dashlamp-app-started';

/**
 * Renders nothing. Three small jobs that make the web app behave like an app on a phone:
 *
 * 1. Back goes to the Queue. If this page is the first app page this tab or launch has shown (opened
 *    from a notification or a link), the Queue is put underneath it, so the Back button returns to
 *    the Queue instead of leaving the app. `onMoving` is true while that is under way.
 * 2. Keeps the browser's one-tap install offer for the Settings page.
 * 3. Registers the worker once per page load (Chrome offers to install an app that has one) and
 *    asks it to update on load and each time the app returns to the screen.
 */
export function AppKeeper({ onMoving }: { onMoving: (moving: boolean) => void }) {
  const router = useRouter();
  const pathname = usePathname() ?? '/app';
  /** The move that puts the Queue underneath the page the person was going to (lib/back-to-queue.ts). */
  const move = useRef<Move>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    onMoving(moving);
    if (!moving) return;
    const limit = setTimeout(() => onMoving(false), MOVE_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [moving, onMoving]);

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
    move.current = startMove(first, pathname, `${window.location.pathname}${window.location.search}${window.location.hash}`);
    if (!move.current) return;
    setMoving(true);
    router.replace('/app');
  }, [pathname, router]);

  // Once the Queue is in place, go forward to the page that was asked for: Back then lands on the Queue.
  useEffect(() => {
    const next = moveStep(move.current, pathname);
    move.current = next.move;
    if (next.push) router.push(next.push);
    if (!next.move) setMoving(false);
  }, [pathname, router]);

  return null;
}

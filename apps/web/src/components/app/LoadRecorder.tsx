'use client';

import { useEffect } from 'react';
import { buildRecord, isSlow, keepSlowLoad, type Entry } from '@/lib/slow-load';

/** How long after the load to go on waiting for the first data before giving up. */
const GIVE_UP_MS = 60_000;

/** Once per page load, not per visit inside the app. */
let done = false;

/**
 * Renders nothing. Looks at the browser's timings once the load has settled, and keeps them if the
 * load was slow (src/lib/slow-load.ts). A person who gives up and leaves is recorded too.
 */
export function LoadRecorder({ expectsData = true }: { expectsData?: boolean }) {
  useEffect(() => {
    if (done || typeof performance === 'undefined' || !performance.getEntriesByType) return;
    const at = Math.round(performance.timeOrigin);
    const path = window.location.pathname;
    // Reached by moving around inside the site: the timings belong to the page first loaded, not this one.
    const loaded = performance.getEntriesByType('navigation')[0]?.name;
    if (loaded && new URL(loaded).pathname !== path) return;
    let hidden = document.visibilityState === 'hidden' || performance.getEntriesByType('visibility-state').some((e) => e.name === 'hidden');
    let timer: ReturnType<typeof setTimeout> | undefined;

    const look = (leaving: boolean) => {
      if (done) return;
      const entries = ['navigation', 'paint', 'resource'].flatMap((t) => performance.getEntriesByType(t)) as unknown as Entry[];
      const record = buildRecord({ entries, path, at, now: performance.now(), hidden });
      const settled = document.readyState === 'complete' && (!expectsData || record.firstData !== undefined);
      if (!settled && !leaving && record.waited < GIVE_UP_MS) {
        timer = setTimeout(() => look(false), 1000);
        return;
      }
      done = true;
      if (isSlow(record, expectsData)) keepSlowLoad(record);
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      // Leaving while still waiting is the case most worth keeping.
      look(true);
      hidden = true;
    };
    document.addEventListener('visibilitychange', onVisibility);
    timer = setTimeout(() => look(false), 1000);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [expectsData]);
  return null;
}

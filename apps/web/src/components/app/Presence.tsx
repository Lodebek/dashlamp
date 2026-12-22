'use client';

import { useEffect } from 'react';
import { postLooking } from '@/data/api';
import { startPresence } from '@/lib/presence';

/**
 * While the signed-in app is on screen and being used, tells the server so, so the PC checks for
 * news every two seconds instead of every ten (src/lib/presence.ts). Renders nothing.
 */
export function Presence({ active }: { active: boolean }) {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const p = startPresence(
      { now: Date.now, visible: () => document.visibilityState === 'visible', send: postLooking },
      (fn, ms) => {
        const id = setInterval(fn, ms);
        return () => clearInterval(id);
      },
    );
    const touch = () => p.touch();
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'visibilitychange'] as const;
    for (const e of events) document.addEventListener(e, touch, { passive: true, capture: true });
    return () => {
      for (const e of events) document.removeEventListener(e, touch, { capture: true });
      p.stop();
    };
  }, [active]);
  return null;
}

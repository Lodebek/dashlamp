'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { createReadTimer } from '@/lib/read-timer';

/**
 * Calls onRead once the sentinel (placed after the last conversation turn) has been fully on
 * screen, with the page visible, for five unbroken seconds (see src/lib/read-timer.ts). Opening
 * the page, scrolling past, or leaving early clears nothing. Does nothing unless `eligible`.
 */
export function useReadOnScreen({
  endRef,
  eligible,
  keyOf,
  onRead,
}: {
  endRef: RefObject<HTMLElement | null>;
  eligible: boolean;
  /** What would be marked (session and finish); a new one starts the five seconds over. */
  keyOf: string;
  onRead: () => void;
}) {
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;

  useEffect(() => {
    const el = endRef.current;
    if (!eligible || !el || typeof IntersectionObserver === 'undefined') return;
    let onScreen = false;
    const timer = createReadTimer({ onElapsed: () => onReadRef.current() });
    const push = () =>
      timer.update({ endOnScreen: onScreen, pageVisible: document.visibilityState === 'visible', eligible: true, key: keyOf });
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        onScreen = last.isIntersecting && last.intersectionRatio >= 0.99;
        push();
      },
      { threshold: [0, 0.5, 1] },
    );
    io.observe(el);
    document.addEventListener('visibilitychange', push);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', push);
      timer.dispose();
    };
  }, [endRef, eligible, keyOf]);
}

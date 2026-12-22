'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { UnixSeconds } from './core';

/**
 * One shared ticking clock for every timer on the page, so twenty "waiting 4 min" labels do
 * not each start their own interval. Ticks every 15 s, which is plenty for minute precision.
 */
const listeners = new Set<() => void>();
let current = Math.floor(Date.now() / 1000);
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    current = Math.floor(Date.now() / 1000);
    timer = setInterval(() => {
      current = Math.floor(Date.now() / 1000);
      listeners.forEach((l) => l());
    }, 15_000);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Current time in seconds. Returns 0 while hydrating, so server and client markup match. */
export function useNow(): UnixSeconds {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => 0,
  );
}

/** False on the server and during hydration, true afterwards. */
export function useMounted(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}
const noopSubscribe = () => () => {};

/** Seconds-precision clock for short-lived displays such as "Updated 12 s ago". */
export function useNowFast(intervalMs = 1000): UnixSeconds {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

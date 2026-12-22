'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { counterOn, onChange } from './change-signal';
import { readOrder } from './read-order';

export interface Resource<T> {
  data: T | null;
  error: string | null;
  /** True only for the first load; refreshes keep showing the previous data. */
  loading: boolean;
  reload: () => Promise<void>;
  setData: (updater: (prev: T | null) => T | null) => void;
}

/**
 * Loads data through one of the functions in src/data/api.ts and optionally keeps it fresh.
 * Polling stops while the tab is hidden (no timer, no requests, so a forgotten tab does not keep
 * the hosted backend awake) and resumes, with an immediate refresh, when it is visible again.
 * Pass `pollMs: undefined` to stop polling (for example while signed out).
 *
 * "Polling" reads the data only when it may have changed. While the account's change counter is
 * usable (src/lib/change-signal.ts), a read happens when the counter moves, and after a failed
 * read; the timer otherwise does nothing, so a visible tab does not keep the database awake. When
 * the counter is not usable, every tick reads, as before.
 */
export function useResource<T>(load: () => Promise<T>, opts: { pollMs?: number; key?: string } = {}): Resource<T> {
  const [data, setDataState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  /** The last read failed, or a change was announced while one was running: read again at the next tick. */
  const owed = useRef(false);
  /** Two reads can overlap; an earlier one that answers last must not put older data back. */
  const order = useRef(readOrder());

  const reload = useCallback(async () => {
    owed.current = false;
    const id = order.current.begin();
    try {
      const next = await loadRef.current();
      if (!order.current.accept(id)) return;
      setDataState(next);
      setError(null);
    } catch (e) {
      if (!order.current.accept(id)) return;
      owed.current = true;
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload, opts.key]);

  useEffect(() => {
    const pollMs = opts.pollMs;
    if (!pollMs) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null) {
        timer = setInterval(() => {
          if (!counterOn() || owed.current) void reload();
        }, pollMs);
      }
    };
    const off = onChange(() => {
      if (document.visibilityState === 'visible') void reload();
      else owed.current = true;
    });
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void reload();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      off();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [opts.pollMs, reload]);

  const setData = useCallback((updater: (prev: T | null) => T | null) => setDataState(updater), []);

  return { data, error, loading, reload, setData };
}

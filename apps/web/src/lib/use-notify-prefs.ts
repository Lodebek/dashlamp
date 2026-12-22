'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getNotifyPrefs, saveNotifyPrefs } from '@/data/api';
import type { NotifyPrefs } from '@/data/types';
import { useToast } from '@/components/ui/Toast';
import { DEFAULT_PREFS } from './notify-prefs';

export type PrefsStatus = 'loading' | 'ready' | 'unpaired' | 'error';

export interface NotifyPrefsControl {
  status: PrefsStatus;
  prefs: NotifyPrefs;
  /** True while a save is on its way. */
  saving: boolean;
  /** When the last save came back (milliseconds), for a short "Saved". Null until one has. */
  savedAt: number | null;
  /** Applies a change on screen at once and saves it; the last change wins. A failed save puts the last good state back and says why. */
  change: (update: (p: NotifyPrefs) => NotifyPrefs) => void;
}

/**
 * This phone's notification choices, read from and saved to the server. It works whether or not
 * push is set up on the server: the choices are stored either way.
 */
export function useNotifyPrefs(): NotifyPrefsControl {
  const [status, setStatus] = useState<PrefsStatus>('loading');
  const [prefs, setPrefs] = useState<NotifyPrefs>(DEFAULT_PREFS);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const toast = useToast();
  const current = useRef(prefs);
  const lastGood = useRef(prefs);
  const seq = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    getNotifyPrefs()
      .then((v) => {
        if (!alive.current) return;
        current.current = lastGood.current = v.prefs;
        setPrefs(v.prefs);
        setStatus(v.paired ? 'ready' : 'unpaired');
      })
      .catch(() => alive.current && setStatus('error'));
    return () => {
      alive.current = false;
    };
  }, []);

  const change = useCallback(
    (update: (p: NotifyPrefs) => NotifyPrefs) => {
      const next = update(current.current);
      if (next === current.current) return;
      current.current = next;
      setPrefs(next);
      const mine = ++seq.current;
      setSaving(true);
      saveNotifyPrefs(next)
        .then((stored) => {
          lastGood.current = stored;
          if (!alive.current || mine !== seq.current) return;
          current.current = stored;
          setPrefs(stored);
          setSavedAt(Date.now());
        })
        .catch((e: unknown) => {
          if (!alive.current || mine !== seq.current) return;
          current.current = lastGood.current;
          setPrefs(lastGood.current);
          toast({ title: 'Could not save that', description: e instanceof Error ? e.message : undefined, tone: 'error' });
        })
        .finally(() => {
          if (alive.current && mine === seq.current) setSaving(false);
        });
    },
    [toast],
  );

  return { status, prefs, saving, savedAt, change };
}

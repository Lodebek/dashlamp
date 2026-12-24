'use client';

/** "Preview files automatically", kept on this device. On unless it was turned off. */
import { useCallback, useEffect, useState } from 'react';
import { BRAND } from './brand';

export const PREVIEW_KEY = `${BRAND.storagePrefix}-preview-files`;

export function readPreviewPref(): boolean {
  try {
    return localStorage.getItem(PREVIEW_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function usePreviewPref(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true);
  useEffect(() => setOn(readPreviewPref()), []);
  const change = useCallback((next: boolean) => {
    setOn(next);
    try {
      if (next) localStorage.removeItem(PREVIEW_KEY);
      else localStorage.setItem(PREVIEW_KEY, 'off');
    } catch {
      // Storage is blocked: the choice lasts as long as this page.
    }
  }, []);
  return [on, change];
}

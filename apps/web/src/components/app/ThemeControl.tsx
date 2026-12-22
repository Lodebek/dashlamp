'use client';

import { useEffect, useState } from 'react';
import { BRAND } from '@/lib/brand';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

export type ThemeChoice = 'system' | 'light' | 'dark';
export const THEME_KEY = `${BRAND.storagePrefix}-theme`;

/** Runs before first paint (see the root layout) so a chosen theme never flashes. */
export const themeInitScript = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t)}}catch(e){}})();`;

export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === 'system') {
    root.removeAttribute('data-theme');
    localStorage.removeItem(THEME_KEY);
  } else {
    root.setAttribute('data-theme', choice);
    localStorage.setItem(THEME_KEY, choice);
  }
}

export function ThemeControl({ fullWidth = true, showLabel = false, compact = false }: { fullWidth?: boolean; showLabel?: boolean; compact?: boolean }) {
  const [choice, setChoice] = useState<ThemeChoice>('system');
  useEffect(() => {
    const t = document.documentElement.getAttribute('data-theme');
    setChoice(t === 'light' || t === 'dark' ? t : 'system');
  }, []);
  return (
    <SegmentedControl<ThemeChoice>
      label="Appearance"
      hideLabel={!showLabel}
      size="sm"
      fullWidth={fullWidth}
      value={choice}
      onChange={(v) => {
        setChoice(v);
        applyTheme(v);
      }}
      options={[
        { value: 'system', label: 'Auto', icon: compact ? undefined : 'pc', srLabel: '(follow system setting)' },
        { value: 'light', label: 'Light', icon: compact ? undefined : 'sun' },
        { value: 'dark', label: 'Dark', icon: compact ? undefined : 'moon' },
      ]}
    />
  );
}

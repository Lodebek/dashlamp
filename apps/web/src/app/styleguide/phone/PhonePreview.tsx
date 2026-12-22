'use client';

import { useEffect, useState } from 'react';
import { applyTheme, THEME_KEY } from '@/components/app/ThemeControl';

interface FrameSize {
  label: string;
  w: number;
  h: number;
}

const PHONE: FrameSize = { label: '390', w: 390, h: 844 };
const SIZES: FrameSize[] = [
  { label: '320', w: 320, h: 640 },
  { label: '360', w: 360, h: 740 },
  PHONE,
  { label: '430', w: 430, h: 932 },
  { label: 'Tablet', w: 820, h: 1180 },
];

/**
 * Frames a same-origin route at phone sizes. The theme is shared through localStorage, so
 * switching it here reloads the frame in that theme. Usage: /styleguide/phone?src=/app&w=390
 */
export function PhonePreview() {
  const [src, setSrc] = useState('/app');
  const [size, setSize] = useState<FrameSize>(PHONE);
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system');
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const s = q.get('src');
    if (s && s.startsWith('/') && !s.startsWith('//')) setSrc(s);
    const w = Number(q.get('w'));
    const match = SIZES.find((x) => x.w === w);
    if (match) setSize(match);
    const t = q.get('theme');
    if (t === 'light' || t === 'dark' || t === 'system') {
      setTheme(t);
      applyTheme(t);
    } else {
      const saved = localStorage.getItem(THEME_KEY);
      setTheme(saved === 'light' || saved === 'dark' ? saved : 'system');
    }
  }, []);

  function pickTheme(t: 'system' | 'light' | 'dark') {
    setTheme(t);
    applyTheme(t);
    setNonce((n) => n + 1);
  }

  return (
    <div className="min-h-dvh bg-surface-3 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2">
          Route
          <input
            className="h-9 w-64 rounded-lg border border-line-strong bg-surface px-2 font-mono text-sm"
            value={src}
            onChange={(e) => setSrc(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && setNonce((n) => n + 1)}
          />
        </label>
        {SIZES.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => setSize(s)}
            aria-pressed={size.label === s.label}
            className="h-9 rounded-lg border border-line-strong px-3 aria-pressed:bg-accent aria-pressed:text-accent-ink"
          >
            {s.label}
          </button>
        ))}
        {(['system', 'light', 'dark'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => pickTheme(t)}
            aria-pressed={theme === t}
            className="h-9 rounded-lg border border-line-strong px-3 capitalize aria-pressed:bg-accent aria-pressed:text-accent-ink"
          >
            {t}
          </button>
        ))}
      </div>
      <iframe
        key={`${src}|${nonce}`}
        title={`Preview of ${src}`}
        src={src}
        width={size.w}
        height={size.h}
        className="rounded-[28px] border-8 border-ink bg-canvas shadow-raised"
        style={{ width: size.w + 16, height: size.h + 16 }}
      />
    </div>
  );
}

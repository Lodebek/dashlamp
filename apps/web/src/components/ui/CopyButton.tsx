'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { Icon } from './icons';

export interface CopyButtonProps {
  text: string;
  /** What is being copied, e.g. "command". Read as "Copy command". */
  what?: string;
  className?: string;
  /** Show the word "Copy" next to the icon. */
  showLabel?: boolean;
}

export function CopyButton({ text, what = 'text', className, showLabel }: CopyButtonProps) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : `Copy ${what}`;
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={showLabel ? undefined : label}
      title={label}
      className={cn(
        'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl text-sm font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink',
        showLabel ? 'px-3' : 'w-11',
        className,
      )}
    >
      <Icon name={state === 'copied' ? 'check' : 'copy'} size={18} className={state === 'copied' ? 'text-green-strong' : undefined} />
      {showLabel ? <span>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}</span> : null}
      <span className="sr-only" aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : ''}
      </span>
    </button>
  );
}

'use client';

import type { UnixSeconds } from '@/lib/core';
import { cn } from '@/lib/cn';
import { formatDuration, formatFull, toIso } from '@/lib/time';
import { useNow } from '@/lib/use-now';
import { Icon } from './icons';

export interface TimerProps {
  since: UnixSeconds;
  /** "waiting" gives "waiting 4 min". */
  prefix?: string;
  /** Emphasise waits longer than this many minutes. */
  urgentAfterMin?: number;
  showIcon?: boolean;
  className?: string;
}

/** A live "waiting 4 min" label. Shares one clock with every other timer on the page. */
export function Timer({ since, prefix = 'waiting', urgentAfterMin, showIcon = true, className }: TimerProps) {
  const now = useNow();
  const elapsed = now ? now - since : 0;
  const text = !now ? '\u00a0' : elapsed < 45 ? 'just now' : `${prefix} ${formatDuration(elapsed)}`.trim();
  const urgent = urgentAfterMin !== undefined && now > 0 && elapsed > urgentAfterMin * 60;
  return (
    <span className={cn('tabular inline-flex items-center gap-1 text-sm', urgent ? 'font-semibold text-amber-strong' : 'text-ink-2', className)}>
      {showIcon ? <Icon name="clock" size={15} /> : null}
      <time dateTime={toIso(since)} title={formatFull(since)}>
        {text}
      </time>
    </span>
  );
}

import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import type { Tone } from '@/lib/status';
import { StatusDot } from './Badge';
import { Icon } from './icons';

export type DeviceKindUi = 'pc' | 'phone' | 'tablet';

export interface DeviceChipProps {
  kind: DeviceKindUi;
  name: string;
  /** Second line, e.g. "Windows · last seen 2 min ago". */
  meta?: ReactNode;
  /** A dot before the meta line. Always paired with words in meta. */
  statusTone?: Tone;
  thisDevice?: boolean;
  /** Compact inline pill, for headers and inline mentions. */
  inline?: boolean;
  muted?: boolean;
  className?: string;
}

export function DeviceChip({ kind, name, meta, statusTone, thisDevice, inline, muted, className }: DeviceChipProps) {
  if (inline) {
    return (
      <span
        className={cn(
          'inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-sm font-medium text-ink',
          className,
        )}
      >
        <Icon name={kind} size={16} className="shrink-0 text-ink-2" />
        <span className="truncate">{name}</span>
        {statusTone ? <StatusDot tone={statusTone} /> : null}
      </span>
    );
  }
  return (
    <div className={cn('flex min-w-0 items-center gap-3', muted && 'opacity-70', className)}>
      <span
        className={cn(
          'flex size-11 shrink-0 items-center justify-center rounded-xl border border-line',
          thisDevice ? 'bg-accent-soft text-accent-strong' : 'bg-surface-2 text-ink-2',
        )}
      >
        <Icon name={kind} size={22} />
      </span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 font-semibold text-ink">
          <span className="wrap-anywhere">{name}</span>
          {thisDevice ? (
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent-strong">This device</span>
          ) : null}
        </p>
        {meta ? (
          <p className="mt-0.5 flex items-center gap-1.5 text-sm text-ink-2">
            {statusTone ? <StatusDot tone={statusTone} /> : null}
            <span className="min-w-0">{meta}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

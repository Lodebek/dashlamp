import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import type { Tone } from '@/lib/status';
import { Icon, type IconName } from './icons';

const ring: Record<Tone, string> = {
  green: 'bg-green-soft text-green-strong',
  amber: 'bg-amber-soft text-amber-strong',
  red: 'bg-red-soft text-red-strong',
  blue: 'bg-blue-soft text-blue-strong',
  neutral: 'bg-surface-2 text-ink-2',
  accent: 'bg-accent-soft text-accent-strong',
};

export interface EmptyStateProps {
  icon: IconName;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  tone?: Tone;
  className?: string;
  compact?: boolean;
}

export function EmptyState({ icon, title, children, action, tone = 'neutral', className, compact }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center rounded-2xl border border-dashed border-line-strong/40 text-center',
        compact ? 'px-4 py-6' : 'px-5 py-10 sm:py-12',
        className,
      )}
    >
      <span className={cn('flex size-12 items-center justify-center rounded-2xl', ring[tone])}>
        <Icon name={icon} size={24} />
      </span>
      <h3 className="mt-4 text-base font-semibold text-ink">{title}</h3>
      {children ? <div className="mt-1.5 max-w-sm text-sm text-ink-2">{children}</div> : null}
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './icons';
import { Spinner } from './Spinner';

export type BannerTone = 'info' | 'warn' | 'error' | 'success' | 'neutral';

const tones: Record<BannerTone, { box: string; icon: IconName; iconColor: string }> = {
  info: { box: 'bg-accent-soft border-accent/25', icon: 'info', iconColor: 'text-accent-strong' },
  warn: { box: 'bg-amber-soft border-amber-line/50', icon: 'alert', iconColor: 'text-amber-strong' },
  error: { box: 'bg-red-soft border-red/35', icon: 'xCircle', iconColor: 'text-red-strong' },
  success: { box: 'bg-green-soft border-green/30', icon: 'checkCircle', iconColor: 'text-green-strong' },
  neutral: { box: 'bg-surface-2 border-line', icon: 'info', iconColor: 'text-ink-2' },
};

export interface BannerProps {
  tone?: BannerTone;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
  /** Show a spinner instead of the icon, for "waking up" states. */
  busy?: boolean;
  className?: string;
  /** Errors interrupt screen readers; everything else waits politely. */
  live?: boolean;
}

export function Banner({ tone = 'info', title, children, action, icon, busy, className, live }: BannerProps) {
  const t = tones[tone];
  return (
    <div
      role={live ? (tone === 'error' ? 'alert' : 'status') : undefined}
      className={cn('flex gap-3 rounded-2xl border p-3.5 sm:p-4', t.box, className)}
    >
      <span className={cn('mt-0.5 shrink-0', t.iconColor)}>
        {busy ? <Spinner size={20} /> : <Icon name={icon ?? t.icon} size={20} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">{title}</p>
        {children ? <div className="mt-1 text-sm text-ink-2 [&_code]:wrap-anywhere">{children}</div> : null}
        {action ? <div className="mt-3 flex flex-wrap gap-2">{action}</div> : null}
      </div>
    </div>
  );
}

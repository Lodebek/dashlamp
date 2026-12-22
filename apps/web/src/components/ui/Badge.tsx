import type { ReactNode } from 'react';
import type { SessionStatus } from '@/lib/core';
import { cn } from '@/lib/cn';
import { STATUS, type Tone } from '@/lib/status';
import { Icon, type IconName } from './icons';

const toneClasses: Record<Tone, string> = {
  amber: 'bg-amber-soft text-amber-strong ring-amber-line/40',
  green: 'bg-green-soft text-green-strong ring-green/25',
  red: 'bg-red-soft text-red-strong ring-red/30',
  blue: 'bg-blue-soft text-blue-strong ring-blue/30',
  neutral: 'bg-surface-2 text-ink-2 ring-line-strong/25',
  accent: 'bg-accent-soft text-accent-strong ring-accent/25',
};

export interface BadgeProps {
  tone?: Tone;
  icon?: IconName;
  children: ReactNode;
  className?: string;
  /** Solid fill, for the one most important badge on a screen. */
  solid?: boolean;
}

export function Badge({ tone = 'neutral', icon, children, className, solid }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold leading-none ring-1 ring-inset',
        solid && tone === 'amber' ? 'bg-amber text-amber-ink ring-transparent' : toneClasses[tone],
        className,
      )}
    >
      {icon ? <Icon name={icon} size={14} strokeWidth={2} /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Session status: colour, icon and words together, never colour alone. */
export function StatusPill({ status, className, solid }: { status: SessionStatus; className?: string; solid?: boolean }) {
  const meta = STATUS[status];
  return (
    <Badge tone={meta.tone} icon={meta.icon} className={className} solid={solid}>
      {meta.label}
    </Badge>
  );
}

/** A small round marker for lists, paired with text elsewhere in the row. */
export function StatusDot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  const bg: Record<Tone, string> = {
    amber: 'bg-amber',
    green: 'bg-green',
    red: 'bg-red',
    blue: 'bg-blue',
    neutral: 'bg-line-strong',
    accent: 'bg-accent',
  };
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block size-2.5 shrink-0 rounded-full', bg[tone], pulse && 'motion-safe:animate-soft-pulse')}
    />
  );
}

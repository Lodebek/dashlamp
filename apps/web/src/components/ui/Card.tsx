import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import type { Tone } from '@/lib/status';

const edge: Record<Tone, string> = {
  amber: 'before:bg-amber',
  green: 'before:bg-green',
  red: 'before:bg-red',
  blue: 'before:bg-blue',
  neutral: 'before:bg-line-strong/50',
  accent: 'before:bg-accent',
};

export interface CardProps extends HTMLAttributes<HTMLElement> {
  /** A coloured bar on the leading edge, for status. The card also needs a text label for it. */
  edgeTone?: Tone;
  padded?: boolean;
  as?: 'div' | 'section' | 'article' | 'li';
}

export function Card({ edgeTone, padded = true, as: Tag = 'div', className, children, ...rest }: CardProps) {
  return (
    <Tag
      className={cn(
        'relative rounded-2xl border border-line bg-surface shadow-card',
        padded && 'p-4 sm:p-5',
        edgeTone &&
          cn(
            'overflow-hidden before:absolute before:inset-y-0 before:left-0 before:w-1 before:content-[""]',
            edge[edgeTone],
          ),
        className,
      )}
      {...rest}
    >
      {children}
    </Tag>
  );
}

export function CardHeader({ title, description, action, id }: { title: ReactNode; description?: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 id={id} className="text-base font-semibold text-ink">
          {title}
        </h3>
        {description ? <p className="mt-0.5 text-sm text-ink-2">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/** Section heading used on every app page, with an optional count. */
export function SectionHeading({ children, count, id, action }: { children: ReactNode; count?: number; id?: string; action?: ReactNode }) {
  return (
    <div className="mb-2 mt-7 flex items-center justify-between gap-3 first:mt-0">
      <h2 id={id} className="flex items-center gap-2 text-sm font-semibold tracking-wide text-ink-2 uppercase">
        {children}
        {typeof count === 'number' ? (
          <span className="tabular rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-ink-2 normal-case">
            {count}
          </span>
        ) : null}
      </h2>
      {action}
    </div>
  );
}

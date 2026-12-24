'use client';

import Link from 'next/link';
import { useContext, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon } from '@/components/ui/icons';
import { LinkPrefetch } from '@/components/ui/link-prefetch';
import { LogoMark } from './Logo';

export interface PageHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
  /** Match a wide body (max-w-5xl). */
  wide?: boolean;
  /** One-line title and a shorter bar on phones: for pages where the content needs the room. */
  compact?: boolean;
  /** Inside a box on a wider page (the public demo): keep the phone sizes whatever the window's width. */
  framed?: boolean;
}

/**
 * Sticky title bar. On phones it is the top bar (with the safe area for notches); on wider
 * screens it sits at the top of the content column.
 */
export function PageHeader({ title, subtitle, back, actions, wide, compact, framed }: PageHeaderProps) {
  const prefetch = useContext(LinkPrefetch);
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 pt-safe backdrop-blur-md">
      <div
        className={cn(
          'mx-auto flex w-full items-center gap-2 px-gutter',
          framed ? null : 'md:min-h-16 md:px-8 md:py-2',
          compact ? 'min-h-12 py-1' : 'min-h-14 py-2',
          wide ? 'max-w-5xl' : 'max-w-3xl',
        )}
      >
        {back ? (
          <Link
            href={back.href}
            prefetch={prefetch}
            className="-ml-2 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-surface-2 hover:text-ink"
            aria-label={back.label}
            title={back.label}
          >
            <Icon name="arrowLeft" size={22} />
          </Link>
        ) : (
          <Link href="/app" prefetch={prefetch} className="-ml-1 inline-flex size-11 items-center justify-center rounded-xl md:hidden" aria-label="Queue, home">
            <LogoMark size={28} />
          </Link>
        )}
        <div className="min-w-0 flex-1">
          <h1
            className={cn(
              'leading-snug font-semibold tracking-tight text-ink',
              framed ? null : 'md:text-xl',
              compact ? cn('truncate text-base', framed ? null : 'md:line-clamp-2 md:whitespace-normal') : 'line-clamp-2 text-lg',
            )}
          >
            {title}
          </h1>
          {subtitle ? <p className={cn('truncate text-ink-2', compact ? cn('text-xs', framed ? null : 'md:text-sm') : 'text-sm')}>{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
    </header>
  );
}

/** The page's main landmark. Leaves room for the phone tab bar at the bottom. */
export function PageBody({ children, className, wide, noTabBar }: { children: ReactNode; className?: string; wide?: boolean; noTabBar?: boolean }) {
  return (
    <main
      id="main"
      tabIndex={-1}
      className={cn(
        'mx-auto w-full flex-1 px-gutter pt-4 outline-none md:px-8 md:pt-6 md:pb-12',
        wide ? 'max-w-5xl' : 'max-w-3xl',
        noTabBar ? 'pb-6' : 'pb-[calc(6rem+env(safe-area-inset-bottom))]',
        className,
      )}
    >
      {children}
    </main>
  );
}

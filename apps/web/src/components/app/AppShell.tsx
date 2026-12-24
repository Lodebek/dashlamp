'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useContext, useState, type ReactNode } from 'react';
import { dismissFreshNeeded, signInHref, signOut, useAuthState } from '@/data/session';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { Banner } from '@/components/ui/Banner';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/icons';
import { LinkPrefetch } from '@/components/ui/link-prefetch';
import { useAppData } from './AppData';
import { AppKeeper } from './AppKeeper';
import { NotificationsKeeper } from './NotificationsKeeper';
import { LockOffer } from './LockOffer';
import { Logo } from './Logo';
import { ThemeControl } from './ThemeControl';

interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  badge?: number;
  /** Amber badges mean "needs you", red "failed", blue "new results"; neutral ones are just counts. */
  badgeTone?: BadgeTone;
  /** Said to screen readers after the count. */
  badgeNote?: string;
}

type BadgeTone = 'amber' | 'red' | 'blue' | 'neutral';

const COUNT_TONE: Record<BadgeTone, string> = {
  amber: 'bg-amber text-amber-ink',
  red: 'bg-red text-red-ink',
  blue: 'bg-blue text-blue-ink',
  neutral: 'bg-surface-3 text-ink',
};

function isActive(pathname: string, href: string) {
  if (href === '/app') return pathname === '/app' || pathname === '/app/new' || pathname.startsWith('/app/session');
  return pathname.startsWith(href);
}

function Count({ n, tone, className }: { n: number; tone: BadgeTone; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'tabular inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold',
        COUNT_TONE[tone],
        className,
      )}
    >
      {n}
    </span>
  );
}

/** Shown instead of the app when the API says nobody is signed in. Never shows stale data. */
function SignedOut() {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 px-gutter py-10 text-center">
      <Logo />
      <div className="flex max-w-sm flex-col items-center gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Sign in to see your sessions</h1>
        <p className="text-ink-2">
          {BRAND.name} shows what your AI sessions are waiting on, and lets this device answer them. You are not signed in, or your
          sign-in has ended.
        </p>
      </div>
      {/* A full page load, not client routing: sign-in is served outside this app. */}
      <a href={signInHref()} className={buttonClasses('primary', 'lg')}>
        <Icon name="key" size={20} />
        Sign in
      </a>
      <Link href="/demo" prefetch={false} className={buttonClasses('secondary', 'lg')}>
        <Icon name="activity" size={20} />
        Watch the demo
      </Link>
      <Link href="/" className="text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline">
        About {BRAND.name}
      </Link>
    </main>
  );
}

/** A step needed a recent sign-in. Signing in again comes back to this page. */
function FreshSignInBanner() {
  return (
    <div className="mx-auto w-full max-w-3xl px-gutter pt-3 md:px-8">
      <Banner
        tone="warn"
        icon="key"
        live
        title="Sign in again to do that"
        action={
          <>
            <a href={signInHref()} className={buttonClasses('primary', 'sm')}>
              Sign in again
            </a>
            <Button size="sm" variant="ghost" onClick={dismissFreshNeeded}>
              Not now
            </Button>
          </>
        }
      >
        For your safety, pairing devices and changing rules need a sign-in from the last few minutes. Nothing was changed.
      </Banner>
    </div>
  );
}

export function AppShell({ children, pretend }: { children: ReactNode; /** The public demo: which page it is showing; none of the signed-in app's background work runs. */ pretend?: { pathname: string } }) {
  const address = usePathname();
  const pathname = pretend?.pathname ?? address ?? '/app';
  const prefetch = useContext(LinkPrefetch);
  const { attention, queue } = useAppData();
  const lit = attention.needs + attention.failed + attention.fresh;
  const { signedOut, freshNeeded } = useAuthState();
  const proposed = queue?.proposed_decisions ?? 0;
  const setup = queue?.setup;
  /** The Queue is being put under the first page, which will be mounted again: nothing done to it now would last. */
  const [moving, setMoving] = useState(false);

  if (signedOut) return <SignedOut />;

  const items: NavItem[] = [
    {
      href: '/app',
      label: 'Queue',
      icon: 'inbox',
      badge: lit,
      // The most urgent kind sets the colour: needs you, then failed, then new.
      badgeTone: attention.needs > 0 ? 'amber' : attention.failed > 0 ? 'red' : 'blue',
      badgeNote: 'need your attention',
    },
    { href: '/app/rules', label: 'Rules', icon: 'rules', badge: proposed, badgeTone: 'neutral' },
    { href: '/app/devices', label: 'Devices', icon: 'devices' },
    { href: '/app/settings', label: 'Settings', icon: 'settings' },
  ];
  const inSession = pathname.startsWith('/app/session/');

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15.5rem_minmax(0,1fr)]" inert={moving}>
      {pretend ? null : (
        <>
          <NotificationsKeeper />
          <AppKeeper onMoving={setMoving} />
        </>
      )}
      <a
        href="#main"
        className="sr-only-focusable top-2 left-2 z-[60] rounded-xl bg-accent px-4 py-3 font-semibold text-accent-ink"
      >
        Skip to content
      </a>

      {/* Side rail: tablets and desktops */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-surface md:flex">
        <div className="px-5 pt-5 pb-4">
          <Link prefetch={prefetch} href="/app" className="inline-flex rounded-xl p-1 -m-1" aria-label="Queue, home">
            <Logo />
          </Link>
        </div>
        <nav aria-label="Main" className="flex-1 px-3">
          <ul className="flex flex-col gap-1">
            {items.map((it) => {
              const active = isActive(pathname, it.href);
              return (
                <li key={it.href}>
                  <Link prefetch={prefetch}
                    href={it.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex h-11 items-center gap-3 rounded-xl px-3 text-[0.9375rem] font-medium transition-colors',
                      active ? 'bg-accent-soft text-accent-strong' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                    )}
                  >
                    <Icon name={it.icon} size={20} />
                    <span className="flex-1">{it.label}</span>
                    {it.badge ? (
                      <>
                        <Count n={it.badge} tone={it.badgeTone ?? 'neutral'} />
                        <span className="sr-only">
                          {it.badgeNote ? `${it.badge} ${it.badgeNote}` : `${it.badge} to approve`}
                        </span>
                      </>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
          {setup && setup.done < setup.total ? (
            <Link prefetch={prefetch}
              href="/app/setup"
              aria-current={pathname.startsWith('/app/setup') ? 'page' : undefined}
              className={cn(
                'mt-4 block rounded-xl border border-line p-3 transition-colors hover:bg-surface-2',
                pathname.startsWith('/app/setup') && 'border-accent/40 bg-accent-soft',
              )}
            >
              <span className="flex items-center justify-between text-sm font-medium text-ink">
                <span className="flex items-center gap-2">
                  <Icon name="setup" size={18} className="text-ink-2" /> Finish setup
                </span>
                <span className="tabular text-ink-2">
                  {setup.done} of {setup.total}
                </span>
              </span>
              <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                <span className="block h-full rounded-full bg-accent" style={{ width: `${(setup.done / setup.total) * 100}%` }} />
              </span>
            </Link>
          ) : (
            <Link prefetch={prefetch}
              href="/app/setup"
              aria-current={pathname.startsWith('/app/setup') ? 'page' : undefined}
              className={cn(
                'mt-1 flex h-11 items-center gap-3 rounded-xl px-3 text-[0.9375rem] font-medium transition-colors',
                pathname.startsWith('/app/setup') ? 'bg-accent-soft text-accent-strong' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
              )}
            >
              <Icon name="setup" size={20} />
              Setup
            </Link>
          )}
        </nav>
        <div className="flex flex-col gap-3 border-t border-line p-4">
          <ThemeControl compact />
          <Link prefetch={prefetch} href="/" className="text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline">
            About and live demo
          </Link>
          <button
            type="button"
            onClick={() => void signOut()}
            className="self-start text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline"
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className={cn('flex min-h-dvh min-w-0 flex-col', inSession && 'max-lg:h-dvh max-lg:min-h-0 max-lg:overflow-hidden')}>
        {freshNeeded ? <FreshSignInBanner /> : null}
        {!inSession && !pretend ? <LockOffer /> : null}
        {children}
      </div>

      {/* Bottom tab bar: phones. Hidden on a session, where the reply controls take its place. */}
      {!inSession ? (
        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-canvas pb-safe md:hidden"
        >
          <ul className="mx-auto grid max-w-lg grid-cols-4">
            {items.map((it) => {
              const active = isActive(pathname, it.href);
              return (
                <li key={it.href}>
                  <Link prefetch={prefetch}
                    href={it.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'relative flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium transition-colors',
                      active ? 'text-accent-strong' : 'text-ink-2 hover:text-ink',
                    )}
                  >
                    <span
                      className={cn(
                        'relative flex h-8 w-14 items-center justify-center rounded-full transition-colors',
                        active && 'bg-accent-soft',
                      )}
                    >
                      <Icon name={it.icon} size={22} strokeWidth={active ? 2 : 1.75} />
                      {it.badge ? (
                        <Count n={it.badge} tone={it.badgeTone ?? 'neutral'} className="absolute -top-1 right-0.5 ring-2 ring-canvas" />
                      ) : null}
                    </span>
                    <span>{it.label}</span>
                    {it.badge ? (
                      <span className="sr-only">
                        {it.badgeNote ? `, ${it.badge} ${it.badgeNote}` : `, ${it.badge} to approve`}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '@/components/app/Logo';
import { GuidedDemo } from '@/components/demo/GuidedDemo';
import { ButtonLink } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/icons';
import { BRAND } from '@/lib/brand';

// Statically rendered at build time. This page makes no calls to any backend.
export const dynamic = 'force-static';

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-canvas">
      <a href="#main" className="sr-only-focusable top-2 left-2 z-50 rounded-xl bg-accent px-4 py-3 font-semibold text-accent-ink">
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b border-line/70 bg-canvas/85 pt-safe backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-gutter sm:px-6">
          <Link href="/" className="-m-1 rounded-xl p-1" aria-label={`${BRAND.name}, home`}>
            <Logo />
          </Link>
          <nav aria-label="Page" className="flex items-center gap-1">
            <a href="#demo" className="hidden h-11 items-center rounded-xl px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink sm:inline-flex">
              Demo
            </a>
            <a href="#security" className="hidden h-11 items-center rounded-xl px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink sm:inline-flex">
              Security
            </a>
            <ButtonLink href="/app" size="sm" variant="secondary">
              Open the app
            </ButtonLink>
          </nav>
        </div>
      </header>

      <main id="main">
        {/* Hero */}
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-gutter pt-10 pb-14 sm:px-6 md:pt-16 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-14 lg:pb-20">
          <div>
            <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-sm font-medium text-ink-2">
              <span className="size-2 rounded-full bg-amber" aria-hidden="true" />
              For developers who run AI coding agents
            </p>
            <h1 className="text-[2rem] leading-[1.1] font-bold tracking-tight text-balance text-ink sm:text-5xl lg:text-[3.25rem]">
              Your AI agents are waiting on you. You&apos;re not at your desk.
            </h1>
            <p className="mt-5 max-w-xl text-lg text-pretty text-ink-2">
              {BRAND.name} shows which session needs you, and lets you reply, allow or deny from your phone. Every answer is signed on your
              phone and checked on your PC before an agent sees it.
            </p>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row">
              <ButtonLink href="#demo" variant="primary" size="lg" iconRight="arrowRight">
                Try it: 3 steps, no sign-in
              </ButtonLink>
              <ButtonLink href="/app/setup" variant="secondary" size="lg">
                Set it up
              </ButtonLink>
            </div>
            <p className="mt-4 text-sm text-ink-2">Needs one small program on your PC. Works with Claude Code first.</p>
          </div>
          <HeroQueue />
        </section>

        {/* How it works */}
        <section aria-labelledby="how-h" className="border-y border-line bg-surface">
          <div className="mx-auto max-w-6xl px-gutter py-12 sm:px-6 md:py-16">
            <h2 id="how-h" className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              How it works
            </h2>
            <ol className="mt-8 grid gap-6 md:grid-cols-3">
              <Point n={1} icon="pc" title="Work at your desk as usual">
                Start as many sessions as you like. While you&apos;re there, nothing changes and nothing leaves your PC.
              </Point>
              <Point n={2} icon="phone" title="Walk away">
                When a session stops to ask, your phone shows which one, what it said and how long it has waited.
              </Point>
              <Point n={3} icon="send" title="Answer in seconds">
                Type a reply, allow or deny, or pick an answer. The session at your desk carries on.
              </Point>
            </ol>
          </div>
        </section>

        {/* Demo */}
        <section id="demo" aria-labelledby="demo-h" className="mx-auto max-w-6xl scroll-mt-20 px-gutter py-12 sm:px-6 md:py-16">
          <div className="mb-6 max-w-2xl">
            <h2 id="demo-h" className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              Try it in three steps
            </h2>
            <p className="mt-2 text-ink-2">A pretend desk on one side, a phone on the other. It runs entirely in this page.</p>
          </div>
          <GuidedDemo />
        </section>

        {/* Security */}
        <section id="security" aria-labelledby="sec-h" className="scroll-mt-20 border-y border-line bg-surface">
          <div className="mx-auto max-w-6xl px-gutter py-12 sm:px-6 md:py-16">
            <h2 id="sec-h" className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              How it stays safe
            </h2>
            <p className="mt-2 max-w-2xl text-ink-2">The cloud relays. It cannot run anything on your PC.</p>
            <ul className="mt-8 grid gap-6 sm:grid-cols-2">
              <Fact icon="key" title="Your phone signs every answer">
                With a key made on the phone that can&apos;t be copied off it.
              </Fact>
              <Fact icon="shieldCheck" title="Your PC checks it before the agent sees it">
                The signature, that it answers the exact question asked, and that it is fresh and used only once.
              </Fact>
              <Fact icon="cloud" title="The server only passes it on">
                It can&apos;t run anything on your PC. A stolen database or access token is not enough to approve anything for you. No remote shell, no typing into windows.
              </Fact>
              <Fact icon="fingerprint" title="You choose which phones count">
                Pair by comparing a short code on both screens. Revoke a lost phone from any browser in seconds.
              </Fact>
            </ul>
          </div>
        </section>

        {/* Limits and cost */}
        <section className="mx-auto grid max-w-6xl gap-10 px-gutter py-12 sm:px-6 md:grid-cols-2 md:py-16">
          <div aria-labelledby="not-h">
            <h2 id="not-h" className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              What it doesn&apos;t do
            </h2>
            <ul className="mt-6 flex flex-col gap-3">
              {[
                "Run your agents in the cloud. They stay on your PC.",
                'Run commands on your PC from the internet. Ever.',
                "Keep your code, files or transcripts. Only a waiting session's last message, until you answer.",
                'Work while your PC is asleep or turned off.',
                'Catch every secret. It hides the ones it recognises before anything leaves your PC. That is best effort.',
                'Trap you on your phone. Sit back down and the desk takes over at once.',
                'Protect you from a tampered copy of this web app. The page does the signing, so the app you open has to be the real one.',
              ].map((t) => (
                <li key={t} className="flex items-start gap-3 text-ink">
                  <Icon name="x" size={18} className="mt-0.5 shrink-0 text-ink-2" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </div>
          <div aria-labelledby="cost-h">
            <h2 id="cost-h" className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              What it costs
            </h2>
            <div className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-card">
              <p className="text-lg font-semibold text-ink">Free on the AWS Amplify free plan</p>
              <p className="mt-1 text-ink-2">
                Up to about 200 awake hours a month. The service sleeps when nobody is using it and wakes in a few seconds when you are.
              </p>
              <p className="mt-4 flex items-center gap-2 text-sm text-ink-2">
                <Icon name="checkCircle" size={16} className="text-green-strong" /> Open source, MIT licence
              </p>
              <p className="mt-1.5 flex items-center gap-2 text-sm text-ink-2">
                <Icon name="checkCircle" size={16} className="text-green-strong" /> Windows first; your own PC, your own cloud account
              </p>
            </div>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <ButtonLink href="/app/setup" variant="primary" iconRight="arrowRight">
                Set it up
              </ButtonLink>
              <ButtonLink href="#demo" variant="secondary">
                Try the demo again
              </ButtonLink>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line pb-safe">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-gutter py-8 text-sm text-ink-2 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-3">
            <Logo size={24} />
            <span>
              Made by{' '}
              <a href={BRAND.maker.url} className="font-medium text-ink underline-offset-4 hover:underline">
                {BRAND.maker.name}
              </a>
              . Built on AWS Amplify.
            </span>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link href="/app" className="hover:text-ink">
              Open the app
            </Link>
            <a href="#security" className="hover:text-ink">
              Security
            </a>
            <Link href="/privacy" className="hover:text-ink">
              Privacy
            </Link>
            {BRAND.repoUrl ? (
              <a href={BRAND.repoUrl} className="hover:text-ink">
                Source code
              </a>
            ) : null}
          </nav>
        </div>
      </footer>
    </div>
  );
}

function Point({ n, icon, title, children }: { n: number; icon: IconName; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="relative flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong">
        <Icon name={icon} size={22} />
        <span className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-accent text-[0.6875rem] font-bold text-accent-ink" aria-hidden="true">
          {n}
        </span>
      </span>
      <div>
        <h3 className="font-semibold text-ink">{title}</h3>
        <p className="mt-1 text-ink-2">{children}</p>
      </div>
    </li>
  );
}

function Fact({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4 rounded-2xl border border-line bg-canvas p-5">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface text-accent-strong ring-1 ring-line">
        <Icon name={icon} size={22} />
      </span>
      <div>
        <h3 className="font-semibold text-ink">{title}</h3>
        <p className="mt-1 text-ink-2">{children}</p>
      </div>
    </li>
  );
}

/** A still picture of the queue, so the product is understood before anyone scrolls. */
function HeroQueue() {
  const rows: Array<{ project: string; title: string; ask: ReactNode; label: string; icon: IconName; wait: string; amber: boolean }> = [
    {
      project: 'billing-api',
      title: 'Move invoice totals to integer cents',
      ask: <span className="font-mono text-[0.8125rem]">rm -rf db/migrations/legacy</span>,
      label: 'Wants permission',
      icon: 'shield',
      wait: '6 min',
      amber: true,
    },
    {
      project: 'data-pipeline',
      title: 'Nightly import keeps failing',
      ask: 'Switch the retry to exponential backoff, or keep the fixed delay?',
      label: 'Needs you',
      icon: 'reply',
      wait: '14 min',
      amber: true,
    },
    { project: 'mobile-app', title: 'Fix the flaky login test', ask: 'Running iOS simulator tests (3 of 7)', label: 'Working', icon: 'activity', wait: '', amber: false },
  ];
  return (
    <div aria-hidden="true" className="relative mx-auto w-full max-w-md select-none lg:max-w-none">
      <div className="absolute -inset-4 -z-10 rounded-[2.5rem] bg-accent-soft/60 blur-2xl" />
      <div className="rounded-3xl border border-line bg-surface p-3 shadow-raised sm:p-4">
        <div className="mb-3 flex items-center justify-between px-1">
          <span className="text-sm font-semibold text-ink">Queue</span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber px-2.5 py-0.5 text-xs font-bold text-amber-ink">2 need you</span>
        </div>
        <ul className="flex flex-col gap-2.5">
          {rows.map((r) => (
            <li key={r.title} className="relative overflow-hidden rounded-2xl border border-line bg-surface p-3.5 pl-4.5">
              <span className={`absolute inset-y-0 left-0 w-1 ${r.amber ? 'bg-amber' : 'bg-green'}`} />
              <div className="flex items-center justify-between text-xs text-ink-2">
                <span className="font-medium text-ink">{r.project}</span>
                {r.wait ? <span className="font-semibold text-amber-strong">waiting {r.wait}</span> : null}
              </div>
              <p className="mt-1 text-[0.9375rem] font-semibold text-ink">{r.title}</p>
              <p className="mt-1 line-clamp-2 text-sm text-ink-2">{r.ask}</p>
              <span
                className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                  r.amber ? 'bg-amber text-amber-ink' : 'bg-green-soft text-green-strong'
                }`}
              >
                <Icon name={r.icon} size={13} strokeWidth={2} />
                {r.label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

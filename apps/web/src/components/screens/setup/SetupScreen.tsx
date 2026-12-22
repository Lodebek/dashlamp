'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { SetupStep, SetupStepId, SetupSummary } from '@/data/types';
import { BRAND, setupCommandFor } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { PageBody, PageHeader } from '@/components/app/Page';
import { CodeBlock } from '@/components/ui/AgentText';
import { Banner } from '@/components/ui/Banner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon } from '@/components/ui/icons';
import { SkeletonCards } from '@/components/ui/Skeleton';
import { Spinner } from '@/components/ui/Spinner';
import { PairPcSheet, PairThisDeviceSheet } from '../devices/PairSheets';

export interface SetupScreenProps {
  setup: SetupSummary | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
}

const TITLES: Record<SetupStepId, string> = {
  account: 'Create your account',
  install: 'Install the program on your PC',
  pair_pc: 'Pair your PC',
  pair_phone: 'Pair your phone',
  trust_phone: 'Confirm the phone on your PC',
  test_reply: 'Answer a session from your phone',
};

const DONE_TEXT: Record<SetupStepId, string> = {
  account: 'Signed in.',
  install: 'Installed: a PC has paired with your account.',
  pair_pc: 'Your PC is paired and has checked in.',
  pair_phone: 'A phone has its own signing key.',
  trust_phone: 'Your PC trusts the phone.',
  test_reply: 'A signed reply made it all the way to your PC.',
};

export function SetupScreen({ setup, loading, error, onReload }: SetupScreenProps) {
  const [pairPc, setPairPc] = useState(false);
  const [pairMe, setPairMe] = useState(false);
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);

  const allDone = setup && setup.done === setup.total;

  // A step that is waiting on the PC: look again every few seconds until it moves, so nobody has
  // to reload the page to see their PC connect. Only while this page is on screen. The change
  // counter normally brings the news by itself (the workflow test passes without this); this is
  // the fallback for a cached counter that missed it, and it only runs during this one short state.
  const waiting = !!setup?.steps.some((x) => x.state === 'waiting');
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') onReload();
    }, 3000);
    return () => clearInterval(t);
  }, [waiting, onReload]);
  const appUrl = `${origin}/app/devices`;

  const body = (step: SetupStep): ReactNode => {
    switch (step.id) {
      case 'install':
        return (
          <>
            <p>On the PC where your AI sessions run, open a terminal and run:</p>
            <CodeBlock text={setupCommandFor(origin)} copy label="Terminal" />
            <p className="text-sm text-ink-2">
              Needs Node.js 22 or newer. It shows a pairing code, then asks before each change: adding {BRAND.name}&apos;s hooks to Claude
              Code (your settings file is backed up first, and your own hooks are kept), running in the background, and starting when you
              sign in to Windows.
            </p>
            <Button variant="primary" iconRight="arrowRight" onClick={() => setPairPc(true)} className="self-start">
              I have a code
            </Button>
          </>
        );
      case 'pair_pc':
        // Already paired and waiting for the program to connect: there is no code left to enter.
        if (step.state === 'waiting') return null;
        return (
          <>
            <p>Enter the code your PC shows. It looks like <span className="font-mono">K7QM-4TZP</span> and lasts 10 minutes.</p>
            <Button variant="primary" icon="pc" onClick={() => setPairPc(true)} className="self-start">
              Enter the code
            </Button>
          </>
        );
      case 'pair_phone':
        return (
          <>
            <p>Open this address on your phone, sign in, and tap &ldquo;Pair this device&rdquo;:</p>
            <div className="flex items-center gap-1 rounded-xl border border-line bg-surface-2 py-1 pr-1 pl-3">
              <span className="min-w-0 flex-1 truncate font-mono text-sm text-ink">{appUrl || '…/app/devices'}</span>
              <CopyButton text={appUrl} what="address" />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" icon="phone" onClick={() => setPairMe(true)}>
                Pair this device instead
              </Button>
            </div>
            <p className="text-sm text-ink-2">Each phone or tablet makes its own key. Nothing is copied between devices.</p>
          </>
        );
      case 'trust_phone':
        return (
          <>
            <p>
              A box opens on your PC asking &ldquo;Is this device yours?&rdquo; and shows a code. If it matches the code on your phone, press
              Yes.
            </p>
            <p className="text-sm text-ink-2">
              Missed the box? It comes back after a few minutes. Or run <span className="font-mono text-ink">{BRAND.cli} phones</span> on the PC, then{' '}
              <span className="font-mono text-ink">{BRAND.cli} trust &lt;code&gt;</span>.
            </p>
            <ButtonLink href="/app/devices" icon="fingerprint" className="self-start">
              See this phone&apos;s code
            </ButtonLink>
            <p className="text-sm text-ink-2">
              Your PC keeps its trust list to itself, so this step shows as done once your PC accepts a reply from the phone (the next step).
            </p>
          </>
        );
      case 'test_reply':
        return (
          <>
            <p>
              Step away from your desk (or run <span className="font-mono">{BRAND.cli} away on</span> on the PC), then answer a session that
              asks for you, from your phone. When your PC checks the signature and accepts it, the whole path works.
            </p>
            <ButtonLink href="/app" variant="primary" icon="inbox" className="self-start">
              Go to the Queue
            </ButtonLink>
            <p className="text-sm text-ink-2">A built-in test question is not available yet.</p>
          </>
        );
      default:
        return null;
    }
  };

  return (
    <>
      <PageHeader title="Setup" subtitle="From signed in to your first answered session" />
      <PageBody>
        {error && !setup ? (
          <Banner tone="error" title="Couldn't load setup" live action={<Button size="sm" icon="refresh" onClick={onReload}>Try again</Button>}>
            {error}
          </Banner>
        ) : null}
        {loading && !setup ? <SkeletonCards count={2} label="Loading setup" /> : null}

        {setup ? (
          <>
            <div className="mb-6">
              <div className="mb-2 flex items-baseline justify-between">
                <p className="font-semibold text-ink">{allDone ? "You're set up" : 'About five minutes, with your phone in hand'}</p>
                <p className="tabular text-sm text-ink-2">
                  {setup.done} of {setup.total} done
                </p>
              </div>
              <div
                role="progressbar"
                aria-label="Setup progress"
                aria-valuemin={0}
                aria-valuemax={setup.total}
                aria-valuenow={setup.done}
                aria-valuetext={`${setup.done} of ${setup.total} steps done`}
                className="h-2 overflow-hidden rounded-full bg-surface-3"
              >
                <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${(setup.done / setup.total) * 100}%` }} />
              </div>
            </div>

            <ol className="flex flex-col">
              {setup.steps.map((step, i) => {
                const last = i === setup.steps.length - 1;
                const open = step.state === 'current' || step.state === 'problem' || step.state === 'waiting';
                return (
                  <li key={step.id} className="relative flex gap-4" aria-current={open ? 'step' : undefined}>
                    <div className="flex flex-col items-center">
                      <StepMarker n={i + 1} state={step.state} busy={step.state === 'waiting'} />
                      {!last ? <div className={cn('w-0.5 flex-1', step.state === 'done' ? 'bg-accent/50' : 'bg-line')} /> : null}
                    </div>
                    <div className={cn('min-w-0 flex-1', last ? 'pb-2' : 'pb-6')}>
                      <h2 className={cn('pt-1.5 font-semibold', step.state === 'todo' ? 'text-ink-2' : 'text-ink')}>
                        {TITLES[step.id]}
                        <span className="sr-only">
                          {step.state === 'done' ? ' (done)' : step.state === 'problem' ? ' (needs attention)' : step.state === 'waiting' ? ' (in progress)' : step.state === 'current' ? ' (next)' : ''}
                        </span>
                      </h2>
                      {step.state === 'done' ? <p className="mt-0.5 text-sm text-ink-2">{DONE_TEXT[step.id]}</p> : null}
                      {open ? (
                        <div className="mt-3 flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 text-ink shadow-card">
                          {step.state === 'problem' && step.problem ? (
                            <Banner tone="warn" title="This needs a look">
                              {step.problem.split('`').map((part, k) => (k % 2 ? <code key={k} className="font-mono text-ink">{part}</code> : part))}
                            </Banner>
                          ) : null}
                          {step.state === 'waiting' ? (
                            <Banner tone="info" title="Paired. Waiting for your PC to connect" busy live>
                              {(step.note ?? '').split('`').map((part, k) => (k % 2 ? <code key={k} className="font-mono text-ink">{part}</code> : part))}
                            </Banner>
                          ) : null}
                          {body(step)}
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>

            {allDone ? (
              <Banner
                tone="success"
                className="mt-6"
                title="Ready"
                action={<ButtonLink href="/app" variant="primary" iconRight="arrowRight">Go to the Queue</ButtonLink>}
              >
                Start a Claude Code session as usual. When you walk away, it shows up in the Queue when it needs you.
                {setup.sessions_seen === 0 ? ' Sessions that were already open before setup need a restart.' : ''}
              </Banner>
            ) : (
              <p className="mt-6 flex items-start gap-2 text-sm text-ink-2">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                Sessions that were already open before setup won&apos;t show up until they are restarted.
              </p>
            )}
          </>
        ) : null}
      </PageBody>

      <PairPcSheet open={pairPc} onClose={() => setPairPc(false)} onPaired={onReload} />
      <PairThisDeviceSheet open={pairMe} onClose={() => setPairMe(false)} onPaired={onReload} />
    </>
  );
}

function StepMarker({ n, state, busy }: { n: number; state: SetupStep['state']; busy?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold',
        state === 'done' && 'bg-accent text-accent-ink',
        (state === 'current' || state === 'waiting') && 'bg-accent-soft text-accent-strong ring-2 ring-accent',
        state === 'problem' && 'bg-amber text-amber-ink',
        state === 'todo' && 'border border-line-strong/50 bg-surface text-ink-2',
      )}
    >
      {busy ? <Spinner size={16} /> : state === 'done' ? <Icon name="check" size={18} strokeWidth={2.5} /> : state === 'problem' ? <Icon name="alert" size={18} /> : n}
    </span>
  );
}

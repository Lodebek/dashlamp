'use client';

/**
 * "Could someone else answer for you?" in three taps. The computer here is pretend; the check is the
 * real one (sim-pc.ts). No sign-in, no request to any server, no passkey.
 */
import Link from 'next/link';
import { useRef, useState } from 'react';
import { Logo } from '@/components/app/Logo';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { createProof, type Proof as Pretend } from './sim-pc';

type Stage = 'start' | 'broken' | 'refused' | 'accepted';

const HOW = `${BRAND.repoUrl}/blob/main/docs/ARCHITECTURE.md`;

export function Proof() {
  const [stage, setStage] = useState<Stage>('start');
  const [problem, setProblem] = useState(false);
  const pretend = useRef<Promise<Pretend> | null>(null);
  const busy = useRef(false);

  const send = async (who: 'stranger' | 'you') => {
    if (busy.current) return;
    busy.current = true;
    try {
      pretend.current ??= createProof();
      const p = await pretend.current;
      const ok = await (who === 'you' ? p.fromYourPhone() : p.fromOurServers());
      setStage(ok ? 'accepted' : 'refused');
    } catch {
      setProblem(true);
    } finally {
      busy.current = false;
    }
  };

  return (
    <main id="main" className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center gap-5 px-gutter py-6 text-center">
      <Link href="/" prefetch={false} className="rounded-xl p-1" aria-label={`${BRAND.name}, home`}>
        <Logo />
      </Link>
      <h1 className="text-2xl font-bold tracking-tight text-balance text-ink">Can a hacked server fake your &ldquo;Allow&rdquo;?</h1>
      <p className="text-sm text-pretty text-ink-2">
        Assume our servers were breached right now. Try sending a fake approval to your computer.
      </p>

      <section aria-label="The computer" className="w-full rounded-2xl border border-line bg-surface p-4 shadow-card">
        <p className="flex items-center justify-center gap-2 text-sm font-medium text-ink-2">
          <Icon name="pc" size={18} /> The computer doing the work
        </p>
        <p className="mt-2 text-lg font-semibold text-ink">It is asking: “Send the report to the team?”</p>
        <p
          role="status"
          data-proof-result={stage}
          className={cn(
            'mt-3 flex min-h-14 items-center justify-center gap-2 rounded-xl px-3 font-semibold',
            stage === 'refused' ? 'bg-red-soft text-red-strong' : stage === 'accepted' ? 'bg-green-soft text-green-strong' : 'bg-surface-2 text-ink-2',
          )}
        >
          {stage === 'refused' ? (
            <>
              <Icon name="xCircle" size={22} className="shrink-0" /> Blocked. Signature didn&apos;t come from a device you trust.
            </>
          ) : stage === 'accepted' ? (
            <>
              <Icon name="checkCircle" size={22} className="shrink-0" /> Verified and accepted.
            </>
          ) : (
            'Waiting for an answer'
          )}
        </p>
      </section>

      {stage === 'start' ? (
        <Button size="lg" variant="primary" fullWidth onClick={() => setStage('broken')}>
          Simulate a server breach
        </Button>
      ) : stage === 'broken' ? (
        <Button size="lg" variant="danger" fullWidth onClick={() => void send('stranger')}>
          Send a forged &ldquo;Allow&rdquo;
        </Button>
      ) : stage === 'refused' ? (
        <Button size="lg" variant="primary" fullWidth icon="phone" onClick={() => void send('you')}>
          Now approve from your own phone
        </Button>
      ) : (
        <Button size="lg" fullWidth icon="refresh" onClick={() => setStage('start')}>
          Start over
        </Button>
      )}
      {problem ? (
        <p role="alert" className="text-sm font-medium text-red-strong">
          This browser cannot run the check. Open this page over https in a current browser.
        </p>
      ) : null}

      <p className="text-ink">
        Your computer checks every signature locally before your agent ever sees a word. Our servers only pass sealed envelopes—even we can&apos;t
        answer for you.
      </p>
      <p className="text-xs text-ink-2">The computer is pretend. The check runs in this page, with the code DashLamp really uses.</p>
      <p className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm">
        <a href={HOW} className="font-medium text-accent underline underline-offset-4">
          How it works, in detail
        </a>
        <Link href="/demo" prefetch={false} className="text-ink-2 underline underline-offset-4 hover:text-ink">
          Back to the demo
        </Link>
      </p>
    </main>
  );
}

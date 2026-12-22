'use client';

/**
 * MOUNT POINT: the no-login guided demo on the public page (stories J1, J2).
 *
 * Three steps: (1) an agent at the desk stops and asks; you sign and send a reply on the phone;
 * the desk checks it and carries on, then you can tamper with it and watch it get refused;
 * (2) approve a decision another session proposed; (3) see the exact text a different
 * session is told on its next prompt.
 *
 * Cryptography is injected through `crypto` (see demo-machine.ts). By default it is real:
 * a P-256 key made in this tab and core's verifyReply. Where WebCrypto is unavailable (a page
 * opened over plain HTTP) it falls back to the simulated one and says so. The component
 * makes no network calls; `liveCheck` is optional and only runs when the visitor presses it.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { formatPreviewLines } from '@/lib/sync-preview';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/Spinner';
import { createSimulatedDemoCrypto } from './demo-crypto-simulated';
import { createWebCryptoDemoCrypto, webCryptoAvailable } from './demo-crypto-webcrypto';
import { uuid } from '@/lib/device-signer';
import {
  CHECK_LABELS,
  CHECK_ORDER,
  DEMO,
  DEMO_WAIT,
  demoReducer,
  initialDemoState,
  stepComplete,
  tamperWith,
  type CheckOutcome,
  type DemoCrypto,
  type DemoState,
  type LiveCheck,
  type Step,
} from './demo-machine';

export interface GuidedDemoProps {
  crypto?: DemoCrypto;
  liveCheck?: LiveCheck;
}

const STEPS: Array<{ n: Step; short: string; caption: string }> = [
  { n: 1, short: 'Answer', caption: 'An agent at your desk stopped to ask. Answer from your phone.' },
  { n: 2, short: 'Decide', caption: 'Another session proposed a decision. Approve it from your phone.' },
  { n: 3, short: 'Hear it', caption: 'A different session gets your decision on its next prompt.' },
];

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowS = () => Math.floor(Date.now() / 1000);

export function GuidedDemo({ crypto: injected, liveCheck }: GuidedDemoProps) {
  // Real signing needs the browser, so it is chosen after mount; the server render and the
  // first client render agree, and the note below the demo appears once the choice is made.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const cryptoImpl = useMemo(
    () => injected ?? (mounted && webCryptoAvailable() ? createWebCryptoDemoCrypto() : createSimulatedDemoCrypto()),
    [injected, mounted],
  );
  const [s, dispatch] = useReducer(demoReducer, initialDemoState);
  const [announce, setAnnounce] = useState('');
  const seen = useRef<string[]>([]);
  const reduced = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    reduced.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let cancelled = false;
    cryptoImpl
      .createPhoneKey()
      .then((k) => !cancelled && dispatch({ type: 'KEY_READY', deviceId: k.deviceId, fingerprint: k.fingerprint }))
      .catch(() => !cancelled && dispatch({ type: 'FAIL', message: "This browser couldn't make a signing key." }));
    return () => {
      cancelled = true;
    };
  }, [cryptoImpl]);

  const runChecks = useCallback(
    async (signed: Parameters<DemoCrypto['verify']>[0]) => {
      const outcomes = await cryptoImpl.verify(signed, {
        trustedDeviceId: s.phone?.deviceId ?? '',
        pcDeviceId: DEMO.pcId,
        openWait: DEMO_WAIT,
        nowSeconds: nowS(),
        seenReplyIds: seen.current,
      });
      for (const o of outcomes) {
        await pause(reduced.current ? 60 : 420);
        dispatch({ type: 'CHECK', outcome: o });
      }
      dispatch({ type: 'CHECKS_DONE' });
      const failed = outcomes.find((o) => o.status === 'fail');
      if (!failed) seen.current = [...seen.current, signed.envelope.reply_id];
      setAnnounce(
        failed
          ? `Refused: ${CHECK_LABELS[failed.id]} failed. Nothing reached the agent.`
          : 'All five checks passed. The agent carried on with your reply.',
      );
    },
    [cryptoImpl, s.phone],
  );

  const signAndSend = useCallback(async () => {
    if (!s.phone || busyRef.current || !s.replyText.trim()) return;
    busyRef.current = true;
    try {
      dispatch({ type: 'SIGN_START' });
      setAnnounce('Signing on your phone.');
      const issued = nowS();
      const signed = await cryptoImpl.sign({
        v: 1,
        reply_id: uuid(),
        device_id: s.phone.deviceId,
        pc_device_id: DEMO.pcId,
        session_id: DEMO.sessionA.id,
        wait_event_id: DEMO.sessionA.waitId,
        wait_digest: await cryptoImpl.digestOf(DEMO_WAIT),
        action: 'reply',
        payload: { text: s.replyText.trim() },
        issued_at: issued,
        expires_at: issued + 600,
      });
      dispatch({ type: 'SIGNED', signed });
      setAnnounce('Signed. Your PC is checking it.');
      await runChecks(signed);
    } catch {
      dispatch({ type: 'FAIL', message: 'Signing failed in this browser. Try again.' });
    } finally {
      busyRef.current = false;
    }
  }, [cryptoImpl, runChecks, s.phone, s.replyText]);

  const tamper = useCallback(async () => {
    if (!s.signed || busyRef.current) return;
    busyRef.current = true;
    try {
      const t = tamperWith(s.signed);
      dispatch({ type: 'TAMPER', tampered: t });
      setAnnounce('The server changed your words and sent it again. Your PC is checking it.');
      await runChecks(t);
    } finally {
      busyRef.current = false;
    }
  }, [runChecks, s.signed]);

  const goto = (step: Step) => {
    dispatch({ type: 'GOTO', step });
    setAnnounce(`Step ${step} of 3. ${STEPS[step - 1]!.caption}`);
  };

  const current = STEPS[s.step - 1]!;
  const complete = stepComplete(s);

  return (
    <div className="rounded-3xl border border-line bg-surface p-3 shadow-raised sm:p-5 lg:p-6">
      {/* Step picker */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <ol className="grid grid-cols-3 gap-1 rounded-2xl bg-surface-2 p-1" aria-label="Demo steps">
          {STEPS.map((st) => {
            const active = st.n === s.step;
            return (
              <li key={st.n}>
                <button
                  type="button"
                  onClick={() => goto(st.n)}
                  aria-current={active ? 'step' : undefined}
                  className={cn(
                    'flex h-11 w-full items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium whitespace-nowrap transition-colors',
                    active ? 'bg-surface text-ink shadow-raised' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full text-xs font-bold',
                      active ? 'bg-accent text-accent-ink' : 'bg-surface-3 text-ink-2',
                    )}
                    aria-hidden="true"
                  >
                    {st.n}
                  </span>
                  {st.short}
                  <span className="sr-only">, step {st.n} of 3</span>
                </button>
              </li>
            );
          })}
        </ol>
        <p className="text-sm text-ink-2 sm:text-right">No sign-in. Nothing to install. Nothing leaves this page.</p>
      </div>

      <p className="mt-4 mb-4 text-lg leading-snug font-semibold text-ink sm:text-xl">{current.caption}</p>

      <div className="grid gap-3 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:gap-5">
        <DeskPane s={s} />
        <PhonePane
          s={s}
          onText={(t) => dispatch({ type: 'SET_TEXT', text: t })}
          onSend={signAndSend}
          onTamper={tamper}
          onDecide={(d) => {
            dispatch({ type: 'DECIDE', decision: d });
            setAnnounce(d === 'approved' ? 'Approved. Sessions in billing-api hear it on their next prompt.' : 'Killed. No session will be told.');
          }}
          onPrompt={() => {
            dispatch({ type: 'PROMPT' });
            setAnnounce('The desk session received the sync block with your decision.');
          }}
          onNext={() => goto((s.step + 1) as Step)}
        />
      </div>

      <div className="mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className={cn('flex items-start gap-2 text-sm text-ink-2', !mounted && 'invisible')}>
          <Icon name={cryptoImpl.kind === 'webcrypto' ? 'shieldCheck' : 'info'} size={16} className="mt-0.5 shrink-0" />
          {cryptoImpl.kind === 'webcrypto'
            ? 'The signing is real: a P-256 key made in your browser just now, checked by the same code your PC runs.'
            : 'Signing is simulated on this page because it was opened without HTTPS. Over HTTPS it uses a real key made in your browser.'}
        </p>
        <div className="flex shrink-0 gap-2">
          {s.step > 1 || s.phase !== 'ask' ? (
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => goto(1)}>
              Start over
            </Button>
          ) : null}
          {s.step < 3 ? (
            <Button size="sm" variant={complete ? 'primary' : 'secondary'} iconRight="arrowRight" onClick={() => goto((s.step + 1) as Step)}>
              {s.step === 1 ? 'Next: decide' : 'Next: hear it'}
            </Button>
          ) : null}
        </div>
      </div>

      {liveCheck ? <LiveCheckRow run={liveCheck} /> : null}

      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Desk pane: a calm, dark editor panel in both themes
// ---------------------------------------------------------------------------

function DeskPane({ s }: { s: DemoState }) {
  const waiting = s.step === 1 && (s.phase === 'ask' || s.phase === 'signing' || s.phase === 'checking');
  const title = s.step === 3 ? DEMO.sessionB.title : DEMO.sessionA.title;
  const working = (s.step === 1 && (s.phase === 'accepted' || s.phase === 'tampering' || s.phase === 'refused')) || (s.step === 3 && s.phase === 'heard');
  return (
    <section aria-label="Your PC" className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-desk-line bg-desk text-desk-ink scheme-dark">
      <div className="flex items-center gap-2 border-b border-desk-line bg-desk-2 px-3 py-2">
        <Icon name="pc" size={16} className="text-desk-ink-2" />
        <span className="text-xs font-semibold tracking-wide text-desk-ink-2 uppercase">Your PC · Claude Code</span>
        <span className="ml-auto flex items-center gap-1.5 text-xs font-medium">
          {waiting ? (
            <>
              <span className="size-2 rounded-full bg-amber motion-safe:animate-soft-pulse" aria-hidden="true" />
              <span className="text-amber">Waiting for you</span>
            </>
          ) : working ? (
            <>
              <span className="size-2 rounded-full bg-green" aria-hidden="true" />
              <span className="text-green">Working</span>
            </>
          ) : (
            <>
              <span className="size-2 rounded-full bg-desk-ink-2" aria-hidden="true" />
              <span className="text-desk-ink-2">Idle</span>
            </>
          )}
        </span>
      </div>
      <div className="border-b border-desk-line px-3 py-2 text-sm">
        <span className="text-desk-ink-2">{DEMO.project} · </span>
        <span className="font-medium">{title}</span>
      </div>
      <div className="flex min-h-64 flex-col gap-2 p-3 font-mono text-[0.8125rem] leading-relaxed md:min-h-80">
        {s.step === 1 ? <DeskStep1 s={s} /> : s.step === 2 ? <DeskStep2 s={s} /> : <DeskStep3 s={s} />}
      </div>
    </section>
  );
}

function Line({ children, tone = 'ink', marker = '●' }: { children: ReactNode; tone?: 'ink' | 'muted' | 'amber' | 'green' | 'red'; marker?: string }) {
  return (
    <p
      className={cn(
        'flex gap-2 wrap-anywhere',
        tone === 'muted' && 'text-desk-ink-2',
        tone === 'amber' && 'text-amber',
        tone === 'green' && 'text-green',
        tone === 'red' && 'text-red',
      )}
    >
      <span aria-hidden="true" className="shrink-0 select-none">
        {marker}
      </span>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function Checks({ checks, running, title }: { checks: CheckOutcome[]; running: boolean; title: string }) {
  return (
    <div className="mt-1 rounded-xl border border-desk-line bg-desk-2 p-3 font-sans text-sm">
      <p className="mb-2 font-semibold text-desk-ink">{title}</p>
      <ul className="flex flex-col gap-1.5">
        {CHECK_ORDER.map((id, i) => {
          const c = checks.find((x) => x.id === id);
          const pending = !c && running && checks.length === i;
          return (
            <li key={id} className="flex items-start gap-2">
              {c?.status === 'pass' ? (
                <Icon name="checkCircle" size={18} className="mt-px shrink-0 text-green" />
              ) : c?.status === 'fail' ? (
                <Icon name="xCircle" size={18} className="mt-px shrink-0 text-red" />
              ) : pending ? (
                <Spinner size={18} className="mt-px text-desk-ink-2" />
              ) : (
                <span className="mt-[7px] ml-[5px] size-2 shrink-0 rounded-full bg-desk-line" aria-hidden="true" />
              )}
              <span className={cn(!c || c.status === 'skipped' ? 'text-desk-ink-2' : 'text-desk-ink')}>
                {CHECK_LABELS[id]}
                {c?.status === 'fail' && c.detail ? <span className="block text-red">{c.detail}</span> : null}
                {c?.status === 'skipped' ? <span className="sr-only"> (not checked)</span> : null}
                {c?.status === 'pass' ? <span className="sr-only"> (passed)</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DeskStep1({ s }: { s: DemoState }) {
  const accepted = s.phase === 'accepted' || s.phase === 'tampering' || (s.phase === 'refused' && !!s.tampered);
  const genuineText = s.signed?.envelope.payload.text ?? s.replyText;
  return (
    <>
      <Line tone="muted" marker=">">Move invoice totals to integer cents</Line>
      <Line>Updated 14 files. All 212 tests pass.</Line>
      <Line>
        The three float-based migrations in db/legacy/ aren&apos;t used any more. {DEMO.question}
      </Line>
      {s.phase === 'ask' || s.phase === 'signing' ? (
        <Line tone="amber" marker="⏸">
          Waiting for you
        </Line>
      ) : null}
      {s.phase === 'checking' || (s.phase === 'refused' && !s.tampered) ? (
        <Checks checks={s.checks} running={s.phase === 'checking'} title="A reply arrived. Checking it before the agent sees it:" />
      ) : null}
      {accepted ? (
        <>
          <Line tone="green" marker="↳">
            <span className="text-desk-ink-2">Reply from {DEMO.phoneName} (signed on the user&apos;s paired device and verified on this computer):</span>{' '}
            {genuineText}
          </Line>
          <Line>{/^no/i.test(genuineText) ? 'Keeping db/legacy/. Moving on to the invoice tests.' : 'Deleted db/legacy/ (3 files). Tests still pass.'}</Line>
        </>
      ) : null}
      {s.phase === 'tampering' || (s.phase === 'refused' && s.tampered) ? (
        <>
          <Checks checks={s.checks} running={s.phase === 'tampering'} title="Another copy arrived, changed on the way:" />
          {s.phase === 'refused' ? (
            <Line tone="red" marker="✕">
              Refused. Nothing was passed to the agent.
            </Line>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function DeskStep2({ s }: { s: DemoState }) {
  return (
    <>
      <Line tone="muted" marker=">">Move invoice totals to integer cents</Line>
      <Line>The other sessions in billing-api should know this, so I&apos;ll propose it as a decision.</Line>
      <Line tone="muted" marker="⚙">
        propose_decision(&ldquo;{DEMO.decision}&rdquo;)
      </Line>
      {s.phase === 'proposed' ? (
        <Line tone="amber" marker="→">
          Proposed. Only the user can approve it.
        </Line>
      ) : s.decision === 'approved' ? (
        <Line tone="green" marker="→">
          Approved by the user. Other sessions hear it on their next prompt.
        </Line>
      ) : (
        <Line tone="red" marker="→">
          Killed by the user. No session will be told.
        </Line>
      )}
    </>
  );
}

function DeskStep3({ s }: { s: DemoState }) {
  const block = formatPreviewLines([
    ...(s.decision === 'approved' ? [{ kind: 'DECISION' as const, text: DEMO.decision }] : []),
    { kind: 'RULE' as const, text: DEMO.rule },
  ]);
  return (
    <>
      <Line tone="muted" marker="·">A different session, same project.</Line>
      {s.phase === 'prompt' ? (
        <Line tone="muted" marker=">">
          <span className="inline-block h-4 w-2 translate-y-0.5 bg-desk-ink-2 motion-safe:animate-pulse" aria-hidden="true" />
          <span className="sr-only">Waiting for a prompt at the desk</span>
        </Line>
      ) : (
        <>
          <Line marker=">">{DEMO.deskPrompt}</Line>
          <div className="rounded-xl border border-accent/40 bg-desk-2 p-2.5 text-[0.75rem] whitespace-pre-wrap text-desk-ink wrap-anywhere">
            <span className="mb-1 block font-sans text-xs font-semibold text-accent">Added by {BRAND.name} before the agent reads the prompt</span>
            {block}
          </div>
          <Line>
            {s.decision === 'approved'
              ? 'Adding POST /refunds. Per your decision, amounts are integer cents (amount_cents), no floats.'
              : 'Adding POST /refunds.'}
          </Line>
          {s.decision !== 'approved' ? (
            <Line tone="muted" marker="·">
              The killed decision is never mentioned: no session had heard it yet.
            </Line>
          ) : null}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Phone pane: the real app's look, in a device frame on wide screens
// ---------------------------------------------------------------------------

interface PhoneProps {
  s: DemoState;
  onText: (t: string) => void;
  onSend: () => void;
  onTamper: () => void;
  onDecide: (d: 'approved' | 'killed') => void;
  onPrompt: () => void;
  onNext: () => void;
}

function PhonePane(p: PhoneProps) {
  return (
    <section aria-label="Your phone" className="md:flex md:justify-center">
      <div className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-canvas md:w-full md:max-w-[22rem] md:rounded-[2.25rem] md:border-[6px] md:border-[#23272e] md:shadow-raised">
        <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-2 text-xs font-semibold text-ink-2">
          <span className="flex items-center gap-1.5 uppercase tracking-wide">
            <Icon name="phone" size={14} /> Your phone
          </span>
          <span className="tabular">{BRAND.name}</span>
        </div>
        <div className="flex flex-1 flex-col gap-3 p-3.5">
          {p.s.step === 1 ? <PhoneStep1 {...p} /> : p.s.step === 2 ? <PhoneStep2 {...p} /> : <PhoneStep3 {...p} />}
        </div>
      </div>
    </section>
  );
}

function PhoneStep1({ s, onText, onSend, onTamper, onNext }: PhoneProps) {
  const sending = s.phase === 'signing' || s.phase === 'checking';
  const genuineOk = s.firstChecks.length > 0 && s.firstChecks.every((c) => c.status === 'pass');
  return (
    <>
      <div className="rounded-xl border border-line bg-surface p-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber px-2 py-0.5 font-semibold text-amber-ink">
            <Icon name="reply" size={12} strokeWidth={2} /> Needs you
          </span>
          <span className="text-ink-2">{DEMO.project} · waiting 2 min</span>
        </div>
        <p className="mt-2 text-sm font-semibold text-ink">{DEMO.sessionA.title}</p>
        <p className="mt-1 text-xs text-ink-2">It is asking</p>
        <p className="text-[0.9375rem] font-medium text-ink">Delete the unused migrations in db/legacy/?</p>
      </div>

      {s.phase === 'ask' || s.phase === 'signing' ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSend();
          }}
        >
          <div className="flex gap-2" role="group" aria-label="Quick replies">
            {DEMO.replies.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onText(r)}
                aria-pressed={s.replyText === r}
                disabled={sending}
                className={cn(
                  'h-11 flex-1 rounded-full border px-3 text-sm font-medium transition-colors',
                  s.replyText === r ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line-strong/50 bg-surface text-ink hover:bg-surface-2',
                )}
              >
                {r}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="demo-reply">
            Your reply
          </label>
          <input
            id="demo-reply"
            value={s.replyText}
            onChange={(e) => onText(e.target.value)}
            maxLength={200}
            disabled={sending}
            className="h-11 w-full rounded-xl border border-line-strong/70 bg-surface px-3 text-base text-ink focus:border-accent focus:ring-3 focus:ring-accent/25 focus:outline-none"
          />
          <Button type="submit" variant="primary" size="lg" icon="send" fullWidth loading={sending} loadingLabel="Signing on this phone" disabled={!s.phone || !s.replyText.trim()}>
            Sign and send
          </Button>
          {s.error ? <p className="text-sm text-red-strong">{s.error}</p> : null}
          <p className="flex items-center gap-1.5 text-xs text-ink-2">
            <Icon name="lock" size={14} className="text-green-strong" /> Signed on this phone, checked on {DEMO.pcName}
          </p>
        </form>
      ) : null}

      {s.signed && s.phase !== 'signing' ? <SignedSummary s={s} /> : null}

      {s.phase === 'checking' ? (
        <p className="flex items-center gap-2 text-sm text-ink" role="status">
          <Spinner size={16} className="text-accent" /> Sent. {DEMO.pcName} is checking it ({s.checks.length} of 5)…
        </p>
      ) : null}

      {genuineOk && (s.phase === 'accepted' || s.phase === 'tampering' || (s.phase === 'refused' && s.tampered)) ? (
        <div className="rounded-xl border border-green/30 bg-green-soft p-3 text-sm">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <Icon name="checkCircle" size={18} className="text-green-strong" /> Delivered
          </p>
          <p className="mt-0.5 text-ink-2">All 5 checks passed on {DEMO.pcName}. The agent carried on.</p>
        </div>
      ) : null}

      {s.phase === 'accepted' ? (
        <div className="rounded-xl border border-dashed border-red/50 p-3">
          <p className="font-semibold text-ink">Now try to cheat</p>
          <p className="mt-0.5 text-sm text-ink-2">Play a hostile server: change your words on the way, keep the signature.</p>
          <Button variant="danger-soft" icon="edit" fullWidth className="mt-2" onClick={onTamper}>
            Tamper with it
          </Button>
        </div>
      ) : null}

      {s.phase === 'tampering' ? (
        <p className="flex items-center gap-2 text-sm text-ink" role="status">
          <Spinner size={16} className="text-accent" /> The changed copy is being checked…
        </p>
      ) : null}

      {s.phase === 'refused' ? (
        <div className="rounded-xl border border-red/35 bg-red-soft p-3 text-sm" role="alert">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <Icon name="xCircle" size={18} className="text-red-strong" /> Your PC refused a reply
          </p>
          <p className="mt-1 text-ink">Because the signature did not match the words, so it was treated as forged.</p>
          <p className="mt-1 text-ink-2">The server can relay your answers. It can&apos;t write them.</p>
          <Button variant="primary" iconRight="arrowRight" fullWidth className="mt-3" onClick={onNext}>
            Next: approve a decision
          </Button>
        </div>
      ) : null}
    </>
  );
}

function SignedSummary({ s }: { s: DemoState }) {
  const latest = s.tampered && (s.phase === 'tampering' || s.phase === 'refused') ? s.tampered : s.signed!;
  return (
    <details className="group rounded-xl border border-line bg-surface p-3 text-sm">
      <summary className="flex min-h-6 list-none items-center gap-2 font-medium text-ink [&::-webkit-details-marker]:hidden">
        <Icon name="key" size={16} className="text-accent" />
        <span className="flex-1">
          Signed by {DEMO.phoneName}{' '}
          <span className="font-mono text-xs text-ink-2">{s.phone?.fingerprint.slice(0, 9)}…</span>
        </span>
        <Icon name="chevronDown" size={16} className="text-ink-2 transition-transform group-open:rotate-180" />
        <span className="sr-only">Show what was signed</span>
      </summary>
      <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-surface-2 p-2 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap text-ink wrap-anywhere">
        {JSON.stringify(latest.envelope, null, 1)}
      </pre>
      <p className="mt-2 font-mono text-[0.6875rem] text-ink-2 wrap-anywhere">signature: {latest.signature}</p>
    </details>
  );
}

function PhoneStep2({ s, onDecide, onNext }: PhoneProps) {
  return (
    <>
      <div className="rounded-xl border border-line bg-surface p-3">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber px-2 py-0.5 text-xs font-semibold text-amber-ink">
          <Icon name="decision" size={12} strokeWidth={2} /> Needs approval
        </span>
        <p className="mt-2 text-[0.9375rem] font-medium text-ink">{DEMO.decision}</p>
        <p className="mt-1 text-xs text-ink-2">Proposed by {DEMO.sessionA.title} · {DEMO.project}</p>
        <p className="mt-2 rounded-lg bg-surface-2 px-2 py-1.5 font-mono text-[0.6875rem] text-ink wrap-anywhere">DECISION: &ldquo;{DEMO.decision}&rdquo;</p>
      </div>
      {s.phase === 'proposed' ? (
        <div className="grid grid-cols-2 gap-2">
          <Button variant="danger-soft" icon="x" onClick={() => onDecide('killed')}>
            Kill
          </Button>
          <Button variant="primary" icon="check" onClick={() => onDecide('approved')}>
            Approve
          </Button>
        </div>
      ) : (
        <div className={cn('rounded-xl border p-3 text-sm', s.decision === 'approved' ? 'border-green/30 bg-green-soft' : 'border-line bg-surface-2')} role="status">
          <p className="font-semibold text-ink">{s.decision === 'approved' ? 'Approved' : 'Killed'}</p>
          <p className="mt-0.5 text-ink-2">
            {s.decision === 'approved' ? 'Every session in billing-api hears it on its next prompt.' : 'No session had heard it, so none will be told.'}
          </p>
          <Button variant="primary" iconRight="arrowRight" fullWidth className="mt-3" onClick={onNext}>
            Next: hear it
          </Button>
        </div>
      )}
      <p className="text-xs text-ink-2">Agents can propose. Only you can approve.</p>
    </>
  );
}

function PhoneStep3({ s, onPrompt }: PhoneProps) {
  return (
    <>
      <div className="rounded-xl border border-line bg-surface p-3">
        <p className="text-sm font-semibold text-ink">What sessions in billing-api are told</p>
        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
          <li className="flex items-start gap-2">
            <Icon name={s.decision === 'approved' ? 'checkCircle' : 'xCircle'} size={16} className={cn('mt-0.5 shrink-0', s.decision === 'approved' ? 'text-green-strong' : 'text-ink-3')} />
            <span className={s.decision === 'approved' ? 'text-ink' : 'text-ink-2 line-through'}>{DEMO.decision}</span>
          </li>
          <li className="flex items-start gap-2">
            <Icon name="rules" size={16} className="mt-0.5 shrink-0 text-accent" />
            <span className="text-ink">Rule: {DEMO.rule}</span>
          </li>
        </ul>
      </div>
      {s.phase === 'prompt' ? (
        <Button variant="primary" size="lg" icon="terminal" fullWidth onClick={onPrompt}>
          Type a prompt at the desk
        </Button>
      ) : (
        <div className="rounded-xl border border-green/30 bg-green-soft p-3 text-sm" role="status">
          <p className="font-semibold text-ink">That is the loop</p>
          <p className="mt-0.5 text-ink-2">Answer from anywhere, decide once, and every session hears it. Nothing ran in the cloud.</p>
        </div>
      )}
    </>
  );
}

function LiveCheckRow({ run }: { run: LiveCheck }) {
  const [state, setState] = useState<{ phase: 'idle' | 'running' | 'done' | 'failed'; ms?: number; woke?: boolean }>({ phase: 'idle' });
  return (
    <div className="mt-4 flex flex-col gap-2 rounded-2xl border border-line p-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-ink-2">
        {state.phase === 'done'
          ? `A real database query on the deployed backend took ${state.ms} ms${state.woke ? ', including waking it up' : ''}.`
          : state.phase === 'failed'
            ? 'Cloud unreachable right now. Everything above still works offline.'
            : 'Optional: run one real query on the deployed backend.'}
      </p>
      <Button
        size="sm"
        icon="cloud"
        loading={state.phase === 'running'}
        loadingLabel="Checking (may wake the backend)"
        onClick={async () => {
          setState({ phase: 'running' });
          try {
            const r = await run();
            setState({ phase: 'done', ms: r.ms, woke: r.wokeUp });
          } catch {
            setState({ phase: 'failed' });
          }
        }}
      >
        Run live cloud check
      </Button>
    </div>
  );
}

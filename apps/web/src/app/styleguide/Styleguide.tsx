'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { SessionStatus } from '@/lib/core';
import type { ReplyStatusView } from '@/data/types';
import type { RefusalReason } from '@/lib/reasons';
import { nowSeconds } from '@/lib/time';
import { useMounted } from '@/lib/use-now';
import { Logo } from '@/components/app/Logo';
import { ThemeControl } from '@/components/app/ThemeControl';
import { SentBubble, type Delivery } from '@/components/screens/session/SentMessage';
import { AgentText, CodeBlock } from '@/components/ui/AgentText';
import { Badge, StatusPill } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button, ButtonLink, IconButton } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { DeviceChip } from '@/components/ui/DeviceChip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input, TextArea } from '@/components/ui/Field';
import { Fingerprint } from '@/components/ui/Fingerprint';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';
import { Skeleton, SkeletonCards } from '@/components/ui/Skeleton';
import { Switch } from '@/components/ui/Switch';
import { Timer } from '@/components/ui/Timer';
import { ToastProvider, useToast } from '@/components/ui/Toast';

const SWATCHES = [
  ['canvas', 'bg-canvas'],
  ['surface', 'bg-surface'],
  ['surface-2', 'bg-surface-2'],
  ['surface-3', 'bg-surface-3'],
  ['line', 'bg-line'],
  ['line-strong', 'bg-line-strong'],
  ['ink', 'bg-ink'],
  ['ink-2', 'bg-ink-2'],
  ['accent', 'bg-accent'],
  ['accent-soft', 'bg-accent-soft'],
  ['amber (needs you)', 'bg-amber'],
  ['amber-soft', 'bg-amber-soft'],
  ['green (working)', 'bg-green'],
  ['green-soft', 'bg-green-soft'],
  ['red (refused)', 'bg-red'],
  ['red-soft', 'bg-red-soft'],
] as const;

const STATUSES: SessionStatus[] = ['NEEDS_YOU', 'PERMISSION', 'QUESTION', 'WORKING', 'UNRESPONSIVE', 'IDLE', 'DONE'];

const LONG = `I traced the failures in last night's import. 41 of 3,200 batches failed, all between 02:10 and 02:14, all with \`ECONNRESET\` from the warehouse API. The retry logic uses a fixed delay:

\`\`\`ts
for (let attempt = 1; attempt <= 3; attempt++) {
  try { return await pushBatch(batch); }
  catch (err) { if (attempt === 3) throw err; await sleep(30_000); /* every batch retries on the same beat */ }
}
\`\`\`

All three attempts land inside the same four-minute outage, so every retry fails the same way. Option 1 is exponential backoff with jitter; option 2 keeps the fixed delay with more attempts, which could trip the API's rate limit of 600 requests a minute.

Should I switch the retry to exponential backoff with jitter, or keep the fixed delay and just raise the attempt count?`;

/** The signed-in routes, live: they show whatever account this browser is signed in to. */
const SCREENS: Array<[string, string]> = [
  ['Queue', '/app'],
  ['Devices', '/app/devices'],
  ['Rules', '/app/rules'],
  ['Decisions', '/app/decisions'],
  ['Setup', '/app/setup'],
];

export function Styleguide() {
  return (
    <ToastProvider>
      <StyleguideBody />
    </ToastProvider>
  );
}

function StyleguideBody() {
  const mounted = useMounted();
  const toast = useToast();
  const [sheet, setSheet] = useState(false);
  const [seg, setSeg] = useState<'a' | 'b' | 'c'>('a');
  const [sw, setSw] = useState(true);
  const [text, setText] = useState('Yes, go ahead with option 1.');
  const [near, setNear] = useState('x'.repeat(150));

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 pt-safe backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-gutter py-3 sm:px-6">
          <Link href="/" className="-m-1 rounded-xl p-1">
            <Logo />
          </Link>
          <div className="w-64">
            <ThemeControl />
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-6xl px-gutter pt-6 pb-16 sm:px-6">
        <h1 className="text-3xl font-bold tracking-tight text-ink">Style guide</h1>
        <p className="mt-2 max-w-2xl text-ink-2">
          Every component and state in one place. Switch the theme above to check both. The frames at the bottom are the real screens,
          showing the account this browser is signed in to.
        </p>
        <nav aria-label="Sections" className="mt-4 flex flex-wrap gap-2 text-sm">
          {['Colour', 'Type', 'Buttons', 'Status', 'Banners', 'Fields', 'Cards', 'Overlays', 'Loading and empty', 'Agent text', 'Devices and time', 'Delivery', 'Screens'].map((s) => (
            <a key={s} href={`#${s.toLowerCase().replace(/\s+/g, '-')}`} className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2 hover:text-ink">
              {s}
            </a>
          ))}
        </nav>

        <Section title="Colour">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {SWATCHES.map(([name, cls]) => (
              <div key={name} className="overflow-hidden rounded-xl border border-line bg-surface">
                <div className={`h-14 ${cls}`} />
                <p className="px-3 py-2 font-mono text-xs text-ink-2">{name}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm text-ink-2">
            Amber always means &ldquo;needs you&rdquo;, green working or delivered, red refused or risky; the cobalt accent is for actions. Status
            colour always comes with a word and an icon.
          </p>
        </Section>

        <Section title="Type">
          <div className="flex flex-col gap-3">
            <p className="text-3xl font-bold tracking-tight text-ink">Page title, 30 bold</p>
            <p className="text-xl font-semibold text-ink">It is asking: Should I delete them?</p>
            <p className="text-base text-ink">Body text in the system sans, 16 px, for reading on a phone.</p>
            <p className="text-sm text-ink-2">Secondary text, 14 px, ink-2.</p>
            <p className="font-mono text-[0.875rem] text-ink">Agent output and commands: monospace, 14 px, 1.65 line height.</p>
          </div>
        </Section>

        <Section title="Buttons">
          <Row label="Variants">
            <Button variant="primary" icon="send">Sign and send</Button>
            <Button>Secondary</Button>
            <Button variant="ghost" icon="clock">Ghost</Button>
            <Button variant="danger-soft" icon="x">Deny</Button>
            <Button variant="danger" icon="trash">Revoke access</Button>
            <Button variant="amber">Amber</Button>
          </Row>
          <Row label="Sizes">
            <Button size="sm">Small</Button>
            <Button>Medium (44 px)</Button>
            <Button size="lg" variant="primary">Large (52 px)</Button>
          </Row>
          <Row label="States">
            <Button variant="primary" loading loadingLabel="Signing">Sign and send</Button>
            <Button variant="primary" disabled>Disabled</Button>
            <ButtonLink href="#buttons" iconRight="arrowRight">Link styled as button</ButtonLink>
            <IconButton icon="refresh" label="Refresh now" />
            <IconButton icon="edit" label="Edit" variant="secondary" />
          </Row>
        </Section>

        <Section title="Status">
          <Row label="Session status">
            {STATUSES.map((s) => (
              <StatusPill key={s} status={s} />
            ))}
          </Row>
          <Row label="Solid (the one most important on a screen)">
            <StatusPill status="NEEDS_YOU" solid />
            <StatusPill status="PERMISSION" solid />
          </Row>
          <Row label="Badges">
            <Badge tone="neutral" icon="eyeOff">2 items hidden</Badge>
            <Badge tone="neutral" icon="pc">Answer at your desk</Badge>
            <Badge tone="green" icon="shieldCheck">Trusted</Badge>
            <Badge tone="amber" icon="alert">Not trusted yet</Badge>
            <Badge tone="red" icon="xCircle">Revoked</Badge>
            <Badge tone="accent">Layout</Badge>
          </Row>
        </Section>

        <Section title="Banners">
          <div className="flex flex-col gap-3">
            <Banner tone="info" busy title="Waking up the service">It rests when nobody uses it. About 8 more seconds.</Banner>
            <Banner tone="warn" title="Studio PC doesn't trust this device yet" action={<Button size="sm">How to confirm</Button>}>
              Its replies would be refused. Confirm the fingerprint on your PC first.
            </Banner>
            <Banner tone="error" title="This browser can't sign replies">Use a current Chrome, Safari, Edge or Firefox.</Banner>
            <Banner tone="success" title="Kitchen laptop is paired">No key was shown or copied.</Banner>
            <Banner tone="neutral" icon="signalOff" title="Studio PC is not reachable since 14:02">
              It may be asleep or off, or its program stopped.
            </Banner>
          </div>
        </Section>

        <Section title="Fields">
          <div className="grid gap-6 md:grid-cols-2">
            <Input label="Name for this device" defaultValue="Pixel 8" hint="Shown on your PC when it asks you to confirm." />
            <Input label="Code shown on your PC" defaultValue="K7QM-4TZ0" error="Codes never use 0. They only use letters and the digits 2 to 9." className="font-mono tracking-widest" />
            <TextArea label="Reply to the agent" value={text} onValueChange={setText} maxChars={4000} rows={2} />
            <TextArea label="Rule (near the limit)" value={near} onValueChange={setNear} maxChars={160} rows={2} />
            <SegmentedControl
              label="Segmented control"
              hideLabel={false}
              value={seg}
              onChange={setSeg}
              options={[
                { value: 'a', label: 'To approve (2)' },
                { value: 'b', label: 'Active (2)' },
                { value: 'c', label: 'Past (2)' },
              ]}
              fullWidth
            />
            <div className="flex items-center gap-3">
              <span id="sg-switch" className="text-sm font-medium text-ink">
                Run the tests before saying a task is done.
              </span>
              <Switch checked={sw} onChange={setSw} labelledBy="sg-switch" />
            </div>
          </div>
        </Section>

        <Section title="Cards">
          <div className="grid gap-3 md:grid-cols-2">
            <Card>
              <CardHeader title="Plain card" description="Surface, border, soft shadow." action={<IconButton icon="more" label="More" />} />
              <p className="text-sm text-ink-2">Content.</p>
            </Card>
            {(['amber', 'green', 'red', 'neutral'] as const).map((t) => (
              <Card key={t} edgeTone={t}>
                <p className="font-medium text-ink">Edge tone: {t}</p>
                <p className="text-sm text-ink-2">Always paired with a label in the card.</p>
              </Card>
            ))}
          </div>
        </Section>

        <Section title="Overlays">
          <Row label="Sheet (bottom on phones, centred on wide screens) and toasts">
            <Button onClick={() => setSheet(true)}>Open sheet</Button>
            <Button onClick={() => toast({ title: 'Approved', description: 'Sessions in billing-api hear it on their next prompt.' })}>Success toast</Button>
            <Button onClick={() => toast({ title: 'Away', description: 'Questions will wait here for you.', tone: 'info' })}>Info toast</Button>
            <Button onClick={() => toast({ title: "Couldn't change that", description: 'Check your connection.', tone: 'error' })}>Error toast</Button>
          </Row>
          <Sheet
            open={sheet}
            onClose={() => setSheet(false)}
            title="Deny with a reason"
            description="The agent sees your reason and can try another way."
            footer={
              <>
                <Button onClick={() => setSheet(false)}>Cancel</Button>
                <Button variant="danger" icon="x" onClick={() => setSheet(false)}>
                  Sign and deny
                </Button>
              </>
            }
          >
            <TextArea label="Reason for the agent" value="Archive the folder instead of deleting it." onValueChange={() => {}} maxChars={500} rows={3} />
          </Sheet>
        </Section>

        <Section title="Loading and empty">
          <div className="grid gap-4 md:grid-cols-2">
            <SkeletonCards count={1} />
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-10 w-full" />
            </div>
            <EmptyState icon="checkCircle" tone="green" title="Nothing needs you" compact>
              All 6 sessions are working or finished.
            </EmptyState>
            <EmptyState icon="pc" tone="accent" title="Connect your first PC" compact action={<Button variant="primary">Start setup</Button>}>
              Setup takes about five minutes.
            </EmptyState>
          </div>
        </Section>

        <Section title="Agent text">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <p className="mb-2 text-sm text-ink-2">Long output with code, collapsed at 600 characters</p>
              <AgentText text={LONG} />
            </Card>
            <Card>
              <p className="mb-2 text-sm text-ink-2">A hidden secret</p>
              <AgentText text={"The deploy failed because `.env.staging` still had the old key:\n\nAWS_SECRET_ACCESS_KEY=[removed: looks like an AWS secret key]\n\nShould I purge it from git history?"} />
              <p className="mt-4 mb-2 text-sm text-ink-2">Code block that scrolls sideways</p>
              <CodeBlock text={'npm run db:migrate -- --to 20261219_amounts_to_cents --dry-run --verbose --connection postgres://localhost:5432/billing'} label="Bash" copy />
            </Card>
          </div>
        </Section>

        <Section title="Devices and time">
          <div className="grid gap-4 md:grid-cols-2">
            <Card className="flex flex-col gap-4">
              <DeviceChip kind="pc" name="Studio PC" meta="Windows · online" statusTone="green" />
              <DeviceChip kind="phone" name="Pixel 8" meta="Trusted by Studio PC" statusTone="green" thisDevice />
              <DeviceChip kind="tablet" name="iPad Air" meta="Not trusted by any PC yet" statusTone="amber" />
              <DeviceChip kind="phone" name="Pixel 3" meta="Revoked: its replies are refused" statusTone="red" muted />
              <div className="flex flex-wrap gap-2">
                <DeviceChip inline kind="pc" name="Studio PC" statusTone="green" />
                <DeviceChip inline kind="phone" name="Pixel 8" />
              </div>
            </Card>
            <Card className="flex flex-col gap-4">
              <Fingerprint value="3f9c-07ab-d41e-88c2-5b60" size="lg" />
              <Fingerprint value="3f9c-07ab-d41e-88c2-5b60" />
              <Fingerprint value="3f9c-07ab-d41e-88c2-5b60" size="sm" />
              {mounted ? (
                <div className="flex flex-wrap gap-4">
                  <Timer since={nowSeconds() - 20} />
                  <Timer since={nowSeconds() - 4 * 60} />
                  <Timer since={nowSeconds() - 14 * 60} urgentAfterMin={10} />
                  <Timer since={nowSeconds() - 2 * 3600 - 5 * 60} />
                </div>
              ) : null}
            </Card>
          </div>
        </Section>

        <Section title="Delivery">
          {mounted ? <DeliveryStates /> : null}
        </Section>

        <Section title="Screens">
          <p className="mb-4 max-w-2xl text-ink-2">
            The real app routes in phone-sized frames, live against the API (sign in first; in development the API dev server must be
            running). Each frame polls while this page is visible. Frames load as you scroll.
          </p>
          <div className="grid gap-6 sm:grid-cols-[repeat(auto-fill,minmax(392px,1fr))]">
            {SCREENS.map(([label, href]) => (
              <figure key={href} className="flex flex-col gap-2">
                <figcaption className="flex items-center justify-between gap-2 text-sm font-medium text-ink">
                  {label}
                  <a href={href} target="_blank" rel="noreferrer" className="text-sm font-normal text-accent hover:underline">
                    Open
                  </a>
                </figcaption>
                <iframe
                  title={`Screen: ${label}`}
                  src={href}
                  loading="lazy"
                  className="h-[760px] w-full max-w-[390px] rounded-[1.75rem] border-[5px] border-[#23272e] bg-canvas"
                />
              </figure>
            ))}
          </div>
        </Section>
      </main>
    </div>
  );
}

function DeliveryStates() {
  const now = nowSeconds();
  const base: ReplyStatusView = {
    reply_id: '0f8a2c1e-6b3d-4e57-9a10-2c4d6e8f0a1b',
    session_id: 's',
    wait_event_id: 'w',
    action: 'reply',
    text: 'Go with option 1, exponential backoff with jitter.',
    state: 'queued',
    sent_at: now - 20,
    updated_at: now - 4,
  };
  const states: Array<[string, Delivery]> = [
    ['Signing', { phase: 'signing', action: 'reply' }],
    ['Queued', { phase: 'status', status: base }],
    ['Delivered', { phase: 'status', status: { ...base, state: 'delivered' } }],
    ['Failed (offline)', { phase: 'failed', action: 'reply', message: 'Reconnect and try again.', offline: true }],
    ...(['bad_signature', 'no_such_wait', 'expired', 'unknown_device', 'not_yet_valid'] as RefusalReason[]).map(
      (r): [string, Delivery] => [`Refused: ${r}`, { phase: 'status', status: { ...base, state: 'refused', reason: r } }],
    ),
  ];
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {states.map(([label, d]) => (
        <div key={label}>
          <p className="mb-1.5 text-sm text-ink-2">{label}</p>
          <SentBubble text="Go with option 1, exponential backoff with jitter." delivery={d} pcName="Studio PC" onRetry={() => {}} />
        </div>
      ))}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = title.toLowerCase().replace(/\s+/g, '-');
  return (
    <section aria-labelledby={`${id}-h`} id={id} className="mt-12 scroll-mt-20">
      <h2 id={`${id}-h`} className="mb-4 border-b border-line pb-2 text-xl font-semibold text-ink">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-4">
      <p className="mb-2 text-sm text-ink-2">{label}</p>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

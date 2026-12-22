'use client';

import type { ReactNode } from 'react';
import type { ReplyAction } from '@/lib/core';
import type { ReplyStatusView } from '@/data/types';
import { REASONS } from '@/lib/reasons';
import { cn } from '@/lib/cn';
import { formatClock, formatFull } from '@/lib/time';
import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon, type IconName } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/Spinner';

/** What the phone knows about a reply it sent. */
export type Delivery =
  | { phase: 'signing'; action: ReplyAction; text?: string }
  | { phase: 'status'; status: ReplyStatusView }
  | { phase: 'failed'; action: ReplyAction; text?: string; message: string; offline: boolean };

const ACTION_WORDS: Record<ReplyAction, string> = {
  reply: 'Your reply',
  permission_allow: 'Allow',
  permission_deny: 'Deny',
  question_answer: 'Your answer',
  release: 'Leave it for later',
};

type StepState = 'done' | 'active' | 'todo' | 'failed';

/** Signed -> relayed -> checked on the PC -> the agent has it. Shown so trust is visible. */
function Steps({ states, pcName }: { states: [StepState, StepState, StepState, StepState]; pcName: string }) {
  const labels = ['Signed on this device', 'Relayed by the cloud', `Checked on ${pcName}`, 'The agent has it'];
  return (
    <ol className="mt-3 grid gap-1.5 text-sm sm:grid-cols-2">
      {labels.map((l, i) => {
        const st = states[i]!;
        const icon: IconName = st === 'done' ? 'checkCircle' : st === 'failed' ? 'xCircle' : 'clock';
        return (
          <li key={l} className={cn('flex items-center gap-2', st === 'todo' ? 'text-ink-3' : 'text-ink')}>
            {st === 'active' ? (
              <Spinner size={16} className="text-accent" />
            ) : (
              <Icon
                name={icon}
                size={16}
                className={cn(st === 'done' && 'text-green-strong', st === 'failed' && 'text-red-strong', st === 'todo' && 'text-ink-3')}
              />
            )}
            <span>
              {l}
              <span className="sr-only">
                {st === 'done' ? ', done' : st === 'active' ? ', in progress' : st === 'failed' ? ', failed' : ', not yet'}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export interface DeliveryCardProps {
  delivery: Delivery;
  pcName: string;
  /** Shown on refusals and failures when the wait is still open. */
  onRetry?: () => void;
  onDismiss?: () => void;
  /** The session is still working, so the PC is holding the reply until it stops. */
  working?: boolean;
}

export function DeliveryCard({ delivery, pcName, onRetry, onDismiss, working }: DeliveryCardProps) {
  if (delivery.phase === 'signing') {
    return (
      <Box tone="neutral" live>
        <Title icon={<Spinner size={20} className="text-accent" />}>Signing on this device…</Title>
        <Steps states={['active', 'todo', 'todo', 'todo']} pcName={pcName} />
      </Box>
    );
  }

  if (delivery.phase === 'failed') {
    return (
      <Box tone="amber" live>
        <Title icon={<Icon name={delivery.offline ? 'signalOff' : 'alert'} size={20} className="text-amber-strong" />}>
          {delivery.offline ? "You're offline. Nothing was sent." : "Couldn't send. Nothing was delivered."}
        </Title>
        <p className="mt-1 text-sm text-ink-2">{delivery.message} Your text is kept below.</p>
        {onRetry ? (
          <div className="mt-3">
            <Button size="sm" icon="refresh" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : null}
      </Box>
    );
  }

  const s = delivery.status;
  const what = ACTION_WORDS[s.action];
  if (s.state === 'queued') {
    return (
      <Box tone="neutral" live>
        <Title icon={<Spinner size={20} className="text-accent" />}>{working ? 'Queued: sends when it stops' : `Sent. Waiting for ${pcName} to check it.`}</Title>
        <p className="mt-1 text-sm text-ink-2">
          {working ? `${pcName} hands it over when the session stops. A newer message replaces it.` : 'Your PC picks replies up every few seconds while you’re away.'}
        </p>
        <Steps states={['done', 'done', 'active', 'todo']} pcName={pcName} />
      </Box>
    );
  }
  if (s.state === 'delivered') {
    return (
      <Box tone="green" live>
        <Title icon={<Icon name="checkCircle" size={20} className="text-green-strong" />}>
          Delivered at {formatClock(s.updated_at)}
        </Title>
        <p className="mt-1 text-sm text-ink-2">
          {pcName} checked the signature and handed it over.{' '}
          {s.action === 'release' ? 'The agent is waiting at your desk.' : 'The agent carried on.'}
        </p>
        {s.text ? (
          <p className="mt-3 rounded-lg bg-surface/70 px-3 py-2 font-mono text-[0.8125rem] wrap-anywhere whitespace-pre-wrap text-ink">
            <span className="sr-only">{what}: </span>
            {s.text}
          </p>
        ) : (
          <p className="mt-3 text-sm font-medium text-ink">{what}</p>
        )}
        <Steps states={['done', 'done', 'done', 'done']} pcName={pcName} />
        {onDismiss ? (
          <button type="button" onClick={onDismiss} className="mt-2 -ml-2 h-11 rounded-xl px-2 text-sm font-medium text-ink-2 hover:bg-surface/60 hover:text-ink">
            Dismiss
          </button>
        ) : null}
      </Box>
    );
  }

  const reason = s.reason ? REASONS[s.reason] : { what: 'it was refused.', next: 'Try again.' };
  const details = [
    `Reply ${s.reply_id}`,
    `Action: ${s.action}`,
    `Refused: ${s.reason ?? 'unknown'}${s.reason_detail ? ` (${s.reason_detail})` : ''}`,
    `Sent: ${formatFull(s.sent_at)}`,
    `Refused at: ${formatFull(s.updated_at)}`,
  ].join('\n');
  return (
    <Box tone="red" live alert>
      <Title icon={<Icon name="xCircle" size={20} className="text-red-strong" />}>
        Your PC did not accept this {s.action === 'reply' ? 'reply' : 'answer'}
      </Title>
      <p className="mt-1 text-[0.9375rem] text-ink">Because {reason.what}</p>
      <p className="mt-1 text-sm text-ink-2">
        <span className="font-semibold text-ink">What to do: </span>
        {reason.next}
      </p>
      <p className="mt-2 text-sm text-ink-2">Nothing reached the agent. It is still waiting, or will time out at your desk.</p>
      <Steps states={['done', 'done', 'failed', 'todo']} pcName={pcName} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {onRetry ? (
          <Button size="sm" icon="refresh" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
        <CopyButton text={details} what="details" showLabel />
        <span className="text-xs text-ink-2">{formatClock(s.updated_at)}</span>
      </div>
    </Box>
  );
}

function Box({ tone, children, live, alert }: { tone: 'neutral' | 'green' | 'red' | 'amber'; children: ReactNode; live?: boolean; alert?: boolean }) {
  return (
    <div
      role={live ? (alert ? 'alert' : 'status') : undefined}
      className={cn(
        'rounded-2xl border p-4',
        tone === 'neutral' && 'border-line bg-surface-2',
        tone === 'green' && 'border-green/30 bg-green-soft',
        tone === 'red' && 'border-red/35 bg-red-soft',
        tone === 'amber' && 'border-amber-line/50 bg-amber-soft',
      )}
    >
      {children}
    </div>
  );
}

function Title({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-start gap-2.5 font-semibold text-ink">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>{children}</span>
    </p>
  );
}

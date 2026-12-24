'use client';

/**
 * A message you sent: your bubble, and under it one small line that changes in place (signing,
 * waiting, delivered). Tapping the line shows the four steps and their times. Something that went
 * wrong is not tucked into the line: it is a red alert under the bubble until you act.
 */
import { useId, useState } from 'react';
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

export const ACTION_WORDS: Record<ReplyAction, string> = {
  reply: 'Your reply',
  permission_allow: 'Allow',
  permission_deny: 'Deny',
  question_answer: 'Your answer',
  release: 'Leave it for later',
};

export const deliveryAction = (d: Delivery): ReplyAction => (d.phase === 'status' ? d.status.action : d.action);

type StepState = 'done' | 'active' | 'todo' | 'failed';

/** Signed -> relayed -> checked on the PC -> the agent has it. Shown so trust is visible. */
function Steps({ states, times, pcName, id }: { states: StepState[]; times: (number | null)[]; pcName: string; id: string }) {
  const labels = ['Signed on this device', 'Relayed by the cloud', `Checked on ${pcName}`, 'The agent has it'];
  return (
    <ol id={id} data-steps className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface px-3 py-2 text-sm">
      {labels.map((l, i) => {
        const st = states[i]!;
        const at = times[i];
        const icon: IconName = st === 'done' ? 'checkCircle' : st === 'failed' ? 'xCircle' : 'clock';
        return (
          <li key={l} className={cn('flex items-center gap-2', st === 'todo' ? 'text-ink-3' : 'text-ink')}>
            {st === 'active' ? (
              <Spinner size={16} className="text-accent" />
            ) : (
              <Icon
                name={icon}
                size={16}
                className={cn('shrink-0', st === 'done' && 'text-green-strong', st === 'failed' && 'text-red-strong', st === 'todo' && 'text-ink-3')}
              />
            )}
            <span className="min-w-0 flex-1">
              {l}
              <span className="sr-only">{st === 'done' ? ', done' : st === 'active' ? ', in progress' : st === 'failed' ? ', failed' : ', not yet'}</span>
            </span>
            {at ? <span className="shrink-0 pl-3 text-xs text-ink-2">{formatClock(at)}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

export interface SentBubbleProps {
  delivery: Delivery;
  pcName: string;
  /** Sends it again, or brings back the buttons to do so. */
  onRetry?: (() => void) | undefined;
  /** The session is still working, so the PC is holding the message until it stops. */
  working?: boolean;
}

/** The status line, or the alert, under your message. */
export function SentStatus({ delivery, pcName, onRetry, working }: SentBubbleProps) {
  const [open, setOpen] = useState(false);
  const stepsId = useId();

  if (delivery.phase === 'failed') {
    return (
      <Alert onRetry={onRetry} icon={delivery.offline ? 'signalOff' : 'alert'} title={delivery.offline ? "You're offline. Nothing was sent." : "Couldn't send. Nothing was delivered."}>
        <p className="text-sm text-ink-2">{delivery.message}</p>
      </Alert>
    );
  }
  const s = delivery.phase === 'status' ? delivery.status : null;
  if (s?.state === 'refused') {
    const reason = s.reason ? REASONS[s.reason] : { what: 'it was refused.', next: 'Try again.' };
    const details = [
      `Reply ${s.reply_id}`,
      `Action: ${s.action}`,
      `Refused: ${s.reason ?? 'unknown'}${s.reason_detail ? ` (${s.reason_detail})` : ''}`,
      `Sent: ${formatFull(s.sent_at)}`,
      `Refused at: ${formatFull(s.updated_at)}`,
    ].join('\n');
    return (
      <Alert
        onRetry={onRetry}
        icon="xCircle"
        title={`Your PC did not accept this ${s.action === 'reply' ? 'reply' : 'answer'}`}
        extra={<CopyButton text={details} what="details" showLabel />}
      >
        <p className="text-[0.9375rem] text-ink">Because {reason.what}</p>
        <p className="text-sm text-ink-2">
          <span className="font-semibold text-ink">What to do: </span>
          {reason.next}
        </p>
        <p className="text-sm text-ink-2">Nothing reached the agent. It is still waiting, or will time out at your desk.</p>
      </Alert>
    );
  }

  const delivered = s?.state === 'delivered';
  const words = !s
    ? 'Signing…'
    : delivered
      ? `Delivered ${formatClock(s.updated_at)} · checked on ${pcName}`
      : working
        ? 'Queued: sends when it stops'
        : `Sent, waiting for ${pcName}…`;
  const states: StepState[] = !s ? ['active', 'todo', 'todo', 'todo'] : delivered ? ['done', 'done', 'done', 'done'] : ['done', 'done', 'active', 'todo'];
  const times = !s ? [null, null, null, null] : delivered ? [s.sent_at, s.sent_at, s.updated_at, s.updated_at] : [s.sent_at, s.sent_at, null, null];
  return (
    <div className="flex max-w-full flex-col items-end gap-1">
      <button
        type="button"
        data-sent-line={!s ? 'signing' : s.state}
        aria-expanded={open}
        aria-controls={stepsId}
        onClick={() => setOpen((v) => !v)}
        className="-mr-1 flex min-h-8 items-center gap-1.5 rounded-lg px-1 text-right text-xs text-ink-2 hover:text-ink pointer-coarse:min-h-10"
      >
        {delivered ? <Icon name="checkCircle" size={14} className="shrink-0 text-green-strong" /> : <Spinner size={12} className="text-accent" />}
        <span role="status">{words}</span>
        <Icon name="chevronDown" size={14} className={cn('shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open ? <Steps id={stepsId} states={states} times={times} pcName={pcName} /> : null}
    </div>
  );
}

function Alert({ icon, title, children, onRetry, extra }: { icon: IconName; title: string; children: React.ReactNode; onRetry?: (() => void) | undefined; extra?: React.ReactNode }) {
  return (
    <div role="alert" data-sent-problem className="flex w-full flex-col gap-1.5 rounded-2xl border border-red/35 bg-red-soft p-3 text-left">
      <p className="flex items-start gap-2 font-semibold text-ink">
        <Icon name={icon} size={20} className="mt-0.5 shrink-0 text-red-strong" />
        <span>{title}</span>
      </p>
      {children}
      {onRetry || extra ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {onRetry ? (
            <Button size="sm" icon="refresh" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
          {extra}
        </div>
      ) : null}
    </div>
  );
}

/** Your message before the computer has written it into the conversation, with its line. */
export function SentBubble({ text, ...status }: SentBubbleProps & { text: string | null }) {
  return (
    <div data-sent className="flex flex-col items-end gap-1 pl-6">
      {text !== null ? (
        <>
          <p className="text-xs font-medium text-ink-2">You</p>
          <div data-sent-text className="max-w-full rounded-2xl rounded-tr-md bg-accent-soft px-3 py-2 text-[0.9375rem] leading-[1.5] whitespace-pre-wrap text-ink wrap-anywhere">
            {text}
          </div>
        </>
      ) : null}
      <SentStatus {...status} />
    </div>
  );
}

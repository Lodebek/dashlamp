'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { QuestionSpec } from '@/lib/core';
import { MAX_REPLY_TEXT_CHARS } from '@/lib/core';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { looksLikeSecret } from '@/lib/status';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Field';
import { Fingerprint } from '@/components/ui/Fingerprint';
import { Icon } from '@/components/ui/icons';
import { Sheet } from '@/components/ui/Sheet';

// ---------------------------------------------------------------------------
// Permission: exactly what will run
// ---------------------------------------------------------------------------

/**
 * The command, wrapped (never scrolled sideways) so nothing hides off-screen. If it is taller
 * than its box, `onSeen` fires only once the reader has scrolled to the end (story A1).
 */
export function CommandView({ command, tool, onSeen }: { command: string; tool?: string; onSeen: (seen: boolean) => void }) {
  const ref = useRef<HTMLPreElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [seen, setSeen] = useState(false);
  // Whether the reader has been at the end. Fitting on screen counts only while it still fits:
  // if the box later overflows (a narrower window, a late font), Allow goes off again.
  const reachedEnd = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const o = el.scrollHeight > el.clientHeight + 2;
      setOverflows(o);
      setSeen(!o || reachedEnd.current);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [command]);

  useEffect(() => onSeen(seen), [seen, onSeen]);

  return (
    <figure className="min-w-0 overflow-hidden rounded-xl border border-line-strong/50 bg-surface-2">
      <figcaption className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs font-semibold tracking-wide text-ink-2 uppercase">
        <Icon name="terminal" size={16} />
        {tool ?? 'Command'}
      </figcaption>
      <pre
        ref={ref}
        tabIndex={0}
        aria-label="The exact command"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) {
            reachedEnd.current = true;
            setSeen(true);
          }
        }}
        className="max-h-[50dvh] overflow-y-auto p-3 font-mono text-[0.875rem] leading-relaxed wrap-anywhere whitespace-pre-wrap text-ink"
      >
        <code>{command}</code>
      </pre>
      {overflows && !seen ? (
        <p className="flex items-center gap-1.5 border-t border-line px-3 py-2 text-sm text-ink-2">
          <Icon name="chevronDown" size={16} /> Scroll to the end to read all of it before allowing.
        </p>
      ) : null}
    </figure>
  );
}

export function DenySheet({
  open,
  onClose,
  onDeny,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  onDeny: (reason: string) => void;
  busy?: boolean;
}) {
  const [reason, setReason] = useState('');
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Deny with a reason"
      description="The agent sees your reason and can try another way."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" icon="x" loading={busy} onClick={() => onDeny(reason.trim())}>
            Sign and deny
          </Button>
        </>
      }
    >
      <TextArea
        label="Reason for the agent"
        value={reason}
        onValueChange={setReason}
        maxChars={500}
        rows={3}
        placeholder="For example: don't delete the legacy folder, archive it instead."
        autoFocus
      />
    </Sheet>
  );
}

export function ConfirmAllowSheet({
  open,
  onClose,
  onAllow,
  command,
  risk,
  pcName,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  onAllow: () => void;
  command: string;
  risk: string;
  pcName: string;
  busy?: boolean;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Allow this on ${pcName}?`}
      description={`${risk}. Check it once more.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="check" loading={busy} onClick={onAllow}>
            Sign and allow
          </Button>
        </>
      }
    >
      <pre className="max-h-[40vh] overflow-y-auto rounded-xl border border-red/35 bg-red-soft p-3 font-mono text-[0.875rem] leading-relaxed wrap-anywhere whitespace-pre-wrap text-ink">
        {command}
      </pre>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Question: large choices
// ---------------------------------------------------------------------------

export type Answers = Record<string, { picked: string[]; other: string }>;

export function answersComplete(questions: QuestionSpec[], answers: Answers) {
  return questions.every((q) => {
    const a = answers[q.question];
    if (!a) return false;
    return a.picked.some((p) => p !== '__other') || (a.picked.includes('__other') && a.other.trim().length > 0);
  });
}

export function answersPayload(questions: QuestionSpec[], answers: Answers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questions) {
    const a = answers[q.question];
    if (!a) continue;
    const labels = a.picked.map((p) => (p === '__other' ? a.other.trim() : p)).filter(Boolean);
    out[q.question] = labels.join(', ');
  }
  return out;
}

export function QuestionFields({
  questions,
  answers,
  onChange,
  disabled,
}: {
  questions: QuestionSpec[];
  answers: Answers;
  onChange: (next: Answers) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-6">
      {questions.map((q, qi) => (
        <QuestionFieldset
          key={q.question}
          q={q}
          index={qi}
          count={questions.length}
          value={answers[q.question] ?? { picked: [], other: '' }}
          disabled={disabled}
          onChange={(v) => onChange({ ...answers, [q.question]: v })}
        />
      ))}
    </div>
  );
}

function QuestionFieldset({
  q,
  index,
  count,
  value,
  onChange,
  disabled,
}: {
  q: QuestionSpec;
  index: number;
  count: number;
  value: { picked: string[]; other: string };
  onChange: (v: { picked: string[]; other: string }) => void;
  disabled?: boolean;
}) {
  const name = useId();
  const multi = !!q.multiSelect;
  const otherId = useId();
  const toggle = (label: string) => {
    if (!multi) return onChange({ ...value, picked: [label] });
    const has = value.picked.includes(label);
    onChange({ ...value, picked: has ? value.picked.filter((p) => p !== label) : [...value.picked, label] });
  };
  const options = [...q.options.map((o) => ({ ...o, value: o.label })), { label: 'Something else', description: 'Type your own answer.', value: '__other' }];

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-3 w-full">
        <span className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          {q.header ? (
            <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent-strong">{q.header}</span>
          ) : null}
          {count > 1 ? <span>Question {index + 1} of {count}</span> : null}
          <span>{multi ? 'Pick any' : 'Pick one'}</span>
        </span>
        <span className="mt-1.5 block text-[1.0625rem] leading-snug font-semibold text-ink">{q.question}</span>
      </legend>
      <div className="flex flex-col gap-2">
        {options.map((o) => {
          const checked = value.picked.includes(o.value);
          return (
            <label
              key={o.value}
              className={cn(
                'flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
                checked ? 'border-accent bg-accent-soft' : 'border-line-strong/50 bg-surface hover:bg-surface-2',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={name}
                value={o.value}
                checked={checked}
                onChange={() => toggle(o.value)}
                aria-describedby={o.value === '__other' && checked ? otherId : undefined}
                className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]"
              />
              <span className="min-w-0">
                <span className="block font-medium text-ink">{o.label}</span>
                {o.description ? <span className="mt-0.5 block text-sm text-ink-2">{o.description}</span> : null}
              </span>
            </label>
          );
        })}
        {value.picked.includes('__other') ? (
          <TextArea
            id={otherId}
            label="Your answer"
            value={value.other}
            onValueChange={(t) => onChange({ ...value, other: t })}
            maxChars={500}
            rows={2}
            autoFocus
          />
        ) : null}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Free-text reply
// ---------------------------------------------------------------------------

const QUICK = ['Continue', 'Yes, go ahead', 'No, stop there', 'Stop and summarise'];

export function Composer({
  value,
  onChange,
  onSend,
  busy,
  disabled,
  mode = 'reply',
}: {
  /** 'reply' answers a session that asked; 'message' and 'queue' write to one that did not. */
  mode?: 'reply' | 'message' | 'queue';
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  busy?: boolean;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const secret = looksLikeSecret(value);
  const tooLong = value.length > MAX_REPLY_TEXT_CHARS;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() && !tooLong) onSend();
      }}
    >
      {mode === 'reply' ? (
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]" role="group" aria-label="Quick replies">
        {QUICK.map((q) => (
          <button
            key={q}
            type="button"
            disabled={disabled}
            onClick={() => {
              onChange(q);
              ref.current?.focus();
            }}
            className={cn(
              'h-10 shrink-0 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors pointer-coarse:h-11',
              value === q ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line-strong/50 bg-surface text-ink hover:bg-surface-2',
            )}
          >
            {q}
          </button>
        ))}
      </div>
      ) : null}
      {secret ? (
        <Banner tone="warn" title="This looks like a password or key">
          Replies are signed, not encrypted: they pass through the cloud on the way to your PC. Only send it if you mean to.
        </Banner>
      ) : null}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TextArea
            ref={ref}
            label="Your reply"
            hideLabel
            value={value}
            onValueChange={onChange}
            maxChars={MAX_REPLY_TEXT_CHARS}
            countFrom={Math.floor(MAX_REPLY_TEXT_CHARS * 0.75)}
            rows={1}
            maxRows={5}
            placeholder={mode === 'reply' ? 'Type a reply' : 'Send a message'}
            disabled={disabled}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                if (value.trim() && !tooLong) onSend();
              }
            }}
          />
        </div>
        {/* The words stay for screen readers and wide screens; a phone shows the arrow. */}
        <Button type="submit" variant="primary" size="md" icon="send" loading={busy} loadingLabel="Signing" disabled={disabled || !value.trim() || tooLong} className="shrink-0 max-sm:px-3.5">
          <span className="max-sm:sr-only">Sign and send</span>
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Trust line and its explanation
// ---------------------------------------------------------------------------

export function TrustLine({
  deviceName,
  pcName,
  fingerprint,
  unconfirmed,
}: {
  deviceName: string;
  pcName: string;
  fingerprint?: string;
  /** The PC has neither accepted nor refused a reply from this device yet. */
  unconfirmed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="-mx-2 flex min-h-8 items-center gap-1.5 rounded-lg px-2 text-left text-xs text-ink-2 hover:bg-surface-2 hover:text-ink lg:min-h-11 lg:gap-2 lg:text-sm"
      >
        <Icon name="lock" size={14} className="shrink-0 text-green-strong" />
        <span>
          Signed on <span className="font-medium text-ink">{deviceName}</span>, checked on{' '}
          <span className="font-medium text-ink">{pcName}</span>
        </span>
        <Icon name="info" size={14} className="ml-auto shrink-0" />
        <span className="sr-only">How this works</span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="How your answer is protected">
        <ol className="flex flex-col gap-4">
          {[
            ['key', 'This device signs it', `It uses a key that was made on ${deviceName} and can't be copied off it.`],
            ['cloud', 'The cloud only relays it', `${BRAND.name}'s server passes it on. It can't change your words or make up a reply.`],
            ['shieldCheck', `${pcName} checks it`, 'The signature, that it answers this exact question, and that it is fresh and not reused.'],
            ['checkCircle', 'Only then does the agent see it', "If any check fails, nothing reaches the agent and you'll see why here."],
          ].map(([icon, title, body], i) => (
            <li key={i} className="flex gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-accent-strong">
                <Icon name={icon as 'key'} size={20} />
              </span>
              <span>
                <span className="block font-semibold text-ink">{title}</span>
                <span className="block text-sm text-ink-2">{body}</span>
              </span>
            </li>
          ))}
        </ol>
        {unconfirmed ? (
          <p className="mt-5 flex items-start gap-2 text-sm text-ink-2">
            <Icon name="shield" size={16} className="mt-0.5 shrink-0" />
            <span>
              {pcName} has not accepted a reply from this device yet. If you have not confirmed this device there, the reply is refused and
              you will see why here. To confirm it, open Devices and compare the fingerprint with the one the PC shows.
            </span>
          </p>
        ) : null}
        {fingerprint ? (
          <div className="mt-5 rounded-xl border border-line p-3">
            <p className="mb-2 text-sm text-ink-2">This device&apos;s fingerprint (the same code your PC shows for it):</p>
            <Fingerprint value={fingerprint} label={`${deviceName} fingerprint`} />
          </div>
        ) : null}
      </Sheet>
    </>
  );
}

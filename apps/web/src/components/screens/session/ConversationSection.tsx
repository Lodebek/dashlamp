'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { PcConnection } from '@/data/types';
import { waitNote } from '@/lib/conversation-wait';
import type { ConversationTurn } from '@/lib/core';
import { cn } from '@/lib/cn';
import { formatClock, formatDate } from '@/lib/time';
import { AgentText, type FileLinks } from '@/components/ui/AgentText';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/Spinner';
import type { ConversationHook } from './use-conversation';
import { placeFiles } from '@/lib/made-files';
import type { MadeFile } from '@/lib/core';
import { MadeStrip } from './MadeStrip';
import type { MadeCache } from './use-made-files';

/** "2:02 PM" for today, "19 Dec, 2:02 PM" for another day. */
function turnTime(at: number): string {
  const d = new Date(at * 1000);
  const t = new Date();
  const sameDay = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  return sameDay ? formatClock(at) : `${formatDate(at)}, ${formatClock(at)}`;
}

function Time({ at }: { at: number | null }) {
  if (at === null) return null;
  return (
    <time dateTime={new Date(at * 1000).toISOString()} className="text-[0.6875rem] font-normal text-ink-2">
      {turnTime(at)}
    </time>
  );
}

/** The session page's own scrolling column, when it is the one that scrolls (phones); null when the page scrolls. */
function scrollBox(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>('[data-session-scroll]');
  // In a box on a wider page (the public demo) the page around it is never scrolled from here.
  if (el?.closest('[data-framed]')) return el;
  return el && el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible' ? el : null;
}

function DidList({ items }: { items: string[] }) {
  const more = items[items.length - 1] === '…and more';
  const count = more ? items.length - 1 : items.length;
  const label = `Did ${more ? `${count} or more` : count} ${count === 1 && !more ? 'thing' : 'things'}`;
  return (
    <details className="group text-sm text-ink-2">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-lg [&::-webkit-details-marker]:hidden">
        <span className="underline decoration-line-strong decoration-dotted underline-offset-4">{label}</span>
      </summary>
      <ul className="mb-1 flex list-disc flex-col gap-1 pl-5">
        {items.map((d, i) => (
          <li key={i} className="wrap-anywhere">
            {d}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Turn({ turn, made, status, links }: { turn: ConversationTurn; made?: ReactNode; status?: ReactNode; links?: FileLinks | undefined }) {
  if (turn.who === 'you') {
    return (
      <li className="flex flex-col items-end gap-0.5 pl-6" {...(status ? { 'data-sent': true } : {})}>
        <p className="flex items-baseline gap-1.5 text-xs font-medium text-ink-2">
          <span>You{turn.via ? <span className="font-normal"> · from {turn.via}</span> : null}</span>
          <Time at={turn.at} />
        </p>
        <div className="max-w-full rounded-2xl rounded-tr-md bg-accent-soft px-3 py-2 text-[0.9375rem] leading-[1.5] whitespace-pre-wrap text-ink wrap-anywhere">
          {turn.text}
        </div>
        {status}
      </li>
    );
  }
  return (
    <li className="flex min-w-0 flex-col gap-0.5 pr-1">
      <div className="min-w-0 rounded-2xl rounded-tl-md border border-line bg-surface px-3 py-2">
        {turn.text.trim() ? <AgentText text={turn.text} collapseAt={1500} fileLinks={links} /> : null}
        {turn.did?.length ? <DidList items={turn.did} /> : null}
      </div>
      {made}
      <Time at={turn.at} />
    </li>
  );
}

/** Whole seconds since `since` (milliseconds since the epoch), updated every second; 0 when `since` is null. */
function useElapsedSeconds(since: number | null): number {
  const [s, setS] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const tick = () => setS(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [since]);
  return since === null ? 0 : s;
}

export interface ConversationSectionProps {
  conv: ConversationHook;
  pcName: string;
  /** What the server believes of the PC; an offline PC is said so at once instead of showing a spinner. */
  pcConnection?: PcConnection;
  className?: string;
  /** Files made, their previews, and how to open one full screen. */
  cache: MadeCache;
  onOpenFiles: (files: MadeFile[], at: number) => void;
  links?: FileLinks | undefined;
  /** The status line of the message just sent, under the turn that is that message. */
  sent?: { index: number; status: ReactNode } | null;
  /** Placed just after the last turn; the page watches it to know the end of the conversation is being read. */
  endRef?: RefObject<HTMLDivElement | null>;
}

/**
 * The session's conversation, read from the PC's sealed pages. Quiet states in plain words;
 * never a blocking error. Starts scrolled to the end the first time turns appear, and keeps the
 * reading position when earlier turns are added above.
 */
export function ConversationSection({ conv, pcName, pcConnection, className, endRef, cache, onOpenFiles, links, sent }: ConversationSectionProps) {
  const { state, merged, askedAt, loadingEarlier, earlierFailed, showEarlier, retry } = conv;
  const elapsed = useElapsedSeconds(state === 'loading' ? askedAt : null);
  const turns = merged.turns;
  const first = turns.length ? turns[0]!.index : null;
  const scrolled = useRef(false);
  const anchor = useRef<{ height: number; top: number; first: number | null } | null>(null);
  const placed = placeFiles(turns, conv.made?.files ?? [], merged.hasEarlier);
  const strip = (files: Parameters<typeof MadeStrip>[0]['files'] | undefined) =>
    files?.length ? <MadeStrip files={files} cache={cache} pcName={pcName} onOpen={onOpenFiles} /> : null;

  useLayoutEffect(() => {
    if (first === null) return;
    // On a phone the conversation scrolls inside its own column; on a wide screen the page does.
    const box = scrollBox();
    const height = box ? box.scrollHeight : document.documentElement.scrollHeight;
    const to = (top: number) => (box ? (box.scrollTop = top) : window.scrollTo({ top }));
    if (!scrolled.current) {
      scrolled.current = true;
      to(height);
      return;
    }
    const a = anchor.current;
    if (a && a.first !== first) {
      anchor.current = null;
      to(a.top + (height - a.height));
    }
  }, [first]);

  if (state === 'off') return null;

  const onEarlier = () => {
    const box = scrollBox();
    anchor.current = { height: box ? box.scrollHeight : document.documentElement.scrollHeight, top: box ? box.scrollTop : window.scrollY, first };
    showEarlier();
  };

  // Turns the cloud already held are shown at once, and said to be from before.
  const held = turns.length > 0;
  let note: ReactNode = null;
  if (state === 'not_paired') {
    note = (
      <p className="text-sm text-ink-2">
        This device is not paired, so the conversation cannot be read here.{' '}
        <ButtonLink href="/app/devices" size="sm" variant="ghost" className="-my-2 px-2">
          Pair this device
        </ButtonLink>
      </p>
    );
  } else if (state === 'loading' && !held) {
    const w = waitNote({ elapsedSeconds: elapsed, pcName, connection: pcConnection });
    note = (
      <div role="status" className="flex flex-col gap-1 text-sm text-ink-2">
        <p className="flex items-center gap-2">
          {w.offline ? <Icon name="alert" size={16} className="shrink-0" /> : <Spinner size={16} />}
          <span>{w.headline}</span>
        </p>
        {w.detail ? <p className={cn('pl-6', w.slow ? 'text-ink' : null)}>{w.detail}</p> : null}
      </div>
    );
  } else if (state === 'no_answer') {
    note = (
      <div role="status" className="flex flex-wrap items-center gap-x-3 text-sm text-ink-2">
        <span>{pcName} did not answer, so the conversation is not shown. The last message is below.</span>
        <Button size="sm" variant="ghost" icon="refresh" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  } else if (state === 'unconfirmed') {
    note = (
      <div role="status" className="flex flex-wrap items-center gap-x-3 text-sm text-ink-2">
        <span>{pcName} has not confirmed this device yet, so the conversation cannot be read here.</span>
        <Button size="sm" variant="ghost" icon="refresh" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  } else if (state === 'key_failed') {
    note = (
      <div role="status" className="flex flex-wrap items-center gap-x-3 text-sm text-ink-2">
        <span>This browser could not set up reading conversations. The last message is below.</span>
        <Button size="sm" variant="ghost" icon="refresh" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  } else if (state === 'empty') {
    note = <p className="text-sm text-ink-2">This session has no conversation to show. Some tools do not keep one.</p>;
  }

  return (
    <section aria-labelledby="conversation-h" className={cn('flex flex-col gap-2', className)}>
      <h2 id="conversation-h" className="sr-only">
        Conversation
      </h2>
      {conv.refused ? (
        <p role="alert" className="flex items-start gap-2 text-sm font-medium text-red-strong">
          <Icon name="alert" size={18} className="mt-0.5 shrink-0" />
          <span>Something here was not signed by {pcName}, so it is not shown.</span>
        </p>
      ) : null}
      {note}
      {turns.length ? (
        <>
          {merged.hasEarlier ? (
            <div className="flex flex-col items-start gap-1">
              <Button size="sm" variant="secondary" loading={loadingEarlier} loadingLabel="Getting earlier turns" onClick={onEarlier}>
                Show earlier
              </Button>
              {earlierFailed ? <p className="text-sm text-ink-2">{pcName} did not send earlier turns. Try again.</p> : null}
            </div>
          ) : null}
          <ol className="flex flex-col gap-2" aria-label="Conversation, oldest first">
            {turns.map(({ index, turn }) => (
              <Turn key={index} turn={turn} made={strip(placed.byTurn.get(index))} links={links} status={sent?.index === index ? sent.status : undefined} />
            ))}
          </ol>
          {strip(placed.atEnd)}
          {conv.made?.more ? <p className="text-xs text-ink-2">{`${conv.made.more} more files were made. See them on ${pcName}.`}</p> : null}
          {state === 'loading' || conv.refreshing ? (
            <p role="status" data-conversation-stale className="flex items-center gap-2 text-sm text-ink-2">
              <Spinner size={16} />
              <span>Getting the latest from {pcName}. What is shown is from before.</span>
            </p>
          ) : conv.behind ? (
            <div role="status" data-conversation-stale className="flex flex-wrap items-center gap-x-3 text-sm text-ink-2">
              <span>{pcName} did not send the latest, so this may be out of date.</span>
              <Button size="sm" variant="ghost" icon="refresh" onClick={retry}>
                Try again
              </Button>
            </div>
          ) : null}
          <div ref={endRef} aria-hidden="true" data-conversation-end className="h-2" />
        </>
      ) : null}
    </section>
  );
}

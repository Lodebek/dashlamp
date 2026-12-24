'use client';

import Link from 'next/link';
import { attentionOf, groupQueue, markAction, QUEUE_LISTS, summaryText, type Attention, type QueueList } from '@/lib/queue-groups';
import { useContext, useState, type ReactNode } from 'react';
import type { NotifyPrefs, PcView, QueueItem, QueueView } from '@/data/types';
import { modeOf, type SessionMode } from '@/lib/notify-prefs';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { STATUS } from '@/lib/status';
import { formatAgo, formatClock } from '@/lib/time';
import { useNow, useNowFast } from '@/lib/use-now';
import { PageBody, PageHeader } from '@/components/app/Page';
import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button, ButtonLink, IconButton } from '@/components/ui/Button';
import { Card, SectionHeading } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/icons';
import { LinkPrefetch } from '@/components/ui/link-prefetch';
import { SkeletonCards } from '@/components/ui/Skeleton';
import { WaitingStatus } from '@/components/ui/WaitingStatus';
import { ListDot, SessionRow } from './QueueItems';
import { RowSheet } from './RowSheet';

export interface QueueScreenProps {
  queue: QueueView | null;
  loading: boolean;
  error: string | null;
  updatedAt: number | null;
  /** Set while the list is this tab's kept copy: when it was fetched. */
  staleSince?: number | null;
  onRefresh: () => void;
  /** Where "New session" leads. Absent (the public demo): no such button. */
  newSessionHref?: string;
  /** A one-time offer shown above the list (the container passes the notifications prompt). */
  prompt?: ReactNode;
  /** Marks one result read or unread. */
  onMark?: (item: QueueItem, read: boolean) => void;
  /** Marks every New and Failed result read. */
  onMarkAllRead?: () => void;
  /** This phone's notification choices, once loaded, and how to change one session's. */
  notify?: { prefs: NotifyPrefs; onMode: (sessionId: string, mode: SessionMode) => void } | null;
}

export function QueueScreen({ queue, loading, error, updatedAt, staleSince, onRefresh, prompt, onMark, onMarkAllRead, notify, newSessionHref }: QueueScreenProps) {
  const prefetch = useContext(LinkPrefetch);
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const pcs = new Map((queue?.pcs ?? []).map((p) => [p.device_id, p]));
  const activePcs = (queue?.pcs ?? []).filter((p) => !p.revoked);
  const items = queue?.items ?? [];
  // Browser chat tabs need no PC: with any of them there, the list shows.
  const nothingConnected = activePcs.length === 0 && items.length === 0;
  const groups = groupQueue(items);
  const attention = attentionOf(groups);
  const waiting = groups.needs;
  // Only results a PC can mark are worth a "Mark all read" button; an old PC program cannot.
  const markable = [...groups.failed, ...groups.new].some((i) => markAction(i) === 'read');
  const waking = queue?.backend === 'waking';
  const sheetItem = sheetFor ? (items.find((i) => i.session.session_id === sheetFor) ?? null) : null;
  const modeFor = (i: QueueItem): SessionMode => (notify ? modeOf(notify.prefs, i.session.session_id) : 'normal');
  const more = (i: QueueItem) => setSheetFor(i.session.session_id);

  return (
    <>
      <PageHeader
        title="Queue"
        subtitle={<UpdatedLabel updatedAt={updatedAt} />}
        actions={
          <>
            {newSessionHref && activePcs.length > 0 ? (
              <ButtonLink href={newSessionHref} prefetch={prefetch} variant="primary" size="sm" icon="plus">
                New session
              </ButtonLink>
            ) : null}
            <IconButton icon="refresh" label="Refresh now" onClick={onRefresh} />
          </>
        }
      />
      <PageBody>
        <h2 className="sr-only">Your PCs</h2>
        {error && !queue ? (
          <Banner tone="error" title="Couldn't load your sessions" live action={<Button size="sm" icon="refresh" onClick={onRefresh}>Try again</Button>}>
            {error} Your PC keeps working; this only affects what you see here.
          </Banner>
        ) : null}

        {loading && !queue ? (
          <SkeletonCards count={3} label="Loading your sessions" />
        ) : queue ? (
          <div className="flex flex-col gap-2">
            {staleSince && !error ? (
              <Banner tone="info" busy live title={`Showing the last list from ${formatClock(staleSince)}. Updating…`}>
                <WaitingStatus />
              </Banner>
            ) : null}
            {waking ? (
              <Banner tone="info" busy live title="Waking up the service">
                It rests when nobody is using it, to stay on the free plan. This takes about {queue.waking_eta_s ?? 10} more
                seconds. Your sessions keep working meanwhile.
              </Banner>
            ) : null}
            {error ? (
              <Banner tone="warn" title="Couldn't refresh" action={<Button size="sm" icon="refresh" onClick={onRefresh}>Try again</Button>}>
                Showing what was loaded {updatedAt ? formatClock(updatedAt) : 'earlier'}. {error}
              </Banner>
            ) : null}

            {nothingConnected ? null : <SummaryLine attention={attention} onMarkAllRead={markable ? onMarkAllRead : undefined} />}
            {activePcs.length === 0 ? null : <PcPanel pcs={activePcs} />}
            <PcProblems pcs={activePcs} waiting={waiting} />
            {activePcs.length === 0 ? null : prompt}
          </div>
        ) : null}

        {queue && !waking ? (
          <>
            {nothingConnected ? (
              <EmptyState
                className="mt-3"
                icon="pc"
                tone="accent"
                title="Connect your first PC"
                action={<ButtonLink href="/app/setup" variant="primary" iconRight="arrowRight">Start setup</ButtonLink>}
              >
                {BRAND.name} needs one small program on the PC where your AI sessions run. Setup takes about five minutes.
              </EmptyState>
            ) : (
              <>
                {items.length === 0 ? (
                  <EmptyState icon="checkCircle" tone="green" title="No sessions yet" compact className="mt-6">
                    Start a Claude Code session on {activePcs[0]?.name ?? 'your PC'}. It appears here.
                  </EmptyState>
                ) : null}
                {QUEUE_LISTS.map(({ id, title }) =>
                  groups[id].length === 0 ? null : id === 'earlier' ? (
                    <DoneSection key={id} items={groups[id]} pcs={pcs} modeFor={modeFor} onMore={more} />
                  ) : (
                    <RowSection
                      key={id}
                      id={`${id}-h`}
                      list={id}
                      title={title}
                      items={groups[id]}
                      pcs={pcs}
                      onMark={onMark}
                      modeFor={modeFor}
                      onMore={more}
                    />
                  ),
                )}

                {queue.setup.done < queue.setup.total ? (
                  <Link
                    href="/app/setup"
                    className="mt-8 flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-sm hover:bg-surface-2"
                  >
                    <Icon name="setup" size={20} className="text-accent" />
                    <span className="flex-1">
                      <span className="font-semibold text-ink">Finish setup</span>
                      <span className="block text-ink-2">
                        {queue.setup.total - queue.setup.done === 1 ? '1 step left' : `${queue.setup.total - queue.setup.done} steps left`}
                      </span>
                    </span>
                    <Icon name="chevronRight" size={20} className="text-ink-3" />
                  </Link>
                ) : null}
              </>
            )}
          </>
        ) : null}
      </PageBody>
      <RowSheet
        target={sheetItem ? { id: sheetItem.session.session_id, title: sheetItem.session.title, action: onMark ? markAction(sheetItem) : null } : null}
        onClose={() => setSheetFor(null)}
        onMark={(read) => sheetItem && onMark?.(sheetItem, read)}
        // Browser chat tabs send no notifications, so there is nothing to choose for them.
        mode={notify && sheetItem && !sheetItem.browser ? modeOf(notify.prefs, sheetItem.session.session_id) : null}
        onMode={notify?.onMode}
      />
    </>
  );
}

/**
 * The whole queue in one line, always there: "1 needs you · 1 failed · 3 new", or "Nothing needs
 * you". Also the live region, so a screen reader hears it change.
 */
function SummaryLine({ attention, onMarkAllRead }: { attention: Attention; onMarkAllRead?: () => void }) {
  const nothing = attention.needs + attention.failed + attention.fresh === 0;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <p id="queue-summary" role="status" aria-live="polite" className={cn('min-w-0 text-base font-semibold', nothing ? 'text-ink-2' : 'text-ink')}>
        {summaryText(attention)}
      </p>
      {onMarkAllRead ? (
        <Button size="sm" variant="ghost" icon="check" onClick={onMarkAllRead}>
          Mark all read
        </Button>
      ) : null}
    </div>
  );
}

function UpdatedLabel({ updatedAt }: { updatedAt: number | null }) {
  const now = useNowFast(5000);
  if (!updatedAt || !now) return <span className="md:hidden">&nbsp;</span>;
  const s = Math.max(0, now - updatedAt);
  return <span aria-live="off">{s < 5 ? 'Updated just now' : s < 60 ? `Updated ${s} s ago` : `Updated ${formatAgo(updatedAt, now)}`}</span>;
}

/**
 * Each PC with its away / at-desk state, as the PC last reported it. Away is when the phone gets
 * the questions. It is switched on the PC (by command, or after a few minutes without a prompt at
 * the desk); the API has no way to switch it from here.
 */
function PcPanel({ pcs }: { pcs: PcView[] }) {
  return (
    <Card padded={false}>
      <ul>
        {pcs.map((pc) => (
          <PcRow key={pc.device_id} pc={pc} />
        ))}
      </ul>
    </Card>
  );
}

function PcRow({ pc }: { pc: PcView }) {
  const now = useNow();
  const away = pc.away;
  const online = pc.connection === 'online';
  const meta =
    pc.connection === 'online'
      ? 'Online'
      : pc.connection === 'checking'
        ? 'Checking that it is on…'
        : pc.connection === 'never_synced'
        ? 'Paired, not connected yet'
        : pc.last_sync_at && now
          ? `Not reachable · last seen ${formatAgo(pc.last_sync_at, now)}`
          : 'Not reachable';

  return (
    <li className="flex items-center justify-between gap-3 border-b border-line px-4 py-2 last:border-b-0">
      <span className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        <Icon name="pc" size={16} className={online ? 'shrink-0 text-green-strong' : 'shrink-0 text-ink-3'} />
        <span className="truncate font-semibold text-ink">{pc.name}</span>
        <span className="truncate text-ink-2">· {meta}</span>
      </span>
      {online ? (
        // One word is enough here; what it means is on the Devices page, not above every queue.
        <span
          className="shrink-0"
          title={
            away
              ? 'Nobody has touched this PC for a few minutes. Questions wait here for you.'
              : `Someone is using this PC. Questions show here and on the PC; answer in either place. Set by hand on the PC with: ${BRAND.cli} away on|off`
          }
        >
          <Badge tone={away ? 'accent' : 'neutral'} icon={away ? 'phone' : 'pc'}>
            {away ? 'Away' : 'At your desk'}
          </Badge>
        </span>
      ) : null}
    </li>
  );
}

/** Plain explanations for PCs that cannot receive replies right now. */
function PcProblems({ pcs, waiting }: { pcs: PcView[]; waiting: QueueItem[] }) {
  const now = useNow();
  // A PC that is simply off is already marked in its row. Explain at length only when it matters:
  // something on it is waiting, or it is the only PC.
  const matters = (pc: PcView) => pcs.length === 1 || waiting.some((i) => i.pc_device_id === pc.device_id);
  return (
    <>
      {pcs.map((pc) => {
        if (pc.connection !== 'online' && !matters(pc)) return null;
        if (pc.connection === 'never_synced') {
          return (
            <Banner key={pc.device_id} tone="warn" title={`${pc.name} hasn't connected yet`}>
              It is paired, but the {BRAND.name} program on it has not started. On that PC, run{' '}
              <code className="rounded bg-surface px-1 font-mono text-ink">{BRAND.cli} start</code>.
            </Banner>
          );
        }
        if (pc.connection === 'unreachable') {
          const since = pc.last_sync_at ? (now && now - pc.last_sync_at > 86400 ? formatAgo(pc.last_sync_at, now) : formatClock(pc.last_sync_at)) : null;
          return (
            <Banner key={pc.device_id} tone="neutral" icon="signalOff" title={`${pc.name} is not reachable${since ? ` since ${since}` : ''}`}>
              It may be asleep or turned off, or the {BRAND.name} program on it may have stopped (start it with{' '}
              <code className="rounded bg-surface px-1 font-mono text-ink">{BRAND.cli} start</code>). Replies to its sessions
              can&apos;t be delivered until it is back.
            </Banner>
          );
        }
        return null;
      })}
    </>
  );
}

function RowSection({
  id,
  list,
  title,
  items,
  pcs,
  onMark,
  modeFor,
  onMore,
}: {
  id: string;
  list: QueueList;
  title: string;
  items: QueueItem[];
  pcs: Map<string, PcView>;
  onMark?: (item: QueueItem, read: boolean) => void;
  modeFor: (item: QueueItem) => SessionMode;
  onMore: (item: QueueItem) => void;
}) {
  return (
    <section aria-labelledby={id} className="mt-2">
      <SectionHeading id={id} count={items.length}>
        <ListDot list={list} />
        {title}
      </SectionHeading>
      <Card padded={false} className="overflow-hidden">
        <ul>
          {items.map((i) => (
            <SessionRow key={i.session.session_id} item={i} pc={pcs.get(i.pc_device_id)} list={list} onMark={onMark} onMore={onMore} mode={modeFor(i)} />
          ))}
        </ul>
      </Card>
    </section>
  );
}

function DoneSection({ items, pcs, modeFor, onMore }: { items: QueueItem[]; pcs: Map<string, PcView>; modeFor: (item: QueueItem) => SessionMode; onMore: (item: QueueItem) => void }) {
  return (
    <section aria-labelledby="done-h" className="mt-3">
      <details className="group">
        <summary
          id="done-h"
          className={cn(
            'flex h-11 list-none items-center gap-2 rounded-xl text-sm font-semibold tracking-wide text-ink-2 uppercase',
            '[&::-webkit-details-marker]:hidden',
          )}
        >
          <Icon name="chevronRight" size={18} className="transition-transform group-open:rotate-90" />
          <ListDot list="earlier" />
          Earlier
          <span className="tabular rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold normal-case">{items.length}</span>
        </summary>
        <Card padded={false} className="mt-1 overflow-hidden">
          <ul>
            {items.map((i) => (
              <SessionRow key={i.session.session_id} item={i} pc={pcs.get(i.pc_device_id)} list="earlier" onMore={onMore} mode={modeFor(i)} />
            ))}
          </ul>
        </Card>
      </details>
    </section>
  );
}

'use client';

import Link from 'next/link';
import { useContext } from 'react';
import type { QueueItem, PcView } from '@/data/types';
import { canAnswerHere } from '@/lib/answerable';
import { ADAPTER_LABEL } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { markAction, saidLine, toneOf, whyLine, type QueueList } from '@/lib/queue-groups';
import { formatAgo } from '@/lib/time';
import { useNow } from '@/lib/use-now';
import { IconButton } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import type { SessionMode } from '@/lib/notify-prefs';
import { LinkPrefetch } from '@/components/ui/link-prefetch';
import { dotClass, stripeClass } from '@/components/ui/StateChip';

/** The row's left stripe, in the colour of its list. The group heading carries the words. */
export function listStripe(list: QueueList): string {
  return stripeClass[toneOf(list)];
}

/** A small dot of the list's colour, for its heading. Decorative: the heading's words say the same. */
export function ListDot({ list }: { list: QueueList }) {
  return <span aria-hidden="true" className={cn('inline-block size-2 shrink-0 rounded-full', dotClass[toneOf(list)])} />;
}

export interface SessionRowProps {
  item: QueueItem;
  pc: PcView | undefined;
  list: QueueList;
  /** Marks this result read or unread. Rows that cannot be marked (Needs you, Working, an old PC program) get no check button. */
  onMark?: (item: QueueItem, read: boolean) => void;
  /** Opens the row's sheet (Mark read/unread, Notifications, Open). */
  onMore?: (item: QueueItem) => void;
  /** This phone's choice for the session; a small glyph by the title says Watch or Quiet. */
  mode?: SessionMode;
}

/**
 * One line of title and one of detail for every session, whatever list it is in, and for a lit row a
 * third with what the agent last said, when the page has it. The group heading and the row's stripe
 * carry the state; the detail line says why, since when, on which PC and in which tool. Clicking the row
 * opens the session and never marks anything. Trailing buttons: a check (Failed and New) and "..."
 * (every row) which opens the sheet with the rest.
 */
export function SessionRow({ item, pc, list, onMark, onMore, mode = 'normal' }: SessionRowProps) {
  const { session } = item;
  const now = useNow();
  const prefetch = useContext(LinkPrefetch);
  const atDesk = list === 'needs' && !canAnswerHere(item, pc);
  const why = now ? whyLine(item, now, list) : null;
  const age = !why && now ? formatAgo(session.updated_at, now) : '';
  // A browser chat tab names its browser and its site where a session names its PC and its tool.
  const pcName = item.browser?.device ?? pc?.name ?? 'Unknown PC';
  const app = item.browser?.site ?? ADAPTER_LABEL[session.adapter] ?? session.adapter;
  // Most useful first, so a narrow screen cuts the least important part.
  const meta = why
    ? `${why} · ${pcName} · ${app}`
    : list === 'working'
      ? `Running · ${pcName} · ${app}`
      : `${pcName} · ${app}${age ? ` · ${age}` : ''}`;
  const action = onMark ? markAction(item) : null;
  const lit = list === 'needs' || list === 'failed' || list === 'new';
  const said = lit ? saidLine(item.wait) : null;
  return (
    <li className={cn('relative border-b border-line last:border-b-0 hover:bg-surface-2/60', listStripe(list))}>
      <div className="flex items-center gap-0 py-0.5 pr-1 pl-4">
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5">
            <Link
              href={`/app/session/${session.session_id}`}
              prefetch={prefetch}
              className={cn(
                'block min-w-0 truncate leading-snug text-ink outline-none after:absolute after:inset-0 after:content-[""] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent',
                list === 'new' ? 'font-bold' : lit ? 'font-semibold' : 'font-medium',
              )}
            >
              {session.title}
            </Link>
            {mode === 'watch' ? <Icon name="eye" size={14} className="shrink-0 text-accent" title="Watched" /> : null}
            {mode === 'quiet' ? <Icon name="bellOff" size={14} className="shrink-0 text-ink-3" title="Quiet" /> : null}
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs leading-snug text-ink-2">
            {/* Wraps rather than cuts: the tool and the PC are always readable. */}
            <span className="min-w-0 break-words">{meta}</span>
            {session.no_reply === 'not_connected' ? (
              <span className="ml-auto shrink-0 rounded border border-line px-1 font-medium whitespace-nowrap text-ink">Not connected</span>
            ) : atDesk ? <span className="ml-auto shrink-0 font-medium whitespace-nowrap text-ink">Answer at your desk</span> : null}
          </p>
          {said ? <p className="truncate text-xs leading-snug text-ink-3">{said}</p> : null}
        </div>
        {action === 'read' ? (
          <IconButton icon="check" label="Mark read" className="relative z-10 -my-2" onClick={() => onMark?.(item, true)} />
        ) : null}
        {onMore ? <IconButton icon="more" label="More actions" className="relative z-10 -my-2" onClick={() => onMore(item)} /> : null}
      </div>
    </li>
  );
}

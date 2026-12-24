/**
 * Which list on the Queue page each session belongs to, and how a row describes itself.
 *
 * The lists, their order and colours are the ones in notes/ATTENTION-CONTRACT.md, shared with
 * Amberlight (the Windows taskbar light), so the phone and the PC agree. Every session the server
 * sends lands in exactly one list: nothing is left out because it has no open question.
 *
 *   Needs you   amber  stopped on a question or an approval (status NEEDS_YOU / PERMISSION / QUESTION)
 *   Failed      red    stopped on an error and the result is unread
 *   New results blue   finished a turn and the result is unread
 *   Working     green  running (WORKING), or went quiet while running (UNRESPONSIVE)
 *   Idle        grey   finished and read, or never started (a Ready session says "Ready")
 *   Earlier     grey   only sessions that have ended (DONE), folded away
 *
 * Failed and New exist only while unread; once read they are Idle. Needs you is never "unread":
 * it clears only when the question is answered, so it never lands in Failed or New.
 *
 * Older PC programs cannot report read state (reports_unread false). For those, IDLE with an open
 * stop wait counts as a New result (since = when the wait opened) and everything else IDLE is Idle.
 */
import type { QueueItem } from '@/data/types';
import { STATUS } from '@/lib/status';
import { formatAgo, formatDuration } from '@/lib/time';

/** What these functions need of a session: the queue's rows and the session page both have it. */
export type Row = Pick<QueueItem, 'session' | 'wait'>;

export type QueueList = 'needs' | 'failed' | 'new' | 'working' | 'idle' | 'earlier';

/** In the order the page shows them, with the heading of each. */
export const QUEUE_LISTS: ReadonlyArray<{ id: QueueList; title: string }> = [
  { id: 'needs', title: 'Needs you' },
  { id: 'failed', title: 'Failed' },
  { id: 'new', title: 'New results' },
  { id: 'working', title: 'Working' },
  { id: 'idle', title: 'Idle' },
  { id: 'earlier', title: 'Earlier' },
];

/**
 * When the unread result finished, or null when it is not unread. Only an IDLE session can be
 * unread; a Needs you or Working one never is, whatever unread_since says.
 */
export function unreadSince(item: Row): number | null {
  const { session, wait } = item;
  if (session.status !== 'IDLE') return null;
  if (session.reports_unread) return session.unread_since;
  // Legacy PC program: the open stop wait is the only sign something is waiting to be read.
  return wait && wait.kind === 'stop' ? wait.opened_at : null;
}

export function listOf(item: Row): QueueList {
  const group = STATUS[item.session.status]?.group;
  if (group === 'needs') return 'needs';
  if (group === 'working') return 'working';
  if (group === 'done') return 'earlier';
  // Idle, or a status this page does not know: something is listed, never lost.
  if (unreadSince(item) !== null) return item.session.failed ? 'failed' : 'new';
  return 'idle';
}

/** Longest-waiting first inside the lit lists; Needs you by when its wait opened. */
function since(item: Row, list: QueueList): number {
  if (list === 'needs') return item.wait?.opened_at ?? item.session.updated_at;
  return unreadSince(item) ?? item.session.finished_at ?? item.session.updated_at;
}

export type QueueGroups<T extends Row = QueueItem> = Record<QueueList, T[]>;

export function groupQueue<T extends Row>(items: readonly T[]): QueueGroups<T> {
  const out: QueueGroups<T> = { needs: [], failed: [], new: [], working: [], idle: [], earlier: [] };
  for (const i of items) out[listOf(i)].push(i);
  for (const l of ['needs', 'failed', 'new'] as const) out[l].sort((a, b) => since(a, l) - since(b, l));
  return out;
}

// ---------------------------------------------------------------------------
// What the person is told
// ---------------------------------------------------------------------------

export interface Attention {
  needs: number;
  failed: number;
  fresh: number;
}

export function attentionOf(groups: QueueGroups): Attention {
  return { needs: groups.needs.length, failed: groups.failed.length, fresh: groups.new.length };
}

/** What the tab badge and the app icon count. */
export function attentionTotal(a: Attention): number {
  return a.needs + a.failed + a.fresh;
}

/** "1 needs you · 1 failed · 3 new"; "Nothing needs you" when all three are zero. */
export function summaryText(a: Attention): string {
  const parts: string[] = [];
  if (a.needs > 0) parts.push(`${a.needs} needs you`);
  if (a.failed > 0) parts.push(`${a.failed} failed`);
  if (a.fresh > 0) parts.push(`${a.fresh} new`);
  return parts.length ? parts.join(' · ') : 'Nothing needs you';
}

export type StateLabel = 'NEEDS YOU' | 'FAILED' | 'NEW' | 'WORKING' | 'NO SIGNAL' | 'READY' | 'IDLE' | 'ENDED';
export type StateTone = 'amber' | 'red' | 'blue' | 'green' | 'neutral';

const TONE: Record<QueueList, StateTone> = { needs: 'amber', failed: 'red', new: 'blue', working: 'green', idle: 'neutral', earlier: 'neutral' };

export function toneOf(list: QueueList): StateTone {
  return TONE[list];
}

export function labelOf(item: Row, list: QueueList = listOf(item)): StateLabel {
  switch (list) {
    case 'needs':
      return 'NEEDS YOU';
    case 'failed':
      return 'FAILED';
    case 'new':
      return 'NEW';
    case 'working':
      return item.session.status === 'UNRESPONSIVE' ? 'NO SIGNAL' : 'WORKING';
    case 'earlier':
      return 'ENDED';
    default:
      return item.session.ready ? 'READY' : 'IDLE';
  }
}

/** "Asked 5 min ago", "Failed 1 h ago", "Finished 2 h ago · ran 42 min"; null for rows that are not lit. */
export function whyLine(item: Row, now: number, list: QueueList = listOf(item)): string | null {
  if (list === 'needs') return `Asked ${formatAgo(since(item, 'needs'), now)}`;
  if (list !== 'failed' && list !== 'new') return null;
  const ran = item.session.ran_seconds;
  const base = `${list === 'failed' ? 'Failed' : 'Finished'} ${formatAgo(since(item, list), now)}`;
  return ran !== null && ran >= 60 ? `${base} · ran ${formatDuration(ran)}` : base;
}

/**
 * One plain line for a session's state, in the Queue's words: "Asked 6 min ago", "Failed 2 h ago",
 * "Finished 3 h ago · ran 45 min", "Running", "Idle", "No signal", "Session ended".
 */
export function statusLine(item: Row, now: number, list: QueueList = listOf(item)): string {
  const lit = whyLine(item, now, list);
  if (lit) return lit;
  switch (list) {
    case 'working':
      return item.session.status === 'UNRESPONSIVE' ? `No signal for ${formatAgo(item.session.updated_at, now).replace(' ago', '')}` : 'Running';
    case 'earlier':
      return 'Session ended';
    default: {
      if (item.session.ready || item.session.finished_at === null) return 'Idle';
      const ran = item.session.ran_seconds;
      const base = `Finished ${formatAgo(item.session.finished_at, now)}`;
      return ran !== null && ran >= 60 ? `${base} · ran ${formatDuration(ran)}` : base;
    }
  }
}

/**
 * What the agent last said (or asked), as one plain line for a row; null when the page was not given
 * it. A permission request is not something the agent said, so it has none.
 */
export function saidLine(wait: Row['wait']): string | null {
  if (!wait || wait.kind === 'permission') return null;
  const text = wait.kind === 'question' ? (wait.detail?.questions?.[0]?.question ?? '') : (wait.assistant_excerpt ?? '');
  const line = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\*\*|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return line === '' ? null : line;
}

/** Whether a Mark read / Mark unread control applies, and which. Needs you and Working never have one. */
export function markAction(item: Row): 'read' | 'unread' | null {
  const { session } = item;
  if (!session.reports_unread || session.status !== 'IDLE' || session.finished_at === null) return null;
  return session.unread_since !== null ? 'read' : 'unread';
}

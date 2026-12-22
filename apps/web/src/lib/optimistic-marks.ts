/**
 * Marking a result read or unread from the phone should look instant, but the answer takes a round
 * trip to the cloud and on to the PC. So a mark is remembered here, keyed by session, and laid over
 * the queue data until the data catches up, the finish moves on, or it is too old to trust.
 * Pure: the caller keeps the map and the clock.
 */
import type { QueueItem, SessionView } from '@/data/types';

export interface PendingMark {
  /** The finish the person marked (it must still be the session's current finish to apply). */
  finishedAt: number;
  read: boolean;
  /** When it was made, in milliseconds. */
  at: number;
}

export type PendingMarks = Readonly<Record<string, PendingMark>>;

/** How long a mark is laid over the data if the data never catches up. */
export const MARK_TTL_MS = 15_000;

function applies(s: SessionView, m: PendingMark | undefined, nowMs: number): m is PendingMark {
  return !!m && s.reports_unread && s.finished_at === m.finishedAt && nowMs - m.at < MARK_TTL_MS;
}

function caughtUp(s: SessionView, m: PendingMark): boolean {
  return m.read ? s.unread_since === null : s.unread_since === m.finishedAt;
}

/** One session with its pending mark laid over it. */
export function applyMarkToSession(s: SessionView, marks: PendingMarks, nowMs: number): SessionView {
  const m = marks[s.session_id];
  if (!applies(s, m, nowMs)) return s;
  return { ...s, unread_since: m.read ? null : m.finishedAt };
}

/** The queue with pending marks laid over it. Items with nothing pending are returned as they are. */
export function applyMarks(items: readonly QueueItem[], marks: PendingMarks, nowMs: number): QueueItem[] {
  return items.map((i) => {
    const session = applyMarkToSession(i.session, marks, nowMs);
    return session === i.session ? i : { ...i, session };
  });
}

/**
 * The marks that are still worth keeping: not expired, their session still listed with the same
 * finish, and the data not yet showing what the mark says. Returns the same object when nothing
 * was dropped, so a state setter can skip a needless render.
 */
export function pruneMarks(items: readonly QueueItem[], marks: PendingMarks, nowMs: number): PendingMarks {
  const bySession = new Map(items.map((i) => [i.session.session_id, i.session]));
  const keep: Record<string, PendingMark> = {};
  let dropped = false;
  for (const [id, m] of Object.entries(marks)) {
    const s = bySession.get(id);
    if (s && applies(s, m, nowMs) && !caughtUp(s, m)) keep[id] = m;
    else dropped = true;
  }
  return dropped ? keep : marks;
}

/** The marks to lay down for "Mark all read": every unread New or Failed session that can be marked. */
export function readAllMarks(items: readonly QueueItem[], nowMs: number): Record<string, PendingMark> {
  const out: Record<string, PendingMark> = {};
  for (const { session: s } of items) {
    if (s.status === 'IDLE' && s.reports_unread && s.unread_since !== null && s.finished_at !== null) {
      out[s.session_id] = { finishedAt: s.finished_at, read: true, at: nowMs };
    }
  }
  return out;
}

/**
 * The last queue this tab was shown, so a reload has something to show while the hosted database
 * wakes. Session titles and questions are in it, so it lives in sessionStorage only (this tab, gone
 * when the tab closes; never localStorage), is dropped on sign-out, on any 401 and when the sign-in
 * page opens, and is not used once it is half a day old.
 */
import type { QueueView } from '@/data/types';

export const LAST_QUEUE_KEY = 'dashlamp-last-queue';
export const LAST_QUEUE_MAX_AGE_S = 12 * 60 * 60;

export interface LastQueue {
  /** When it was fetched, in seconds. */
  at: number;
  queue: QueueView;
}

/** Set once this page is signing out: a read still on its way must not put the list back. */
let closed = false;

export function saveLastQueue(queue: QueueView, at: number): void {
  if (closed || queue.backend === 'waking') return;
  try {
    window.sessionStorage.setItem(LAST_QUEUE_KEY, JSON.stringify({ at, queue }));
  } catch {
    // No storage, or it is full: the next load starts empty, as it would have.
  }
}

export function readLastQueue(now: number): LastQueue | null {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(LAST_QUEUE_KEY) ?? 'null') as Partial<LastQueue> | null;
    if (!v || typeof v.at !== 'number' || !Array.isArray(v.queue?.items) || !Array.isArray(v.queue?.pcs) || !v.queue?.setup) return null;
    if (now - v.at > LAST_QUEUE_MAX_AGE_S) return null;
    return { at: v.at, queue: v.queue };
  } catch {
    return null;
  }
}

export function forgetLastQueue(opts: { signingOut?: boolean } = {}): void {
  if (opts.signingOut) closed = true;
  try {
    window.sessionStorage.removeItem(LAST_QUEUE_KEY);
  } catch {
    // Nothing could have been kept.
  }
}

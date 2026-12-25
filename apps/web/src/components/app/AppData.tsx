'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getQueue, markAllRead, markSession } from '@/data/api';
import { useAuthState } from '@/data/session';
import type { QueueView } from '@/data/types';
import { canAnswerHere } from '@/lib/answerable';
import { clearBadge, setBadge } from '@/lib/badge';
import { readLastQueue, saveLastQueue, type LastQueue } from '@/lib/last-queue';
import { applyMarks, MARK_TTL_MS, pruneMarks, readAllMarks, type PendingMarks } from '@/lib/optimistic-marks';
import { tidyNotifications } from '@/lib/push-record';
import { attentionOf, attentionTotal, groupQueue, type Attention } from '@/lib/queue-groups';
import { STATUS } from '@/lib/status';
import { nowSeconds } from '@/lib/time';
import { useResource } from '@/lib/use-resource';
import { useToast } from '@/components/ui/Toast';
import { Presence } from './Presence';

/**
 * The queue's polling period while the tab is visible. With the change counter in use (see
 * useResource) a tick only reads when something changed; without it, every tick reads. Polling
 * stops while the tab is hidden: the hosted backend bills by awake time, so a forgotten tab must
 * not keep it up.
 */
export const QUEUE_POLL_MS = 5000;

/**
 * With the counter in use nothing re-reads the queue while nothing changes, and a PC that has
 * died is not a change. So a visible tab reads once in this long anyway; that read asks a quiet
 * PC to check in (packages/server/src/reach.ts). Each such read wakes the hosted database for a
 * few minutes, which is why it is half an hour and not less.
 */
export const QUEUE_RECHECK_S = 30 * 60;

export interface AppData {
  queue: QueueView | null;
  error: string | null;
  loading: boolean;
  /** When the queue was last fetched successfully, in seconds. */
  updatedAt: number | null;
  /** When the list on screen is this tab's kept copy, not yet refreshed: when it was fetched. */
  staleSince: number | null;
  refresh: () => Promise<void>;
  /** Needs you that this device can answer (the Queue tab's meaning before attention counts existed). */
  needsYouCount: number;
  /** Needs you, Failed and New results across the account: the summary line, tab badge and app icon. */
  attention: Attention;
  /** Pending marks laid over `queue`; the session page lays them over its own copy of the session. */
  marks: PendingMarks;
  /**
   * Marks one result read or unread at once on screen, then tells the server. Resolves true when it
   * went through (or the session had finished again, which a refresh shows); false after an error,
   * which has been put back and shown as a toast.
   */
  mark: (sessionId: string, finishedAt: number, read: boolean) => Promise<boolean>;
  /** Marks every New and Failed result read. Resolves true on success. */
  markAll: () => Promise<boolean>;
}

const Ctx = createContext<AppData | null>(null);

/** For the public demo, which fills the same context from its pretend account instead of the API. */
export const AppDataContext = Ctx;

/**
 * One queue poll for the whole signed-in app: the queue page, the tab-bar badges and the setup
 * progress all read from it, so the backend is asked once every few seconds, not once per widget.
 */
export function AppDataProvider({ children }: { children: ReactNode }) {
  const { signedOut } = useAuthState();
  const res = useResource(getQueue, { pollMs: signedOut ? undefined : QUEUE_POLL_MS });
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const toast = useToast();
  const [marks, setMarks] = useState<PendingMarks>({});
  const marksRef = useRef(marks);
  marksRef.current = marks;

  // This tab's last list, shown until the first answer arrives (src/lib/last-queue.ts). Read after
  // the first render: the prerendered page has no list, and must match it.
  const [kept, setKept] = useState<LastQueue | null>(null);
  useEffect(() => setKept(readLastQueue(nowSeconds())), []);
  const data = res.data ?? kept?.queue ?? null;
  const staleSince = !res.data && kept ? kept.at : null;

  useEffect(() => {
    if (!res.data) return;
    const at = nowSeconds();
    setUpdatedAt(at);
    saveLastQueue(res.data, at);
  }, [res.data]);

  // Opening the app takes down notifications for sessions that no longer want anything: once per
  // opening, on the first answer read while it is on screen. Not on later polls, which would get in
  // ahead of the take-down pushes. Never the kept copy, and a failed read brings no new data.
  const tidyDue = useRef(true);
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden') tidyDue.current = true;
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, []);
  useEffect(() => {
    if (!tidyDue.current || !res.data || res.error || signedOut || document.visibilityState !== 'visible') return;
    tidyDue.current = false;
    void tidyNotifications(res.data);
  }, [res.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // A PC was asked to check in. If it answers, the counter moves and the queue is read again. If
  // it does not, nothing moves: read once more when the server said to, and it will say "not reachable".
  const reload = res.reload;
  const recheckIn = res.data?.reach_recheck_at != null ? res.data.reach_recheck_at - res.data.server_time : null;
  useEffect(() => {
    if (recheckIn === null) return;
    const t = setTimeout(() => void reload(), Math.min(Math.max(recheckIn, 1), 180) * 1000 + 500);
    return () => clearTimeout(t);
  }, [recheckIn, res.data, reload]);

  useEffect(() => {
    if (signedOut) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && updatedAt !== null && nowSeconds() - updatedAt >= QUEUE_RECHECK_S) void reload();
    }, 60_000);
    return () => clearInterval(t);
  }, [signedOut, updatedAt, reload]);

  // Marks laid over the data until it catches up (or they are too old): see src/lib/optimistic-marks.ts.
  const rawItems = data?.items;
  useEffect(() => {
    if (!rawItems || Object.keys(marks).length === 0) return;
    const prune = () => setMarks((m) => pruneMarks(rawItems, m, Date.now()));
    prune();
    const t = setTimeout(prune, MARK_TTL_MS + 50);
    return () => clearTimeout(t);
  }, [rawItems, marks]);

  const queue = useMemo(
    () => (data ? { ...data, items: applyMarks(data.items, marks, Date.now()) } : null),
    [data, marks],
  );

  const groups = useMemo(() => groupQueue(queue?.items ?? []), [queue]);
  const attention = useMemo(() => attentionOf(groups), [groups]);
  const total = attentionTotal(attention);

  // The count on the app icon follows the queue, and goes when the person signs out.
  useEffect(() => {
    if (signedOut) clearBadge();
    else if (queue && staleSince === null) setBadge(total);
  }, [signedOut, queue !== null, staleSince !== null, total]); // eslint-disable-line react-hooks/exhaustive-deps

  const putBack = useCallback((ids: string[], at: number) => {
    setMarks((m) => {
      const next = { ...m };
      for (const id of ids) if (next[id]?.at === at) delete next[id];
      return next;
    });
  }, []);

  const mark = useCallback(
    async (sessionId: string, finishedAt: number, read: boolean) => {
      const at = Date.now();
      setMarks((m) => ({ ...m, [sessionId]: { finishedAt, read, at } }));
      try {
        await markSession(sessionId, finishedAt, read);
        void reload();
        return true;
      } catch (e) {
        putBack([sessionId], at);
        toast({ title: read ? 'Could not mark it read' : 'Could not mark it unread', description: e instanceof Error ? e.message : undefined, tone: 'error' });
        return false;
      }
    },
    [reload, putBack, toast],
  );

  const markAll = useCallback(async () => {
    const at = Date.now();
    const laid = readAllMarks(res.data?.items ?? [], at);
    const ids = Object.keys(laid);
    setMarks((m) => ({ ...m, ...laid }));
    try {
      await markAllRead();
      void reload();
      return true;
    } catch (e) {
      putBack(ids, at);
      toast({ title: 'Could not mark them read', description: e instanceof Error ? e.message : undefined, tone: 'error' });
      return false;
    }
  }, [res.data, reload, putBack, toast]);

  const pcs = new Map((data?.pcs ?? []).map((p) => [p.device_id, p]));
  const needsYouCount =
    data?.items.filter((i) => STATUS[i.session.status].group === 'needs' && canAnswerHere(i, pcs.get(i.pc_device_id)))
      .length ?? 0;

  return (
    <Ctx.Provider value={{ queue, error: res.error, loading: res.loading, updatedAt: updatedAt ?? staleSince, staleSince, refresh: res.reload, needsYouCount, attention, marks, mark, markAll }}>
      <Presence active={!signedOut} />
      {children}
    </Ctx.Provider>
  );
}

export function useAppData(): AppData {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAppData must be used inside AppDataProvider');
  return v;
}

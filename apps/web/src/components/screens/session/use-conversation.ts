'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UnixSeconds } from '@/lib/core';
import { ensureConversationKey, getConversation, requestConversation } from '@/data/api';
import { onChange } from '@/lib/change-signal';
import { noteArrival } from '@/lib/conversation-wait';
import { mergePages, type MergedConversation, type OpenedPage } from '@/lib/conversation-merge';

/**
 * How often the cloud is asked for the page after a request, and for how long: every second for
 * the first twelve seconds (the PC usually answers within a few), then every two, up to 40 seconds.
 */
const POLL_MS = 1000;
const POLL_TICKS = 40;
const POLL_EVERY_SECOND_FOR = 12;
/** The most often a session that changed asks its PC for newer turns. */
const REFRESH_EVERY_MS = 10_000;

/**
 * What the Conversation section says:
 *   off          nothing to say yet (the session is still loading)
 *   not_paired   this browser is not a paired device, so it cannot read
 *   loading      the PC was asked; waiting for it
 *   ready        turns are loaded
 *   empty        the PC answered and there is no conversation (a tool that does not keep one)
 *   no_answer    the PC did not answer in time
 *   unconfirmed  the PC sent pages this device could not open, or does not trust it yet
 *   key_failed   this browser could not set up its reading key
 */
export type ConversationState = 'off' | 'not_paired' | 'loading' | 'ready' | 'empty' | 'no_answer' | 'unconfirmed' | 'key_failed';

export interface ConversationHook {
  state: ConversationState;
  merged: MergedConversation;
  /** When the PC was asked for the newest page (milliseconds since the epoch), while that answer is awaited; else null. */
  askedAt: number | null;
  /** Earlier turns were asked for and have not come yet. */
  loadingEarlier: boolean;
  earlierFailed: boolean;
  showEarlier: () => void;
  retry: () => void;
}

export interface ConversationInput {
  sessionId: string | undefined;
  /** False until the device list is known. */
  known: boolean;
  paired: boolean;
  canSign: boolean;
  updatedAt: UnixSeconds | undefined;
  status: string | undefined;
  /** The PC refused this device's last reply, so it is known not to be trusted there. */
  refusedByPc: boolean;
}

const pageKey = (p: OpenedPage) => `${p.page.first}:${p.page.total}:${p.uploaded_at}`;

/**
 * Reads a session's conversation, sealed by the PC for this device, into memory. Nothing is
 * written to any storage. Asks the PC, then reads the cloud right away, every second for 12 seconds and then every
 * 2 seconds, up to 40 seconds (and when the change signal fires), only while the tab is visible.
 */
export function useConversation(input: ConversationInput): ConversationHook {
  const { sessionId, known, paired, canSign, updatedAt, status, refusedByPc } = input;
  const [pages, setPages] = useState<OpenedPage[]>([]);
  const [state, setState] = useState<ConversationState>('off');
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierFailed, setEarlierFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const merged = useMemo(() => mergePages(pages), [pages]);

  const pagesRef = useRef<OpenedPage[]>([]);
  const stopPoll = useRef<(() => void) | null>(null);
  const lastAsk = useRef(0);
  const live = useRef(false);
  const refusedRef = useRef(refusedByPc);
  refusedRef.current = refusedByPc;

  const take = useCallback((incoming: OpenedPage[]) => {
    const seen = new Set(pagesRef.current.map(pageKey));
    const fresh = incoming.filter((p) => !seen.has(pageKey(p)));
    if (!fresh.length) return;
    pagesRef.current = [...pagesRef.current, ...fresh];
    setPages(pagesRef.current);
  }, []);

  /**
   * Asks the PC for a page (`before`: null for the newest) and reads until one newer than
   * anything held arrives or the time is up. Calls `done(true)` on arrival, `done(false)` on time out.
   */
  const ask = useCallback(
    (id: string, before: number | null, done: (arrived: boolean, unreadable: number) => void) => {
      stopPoll.current?.();
      lastAsk.current = Date.now();
      const baseline = pagesRef.current.reduce((m, p) => Math.max(m, p.uploaded_at), 0);
      let ended = false;
      let reading = false;
      let ticks = 0;
      let unreadable = 0;
      let timer: ReturnType<typeof setInterval> | null = null;
      const halt = () => {
        if (timer !== null) clearInterval(timer);
        timer = null;
      };
      const end = (arrived: boolean) => {
        if (ended) return;
        ended = true;
        halt();
        off();
        document.removeEventListener('visibilitychange', onVisibility);
        done(arrived, unreadable);
      };
      const look = async () => {
        if (ended || reading) return;
        reading = true;
        try {
          const r = await getConversation(id);
          if (ended) return;
          unreadable = r.unreadable;
          take(r.pages);
          if (r.pages.some((p) => p.uploaded_at > baseline)) end(true);
        } catch {
          // A passing failure: the next tick tries again.
        } finally {
          reading = false;
        }
      };
      const start = () => {
        if (timer !== null || ended) return;
        timer = setInterval(() => {
          ticks++;
          if (ticks > POLL_TICKS) end(false);
          else if (ticks <= POLL_EVERY_SECOND_FOR || ticks % 2 === 0) void look();
        }, POLL_MS);
      };
      const off = onChange(() => {
        if (document.visibilityState === 'visible') void look();
      });
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          void look();
          start();
        } else halt();
      };
      document.addEventListener('visibilitychange', onVisibility);
      stopPoll.current = () => {
        ended = true;
        halt();
        off();
        document.removeEventListener('visibilitychange', onVisibility);
      };
      requestConversation(id, before)
        .then(() => {
          if (ended) return;
          if (document.visibilityState === 'visible') {
            void look();
            start();
          }
        })
        .catch(() => end(false));
    },
    [take],
  );

  // Opening a session (or trying again): key, request, read.
  useEffect(() => {
    live.current = false;
    pagesRef.current = [];
    setPages([]);
    setLoadingEarlier(false);
    setEarlierFailed(false);
    if (!sessionId || !known) {
      setState('off');
      return;
    }
    if (!canSign || !paired) {
      setState('not_paired');
      return;
    }
    let cancelled = false;
    const startedAt = Date.now();
    setState('loading');
    setAskedAt(startedAt);
    void ensureConversationKey().then((k) => {
      if (cancelled) return;
      if (k === 'not_paired') return (setAskedAt(null), setState('not_paired'));
      if (k === 'failed') return (setAskedAt(null), setState('key_failed'));
      ask(sessionId, null, (arrived, unreadable) => {
        if (cancelled) return;
        setAskedAt(null);
        if (arrived) {
          live.current = true;
          noteArrival(Date.now() - startedAt);
          setState('ready');
        } else {
          setState(unreadable > 0 || refusedRef.current ? 'unconfirmed' : 'no_answer');
        }
      });
    });
    return () => {
      cancelled = true;
      stopPoll.current?.();
      stopPoll.current = null;
    };
  }, [sessionId, known, paired, canSign, attempt, ask]);

  // The session moved on (new status or update time): ask again for newer turns, at most every 10 seconds.
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const mark = `${updatedAt ?? ''}|${status ?? ''}`;
    const before = seen.current;
    seen.current = mark;
    if (before === null || before === mark || !live.current || !sessionId) return;
    const id = sessionId;
    const go = () => {
      if (!live.current || document.visibilityState !== 'visible') return;
      ask(id, null, () => {});
    };
    const wait = REFRESH_EVERY_MS - (Date.now() - lastAsk.current);
    if (wait <= 0) {
      go();
      return;
    }
    const t = setTimeout(go, wait);
    return () => clearTimeout(t);
  }, [updatedAt, status, sessionId, ask]);

  const showEarlier = useCallback(() => {
    const low = merged.lowest;
    if (!sessionId || low === null || low <= 0) return;
    setLoadingEarlier(true);
    setEarlierFailed(false);
    ask(sessionId, low, (arrived) => {
      setLoadingEarlier(false);
      setEarlierFailed(!arrived);
    });
  }, [sessionId, merged.lowest, ask]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // A page that says the conversation has no turns is told apart from one still being fetched.
  const shown: ConversationState = state === 'ready' && merged.total === 0 ? 'empty' : state;
  return { state: shown, merged, askedAt, loadingEarlier, earlierFailed, showEarlier, retry };
}

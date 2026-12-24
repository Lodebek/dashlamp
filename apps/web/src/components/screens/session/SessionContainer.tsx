'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReplyAction, ReplyPayload } from '@/lib/core';
import { getDevices, getReplyStatus, getSession, sendReply } from '@/data/api';
import type { ReplyStatusView } from '@/data/types';
import { isEarlierReply } from '@/lib/answerable';
import { applyMarkToSession } from '@/lib/optimistic-marks';
import { modeOf, withMode, type SessionMode } from '@/lib/notify-prefs';
import { useNotifyPrefs } from '@/lib/use-notify-prefs';
import { nowSeconds } from '@/lib/time';
import { counterOn, onChange } from '@/lib/change-signal';
import { useResource } from '@/lib/use-resource';
import { getPendingStart } from '@/lib/pending-start';
import { useAppData } from '@/components/app/AppData';
import { useToast } from '@/components/ui/Toast';
import type { Delivery } from './SentMessage';
import { BrowserChatScreen } from './BrowserChatScreen';
import { SessionScreen } from './SessionScreen';

/** How often a queued reply's state is re-read while this tab is visible (never while hidden). */
const REPLY_STATUS_POLL_MS = 2000;

export function SessionContainer({ id }: { id: string }) {
  const detail = useResource(() => getSession(id), { pollMs: 3000, key: id });
  const devices = useResource(getDevices);
  // Set when this page was reached by starting the session here (New session).
  const [started] = useState(() => getPendingStart(id));
  const { refresh: refreshQueue, marks, mark } = useAppData();
  const prefs = useNotifyPrefs();
  const toast = useToast();
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const seeded = useRef(false);
  /** The question the reply on show was sent for, when this page sent it. */
  const sentFor = useRef<string | null>(null);
  /** A delivered reply to an earlier question, kept as a one-line note above the new question. */
  const [earlier, setEarlier] = useState<ReplyStatusView | null>(null);

  // Once the PC has accepted or refused a reply, what it thinks of this device is known: read it
  // again, so the page stops saying "has not accepted a reply from this device yet" after one was.
  const settled = delivery?.phase === 'status' && delivery.status.state !== 'queued' ? delivery.status.reply_id : null;
  const reloadDevices = devices.reload;
  useEffect(() => {
    if (settled) void reloadDevices();
  }, [settled, reloadDevices]);

  // The agent asked again: the confirmation of the last answer steps aside for the new question.
  const openWait = detail.data?.wait ?? null;
  useEffect(() => {
    if (delivery?.phase !== 'status' || !isEarlierReply(delivery.status, openWait, sentFor.current)) return;
    setEarlier(delivery.status);
    setDelivery(null);
    sentFor.current = null;
  }, [delivery, openWait]);

  // Coming back to a session: show what happened to the last reply sent from here, if recent.
  useEffect(() => {
    const last = detail.data?.last_reply;
    if (seeded.current || !detail.data) return;
    seeded.current = true;
    if (last && nowSeconds() - last.updated_at < 600) setDelivery({ phase: 'status', status: last });
  }, [detail.data]);

  // While a reply is queued, ask for its state until the PC accepts or refuses it.
  const replyId = delivery?.phase === 'status' && delivery.status.state === 'queued' ? delivery.status.reply_id : null;
  const reloadDetail = detail.reload;
  useEffect(() => {
    if (!replyId) return;
    let stop = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const check = async () => {
      const s = await getReplyStatus(replyId).catch(() => null);
      if (stop || !s || s.state === 'queued') return;
      setDelivery({ phase: 'status', status: s });
      void reloadDetail();
      void refreshQueue();
      if (s.state === 'delivered' && s.action === 'release') {
        toast({ title: 'Left for later', description: 'It is waiting for you at your desk.', tone: 'info' });
      }
    };
    // With the change counter in use, the PC accepting or refusing the reply moves it, and that
    // is when to look; every fifteenth tick looks anyway, in case an announcement was missed.
    let ticks = 0;
    const start = () => {
      if (timer === null) {
        timer = setInterval(() => {
          ticks++;
          // With the counter on, the counter says when to look. It is a cached number, so a few
          // looks happen regardless: two early ones (6 and 16 seconds after sending, when the
          // database is awake anyway) and then one every 30 seconds. Each is a real request and
          // carries the cached number this page last read, which is how the server learns that
          // its cached copy missed a change and corrects it.
          if (!counterOn() || ticks === 3 || ticks === 8 || ticks % 15 === 0) void check();
        }, REPLY_STATUS_POLL_MS);
      }
    };
    const off = onChange(() => void check());
    const halt = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void check();
        start();
      } else {
        halt();
      }
    };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop = true;
      off();
      halt();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [replyId, reloadDetail, refreshQueue, toast]);

  // The session poll can see the question close before the reply poll sees the delivery. Ask
  // straight away then, so the page never says "working on your answer" next to "waiting".
  const waitGone = !!replyId && !!detail.data && !detail.data.wait;
  useEffect(() => {
    if (!waitGone || !replyId) return;
    let stop = false;
    getReplyStatus(replyId)
      .then((s) => {
        if (!stop && s && s.state !== 'queued') setDelivery({ phase: 'status', status: s });
      })
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [waitGone, replyId]);

  const onSend = useCallback(
    async (action: ReplyAction, payload: ReplyPayload) => {
      const d = detail.data;
      const me = devices.data?.this_device;
      if (!d?.wait || !me) return;
      sentFor.current = d.wait.wait_event_id;
      setEarlier(null);
      setDelivery({ phase: 'signing', action, text: payload.text });
      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) throw new Error('offline');
        const status = await sendReply(
          { wait: d.wait, pc_device_id: d.pc.device_id, session_id: d.session.session_id, wait_event_id: d.wait.wait_event_id, action, payload },
          me.device_id,
        );
        setDelivery({ phase: 'status', status });
      } catch (e) {
        const offline = typeof navigator !== 'undefined' && !navigator.onLine;
        setDelivery({
          phase: 'failed',
          action,
          text: payload.text,
          offline,
          message: offline ? 'Reconnect and try again.' : e instanceof Error && e.message !== 'offline' ? e.message : 'The server did not answer.',
        });
      }
    },
    [detail.data, devices.data],
  );

  // A mark made a moment ago shows at once, before the server's answer comes back.
  const shown = detail.data ? { ...detail.data, session: applyMarkToSession(detail.data.session, marks, Date.now()) } : null;
  const finishedAt = shown?.session.finished_at ?? null;
  const sessionId = shown?.session.session_id;
  const onMark = useCallback(
    (read: boolean) => {
      if (!sessionId || finishedAt === null) return;
      void mark(sessionId, finishedAt, read).then(() => detail.reload());
    },
    [sessionId, finishedAt, mark, detail],
  );
  const notify =
    sessionId && prefs.status === 'ready'
      ? {
          mode: modeOf(prefs.prefs, sessionId),
          onMode: (mode: SessionMode) => prefs.change((p) => withMode(p, sessionId, mode)),
        }
      : null;

  if (shown?.browser) return <BrowserChatScreen detail={shown} onMark={onMark} />;

  return (
    <SessionScreen
      detail={shown}
      started={started}
      sessionKey={id}
      loading={detail.loading || devices.loading}
      error={detail.error}
      thisDevice={devices.data?.this_device ?? null}
      canSign={devices.data?.can_sign ?? true}
      delivery={delivery}
      earlierReply={earlier}
      onSend={onSend}
      onDismissDelivery={() => setDelivery(null)}
      onReload={() => void detail.reload()}
      onMark={onMark}
      notify={notify}
    />
  );
}

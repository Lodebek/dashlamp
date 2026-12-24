'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, useSyncExternalStore } from 'react';
import type { QuestionSpec, ReplyAction, ReplyPayload, WaitSnapshot } from '@/lib/core';
import { REPLY_LIFETIME_S } from '@/data/api';
import type { PcView, ReplyStatusView, SessionDetailView, SessionView, ThisDevice } from '@/data/types';
import { holdsWhenAway, noReplyWords, type NoReplyWords } from '@/lib/no-reply';
import { ADAPTER_LABEL, BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
import { lockSnapshot, serverLockSnapshot, subscribeLock, unlockWords } from '@/lib/lock-state';
import { STATUS, lastQuestion, riskOf } from '@/lib/status';
import { permissionView } from '@/lib/permission-view';
import { formatAgo, formatClock } from '@/lib/time';
import { useNow } from '@/lib/use-now';
import { PageHeader } from '@/components/app/Page';
import { AgentText } from '@/components/ui/AgentText';
import { Badge } from '@/components/ui/Badge';
import { Banner, type BannerTone } from '@/components/ui/Banner';
import { Button, ButtonLink, IconButton, buttonClasses } from '@/components/ui/Button';
import { Sheet } from '@/components/ui/Sheet';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/Skeleton';
import { WaitingStatus } from '@/components/ui/WaitingStatus';
import { Timer } from '@/components/ui/Timer';
import { isSameMessage } from '@/lib/conversation-merge';
import { ConversationSection } from './ConversationSection';
import { StateStrip, type SessionNotify } from './AttentionBar';
import { RowSheet } from '../queue/RowSheet';
import { markAction } from '@/lib/queue-groups';
import { useReadOnScreen } from './use-read-on-screen';
import { useConversation, type ConversationHook } from './use-conversation';
import { ACTION_WORDS, SentBubble, SentStatus, deliveryAction, type Delivery } from './SentMessage';
import { FileViewer } from './FileViewer';
import { useMadeCache, type LoadFile } from './use-made-files';
import { sentTurn } from '@/lib/sent-turn';
import type { MadeFile } from '@/lib/core';
import { useAddFiles, type AddFilesCalls } from './AddFiles';
import { useEndSession } from './EndSession';
import { StartTranscript } from '../start/StartTranscript';
import { clearPendingStart, type PendingStart } from '@/lib/pending-start';
import {
  CommandView,
  Composer,
  ConfirmAllowSheet,
  DenySheet,
  QuestionFields,
  ProtectedSheet,
  answersComplete,
  answersPayload,
  type Answers,
} from './panels';

export interface SessionScreenProps {
  detail: SessionDetailView | null;
  loading: boolean;
  error: string | null;
  thisDevice: ThisDevice | null;
  canSign: boolean;
  delivery: Delivery | null;
  /** A delivered reply to an earlier question of this session, shown as a note; never locks anything. */
  earlierReply?: ReplyStatusView | null;
  onSend: (action: ReplyAction, payload: ReplyPayload) => void;
  onDismissDelivery: () => void;
  onReload: () => void;
  /** Marks this session's current finish read or unread. Never called for a Needs you or Working session. */
  onMark?: (read: boolean) => void;
  /** Mute and watch for this session; null when this browser is not a paired phone (or they could not be loaded). */
  notify?: SessionNotify | null;
  /** A conversation already in hand (the public demo). When given, nothing is read from the cloud. */
  conversation?: ConversationHook;
  /** Shown inside a box on a wider page (the public demo): keep the phone layout whatever the window's width. */
  framed?: boolean;
  /** The words this session was just started with from this device, shown until its first turns arrive. */
  started?: PendingStart | null;
  /** The id in the address, known before the session is. */
  sessionKey?: string;
  pretend?: SessionPretend;
}

/**
 * What the public demo's pretend account supplies where this page would otherwise reach a computer,
 * this browser's storage or the device's share sheet. The page itself is the same one.
 */
export interface SessionPretend {
  /** The words standing in the box. */
  draft: string;
  files: AddFilesCalls;
  load: LoadFile;
  share: (file: MadeFile) => void;
}

interface Blocker {
  /** The one short line shown by the answer area; the title is used when there is none. */
  line?: string;
  tone: BannerTone;
  icon?: 'pc' | 'signalOff' | 'phone' | 'alert' | 'xCircle' | 'shield';
  title: string;
  body: ReactNode;
  action?: ReactNode;
  /** The whole reason, shown by the answer area itself: nothing to open with "Why?". */
  plain?: NoReplyWords;
}

/**
 * Why this device cannot answer right now, in plain words, or null if it can.
 * A PC that has gone quiet blocks only until the person chooses to answer anyway: the reply then
 * waits on the server for the PC, and expires unread if it does not come back in time.
 */
function blockerFor(
  wait: WaitSnapshot,
  session: SessionView,
  pc: PcView,
  me: ThisDevice | null,
  canSign: boolean,
  now: number,
  answerAnyway: { chosen: boolean; choose: () => void },
  onReload: () => void,
): Blocker | null {
  if (pc.revoked) return { tone: 'neutral', icon: 'xCircle', title: `${pc.name} was removed`, body: 'Replies to its sessions are no longer accepted.' };
  if (away(pc) && !holdsWhenAway(session.no_reply) && !(wait.answerable && answerAnyway.chosen)) {
    const words = unreachableWords(pc, now);
    return {
      tone: 'neutral',
      icon: 'signalOff',
      title: words.text,
      body: null,
      plain: words,
      action: (
        <>
          <Button size="sm" icon="refresh" onClick={onReload}>
            Try again
          </Button>
          {wait.answerable ? (
            <Button size="sm" variant="ghost" onClick={answerAnyway.choose}>
              Answer anyway
            </Button>
          ) : null}
        </>
      ),
    };
  }
  if (!wait.answerable) {
    const words = noReplyWords(session.no_reply, pc.name, session.status);
    return { tone: 'neutral', icon: 'pc', title: words.heading ?? words.text, body: null, plain: words };
  }
  if (!canSign)
    return {
      tone: 'error',
      icon: 'xCircle',
      title: "This browser can't sign replies",
      body: 'Use a current Chrome, Safari, Edge or Firefox. Private windows may not keep the key.',
    };
  if (!me)
    return {
      tone: 'warn',
      icon: 'phone',
      title: "This device can't sign replies yet",
      body: 'Pair it once; it takes a minute.',
      action: <ButtonLink href="/app/devices" size="sm" variant="primary">Pair this device</ButtonLink>,
    };
  if (me.revoked)
    return {
      tone: 'error',
      icon: 'xCircle',
      title: 'This device was removed',
      body: 'Its replies are refused. Pair it again if you still use it.',
      action: <ButtonLink href="/app/devices" size="sm">Devices</ButtonLink>,
    };
  // Trust is decided on the PC, which does not report it, so it never blocks sending here: the PC
  // refuses an untrusted reply and the refusal is shown. TrustNote says what is known.
  return null;
}

const away = (pc: PcView) => pc.connection !== 'online' && pc.connection !== 'checking';

function unreachableWords(pc: PcView, now: number): NoReplyWords {
  const seen = pc.last_sync_at && now ? ` It was last seen ${formatAgo(pc.last_sync_at, now)}.` : '';
  return { text: `${pc.name} is not reachable right now.${seen}` };
}

/** Why it cannot be answered from here: one sentence, and the one thing to do where there is one. */
function NoReplyNote({ words, icon, action }: { words: NoReplyWords; icon: NonNullable<Blocker['icon']>; action?: ReactNode }) {
  return (
    <div data-no-reply className="flex items-start gap-2 py-1.5 text-sm">
      <Icon name={icon} size={18} className="mt-0.5 shrink-0 text-ink-2" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {words.heading ? <p className="font-semibold text-ink">{words.heading}</p> : null}
        <p className="text-ink">
          {words.text.split('`').map((part, i) => (i % 2 ? <code key={i} className="font-mono whitespace-nowrap">{part}</code> : part))}
        </p>
        {words.link ? (
          <ButtonLink href={words.link.href} size="sm" className="self-start">
            {words.link.label}
          </ButtonLink>
        ) : null}
        {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
      </div>
    </div>
  );
}

/**
 * What this app knows about whether the PC trusts this device: only what the PC's verdicts on
 * earlier replies prove.
 */
function TrustNote({ me, pcName }: { me: ThisDevice | null; pcName: string }) {
  if (!me || me.trusted_by.includes(pcName)) return null;
  if (me.untrusted_by.includes(pcName)) {
    return (
      <Banner
        tone="warn"
        icon="shield"
        title={`${pcName} refused this device's last reply`}
        action={<ButtonLink href="/app/devices" size="sm">How to confirm</ButtonLink>}
      >
        It does not trust this device yet. Confirm the fingerprint on the PC, then send again.
      </Banner>
    );
  }
  // Not accepted yet, not refused either: nothing to act on, so it does not take room by the
  // answer. The trust line's sheet says it, with the way to confirm.
  return null;
}

export function SessionScreen({ detail, loading, error, thisDevice, canSign, delivery, earlierReply, onSend, onDismissDelivery, onReload, onMark, notify, conversation, framed, started, sessionKey, pretend }: SessionScreenProps) {
  const wide = (classes: string) => (framed ? undefined : classes);
  const now = useNow();
  const sessionId = detail?.session.session_id;
  const draftKey = sessionId && !pretend ? `${BRAND.storagePrefix}-draft-${sessionId}` : null;

  // The draft survives reloads, sign-outs and refusals, so typed text is never lost.
  const [draft, setDraftState] = useState('');
  useEffect(() => {
    if (draftKey) setDraftState(sessionStorage.getItem(draftKey) ?? '');
  }, [draftKey]);
  const preset = pretend?.draft;
  useEffect(() => {
    if (preset !== undefined) setDraftState(preset);
  }, [preset]);
  /** True once the person has typed or picked words on this visit. */
  const typed = useRef(false);
  const setDraft = useCallback(
    (v: string) => {
      typed.current = true;
      setDraftState(v);
      if (draftKey) {
        if (v) sessionStorage.setItem(draftKey, v);
        else sessionStorage.removeItem(draftKey);
      }
    },
    [draftKey],
  );

  const [answers, setAnswers] = useState<Answers>({});
  const [commandSeen, setCommandSeen] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const lockOn = useSyncExternalStore(subscribeLock, lockSnapshot, serverLockSnapshot).status !== 'off';
  const onSeen = useCallback((v: boolean) => setCommandSeen(v), []);
  // A new question starts clean: nothing picked, the command not yet seen, no sheet left open.
  const waitId = detail?.wait?.wait_event_id;
  useEffect(() => {
    setAnswers({});
    setCommandSeen(false);
    setDenyOpen(false);
    setConfirmOpen(false);
  }, [waitId]);
  // "Answer anyway" for a PC that has gone quiet applies to this session only.
  const [answerAnyway, setAnswerAnyway] = useState(false);
  useEffect(() => setAnswerAnyway(false), [sessionId]);
  // The header's "..." sheet (Mark read, Notifications) and the "Why?" sheet by the answer area.
  const [menuOpen, setMenuOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);

  // Close sheets once something was sent. The box was emptied on sending; the stored copy of the
  // words is kept until they are delivered, so a reload before then does not lose them.
  useEffect(() => {
    if (delivery && delivery.phase !== 'failed') {
      setDenyOpen(false);
      setConfirmOpen(false);
    }
    if (!draftKey || delivery?.phase !== 'status' || delivery.status.state !== 'delivered' || delivery.status.action !== 'reply') return;
    const sent = delivery.status.text;
    const same = (v: string) => (sent === undefined ? !typed.current : v.trim() === sent);
    if (same(sessionStorage.getItem(draftKey) ?? '')) sessionStorage.removeItem(draftKey);
    setDraftState((v) => (same(v) ? '' : v));
  }, [delivery, draftKey]);

  // The conversation, read from the PC's sealed pages. Kept in memory only.
  const fetched = useConversation({
    sessionId: conversation ? undefined : sessionId,
    known: !conversation && !loading && !!detail,
    paired: !!thisDevice && !thisDevice.revoked,
    canSign,
    updatedAt: detail?.session.updated_at,
    status: detail?.session.status,
    refusedByPc: !!thisDevice && !!detail && thisDevice.untrusted_by.includes(detail.pc.name),
  });
  const conv = conversation ?? fetched;

  // Files the session made: their bytes (previews and the viewer share them) and what is open full screen.
  const cache = useMadeCache(sessionId, detail?.pc.name ?? '', detail?.pc.connection, conv.made?.files, pretend?.load);
  const [viewing, setViewing] = useState<{ files: MadeFile[]; at: number } | null>(null);
  const [protectedOpen, setProtectedOpen] = useState(false);
  useEffect(() => setViewing(null), [sessionId]);
  const openFiles = useCallback((files: MadeFile[], at: number) => setViewing({ files, at }), []);

  // What was last sent from this page, and where the conversation ended when it was.
  const lastSend = useRef<{ action: ReplyAction; payload: ReplyPayload; waitId: string; after: number | null } | null>(null);
  useEffect(() => {
    lastSend.current = null;
    typed.current = false;
  }, [sessionId]);

  // The newest words stay on screen as they arrive, unless the person has scrolled up to read.
  const column = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const follows = conv.merged.turns.length > 0 || !!delivery;
  useEffect(() => {
    const inner = content.current;
    const col = column.current;
    if (!inner || !col || !follows) return;
    // On a phone the column scrolls; on a wide screen the page does.
    const box = () => (framed || getComputedStyle(col).overflowY !== 'visible' ? col : (document.scrollingElement as HTMLElement));
    const onScroll = () => {
      const b = box();
      stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
    };
    col.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(() => {
      const b = box();
      if (stick.current) b.scrollTop = b.scrollHeight;
    });
    ro.observe(inner);
    ro.observe(col);
    return () => {
      ro.disconnect();
      col.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
    };
  }, [sessionId, follows, framed]);

  // Reading the end of an unread finished conversation for five seconds marks it read.
  const endRef = useRef<HTMLDivElement | null>(null);
  const s = detail?.session;
  useReadOnScreen({
    endRef,
    eligible:
      !!onMark && !!s && s.status === 'IDLE' && s.reports_unread && s.unread_since !== null && conv.state === 'ready' && !conv.refreshing && !conv.behind && conv.merged.turns.length > 0,
    keyOf: s ? `${s.session_id}:${s.unread_since ?? ''}` : '',
    onRead: () => onMark?.(true),
  });

  // Files can go to a session that is listening or working; the computer has the last word.
  const addFiles = useAddFiles({
    calls: pretend?.files,
    allowed:
      (!conversation || !!pretend) &&
      !framed &&
      !!detail &&
      canSign &&
      !!thisDevice &&
      !thisDevice.revoked &&
      !detail.pc.revoked &&
      !detail.browser &&
      (!!pretend || detail.session.adapter === 'claude-code') &&
      detail.session.status !== 'DONE' &&
      (!!detail.wait?.answerable || detail.session.status === 'WORKING'),
    pc: detail?.pc,
    sessionId,
    sessionTitle: detail?.session.title ?? '',
    note: draft,
    onNote: setDraft,
  });

  // Just started from here: the words stand until the computer sends the first turns.
  const starting = !!started && conv.merged.turns.length === 0;
  const turnsIn = !!started && conv.merged.turns.length > 0;
  useEffect(() => {
    if (turnsIn && sessionKey) clearPendingStart(sessionKey);
  }, [turnsIn, sessionKey]);
  // An answer that came before the conversation was written down is asked for again.
  const retry = conv.retry;
  const emptyYet = starting && conv.state === 'empty';
  useEffect(() => {
    if (!emptyYet) return;
    const t = setTimeout(retry, 3000);
    return () => clearTimeout(t);
  }, [emptyYet, retry]);

  const ending = useEndSession({
    allowed: !conversation && !framed && detail?.session.can_end === true && detail.session.status !== 'DONE' && canSign && !!thisDevice && !thisDevice.revoked,
    pcId: detail?.pc.device_id,
    pcName: detail?.pc.name ?? '',
    sessionId,
    working: detail?.session.status === 'WORKING',
    endShown: detail?.session.status === 'DONE' && !detail.wait,
    onEnded: onReload,
  });

  if (started && !detail) {
    return (
      <>
        <PageHeader title="New session" back={{ href: '/app', label: 'Back to Queue' }} />
        <main id="main" className="mx-auto w-full max-w-3xl px-gutter pt-2">
          <StartTranscript text={started.text} status={`Started on ${started.pcName}`} />
        </main>
      </>
    );
  }
  if (loading && !detail) return <SessionSkeleton />;
  if (!detail) {
    return (
      <>
        <PageHeader title="Session" back={{ href: '/app', label: 'Back to Queue' }} />
        <main id="main" className="mx-auto w-full max-w-3xl px-gutter pt-6">
          {error ? (
            <Banner tone="error" title="Couldn't load this session" live action={<Button size="sm" icon="refresh" onClick={onReload}>Try again</Button>}>
              {error}
            </Banner>
          ) : (
            <EmptyState icon="inbox" title="This session isn't here any more" action={<ButtonLink href="/app" variant="primary">Back to Queue</ButtonLink>}>
              It may have ended, or it belongs to a PC that was removed.
            </EmptyState>
          )}
        </main>
      </>
    );
  }

  const { session, pc, wait } = detail;
  const meta = STATUS[session.status];
  const blocker = wait
    ? blockerFor(wait, session, pc, thisDevice, canSign, now, { chosen: answerAnyway, choose: () => setAnswerAnyway(true) }, onReload)
    : null;
  const busy = delivery?.phase === 'signing';
  const working = session.status === 'WORKING';
  const asking = session.status === 'NEEDS_YOU' || session.status === 'PERMISSION' || session.status === 'QUESTION';
  // A reply for a working session is held on the PC until it stops, and a newer one replaces it.
  const held = working && delivery?.phase === 'status' && delivery.status.state === 'queued';
  const inFlight = busy || (delivery?.phase === 'status' && delivery.status.state === 'queued' && !working);
  const canAct = !!wait && !blocker && !inFlight && !(delivery?.phase === 'status' && delivery.status.state === 'delivered');
  const problem = delivery?.phase === 'failed' || (delivery?.phase === 'status' && delivery.status.state === 'refused');

  // The message just sent, or the last one answered before the question now open.
  const current: Delivery | null = delivery ?? (earlierReply ? { phase: 'status', status: earlierReply } : null);
  // Between sending and the session listening again there is no wait, but the box stays.
  const between =
    !wait && !!current && !problem && !framed && session.status !== 'DONE' && session.adapter === 'claude-code' && !detail.browser && canSign && !!thisDevice && !thisDevice.revoked && !pc.revoked;
  // No listener at all: the reason, and nothing that looks like a composer.
  const unreachable = !wait && !between && session.status !== 'DONE';
  const pcAway = unreachable && away(pc) && !pc.revoked && !holdsWhenAway(session.no_reply);
  const composerMode = session.status === 'NEEDS_YOU' ? 'reply' : working ? 'queue' : 'message';
  const view = wait?.kind === 'permission' ? permissionView(wait.detail.tool, wait.detail.summary ?? '', wait.assistant_excerpt) : null;
  const command = view?.text ?? '';
  // With the lock on, what the PC marked as high-risk also gets a second look, and one more fingerprint or face.
  const marked = lockOn && wait?.kind === 'permission' ? (wait.detail.risk ?? null) : null;
  const risk = wait?.kind === 'permission' ? (marked ?? riskOf(command)) : null;
  const questions = wait?.kind === 'question' ? (wait.detail.questions ?? []) : [];
  const deviceName = thisDevice?.name ?? 'this device';
  // A long "finished, what next" message usually ends with the actual ask. Lift it to the top so
  // the first screen says what is wanted; short messages already do.
  const lead = wait?.kind === 'stop' && asking && wait.assistant_excerpt.length > 280 ? lastQuestion(wait.assistant_excerpt) : null;

  const turns = conv.merged.turns;
  const send = (action: ReplyAction, payload: ReplyPayload) => {
    if (!wait) return;
    lastSend.current = { action, payload, waitId: wait.wait_event_id, after: turns.length ? turns[turns.length - 1]!.index : null };
    stick.current = true;
    // The words are in your bubble now. Their stored copy stays until they are delivered.
    if (action === 'reply' && payload.text) setDraftState('');
    onSend(action, payload);
  };

  let sent: { text: string | null; index: number | null } | null = null;
  if (current) {
    const action = deliveryAction(current);
    const status = current.phase === 'status' ? current.status : null;
    const mine = lastSend.current?.action === action ? lastSend.current : null;
    const text =
      status?.text ?? (current.phase !== 'status' ? current.text : undefined) ?? mine?.payload.text ?? (mine?.payload.answers ? Object.values(mine.payload.answers).join('\n') : undefined);
    sent = {
      text: text ?? (action === 'reply' || action === 'question_answer' ? null : ACTION_WORDS[action]),
      index: sentTurn(turns, { action, text, after: mine?.after ?? null, sentAt: status?.sent_at ?? null }),
    };
  }

  // Sends it again where it still fits what is being asked; otherwise brings the buttons and the words back.
  const retrySend = () => {
    const last = lastSend.current;
    if (last && wait && !blocker && (last.waitId === wait.wait_event_id || (last.action === 'reply' && wait.kind === 'stop'))) {
      return send(last.action, last.payload);
    }
    const words = last?.payload.text ?? (delivery?.phase === 'failed' ? delivery.text : delivery?.phase === 'status' ? delivery.status.text : undefined);
    if (words && deliveryAction(delivery!) === 'reply' && !draft) setDraft(words);
    onDismissDelivery();
  };

  const statusProps = current
    ? { delivery: current, pcName: pc.name, working: held, onRetry: delivery && delivery.phase !== 'signing' ? retrySend : undefined }
    : null;
  const unmatched = sent && sent.index === null && statusProps ? <SentBubble text={sent.text} {...statusProps} /> : null;
  const matched = sent && sent.index !== null && statusProps ? { index: sent.index, status: <SentStatus {...statusProps} /> } : null;
  const fileLinks = conv.made?.files.length ? { files: conv.made.files, onOpen: (f: MadeFile) => openFiles([f], 0) } : undefined;
  const showComposer = !addFiles.busy && (wait ? wait.kind === 'stop' && (!blocker || inFlight) : between);
  const unconfirmed = !!thisDevice && !thisDevice.trusted_by.includes(pc.name) && !thisDevice.untrusted_by.includes(pc.name);

  // When the conversation ends with the message this page would show again as "what it said",
  // show it once, in the conversation. Without a conversation the block below is the fallback.
  const lastTurn = conv.merged.turns[conv.merged.turns.length - 1]?.turn;
  const saidInConversation =
    wait?.kind === 'stop' && !!lastTurn && lastTurn.who === 'agent' && isSameMessage(lastTurn.text, wait.assistant_excerpt ?? '');

  const conversationSection = (
    <ConversationSection conv={conv} pcName={pc.name} pcConnection={pc.connection} endRef={endRef} cache={cache} onOpenFiles={openFiles} links={fileLinks} sent={matched} />
  );
  const conversationFirst = conv.state !== 'loading' || conv.merged.turns.length > 0;

  return (
    <>
      <PageHeader
        title={session.title}
        subtitle={
          <>
            {session.project_slug} · {pc.name} · {ADAPTER_LABEL[session.adapter] ?? session.adapter}
            {wait && asking ? (
              <>
                {' · '}
                <Timer since={wait.opened_at} urgentAfterMin={10} showIcon={false} className="text-xs md:text-sm" />
              </>
            ) : null}
          </>
        }
        back={{ href: '/app', label: 'Back to Queue' }}
        wide
        compact
        framed={framed}
        actions={
          <>
            {notify?.mode === 'watch' ? <Icon name="eye" size={16} className="text-accent" title="Watched" /> : null}
            {notify?.mode === 'quiet' ? <Icon name="bellOff" size={16} className="text-ink-3" title="Quiet" /> : null}
            <IconButton icon="more" label="More actions" onClick={() => setMenuOpen(true)} />
          </>
        }
      />
      <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <div className={cn('mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col', wide('lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-8 lg:px-8 lg:pt-6 lg:pb-12'))}>
          {/* Reading column. On a phone it is the one part of the page that scrolls, between the header and the answer area. */}
          <div ref={column} data-session-scroll className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pt-2 pb-2', wide('lg:overflow-visible lg:px-0 lg:pt-0 lg:pb-6'))}>
          <div
            ref={content}
            className={cn('flex flex-col gap-2', wide('lg:gap-4'))}
            onClickCapture={(e) => {
              // Opening something long to read it must not be answered by jumping past it.
              const opener = (e.target as Element).closest('[aria-expanded], summary');
              if (opener && !opener.hasAttribute('data-sent-line')) stick.current = false;
            }}
          >
            {wait?.redactions.length ? (
              <div>
                <Badge tone="neutral" icon="eyeOff">
                  {wait.redactions.length === 1 ? '1 item hidden' : `${wait.redactions.length} items hidden`}
                </Badge>
              </div>
            ) : null}

            <StateStrip row={detail} now={now} />

            {/* An ended session is said to have ended once, by the card below. */}
            {detail.closed && !(detail.closed.reason === 'session_ended' && session.status === 'DONE' && !wait && !starting) ? <ClosedBanner closed={detail.closed} /> : null}

            {starting ? <StartTranscript text={started!.text} status={`Started on ${started!.pcName}`} /> : null}
            {starting && ['no_answer', 'unconfirmed', 'key_failed', 'not_paired'].includes(conv.state) ? conversationSection : null}
            {!starting && conversationFirst ? conversationSection : null}

            {/* A message answered before the question now open stays above that question. */}
            {delivery ? null : unmatched}

            {wait ? (
              <>
                <h2 className="sr-only">{meta.label}</h2>
                {lead ? <p className="text-lg leading-snug font-semibold tracking-tight text-ink">{lead}</p> : null}

                {wait.kind === 'permission' ? (
                  <Card edgeTone={risk ? 'red' : 'amber'} className="flex flex-col gap-3">
                    <p className="text-sm text-ink-2">
                      {view?.lead ?? 'Wants to run this'} on <span className="font-medium text-ink">{pc.name}</span>:
                    </p>
                    <CommandView key={wait.wait_event_id} command={command} tool={wait.detail.tool} onSeen={onSeen} />
                    {risk ? (
                      <p className="flex items-start gap-2 text-sm font-medium text-red-strong">
                        <Icon name="alert" size={18} className="mt-0.5 shrink-0" />
                        <span>Take a second look: {risk.charAt(0).toLowerCase() + risk.slice(1)}.</span>
                      </p>
                    ) : null}
                  </Card>
                ) : null}

                {wait.kind === 'question' ? (
                  <Card>
                    <QuestionFields questions={questions} answers={answers} onChange={setAnswers} disabled={!canAct} />
                  </Card>
                ) : wait.kind === 'permission' ? (
                  view?.why || view?.rest ? (
                    <Card>
                      <h2 className="mb-3 text-sm font-medium text-ink-2">{view.why ? 'Why it says it wants to' : 'The request as it was sent'}</h2>
                      <AgentText text={view.why ?? view.rest ?? ''} collapseAt={400} />
                    </Card>
                  ) : null
                ) : saidInConversation ? null : !asking && (working || session.adapter === 'claude-code') && !wait.assistant_excerpt?.trim() ? (
                  <NoWait detail={detail} now={now} />
                ) : (
                  <Card>
                    {wait.assistant_excerpt?.trim() ? (
                      <AgentText text={wait.assistant_excerpt} collapseAt={4000} fileLinks={fileLinks} />
                    ) : (
                      // Some tools (Antigravity) say that the agent stopped but not what it last said.
                      <p className="text-ink-2">
                        It stopped and is waiting for you. {pc.name} did not get the text of its last message, so there is nothing to show
                        here; reply below to carry on.
                      </p>
                    )}
                  </Card>
                )}

                {canAct && wait.kind === 'permission' ? (
                  <div className="flex flex-wrap items-center gap-x-1">
                    <h2 className="sr-only">Other options</h2>
                    <Button variant="ghost" size="sm" icon="reply" onClick={() => setDenyOpen(true)} className="-ml-3">
                      Deny with a reason
                    </Button>
                  </div>
                ) : null}
              </>
            ) : starting ? null : (
              <NoWait detail={detail} now={now} />
            )}

            {/* Until the conversation arrives, what is already known (the question, the last message) comes first. */}
            {starting || conversationFirst ? null : conversationSection}

            {delivery ? unmatched : null}

            {ending.inline}
          </div>
          </div>

        {/* Action area: thumb-reach dock on phones and tablets, a side panel on wide screens */}
        {wait || between || unreachable ? (
          <section
            aria-labelledby="answer-h"
            {...addFiles.drop}
            className={cn(
              addFiles.over && 'outline-2 -outline-offset-4 outline-dashed outline-accent',
              'z-20 shrink-0 border-t border-line bg-canvas px-gutter pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]',
              wide('lg:sticky lg:bottom-0 lg:top-24 lg:bottom-auto lg:mt-0 lg:rounded-2xl lg:border lg:bg-surface lg:p-5 lg:shadow-raised'),
            )}
          >
            <h2 id="answer-h" className={cn('sr-only', wide('lg:not-sr-only lg:mb-3 lg:block lg:text-sm lg:font-semibold lg:text-ink-2'))}>
              {!wait || (composerMode !== 'reply' && wait.kind === 'stop') ? 'Send a message' : 'Your answer'}
            </h2>
            <div className={cn('mx-auto flex max-w-3xl flex-col gap-2', wide('lg:gap-3'))}>
              {wait && blocker?.plain && !inFlight ? <NoReplyNote words={blocker.plain} icon={blocker.icon ?? 'pc'} action={blocker.action} /> : null}
              {wait && blocker && !blocker.plain && !inFlight ? (
                <div className="flex min-h-10 items-center gap-2 text-sm">
                  <Icon name={blocker.icon ?? 'pc'} size={18} className="shrink-0 text-ink-2" />
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{blocker.line ?? blocker.title}</span>
                  <Button size="sm" variant="ghost" onClick={() => setWhyOpen(true)} className="shrink-0">
                    Why?
                  </Button>
                </div>
              ) : null}

              {unreachable ? (
                pcAway ? (
                  <NoReplyNote
                    words={unreachableWords(pc, now)}
                    icon="signalOff"
                    action={
                      <Button size="sm" icon="refresh" onClick={onReload}>
                        Try again
                      </Button>
                    }
                  />
                ) : (
                  <NoReplyNote words={noReplyWords(session.no_reply, pc.name, session.status)} icon="pc" />
                )
              ) : null}

              {wait && canAct && (!delivery || held || problem) ? (
                <>
                  {wait.kind === 'permission' ? (
                    <div className="flex flex-col gap-2">
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="danger-soft" size="lg" icon="x" loading={busy} onClick={() => send('permission_deny', {})}>
                          Deny
                        </Button>
                        <Button
                          variant="primary"
                          size="lg"
                          icon="check"
                          disabled={!commandSeen || wait.incomplete}
                          loading={busy}
                          onClick={() => (risk ? setConfirmOpen(true) : send('permission_allow', {}))}
                        >
                          Allow
                        </Button>
                      </div>
                      {wait.incomplete ? (
                        <p className="text-center text-sm text-ink-2">
                          Part of this request was cut or hidden before it left your PC, so it can only be allowed at your desk. You can
                          still deny it from here.
                        </p>
                      ) : !commandSeen ? (
                        <p className="text-center text-sm text-ink-2">Read the whole command to allow it.</p>
                      ) : null}
                    </div>
                  ) : null}

                  {wait.kind === 'question' ? (
                    <div className="flex flex-col gap-2">
                      <Button
                        variant="primary"
                        size="lg"
                        icon="send"
                        fullWidth
                        loading={busy}
                        loadingLabel="Signing"
                        disabled={!answersComplete(questions, answers)}
                        onClick={() => send('question_answer', { answers: answersPayload(questions, answers) })}
                      >
                        {questions.length > 1 ? 'Sign and send answers' : 'Sign and send answer'}
                      </Button>
                      {questions.length > 1 ? (
                        <p className="text-center text-xs text-ink-2" aria-live="polite">
                          {answeredCount(questions, answers)} of {questions.length} answered
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}

              {/* The refusal itself is said under the message; this note is for a later visit. */}
              {wait && canAct && !problem ? <TrustNote me={thisDevice} pcName={pc.name} /> : null}

              {addFiles.body}

              {showComposer ? (
                <Composer
                  attach={addFiles.button}
                  mode={wait ? composerMode : 'message'}
                  value={draft}
                  onChange={setDraft}
                  busy={busy}
                  sendBlocked={!canAct}
                  placeholder={between ? 'Write now, send when it is ready' : working ? 'Send a message (goes when it stops)' : undefined}
                  onSend={() => send('reply', { text: draft.trim() })}
                />
              ) : addFiles.button && !addFiles.busy ? (
                <div className="flex">{addFiles.button}</div>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </main>

      <RowSheet
        target={menuOpen ? { id: session.session_id, title: session.title, action: onMark ? markAction(detail) : null } : null}
        onClose={() => setMenuOpen(false)}
        onMark={(read) => onMark?.(read)}
        mode={notify?.mode ?? null}
        onMode={(_id, mode) => notify?.onMode(mode)}
        showOpen={false}
      >
        {thisDevice ? (
          <button
            type="button"
            className={buttonClasses('secondary', 'lg') + ' w-full justify-start'}
            onClick={() => {
              setMenuOpen(false);
              setProtectedOpen(true);
            }}
          >
            <Icon name="lock" size={20} />
            How replies are protected
          </button>
        ) : null}
        {ending.menuItem(() => setMenuOpen(false))}
        {wait && canAct && asking ? (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              className={buttonClasses('secondary', 'lg') + ' w-full justify-start'}
              onClick={() => {
                setMenuOpen(false);
                send('release', {});
              }}
            >
              <Icon name="clock" size={20} />
              Leave it for when I&apos;m back
            </button>
            <p className="text-sm text-ink-2">The agent stops waiting for your phone and waits at your desk instead.</p>
          </div>
        ) : null}
      </RowSheet>
      <Sheet open={whyOpen && !!blocker && !blocker.plain} onClose={() => setWhyOpen(false)} title={blocker?.title ?? ''}>
        <div className="flex flex-col gap-4 text-sm text-ink-2">
          <div>{blocker?.body}</div>
          {blocker?.action ? <div className="self-start">{blocker.action}</div> : null}
        </div>
      </Sheet>

      <ProtectedSheet
        open={protectedOpen}
        onClose={() => setProtectedOpen(false)}
        deviceName={deviceName}
        pcName={pc.name}
        fingerprint={thisDevice?.fingerprint}
        unconfirmed={unconfirmed}
      />
      {viewing ? <FileViewer files={viewing.files} start={viewing.at} cache={cache} pcName={pc.name} onClose={() => setViewing(null)} onShare={pretend?.share} /> : null}

      {wait?.kind === 'permission' ? (
        <>
          <DenySheet
            open={denyOpen}
            onClose={() => setDenyOpen(false)}
            busy={busy}
            onDeny={(reason) => send('permission_deny', reason ? { text: reason } : {})}
          />
          <ConfirmAllowSheet
            open={confirmOpen}
            onClose={() => setConfirmOpen(false)}
            onAllow={() => send('permission_allow', {})}
            command={command}
            risk={risk ?? ''}
            note={marked ? `You will be asked for ${unlockWords() === 'Windows Hello' ? 'Windows Hello' : 'your fingerprint or face'}.` : undefined}
            pcName={pc.name}
            busy={busy}
          />
        </>
      ) : null}
    </>
  );
}

function answeredCount(questions: QuestionSpec[], answers: Answers) {
  return questions.filter((q) => answersComplete([q], answers)).length;
}

function ClosedBanner({ closed }: { closed: NonNullable<SessionDetailView['closed']> }) {
  const text: Record<typeof closed.reason, string> = {
    answered_at_desk: 'Already answered at your desk.',
    answered_elsewhere: `Already answered${closed.by ? ` on ${closed.by}` : ' on another device'}.`,
    timed_out: 'The agent stopped waiting for your phone. It is waiting at your desk.',
    back_at_desk: 'You went back to your desk, so it is answered there.',
    session_ended: 'The session ended.',
  };
  return <Banner tone="neutral" icon="checkCircle" title={text[closed.reason]} />;
}

/** What to show when the session is not waiting on anyone. */
function NoWait({ detail, now }: { detail: SessionDetailView; now: number }) {
  const { session } = detail;
  const s = session.status;
  const body: Record<string, { title: string; text: string }> = {
    // The state line above ("Running", "Finished 3 h ago · ran 45 min", "Idle") already says it, so these have no title of their own.
    WORKING: { title: '', text: 'Nothing needed from you. If it asks for you, it moves to the top of the Queue.' },
    UNRESPONSIVE: {
      title: `No signal${now ? ` for ${formatAgo(session.updated_at, now).replace(' ago', '')}` : ''}`,
      text: 'The PC has not heard from this session. It may have crashed, or its window may be closed.',
    },
    IDLE: { title: '', text: 'It has no question for you.' },
    DONE: { title: '', text: noReplyWords('ended', detail.pc.name, s).text },
  };
  const b = body[s] ?? { title: STATUS[s].label, text: STATUS[s].description };
  return (
    <Card className="flex flex-col gap-2">
      {b.title ? <p className="text-lg font-semibold text-ink">{b.title}</p> : null}
      {session.current_task ? (
        <p className="flex items-start gap-2 font-mono text-[0.875rem] text-ink wrap-anywhere">
          <Icon name={s === 'WORKING' ? 'activity' : 'terminal'} size={18} className="mt-0.5 shrink-0 text-ink-2" />
          {session.current_task}
        </p>
      ) : null}
      <p className="text-sm text-ink-2">{b.text}</p>
      {now ? <p className="text-xs text-ink-2">Last update {formatAgo(session.updated_at, now)}</p> : null}
    </Card>
  );
}

function SessionSkeleton() {
  return (
    <>
      <PageHeader title="Session" back={{ href: '/app', label: 'Back to Queue' }} />
      <main id="main" className="mx-auto w-full max-w-3xl px-gutter pt-4" aria-busy="true">
        <span className="sr-only" role="status">
          Loading the session
        </span>
        <div className="mb-3">
          <WaitingStatus />
        </div>
        <Skeleton className="h-6 w-40 rounded-full" />
        <Skeleton className="mt-5 h-4 w-24" />
        <Skeleton className="mt-2 h-6 w-5/6" />
        <div className="mt-5 rounded-2xl border border-line bg-surface p-4">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="mt-2 h-3.5 w-11/12" />
          <Skeleton className="mt-2 h-3.5 w-4/5" />
          <Skeleton className="mt-2 h-3.5 w-2/3" />
        </div>
      </main>
    </>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { QuestionSpec, ReplyAction, ReplyPayload, WaitSnapshot } from '@/lib/core';
import { REPLY_LIFETIME_S } from '@/data/api';
import type { PcView, ReplyStatusView, SessionDetailView, ThisDevice } from '@/data/types';
import { ADAPTER_LABEL, BRAND } from '@/lib/brand';
import { cn } from '@/lib/cn';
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
import { Timer } from '@/components/ui/Timer';
import { isSameMessage } from '@/lib/conversation-merge';
import { ConversationSection } from './ConversationSection';
import { StateStrip, type SessionNotify } from './AttentionBar';
import { RowSheet } from '../queue/RowSheet';
import { markAction } from '@/lib/queue-groups';
import { useReadOnScreen } from './use-read-on-screen';
import { useConversation } from './use-conversation';
import { DeliveryCard, type Delivery } from './DeliveryCard';
import {
  CommandView,
  Composer,
  ConfirmAllowSheet,
  DenySheet,
  QuestionFields,
  TrustLine,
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
}

interface Blocker {
  /** The one short line shown by the answer area; the title is used when there is none. */
  line?: string;
  tone: BannerTone;
  icon?: 'pc' | 'signalOff' | 'phone' | 'alert' | 'xCircle' | 'shield';
  title: string;
  body: ReactNode;
  action?: ReactNode;
}

/**
 * Why this device cannot answer right now, in plain words, or null if it can.
 * A PC that has gone quiet blocks only until the person chooses to answer anyway: the reply then
 * waits on the server for the PC, and expires unread if it does not come back in time.
 */
function blockerFor(
  wait: WaitSnapshot,
  pc: PcView,
  me: ThisDevice | null,
  canSign: boolean,
  now: number,
  answerAnyway: { chosen: boolean; choose: () => void },
): Blocker | null {
  if (pc.revoked) return { tone: 'neutral', icon: 'xCircle', title: `${pc.name} was removed`, body: 'Replies to its sessions are no longer accepted.' };
  if (pc.connection !== 'online' && pc.connection !== 'checking' && !answerAnyway.chosen) {
    const since = pc.last_sync_at ? ` since ${now && now - pc.last_sync_at > 86400 ? formatAgo(pc.last_sync_at, now) : formatClock(pc.last_sync_at)}` : '';
    return {
      tone: 'neutral',
      icon: 'signalOff',
      line: `${pc.name} is not reachable`,
      title: `${pc.name} is not reachable${since}`,
      body: `It may be asleep or off, or the ${BRAND.name} program on it stopped. A reply can only be delivered once it is back, and waits at most ${Math.round(REPLY_LIFETIME_S / 60)} minutes for that.`,
      action: (
        <Button size="sm" onClick={answerAnyway.choose}>
          Answer anyway
        </Button>
      ),
    };
  }
  if (!wait.answerable)
    return {
      tone: 'neutral',
      icon: 'pc',
      line: `Answer on ${pc.name}`,
      title: `Answer on ${pc.name}`,
      body: <NoReachReasons pcName={pc.name} />,
    };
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

/** Why a session cannot be reached from here, in the "Why?" sheet. */
function NoReachReasons({ pcName }: { pcName: string }) {
  return (
    <>
      This session cannot be reached from your phone right now, so it is answered on {pcName} itself. That happens when:
      <ul className="mt-2 list-disc pl-5">
        <li>its window was closed,</li>
        <li>it started before the {BRAND.name} hooks were installed, or they need updating,</li>
        <li>{pcName} is off or asleep, or the {BRAND.name} program on it is stopped,</li>
        <li>it has sat idle for seven days.</li>
      </ul>
    </>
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

export function SessionScreen({ detail, loading, error, thisDevice, canSign, delivery, earlierReply, onSend, onDismissDelivery, onReload, onMark, notify }: SessionScreenProps) {
  const now = useNow();
  const sessionId = detail?.session.session_id;
  const draftKey = sessionId ? `${BRAND.storagePrefix}-draft-${sessionId}` : null;

  // The draft survives reloads, sign-outs and refusals, so typed text is never lost.
  const [draft, setDraftState] = useState('');
  useEffect(() => {
    if (draftKey) setDraftState(sessionStorage.getItem(draftKey) ?? '');
  }, [draftKey]);
  const setDraft = useCallback(
    (v: string) => {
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

  // Close sheets once something was sent; clear the draft once a reply is delivered.
  useEffect(() => {
    if (delivery && delivery.phase !== 'failed') {
      setDenyOpen(false);
      setConfirmOpen(false);
    }
    if (delivery?.phase === 'status' && delivery.status.state === 'delivered' && delivery.status.action === 'reply') setDraft('');
  }, [delivery, setDraft]);

  // The conversation, read from the PC's sealed pages. Kept in memory only.
  const conv = useConversation({
    sessionId,
    known: !loading && !!detail,
    paired: !!thisDevice && !thisDevice.revoked,
    canSign,
    updatedAt: detail?.session.updated_at,
    status: detail?.session.status,
    refusedByPc: !!thisDevice && !!detail && thisDevice.untrusted_by.includes(detail.pc.name),
  });

  // Reading the end of an unread finished conversation for five seconds marks it read.
  const endRef = useRef<HTMLDivElement | null>(null);
  const s = detail?.session;
  useReadOnScreen({
    endRef,
    eligible:
      !!onMark && !!s && s.status === 'IDLE' && s.reports_unread && s.unread_since !== null && conv.state === 'ready' && conv.merged.turns.length > 0,
    keyOf: s ? `${s.session_id}:${s.unread_since ?? ''}` : '',
    onRead: () => onMark?.(true),
  });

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
    ? blockerFor(wait, pc, thisDevice, canSign, now, { chosen: answerAnyway, choose: () => setAnswerAnyway(true) })
    : null;
  const busy = delivery?.phase === 'signing';
  const working = session.status === 'WORKING';
  const asking = session.status === 'NEEDS_YOU' || session.status === 'PERMISSION' || session.status === 'QUESTION';
  // A reply for a working session is held on the PC until it stops, and a newer one replaces it.
  const held = working && delivery?.phase === 'status' && delivery.status.state === 'queued';
  const inFlight = busy || (delivery?.phase === 'status' && delivery.status.state === 'queued' && !working);
  const canAct = !!wait && !blocker && !inFlight && !(delivery?.phase === 'status' && delivery.status.state === 'delivered');
  // No listener at all: one slim line, and nothing that looks like a composer.
  const unreachable = !wait && !delivery && session.status !== 'DONE';
  const composerMode = session.status === 'NEEDS_YOU' ? 'reply' : working ? 'queue' : 'message';
  const view = wait?.kind === 'permission' ? permissionView(wait.detail.tool, wait.detail.summary ?? '', wait.assistant_excerpt) : null;
  const command = view?.text ?? '';
  const risk = wait?.kind === 'permission' ? riskOf(command) : null;
  const questions = wait?.kind === 'question' ? (wait.detail.questions ?? []) : [];
  const deviceName = thisDevice?.name ?? 'this device';
  // A long "finished, what next" message usually ends with the actual ask. Lift it to the top so
  // the first screen says what is wanted; short messages already do.
  const lead = wait?.kind === 'stop' && asking && wait.assistant_excerpt.length > 280 ? lastQuestion(wait.assistant_excerpt) : null;

  const send = (action: ReplyAction, payload: ReplyPayload) => onSend(action, payload);

  // When the conversation ends with the message this page would show again as "what it said",
  // show it once, in the conversation. Without a conversation the block below is the fallback.
  const lastTurn = conv.merged.turns[conv.merged.turns.length - 1]?.turn;
  const saidInConversation =
    wait?.kind === 'stop' && !!lastTurn && lastTurn.who === 'agent' && isSameMessage(lastTurn.text, wait.assistant_excerpt ?? '');

  const conversationSection = <ConversationSection conv={conv} pcName={pc.name} pcConnection={pc.connection} endRef={endRef} />;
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
        actions={
          <>
            {notify?.mode === 'watch' ? <Icon name="eye" size={16} className="text-accent" title="Watched" /> : null}
            {notify?.mode === 'quiet' ? <Icon name="bellOff" size={16} className="text-ink-3" title="Quiet" /> : null}
            <IconButton icon="more" label="More actions" onClick={() => setMenuOpen(true)} />
          </>
        }
      />
      <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-8 lg:px-8 lg:pt-6 lg:pb-12">
          {/* Reading column. On a phone it is the one part of the page that scrolls, between the header and the answer area. */}
          <div data-session-scroll className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2.5 pt-2 pb-2 lg:gap-4 lg:overflow-visible lg:px-0 lg:pt-0 lg:pb-6">
            {wait?.redactions.length ? (
              <div>
                <Badge tone="neutral" icon="eyeOff">
                  {wait.redactions.length === 1 ? '1 item hidden' : `${wait.redactions.length} items hidden`}
                </Badge>
              </div>
            ) : null}

            <StateStrip row={detail} now={now} />

            {detail.closed ? <ClosedBanner closed={detail.closed} /> : null}

            {conversationFirst ? conversationSection : null}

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
                      <AgentText text={wait.assistant_excerpt} collapseAt={4000} />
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
            ) : (
              <NoWait detail={detail} now={now} />
            )}

            {/* Until the conversation arrives, what is already known (the question, the last message) comes first. */}
            {conversationFirst ? null : conversationSection}

          </div>

          {/* Action area: thumb-reach dock on phones and tablets, a side panel on wide screens */}
          {wait || delivery || unreachable ? (
            <section
              aria-labelledby="answer-h"
              className={cn(
                'z-20 shrink-0 border-t border-line bg-canvas px-gutter pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] lg:sticky lg:bottom-0',
                'lg:top-24 lg:bottom-auto lg:mt-0 lg:rounded-2xl lg:border lg:bg-surface lg:p-5 lg:shadow-raised',
              )}
            >
              <h2 id="answer-h" className="sr-only lg:not-sr-only lg:mb-3 lg:block lg:text-sm lg:font-semibold lg:text-ink-2">
                {wait && composerMode !== 'reply' && wait.kind === 'stop' ? 'Send a message' : 'Your answer'}
              </h2>
              <div className="mx-auto flex max-w-3xl flex-col gap-2 lg:gap-3">
                {earlierReply && wait && !delivery ? (
                  <p className="flex items-center gap-1.5 text-xs text-ink-2 lg:text-sm" role="status">
                    <Icon name="checkCircle" size={14} className="shrink-0 text-green-strong" />
                    <span>Your last answer was delivered at {formatClock(earlierReply.updated_at)}.</span>
                  </p>
                ) : null}

                {delivery ? (
                  <DeliveryCard
                    delivery={delivery}
                    pcName={pc.name}
                    onRetry={wait && !blocker && delivery.phase !== 'signing' ? onDismissDelivery : undefined}
                    onDismiss={delivery.phase === 'status' && delivery.status.state === 'delivered' ? onDismissDelivery : undefined}
                    working={working}
                  />
                ) : null}

                {delivery?.phase === 'status' && delivery.status.state === 'delivered' && !wait ? (
                  <ButtonLink href="/app" variant="secondary" icon="arrowLeft" fullWidth>
                    Back to Queue
                  </ButtonLink>
                ) : null}

                {wait && blocker && !inFlight ? (
                  <div className="flex min-h-10 items-center gap-2 text-sm">
                    <Icon name={blocker.icon ?? 'pc'} size={18} className="shrink-0 text-ink-2" />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">{blocker.line ?? blocker.title}</span>
                    <Button size="sm" variant="ghost" onClick={() => setWhyOpen(true)} className="shrink-0">
                      Why?
                    </Button>
                  </div>
                ) : null}

                {unreachable ? (
                  <div className="flex min-h-10 items-center gap-2 text-sm">
                    <Icon name="pc" size={18} className="shrink-0 text-ink-2" />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">Answer on {pc.name}</span>
                    <Button size="sm" variant="ghost" onClick={() => setWhyOpen(true)} className="shrink-0">
                      Why?
                    </Button>
                  </div>
                ) : null}

                {wait && canAct && (!delivery || held) ? (
                  <>
                    {wait.kind === 'stop' ? (
                      <>
                        {working ? <p className="text-sm text-ink-2">Queued: sends when it stops</p> : null}
                        <Composer mode={composerMode} value={draft} onChange={setDraft} busy={busy} onSend={() => send('reply', { text: draft.trim() })} />
                      </>
                    ) : null}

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

                    <TrustNote me={thisDevice} pcName={pc.name} />
                    <TrustLine
                      deviceName={deviceName}
                      pcName={pc.name}
                      fingerprint={thisDevice?.fingerprint}
                      unconfirmed={!!thisDevice && !thisDevice.trusted_by.includes(pc.name) && !thisDevice.untrusted_by.includes(pc.name)}
                    />
                  </>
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
      <Sheet open={whyOpen && (!!blocker || unreachable)} onClose={() => setWhyOpen(false)} title={blocker?.title ?? `Answer on ${pc.name}`}>
        <div className="flex flex-col gap-4 text-sm text-ink-2">
          <div>{blocker ? blocker.body : <NoReachReasons pcName={pc.name} />}</div>
          {blocker?.action ? <div className="self-start">{blocker.action}</div> : null}
        </div>
      </Sheet>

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
    DONE: { title: 'Session ended', text: 'Nothing more will happen here.' },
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
      <PageHeader title={<Skeleton className="h-5 w-48" />} back={{ href: '/app', label: 'Back to Queue' }} />
      <main id="main" className="mx-auto w-full max-w-3xl px-gutter pt-4" aria-busy="true">
        <span className="sr-only" role="status">
          Loading the session
        </span>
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

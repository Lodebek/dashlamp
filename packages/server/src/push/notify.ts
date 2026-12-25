/**
 * Who is told what, and when (the sending itself is in webpush.ts; which events deserve a push is
 * decided in decide.ts, per phone, from that phone's own settings).
 *
 *   - Level 1, Needs you and Failed (and a New result on a session a phone is watching): pushed when
 *     the PC reports its person away, or once it has waited ten minutes unanswered.
 *   - Level 2, New results: only if the turn ran over ten minutes and the person is away.
 *   - One push per event per phone: sessions.pushed remembers '<device>|<event>' for every push sent
 *     or finally declined. A session that asks twice is two events.
 *   - An announced wait that closed (answered here or at the desk, or the session moved on): a
 *     "clear" push, so the phone can take the notification down. Not if the same session still has,
 *     or just got, another announced wait. Never to an Apple endpoint: Apple revokes a subscription
 *     that receives a push which shows nothing, and a clear only closes a notification.
 *   - One notification per session: the tag (on the phone) and the Topic (at the push service) are
 *     both per session, so a newer push replaces the older one instead of stacking.
 *   - Every push carries the count for the app icon (needs you + failed + new), and always a body.
 *
 * What a push says is short (see words.ts): the session's name and what happened in the title; in the
 * body the first words of the question, or how long the turn ran. A phone can turn the question off
 * ("Show the question in notifications"). The question is no new exposure: the server already stores
 * it, and the push is encrypted to the phone, so a push service sees only ciphertext. Never the
 * command, a reply, or a transcript.
 *
 * A failed or slow push service never fails the PC's sync: every push of one sync shares one short
 * deadline, every error is logged and swallowed, and a 404 or 410 deletes that subscription.
 */
import { PRODUCT, type WaitKind } from '@dashlamp/core';
import type { Logger, PushConfig, PushService, Services } from '../context.js';
import {
  attentionCount,
  deleteGoneSubscriptions,
  listAttentionCandidates,
  listPushTargets,
  markWaitsNotified,
  recordPushed,
  removeWatch,
  sessionsStillAnnounced,
  takeSettledResults,
  type AttentionCandidate,
  type PushTargetRow,
  type SettledResult,
} from '../data/push.js';
import type { ClosedWait } from '../data/sessions.js';
import type { Queryable } from '../db/types.js';
import { decide } from './decide.js';
import { failedWords, finishedWords, needsWords, TEST_BODY, TEST_TITLE } from './words.js';
import { readPrefs } from './prefs.js';
import { createPushSender, devPushOrigin, isAppleEndpoint, topicFor, type PushMessage, type PushOutcome } from './webpush.js';

/** A push service may hold a message this long for a phone that is offline. */
export const PUSH_TTL_SECONDS = 4 * 3600;
/** A level 2 result is stale sooner: it stops being news after the same two hours the planner uses. */
export const PUSH_TTL_LEVEL2_SECONDS = 2 * 3600;
/** Pushes made while answering one request, at most (14 sessions on 4 phones fit easily). */
export const MAX_PUSHES_PER_REQUEST = 120;
const CONCURRENCY = 16;
const DEFAULT_TIMEOUT_MS = 3000;
/** An event older than this is history, not news: a needs-you a day old, a result or failure two hours old. */
export const NEEDS_EVENT_MAX_AGE_SECONDS = 24 * 3600;
export const RESULT_EVENT_MAX_AGE_SECONDS = 2 * 3600;

export interface WaitPushPayload {
  v: 1;
  /** 'wait' for something that needs the person; 'result' for a finished or failed turn. */
  type: 'wait' | 'result' | 'test';
  session_id: string;
  title: string;
  body: string;
  /** Same-origin path the notification opens. */
  url: string;
  tag: string;
  /**
   * 1: the person is wanted (Needs you, Failed, a watched session): the phone shows it as urgent.
   * 2: a result worth knowing: shown quietly. Absent reads as 1.
   */
  level?: 1 | 2;
  /** On a result: the finish the "Mark read" button names. Absent on a needs-you, which has no such button. */
  mark_finished_at?: number;
  /** What the app icon should count, as the server saw it. */
  badge?: number;
}

export interface ClearPushPayload {
  v: 1;
  type: 'clear';
  session_id: string;
  tag: string;
  badge?: number;
}

export const tagFor = (sessionId: string): string => `session-${sessionId}`;

export function waitPayload(
  n: { session_id: string; kind: WaitKind; title: string; excerpt: string | null; showQuestion: boolean },
  badge?: number,
): WaitPushPayload {
  const w = needsWords(n);
  return {
    v: 1,
    type: 'wait',
    session_id: n.session_id,
    title: w.title,
    body: w.body,
    url: `/app/session/${n.session_id}`,
    tag: tagFor(n.session_id),
    level: 1,
    ...(badge !== undefined ? { badge } : {}),
  };
}

/** A finished (new results) or failed turn. */
export function resultPayload(
  n: { session_id: string; title: string; failed: boolean; level: 1 | 2; ranSeconds: number | null; showQuestion: boolean; finishedAt: number | null },
  badge?: number,
): WaitPushPayload {
  const w = n.failed ? failedWords(n) : finishedWords(n);
  return {
    v: 1,
    type: 'result',
    session_id: n.session_id,
    title: w.title,
    body: w.body,
    url: `/app/session/${n.session_id}`,
    tag: tagFor(n.session_id),
    level: n.level,
    ...(n.finishedAt !== null ? { mark_finished_at: n.finishedAt } : {}),
    ...(badge !== undefined ? { badge } : {}),
  };
}

/** The one push a person asks for, to see that this phone receives them. Says what it is and opens the Queue. */
export function testPayload(): WaitPushPayload {
  return { v: 1, type: 'test', session_id: '', title: TEST_TITLE, body: TEST_BODY, url: '/app', tag: '', level: 1 };
}

/** Sends the test push to one phone's address. Reports what the push service said; never throws. */
export async function sendTestPush(svc: Services, target: PushTargetRow): Promise<{ sent: boolean; reason: string | null }> {
  const push = svc.push;
  if (!push) return { sent: false, reason: 'unavailable' };
  const outcome: PushOutcome = await push.sender
    .send(target, { payload: testPayload(), topic: topicFor('test', target.device_id), ttlSeconds: 60, urgency: 'high' }, AbortSignal.timeout(push.timeoutMs))
    .catch((): PushOutcome => ({ ok: false, gone: false, status: null, reason: 'threw' }));
  svc.log.info('push test', { sent: outcome.ok ? 1 : 0, ...(outcome.ok ? {} : { host: hostOf(target.endpoint), reason: outcome.reason }) });
  return outcome.ok ? { sent: true, reason: null } : { sent: false, reason: outcome.reason };
}

/** What replaces a stale notification on a platform that must always show something. Quiet (level 2). */
export function settledPayload(sessionId: string, badge?: number, title = 'Answered'): WaitPushPayload {
  return {
    v: 1,
    type: 'result',
    session_id: sessionId,
    title,
    body: 'Nothing more is needed here.',
    url: `/app/session/${sessionId}`,
    tag: tagFor(sessionId),
    level: 2,
    ...(badge !== undefined ? { badge } : {}),
  };
}

export function clearPayload(sessionId: string, badge?: number): ClearPushPayload {
  return { v: 1, type: 'clear', session_id: sessionId, tag: tagFor(sessionId), ...(badge !== undefined ? { badge } : {}) };
}

/**
 * Turns configuration into a working sender, or null (notifications unavailable). Bad keys or a
 * bad subject are logged and switch notifications off; they never stop the API from starting.
 * A bad dev-only extra origin does stop it: that is a mistake on the dev server's command line.
 */
export function preparePush(config: PushConfig | undefined, now: () => number, log: Logger): PushService | null {
  if (!config) return null;
  let devOrigin: string | null = null;
  if (config.devExtraOrigin !== undefined) {
    devOrigin = devPushOrigin(config.devExtraOrigin);
    if (!devOrigin) throw new Error('push.devExtraOrigin must be an http(s) origin on 127.0.0.1, localhost or [::1] with a port.');
  }
  let subject: URL;
  try {
    subject = new URL(config.subject);
    if (subject.protocol !== 'https:') throw new Error('not https');
  } catch {
    log.error('notifications are off: the VAPID subject must be the site\'s https origin', {});
    return null;
  }
  try {
    const sender = createPushSender({
      keys: { publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey },
      subject: subject.origin,
      devOrigin,
      now,
    });
    return { sender, devOrigin, timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS };
  } catch (err) {
    log.error('notifications are off: the VAPID keys are not usable', { detail: err instanceof Error ? err.message : 'unknown' });
    return null;
  }
}

/** One push for one phone. */
export interface PushJob {
  target: PushTargetRow;
  session_id: string;
  payload: WaitPushPayload;
}

/** What one sync has to tell the phones. */
export interface NoticePlan {
  pcId: string;
  jobs: PushJob[];
  /** Sessions whose notification should come down. */
  clears: string[];
  /** Result notifications to take down, on the phones that were sent them. */
  resultClears?: SettledResult[];
  badge: number;
}

/** The wait kind a needs-you event is worded by. */
const wordsFor = (c: AttentionCandidate): WaitKind => c.wait_kind ?? 'stop';

/**
 * Decides, inside the sync's transaction, what to send once it commits, per phone and per event
 * (see decide.ts), and records every decision that is final so that no phone hears of an event twice.
 */
export async function planNotices(
  ownerId: string,
  tx: Queryable,
  pcId: string,
  away: boolean,
  closed: readonly ClosedWait[],
  now: number,
): Promise<NoticePlan> {
  const targets = await listPushTargets(ownerId, tx);
  const jobs: PushJob[] = [];
  const announced = new Set<string>();
  const badge = await attentionCount(ownerId, tx);
  if (targets.length > 0) {
    const prefsOf = new Map(targets.map((t) => [t.device_id, readPrefs(t.prefs)]));
    for (const c of await listAttentionCandidates(ownerId, tx, pcId)) {
      const waited = now - c.since;
      if (waited > (c.kind === 'needs' ? NEEDS_EVENT_MAX_AGE_SECONDS : RESULT_EVENT_MAX_AGE_SECONDS)) continue;
      const recorded: string[] = [];
      for (const t of targets) {
        const prefs = prefsOf.get(t.device_id)!;
        const entry = `${t.device_id}|${c.key}`;
        const watched = prefs.watch.includes(c.session_id);
        const d = decide({
          kind: c.kind,
          away,
          waitedSeconds: waited,
          ranSeconds: c.ran_seconds,
          watched,
          muted: prefs.muted.includes(c.session_id),
          prefs,
          nowSec: now,
          alreadyPushed: c.pushed.includes(entry),
        });
        if (d.action === 'defer') continue;
        if (d.reason !== 'already_pushed') recorded.push(entry);
        // A watch lasts until the finish it was waiting for has been decided.
        if (watched && d.reason !== 'already_pushed') await removeWatch(ownerId, tx, t.device_id, c.session_id);
        if (d.action !== 'send') continue;
        announced.add(c.session_id);
        jobs.push({
          target: t,
          session_id: c.session_id,
          payload: c.kind === 'needs' ? waitPayload({ session_id: c.session_id, kind: wordsFor(c), title: c.project, excerpt: c.excerpt, showQuestion: prefs.showQuestion }, badge) : resultPayload({ session_id: c.session_id, title: c.project, failed: c.kind === 'failed', level: d.level, ranSeconds: c.ran_seconds, showQuestion: prefs.showQuestion, finishedAt: c.finished_at }, badge),
        });
        if (c.kind !== 'needs') recorded.push(`${t.device_id}|sent`);
        if (c.wait_event_id) await markWaitsNotified(ownerId, tx, pcId, [c.wait_event_id], now);
      }
      await recordPushed(ownerId, tx, pcId, c.session_id, recorded);
    }
  }
  const closedSessions = [...new Set(closed.filter((c) => c.notified).map((c) => c.session_id))];
  const still = await sessionsStillAnnounced(ownerId, tx, pcId, closedSessions);
  const clears = closedSessions.filter((s) => !still.has(s) && !announced.has(s));
  const resultClears = (await takeSettledResults(ownerId, tx, pcId)).filter((r) => !announced.has(r.session_id) && !clears.includes(r.session_id));
  return { pcId, jobs, clears, resultClears, badge };
}

/** What a push is for, for the log: something to read, a take-down, or Apple's quiet stand-in for one. */
type PushKind = 'notify' | 'clear' | 'settled';

interface Job {
  kind: PushKind;
  target: PushTargetRow;
  message: PushMessage;
}

async function runLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const hostOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'invalid';
  }
};

/**
 * Sends what the plan says. Never throws and never takes much longer than the push deadline:
 * the PC's sync must not fail or stall because a push service is slow or down.
 */
export async function deliverNotices(svc: Services, ownerId: string, plan: NoticePlan): Promise<void> {
  const push = svc.push;
  const resultClears = plan.resultClears ?? [];
  if (!push || (plan.jobs.length === 0 && plan.clears.length === 0 && resultClears.length === 0)) return;
  try {
    const targets = plan.clears.length > 0 || resultClears.length > 0 ? await listPushTargets(ownerId, svc.db) : [];
    const jobs: Job[] = [];
    for (const j of plan.jobs) {
      const urgent = j.payload.level !== 2;
      jobs.push({
        kind: 'notify',
        target: j.target,
        message: { payload: j.payload, topic: topicFor(plan.pcId, j.session_id), ttlSeconds: urgent ? PUSH_TTL_SECONDS : PUSH_TTL_LEVEL2_SECONDS, urgency: urgent ? 'high' : 'normal' },
      });
    }
    for (const target of targets) {
      const apple = isAppleEndpoint(target.endpoint);
      for (const sessionId of plan.clears) {
        // Android and desktop Chrome: the worker quietly closes the old notification. Apple revokes a
        // subscription whose push shows nothing, so there the old notification is replaced, under the
        // same tag, by a quiet one that says it is settled.
        const payload = apple ? settledPayload(sessionId, plan.badge) : clearPayload(sessionId, plan.badge);
        jobs.push({ kind: apple ? 'settled' : 'clear', target, message: { payload, topic: topicFor(plan.pcId, sessionId), ttlSeconds: PUSH_TTL_SECONDS, urgency: 'normal' } });
      }
    }
    for (const r of resultClears) {
      const target = targets.find((t) => t.device_id === r.device_id);
      if (!target) continue;
      const apple = isAppleEndpoint(target.endpoint);
      const payload = apple
        ? settledPayload(r.session_id, plan.badge, r.read ? 'Read' : 'Moved on')
        : clearPayload(r.session_id, plan.badge);
      jobs.push({ kind: apple ? 'settled' : 'clear', target, message: { payload, topic: topicFor(plan.pcId, r.session_id), ttlSeconds: PUSH_TTL_SECONDS, urgency: 'normal' } });
    }
    if (jobs.length > MAX_PUSHES_PER_REQUEST) {
      svc.log.warn('push capped', { wanted: jobs.length, sent: MAX_PUSHES_PER_REQUEST });
      jobs.length = MAX_PUSHES_PER_REQUEST;
    }
    const deadline = AbortSignal.timeout(push.timeoutMs);
    const outcomes: PushOutcome[] = await runLimited(jobs, CONCURRENCY, (j) =>
      push.sender.send(j.target, j.message, deadline).catch((): PushOutcome => ({ ok: false, gone: false, status: null, reason: 'threw' })),
    );

    const gone = new Map<string, { id: string; endpoint: string }>();
    const failures: Array<{ host: string; reason: string }> = [];
    const kinds: Record<PushKind, { attempted: number; ok: number }> = { notify: { attempted: 0, ok: 0 }, clear: { attempted: 0, ok: 0 }, settled: { attempted: 0, ok: 0 } };
    outcomes.forEach((o, i) => {
      const { kind, target: t } = jobs[i]!;
      kinds[kind].attempted++;
      if (o.ok) {
        kinds[kind].ok++;
        return;
      }
      if (o.gone) gone.set(t.id, { id: t.id, endpoint: t.endpoint });
      failures.push({ host: hostOf(t.endpoint), reason: o.reason });
    });
    const removed = await deleteGoneSubscriptions(ownerId, svc.db, [...gone.values()]);
    // Never the endpoint itself (it is an address anyone could send to), only its host.
    svc.log.info('push', {
      sent: outcomes.filter((o) => o.ok).length,
      failed: failures.length,
      removed,
      ...(failures.length ? { failures: failures.slice(0, 5) } : {}),
      kinds,
    });
  } catch (err) {
    svc.log.warn('push failed', { error: err instanceof Error ? err.name : typeof err, detail: err instanceof Error ? err.message.slice(0, 200) : '' });
  }
}

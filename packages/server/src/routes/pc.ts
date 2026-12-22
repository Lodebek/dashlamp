/**
 * The companion's two routes (PC token). One sync round trip carries everything, so a sleeping
 * backend wakes once.
 *
 * Nothing the PC sends is trusted to be clean: every session and wait goes through core's
 * validateSessionSnapshot / validateWaitSnapshot, which sanitize, scrub secrets and cap lengths
 * again here (security invariant 7). And nothing flows the other way except data: rules, decision
 * events, phone public keys, and signed replies the server can relay but cannot produce.
 */
import {
  CONVERSATION_REQUEST_SECONDS,
  MAX_READ_MARKS_PER_SYNC,
  READ_MARK_MAX_AGE_SECONDS,
  isUuid,
  MAX_CONVERSATION_PAGES_PER_SESSION,
  MAX_CONVERSATION_REQUESTS_PER_SYNC,
  validateSealedShape,
  validateSessionSnapshot,
  validateWaitSnapshot,
  type PcRepliesResponse,
  type PcSyncResponse,
  type ReplyAck,
  type ReplyRejection,
} from '@dashlamp/core';
import { requireToken } from '../auth/guards.js';
import type { ConversationUploadResponse } from '../api-types.js';
import type { Ctx } from '../context.js';
import { countLiveSigners, listConversationRequests, pcHasSession, savePage } from '../data/conversations.js';
import { listEnabledRules, listEventsAfter } from '../data/decisions.js';
import { listPhones, phonesMark, markPcSeen, touchPcSeen } from '../data/devices.js';
import { answerKnock, lookingFor, readMark } from '../data/marks.js';
import { markKeyFor } from '../mark-key.js';
import { applyAcks, expireOwnerReplies, listQueuedSignedForPc, withdrawRepliesForClosedWaits } from '../data/replies.js';
import { listReadMarksForPc, replaceSessions, replaceWaits, type SessionWrite, type WaitWrite } from '../data/sessions.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, isPlainObject, reqArray, reqBool, reqInt, reqUuid } from '../http/validate.js';
import { MAX_TURN_INDEX } from './me-conversation.js';
import { deliverNotices, planNotices, type NoticePlan } from '../push/notify.js';

export const MAX_SYNC_SESSIONS = 100;
export const MAX_SYNC_WAITS = 100;
export const MAX_SYNC_ACKS = 100;
export const MAX_SYNC_EVENTS = 500;

const REJECTIONS: ReadonlySet<string> = new Set<ReplyRejection>([
  'malformed',
  'unsupported_version',
  'unknown_device',
  'revoked_device',
  'bad_signature',
  'replayed',
  'not_yet_valid',
  'expired',
  'lifetime_too_long',
  'wrong_pc',
  'no_such_wait',
  'display_mismatch',
  'action_not_allowed_for_wait',
  'incomplete_request',
  'payload_invalid',
]);

function cleanAck(x: unknown, i: number): ReplyAck {
  if (!isPlainObject(x)) throw badRequest('invalid_ack', `acks[${i}] must be an object.`);
  for (const k of Object.keys(x)) {
    if (k !== 'reply_id' && k !== 'result' && k !== 'reason') throw badRequest('invalid_ack', `acks[${i}] has an unknown field.`);
  }
  const { reply_id, result, reason } = x;
  if (!isUuid(reply_id)) throw badRequest('invalid_ack', `acks[${i}].reply_id must be an id.`);
  if (result !== 'delivered' && result !== 'rejected') throw badRequest('invalid_ack', `acks[${i}].result must be "delivered" or "rejected".`);
  if (reason !== undefined && (typeof reason !== 'string' || !REJECTIONS.has(reason))) {
    throw badRequest('invalid_ack', `acks[${i}].reason is not a known rejection reason.`);
  }
  if (reason !== undefined && result !== 'rejected') throw badRequest('invalid_ack', `acks[${i}] has a reason but was not rejected.`);
  const ack: ReplyAck = { reply_id, result };
  if (reason !== undefined) ack.reason = reason as ReplyRejection;
  return ack;
}

/** POST /api/v1/pc/sync */
export async function pcSync(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const ownerId = pc.ownerId;
  const pcId = pc.deviceId!;
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), [
    'away',
    'sessions',
    'waits',
    'acks',
    'have_event_seq',
  ]);
  const away = reqBool(body, 'away');
  const haveEventSeq = reqInt(body, 'have_event_seq', 0, Number.MAX_SAFE_INTEGER);

  const sessions: SessionWrite[] = [];
  const sessionIds = new Set<string>();
  reqArray(body, 'sessions', MAX_SYNC_SESSIONS).forEach((raw, i) => {
    const s = validateSessionSnapshot(raw);
    if (!s) throw badRequest('invalid_session', `sessions[${i}] is not a valid session snapshot.`);
    if (sessionIds.has(s.session_id)) throw badRequest('duplicate_session', `sessions[${i}] repeats a session_id.`);
    sessionIds.add(s.session_id);
    sessions.push({
      session_id: s.session_id,
      project_slug: s.project_slug,
      adapter: s.adapter,
      title: s.title,
      status: s.status as SessionWrite['status'],
      current_task: s.current_task ?? null,
      last_event_seq: s.last_event_seq,
      updated_at: s.updated_at,
      // A PC program from before the attention fields sends none of them: its read state is unknown.
      reports_unread: s.unread_since !== undefined,
      finished_at: s.finished_at ?? null,
      unread_since: s.unread_since ?? null,
      failed: s.failed === true,
      ran_seconds: s.ran_seconds ?? null,
      ready: s.ready === true,
    });
  });

  const waits: WaitWrite[] = [];
  const waitIds = new Set<string>();
  reqArray(body, 'waits', MAX_SYNC_WAITS).forEach((raw, i) => {
    const w = validateWaitSnapshot(raw);
    if (!w) throw badRequest('invalid_wait', `waits[${i}] is not a valid wait snapshot.`);
    if (waitIds.has(w.wait_event_id)) throw badRequest('duplicate_wait', `waits[${i}] repeats a wait_event_id.`);
    if (!sessionIds.has(w.session_id)) throw badRequest('wait_without_session', `waits[${i}] belongs to a session that is not in this sync.`);
    waitIds.add(w.wait_event_id);
    waits.push({
      wait_event_id: w.wait_event_id,
      session_id: w.session_id,
      kind: w.kind,
      answerable: w.answerable,
      assistant_excerpt: w.assistant_excerpt,
      detail_json: JSON.stringify(w.detail),
      redactions: w.redactions,
      incomplete: w.incomplete,
      opened_at: w.opened_at,
    });
  });

  const acks = reqArray(body, 'acks', MAX_SYNC_ACKS).map(cleanAck);
  const now = ctx.now();

  const { plan, ...out } = await svc.db.transaction(async (tx) => {
    // Verdicts first: a reply the PC delivered must not be marked "withdrawn" because its wait closed.
    await applyAcks(ownerId, tx, pcId, acks, now);
    await replaceSessions(ownerId, tx, pcId, sessions, now);
    const closed = await replaceWaits(ownerId, tx, pcId, waits, now);
    await withdrawRepliesForClosedWaits(ownerId, tx, pcId, now);
    await expireOwnerReplies(ownerId, tx, now);
    await answerKnock(ownerId, tx, pcId);
    await markPcSeen(ownerId, tx, pcId, away, now);
    // Which phones to tell what (src/push/notify.ts); claimed here, sent after the commit.
    const plan: NoticePlan | null = svc.push ? await planNotices(ownerId, tx, pcId, away, closed, now) : null;
    // The counter is read BEFORE the lists it vouches for, never after. Read after, it could count
    // a reply that arrived a moment too late to be in `replies`; the PC would then believe it was
    // up to date and leave that reply lying until something else changed (seen December 20: an
    // answer took 23 seconds instead of 3). Read before, the worst case is one extra sync.
    const mark = await readMark(ownerId, tx);
    return {
      plan,
      mark,
      looking_for_seconds: await lookingFor(ownerId, tx, now),
      replies: await listQueuedSignedForPc(ownerId, tx, pcId, now),
      events: await listEventsAfter(ownerId, tx, haveEventSeq, MAX_SYNC_EVENTS),
      rules: await listEnabledRules(ownerId, tx),
      phones: await listPhones(ownerId, tx),
      // After the counter, like the lists above: a request the counter counted is in this list.
      conversation_requests: await listConversationRequests(ownerId, tx, pcId, {
        now,
        requestSeconds: CONVERSATION_REQUEST_SECONDS,
        limit: MAX_CONVERSATION_REQUESTS_PER_SYNC,
      }),
      // Plain data: which finish of which session a phone read or un-read. The PC decides what to do (docs/ARCHITECTURE.md, invariant 11).
      read_marks: await listReadMarksForPc(ownerId, tx, pcId, now, READ_MARK_MAX_AGE_SECONDS, MAX_READ_MARKS_PER_SYNC),
    };
  });

  // Outside the transaction, under a short deadline, and never able to fail this request.
  if (plan) await deliverNotices(svc, ownerId, plan);

  const res: PcSyncResponse = {
    server_time: now,
    pc_device_id: pcId,
    ...out,
    mark_key: await markKeyFor(ownerId, svc.config.tokenPepper),
  };
  return ok(res);
}

/** GET /api/v1/pc/replies: the light poll used while something is waiting and the person is away. */
export async function pcReplies(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const now = ctx.now();
  await expireOwnerReplies(pc.ownerId, svc.db, now);
  await answerKnock(pc.ownerId, svc.db, pc.deviceId!);
  await touchPcSeen(pc.ownerId, svc.db, pc.deviceId!, now);
  // Before the list, for the same reason as in pcSync: the counter must never vouch for a reply
  // that this answer does not carry.
  const mark = await readMark(pc.ownerId, svc.db);
  const res: PcRepliesResponse = {
    server_time: now,
    replies: await listQueuedSignedForPc(pc.ownerId, svc.db, pc.deviceId!, now),
    phones_mark: await phonesMark(pc.ownerId, svc.db),
    mark,
    looking_for_seconds: await lookingFor(pc.ownerId, svc.db, now),
    mark_key: await markKeyFor(pc.ownerId, svc.config.tokenPepper),
  };
  return ok(res);
}

/**
 * POST /api/v1/pc/conversation: one sealed page of a session's conversation, in answer to a request
 * or on the PC's own initiative. The page is sealed on the PC; the server checks its shape and who
 * it is sealed for (only this owner's live phones and browsers) and stores it unread.
 */
export async function pcConversationUpload(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const ownerId = pc.ownerId;
  const pcId = pc.deviceId!;
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['page']);
  const page = expectObject(body['page'], ['session_id', 'first', 'total', 'sealed'], 'The page');
  const sessionId = reqUuid(page, 'session_id');
  const first = reqInt(page, 'first', 0, MAX_TURN_INDEX);
  const total = reqInt(page, 'total', 0, MAX_TURN_INDEX);
  if (first > total) throw badRequest('invalid_field', 'Field "first" must not be more than "total".');
  const sealed = page['sealed'];
  if (!validateSealedShape(sealed)) throw badRequest('invalid_sealed', 'The page is not a sealed text in the expected form.');
  const now = ctx.now();

  await svc.db.transaction(async (tx) => {
    if (!(await pcHasSession(ownerId, tx, pcId, sessionId))) {
      throw notFound('session_not_found', 'This PC does not report that session.');
    }
    const ids = sealed.to.map((t) => t.device_id);
    if ((await countLiveSigners(ownerId, tx, ids)) !== ids.length) {
      throw badRequest('invalid_recipient', 'The page is sealed for a device that is not one of this account\'s live phones or browsers.');
    }
    await savePage(ownerId, tx, { pcId, sessionId, first, total, sealed, now, keep: MAX_CONVERSATION_PAGES_PER_SESSION });
  });
  const res: ConversationUploadResponse = { stored: true };
  return ok(res);
}

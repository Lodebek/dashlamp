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
  FILE_REQUEST_SECONDS,
  MAX_FILE_REQUESTS_PER_SYNC,
  FILE_KEEP_SECONDS,
  MAX_DROP_REQUESTS_PER_SYNC,
  MAX_READ_MARKS_PER_SYNC,
  READ_MARK_MAX_AGE_SECONDS,
  isUuid,
  START_REFUSALS,
  type StartAck,
  type StartRefusal,
  MAX_CONVERSATION_PAGES_PER_SESSION,
  MAX_CONVERSATION_REQUESTS_PER_SYNC,
  validateSealedShape,
  validateSessionSnapshot,
  validateWaitSnapshot,
  type PcRepliesResponse,
  type PcSyncResponse,
  type ReplyAck,
  type ReplyRejection,
  ASK_REFUSALS,
  type AskAck,
  type AskRefusal,
} from '@dashlamp/core';
import { requireToken } from '../auth/guards.js';
import type { ConversationUploadResponse } from '../api-types.js';
import type { Ctx } from '../context.js';
import { countLiveSigners, dropConversationRequest, listConversationRequests, pcHasSession, savePage } from '../data/conversations.js';
import { listEnabledRules, listEventsAfter } from '../data/decisions.js';
import { listFileRequests } from '../data/files.js';
import { listDropRequests } from '../data/drops.js';
import { applyAskAcks, takeAsksForPc } from '../data/asks.js';
import { applyStartAcks, takeStartsForPc } from '../data/starts.js';
import { listPhones, phonesMark, markPcSeen, touchPcSeen } from '../data/devices.js';
import { answerKnock, lookingFor, readMark } from '../data/marks.js';
import { markKeyFor } from '../mark-key.js';
import { applyAcks, expireOwnerReplies, listQueuedSignedForPc, withdrawRepliesForClosedWaits } from '../data/replies.js';
import { listReadMarksForPc, replaceSessions, replaceWaits, upsertSessions, type SessionWrite, type WaitWrite } from '../data/sessions.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, isPlainObject, optSignature, reqArray, reqBool, reqInt, reqUuid } from '../http/validate.js';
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
  'not_unlocked',
  'not_confirmed',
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

export const MAX_SYNC_START_ACKS = 50;

function cleanStartAck(x: unknown, i: number): StartAck {
  const a = expectObject(x, ['request_id', 'result', 'reason', 'session_id'], `start_acks[${i}]`);
  const { request_id, result, reason, session_id } = a;
  if (!isUuid(request_id)) throw badRequest('invalid_ack', `start_acks[${i}].request_id must be an id.`);
  if (result === 'started' && reason === undefined && isUuid(session_id)) return { request_id, result, session_id };
  if (result === 'refused' && session_id === undefined && typeof reason === 'string' && START_REFUSALS.includes(reason as StartRefusal)) {
    return { request_id, result, reason: reason as StartRefusal };
  }
  throw badRequest('invalid_ack', `start_acks[${i}] is not a known answer to a start.`);
}

export const MAX_SYNC_ASK_ACKS = 50;

function cleanAskAck(x: unknown, i: number): AskAck {
  const a = expectObject(x, ['request_id', 'result', 'reason'], `ask_acks[${i}]`);
  const { request_id, result, reason } = a;
  if (!isUuid(request_id)) throw badRequest('invalid_ack', `ask_acks[${i}].request_id must be an id.`);
  if (result === 'done' && reason === undefined) return { request_id, result };
  if (result === 'refused' && typeof reason === 'string' && ASK_REFUSALS.includes(reason as AskRefusal)) {
    return { request_id, result, reason: reason as AskRefusal };
  }
  throw badRequest('invalid_ack', `ask_acks[${i}] is not a known answer.`);
}

/** The sessions and waits of a body, each checked and cleaned again here. */
function readSessionsAndWaits(body: Record<string, unknown>): { sessions: SessionWrite[]; waits: WaitWrite[] } {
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
      can_end: s.can_end === true,
      no_reply: s.no_reply ?? null,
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
  return { sessions, waits };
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
    'start_acks',
    'ask_acks',
  ]);
  const away = reqBool(body, 'away');
  const haveEventSeq = reqInt(body, 'have_event_seq', 0, Number.MAX_SAFE_INTEGER);

  const { sessions, waits } = readSessionsAndWaits(body);

  const acks = reqArray(body, 'acks', MAX_SYNC_ACKS).map(cleanAck);
  const startAcks = body['start_acks'] === undefined ? [] : reqArray(body, 'start_acks', MAX_SYNC_START_ACKS).map(cleanStartAck);
  const askAcks = body['ask_acks'] === undefined ? [] : reqArray(body, 'ask_acks', MAX_SYNC_ASK_ACKS).map(cleanAskAck);
  const now = ctx.now();

  const { plan, starts, drops, asks, ...out } = await svc.db.transaction(async (tx) => {
    // Verdicts first: a reply the PC delivered must not be marked "withdrawn" because its wait closed.
    await applyAcks(ownerId, tx, pcId, acks, now);
    await replaceSessions(ownerId, tx, pcId, sessions, now);
    const closed = await replaceWaits(ownerId, tx, pcId, waits, now);
    await withdrawRepliesForClosedWaits(ownerId, tx, pcId, now);
    await expireOwnerReplies(ownerId, tx, now);
    await applyStartAcks(ownerId, tx, pcId, startAcks, now);
    await applyAskAcks(ownerId, tx, pcId, askAcks, now);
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
      // Ids only: the sealed message and files are fetched by the PC, which checks them itself.
      drops: await listDropRequests(ownerId, tx, pcId, { now, keepSeconds: FILE_KEEP_SECONDS, limit: MAX_DROP_REQUESTS_PER_SYNC }),
      // Signed starts from the person's devices for this PC, which checks each one itself (docs/ARCHITECTURE.md).
      starts: await takeStartsForPc(ownerId, tx, pcId, now),
      asks: await takeAsksForPc(ownerId, tx, pcId, now),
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
      // A session id and a file id the PC itself issued; the bytes go the other way, sealed.
      file_requests: await listFileRequests(ownerId, tx, pcId, { now, requestSeconds: FILE_REQUEST_SECONDS, limit: MAX_FILE_REQUESTS_PER_SYNC }),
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
    ...(starts.length > 0 ? { start_requests: starts } : {}),
    ...(drops.length > 0 ? { drop_requests: drops } : {}),
    ...(asks.length > 0 ? { ask_requests: asks } : {}),
    mark_key: await markKeyFor(ownerId, svc.config.tokenPepper),
  };
  return ok(res);
}

/**
 * POST /api/v1/pc/starts: a PC collects and answers the sessions its owner's devices asked for.
 * A PC that shares nothing while its person is at the desk uses this there. The only sessions it
 * may carry are those that were started from a device: they are added or updated (never removing
 * any other), and only replies and requests about them come back.
 */
export async function pcStarts(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const ownerId = pc.ownerId;
  const pcId = pc.deviceId!;
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['start_acks', 'sessions', 'waits', 'acks', 'ask_acks']);
  const askAcks = body['ask_acks'] === undefined ? [] : reqArray(body, 'ask_acks', MAX_SYNC_ASK_ACKS).map(cleanAskAck);
  const startAcks = reqArray(body, 'start_acks', MAX_SYNC_START_ACKS).map(cleanStartAck);
  const listed = body['sessions'] === undefined ? null : readSessionsAndWaits({ sessions: body['sessions'], waits: body['waits'] ?? [] });
  const acks = body['acks'] === undefined ? [] : reqArray(body, 'acks', MAX_SYNC_ACKS).map(cleanAck);
  const now = ctx.now();
  const out = await svc.db.transaction(async (tx) => {
    await applyAcks(ownerId, tx, pcId, acks, now);
    let about: Record<string, unknown> = {};
    if (listed && listed.sessions.length > 0) {
      const ids = listed.sessions.map((s) => s.session_id);
      const mine = new Set(ids);
      await upsertSessions(ownerId, tx, pcId, listed.sessions, now);
      await replaceWaits(ownerId, tx, pcId, listed.waits, now, ids);
      await withdrawRepliesForClosedWaits(ownerId, tx, pcId, now);
      await expireOwnerReplies(ownerId, tx, now);
      about = {
        replies: (await listQueuedSignedForPc(ownerId, tx, pcId, now)).filter((r) => mine.has(r.envelope.session_id)),
        conversation_requests: (await listConversationRequests(ownerId, tx, pcId, { now, requestSeconds: CONVERSATION_REQUEST_SECONDS, limit: MAX_CONVERSATION_REQUESTS_PER_SYNC })).filter((r) => mine.has(r.session_id)),
        file_requests: (await listFileRequests(ownerId, tx, pcId, { now, requestSeconds: FILE_REQUEST_SECONDS, limit: MAX_FILE_REQUESTS_PER_SYNC })).filter((r) => mine.has(r.session_id)),
        drop_requests: (await listDropRequests(ownerId, tx, pcId, { now, keepSeconds: FILE_KEEP_SECONDS, limit: MAX_DROP_REQUESTS_PER_SYNC })).filter((r) => mine.has(r.session_id)),
      };
    }
    await applyStartAcks(ownerId, tx, pcId, startAcks, now);
    await applyAskAcks(ownerId, tx, pcId, askAcks, now);
    await answerKnock(ownerId, tx, pcId);
    await touchPcSeen(ownerId, tx, pcId, now);
    // Before the lists, for the same reason as in pcSync.
    const mark = await readMark(ownerId, tx);
    return {
      mark,
      ...about,
      start_requests: await takeStartsForPc(ownerId, tx, pcId, now),
      ask_requests: await takeAsksForPc(ownerId, tx, pcId, now),
      phones: await listPhones(ownerId, tx),
      looking_for_seconds: await lookingFor(ownerId, tx, now),
    };
  });
  return ok({ server_time: now, pc_device_id: pcId, ...out, mark_key: await markKeyFor(ownerId, svc.config.tokenPepper) });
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
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['page', 'unavailable']);
  if (body['unavailable'] !== undefined) {
    // No page is coming, and the PC had no device to seal one for that could say so.
    const u = expectObject(body['unavailable'], ['session_id', 'answers'], 'The notice');
    const answers = u['answers'] === undefined ? null : reqInt(u, 'answers', 0, Number.MAX_SAFE_INTEGER);
    await dropConversationRequest(ownerId, svc.db, { pcId, sessionId: reqUuid(u, 'session_id'), answers });
    const res: ConversationUploadResponse = { stored: true };
    return ok(res);
  }
  const page = expectObject(body['page'], ['session_id', 'first', 'total', 'sealed', 'signature', 'answers'], 'The page');
  const answers = page['answers'] === undefined ? null : reqInt(page, 'answers', 0, Number.MAX_SAFE_INTEGER);
  const signature = optSignature(page);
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
    await savePage(ownerId, tx, { pcId, sessionId, first, total, sealed, signature, answers, now, keep: MAX_CONVERSATION_PAGES_PER_SESSION });
  });
  const res: ConversationUploadResponse = { stored: true };
  return ok(res);
}

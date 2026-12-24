/**
 * The phone's view: what is waiting, and sending a signed reply.
 *
 * POST /api/v1/me/replies is defence in depth, not the gate. The PC re-checks everything with
 * core's verifyReply against keys its owner trusted by comparing fingerprints. The server checks
 * what it can so that a mistake is reported at once instead of after a round trip, and so that a
 * stolen web session cannot even queue a reply without the phone's private key:
 *   shape (core) -> phone belongs to the caller and is live -> SIGNATURE against the stored key ->
 *   time window -> PC belongs to the caller and is live -> wait exists, belongs to the caller, is
 *   open, answerable, for this session -> wait_digest matches the wait as stored (the PC checks it
 *   against what it uploaded) -> action allowed for the wait -> no allow for an incomplete wait ->
 *   payload valid -> at most one queued reply per wait -> stored for at most 15 minutes.
 *
 * GET /api/v1/me/queue returns each wait's excerpt, detail and incomplete flag exactly as the PC
 * uploaded them (the upload validator is idempotent), because the phone signs waitDigest() of what
 * it received and shows, and the PC refuses a reply whose digest differs from its own.
 */
import {
  allowedActions,
  MAX_CLOCK_SKEW_SECONDS,
  type NoReply,
  MAX_REPLY_LIFETIME_SECONDS,
  parseDeviceProof,
  payloadProblem,
  type DeviceProof,
  validateEnvelopeShape,
  verifySignature,
  waitDigest,
  type SessionStatus,
  type SignedReply,
  type WaitSnapshot,
} from '@dashlamp/core';
import type { BrowserSession, QueueResponse, QueueSession, QueueWait, ReplyInfo, ReplyResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import { requireDeviceUnlocked } from '../lock.js';
import { browserSessions, withoutReportedTwice } from '../browser-rows.js';
import type { Ctx } from '../context.js';
import { listBrowserTabs } from '../data/browser-tabs.js';
import { getDevice, listPcs, listPhones } from '../data/devices.js';
import { knock, readMarkState } from '../data/marks.js';
import { KNOCK_GRACE_SECONDS, pcReach, shouldKnock, type PcReach } from '../reach.js';
import { markKeyFor } from '../mark-key.js';
import { expireOwnerReplies, getReply, insertReply, listRecentReplies, withdrawQueuedForWait, type ReplyRow } from '../data/replies.js';
import { getWait, listOpenWaits, listSessions, sessionStatus, type WaitRow } from '../data/sessions.js';
import { DataConflict } from '../data/shared.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, isPlainObject, pathUuid } from '../http/validate.js';

const RECENT_REPLIES = 20;

/** NUL, or half of a surrogate pair: PostgreSQL's jsonb cannot store either. */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True if any string in `value` (keys included) holds something jsonb refuses. */
function hasUnstorableText(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return UNSTORABLE.test(value);
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (UNSTORABLE.test(k) || hasUnstorableText(v, depth + 1)) return true;
  }
  return false;
}

const STATUS_RANK: Record<SessionStatus, number> = {
  NEEDS_YOU: 0,
  PERMISSION: 0,
  QUESTION: 0,
  WORKING: 1,
  IDLE: 2,
  UNRESPONSIVE: 3,
  DONE: 4,
};

export function toReplyInfo(r: ReplyRow): ReplyInfo {
  return {
    reply_id: r.reply_id,
    device_id: r.device_id,
    pc_device_id: r.pc_device_id,
    session_id: r.session_id,
    wait_event_id: r.wait_event_id,
    action: r.action,
    status: r.status,
    reason: r.reason,
    created_at: r.created_at,
    expires_at: r.expires_at,
    settled_at: r.settled_at,
  };
}

function parseDetail(json: string): WaitSnapshot['detail'] {
  try {
    const v: unknown = JSON.parse(json);
    return isPlainObject(v) ? (v as WaitSnapshot['detail']) : {};
  } catch {
    return {};
  }
}

function toQueueWait(w: WaitRow): QueueWait {
  return {
    pc_device_id: w.pc_device_id,
    wait_event_id: w.wait_event_id,
    session_id: w.session_id,
    kind: w.kind,
    answerable: w.answerable,
    assistant_excerpt: w.assistant_excerpt,
    detail: parseDetail(w.detail_json),
    redactions: w.redactions,
    incomplete: w.incomplete,
    opened_at: w.opened_at,
    queued_reply_id: w.queued_reply_id,
  };
}

/** GET /api/v1/me/queue */
export async function meQueue(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const owner = user.userId;
  const now = ctx.now();
  await expireOwnerReplies(owner, svc.db, now);

  // The counter first, before any of the lists it vouches for. Read after them, it could count a
  // change that landed a moment too late to be in this answer, and the page would believe it was
  // up to date. Read first, the worst case is one extra read by the page.
  const state = await readMarkState(owner, svc.db);
  const mark = state.mark;
  let knockedAt = state.knocked_at;
  const pcRows = await listPcs(owner, svc.db);
  // Someone is looking. A PC that has had nothing to say for a while is asked to check in. The
  // knock moves the counter; `mark` deliberately stays the value from before it, for the rule above.
  if (shouldKnock(pcRows, knockedAt, now, svc.config.unresponsiveAfterSeconds)) {
    await knock(owner, svc.db, now);
    knockedAt = now;
  }
  const reachOf = new Map<string, PcReach>(pcRows.map((p) => [p.device_id, pcReach(p, knockedAt, now, svc.config.unresponsiveAfterSeconds)]));
  const pcs = pcRows.map((p) => ({ ...p, reach: reachOf.get(p.device_id)! }));
  const phones = await listPhones(owner, svc.db);
  const sessionRows = await listSessions(owner, svc.db);
  const waitRows = await listOpenWaits(owner, svc.db);
  const replies = await listRecentReplies(owner, svc.db, RECENT_REPLIES);
  const chatTabs: BrowserSession[] = browserSessions(await listBrowserTabs(owner, svc.db, now), now, svc.config.unresponsiveAfterSeconds);

  const livePcs = new Map(pcs.filter((p) => !p.revoked).map((p) => [p.device_id, p]));
  // "checking" is not "gone": a session is only called unresponsive once its PC failed to answer.
  const reachable = (pcId: string): boolean => {
    const pc = livePcs.get(pcId);
    return !!pc && (pc.reach === 'online' || pc.reach === 'checking');
  };

  const waits = waitRows.filter((w) => livePcs.has(w.pc_device_id)).map(toQueueWait);
  const oldestWait = new Map<string, number>();
  for (const w of waits) {
    const key = `${w.pc_device_id}/${w.session_id}`;
    oldestWait.set(key, Math.min(oldestWait.get(key) ?? Infinity, w.opened_at));
  }

  const sessions: QueueSession[] = sessionRows
    .filter((s) => livePcs.has(s.pc_device_id))
    .map((s) => ({
      pc_device_id: s.pc_device_id,
      session_id: s.session_id,
      project_slug: s.project_slug,
      adapter: s.adapter,
      title: s.title,
      status: s.status === 'WORKING' && !reachable(s.pc_device_id) ? ('UNRESPONSIVE' as const) : s.status,
      current_task: s.current_task,
      updated_at: s.updated_at,
      synced_at: s.synced_at,
      reports_unread: s.reports_unread,
      finished_at: s.finished_at,
      unread_since: s.unread_since,
      failed: s.failed,
      ran_seconds: s.ran_seconds,
      ready: s.ready,
      can_end: s.can_end,
      ...(s.no_reply ? { no_reply: s.no_reply as NoReply } : {}),
    }))
    .sort((a, b) => {
      const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
      if (rank !== 0) return rank;
      const wa = oldestWait.get(`${a.pc_device_id}/${a.session_id}`) ?? Infinity;
      const wb = oldestWait.get(`${b.pc_device_id}/${b.session_id}`) ?? Infinity;
      if (wa !== wb) return wa - wb;
      return b.updated_at - a.updated_at;
    });

  const res: QueueResponse = {
    server_time: now,
    away: pcs.some((p) => !p.revoked && p.away),
    pcs,
    phones,
    sessions: withoutReportedTwice(sessions, chatTabs),
    browser_sessions: chatTabs,
    waits,
    replies: replies.map(toReplyInfo),
    mark,
    mark_key: await markKeyFor(user.userId, svc.config.tokenPepper),
    reach_recheck_at: pcs.some((p) => !p.revoked && p.reach === 'checking') && knockedAt !== null ? knockedAt + KNOCK_GRACE_SECONDS + 1 : null,
  };
  return ok(res);
}

/** POST /api/v1/me/replies */
export async function meReplyPost(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const owner = user.userId;
  const raw = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['envelope', 'signature', 'proof']);
  const envelope = raw['envelope'];
  const signature = raw['signature'];
  if (!validateEnvelopeShape(envelope) || typeof signature !== 'string' || signature.length > 200) {
    throw badRequest('malformed_reply', 'This reply is not in the expected format. Update the app and try again.');
  }
  // The proof of an unlock is the PC's to judge; here it is only carried, beside what was signed.
  const proof = raw['proof'] === undefined ? undefined : parseDeviceProof(raw['proof']);
  if (proof === null) throw badRequest('malformed_reply', 'This reply is not in the expected format. Update the app and try again.');
  const signed: SignedReply & { proof?: DeviceProof } = { envelope, signature, ...(proof ? { proof } : {}) };
  await requireDeviceUnlocked(ctx, owner, envelope.device_id);
  const now = ctx.now();

  const phone = await getDevice(owner, svc.db, envelope.device_id);
  if (!phone || phone.kind !== 'phone' || !phone.public_key_jwk) {
    throw notFound('unknown_device', 'This phone is not paired with your account. Pair it again from Devices.');
  }
  if (phone.revoked) throw forbidden('revoked_device', 'This phone was revoked and can no longer send replies. Pair it again from Devices.');
  if (!(await verifySignature(signed, phone.public_key_jwk))) {
    throw unprocessable('bad_signature', 'The signature does not match this phone\'s key, so nothing was sent. If this keeps happening, pair the phone again.');
  }

  if (envelope.expires_at - envelope.issued_at > MAX_REPLY_LIFETIME_SECONDS) {
    throw unprocessable('lifetime_too_long', 'This reply asks to stay valid for too long. Update the app and try again.');
  }
  if (envelope.issued_at > now + MAX_CLOCK_SKEW_SECONDS) {
    throw unprocessable('not_yet_valid', 'Your phone\'s clock looks wrong (it is ahead of the server). Fix the clock and try again.');
  }
  if (envelope.expires_at <= now) {
    throw unprocessable('expired', 'This reply expired before it reached the server. Send it again.');
  }

  const pc = await getDevice(owner, svc.db, envelope.pc_device_id);
  if (!pc || pc.kind !== 'pc') throw notFound('unknown_pc', 'That PC is not paired with your account.');
  if (pc.revoked) throw conflict('pc_revoked', 'That PC was removed from your account, so it can no longer receive replies.');

  const wait = await getWait(owner, svc.db, envelope.pc_device_id, envelope.wait_event_id);
  if (!wait || wait.session_id !== envelope.session_id) {
    throw notFound('no_such_wait', 'That session is not waiting for this reply. Refresh the list.');
  }
  if (wait.closed_at !== null) {
    throw conflict('session_moved_on', 'This session moved on; your reply was not sent. Your text is still here if you want to copy it.');
  }
  if (!wait.answerable) throw conflict('not_answerable', 'This one cannot be answered from your phone. Answer it at your desk.');
  const shownDigest = await waitDigest({
    wait_event_id: wait.wait_event_id,
    session_id: wait.session_id,
    kind: wait.kind,
    assistant_excerpt: wait.assistant_excerpt,
    detail: parseDetail(wait.detail_json),
    incomplete: wait.incomplete,
  });
  if (shownDigest !== envelope.wait_digest) {
    throw conflict('display_mismatch', 'This request is not the one your phone showed, so nothing was sent. Refresh and check it again.');
  }
  if (!allowedActions(wait.kind).includes(envelope.action)) {
    throw unprocessable('action_not_allowed_for_wait', 'That kind of answer does not fit what the session asked. Refresh and try again.');
  }
  if (envelope.action === 'permission_allow' && wait.incomplete) {
    throw unprocessable(
      'incomplete_request',
      'Part of this request was cut or hidden, so it can only be allowed at your desk. You can still deny it or leave it.',
    );
  }
  const problem = payloadProblem(envelope);
  if (problem !== null) throw unprocessable('payload_invalid', `The reply is incomplete: ${problem}.`);
  // The text is signed, so it cannot be cleaned here; refuse what the database cannot hold.
  if (hasUnstorableText(envelope)) {
    throw unprocessable('payload_invalid', 'The reply contains a character that cannot be sent (a null character or a broken emoji). Remove it and try again.');
  }

  await expireOwnerReplies(owner, svc.db, now);
  if ((await sessionStatus(owner, svc.db, envelope.pc_device_id, envelope.session_id)) === 'WORKING') {
    await withdrawQueuedForWait(owner, svc.db, envelope.pc_device_id, envelope.wait_event_id, now);
  }
  let row: ReplyRow;
  try {
    row = await insertReply(owner, svc.db, {
      signed,
      now,
      expiresAt: Math.min(now + svc.config.replyQueueSeconds, envelope.expires_at),
    });
  } catch (err) {
    if (err instanceof DataConflict && err.kind === 'reply_already_queued') {
      throw conflict('reply_already_queued', 'A reply for this wait is already on its way to your PC. Wait for it to be delivered or to expire.');
    }
    if (err instanceof DataConflict && err.kind === 'duplicate_reply_id') {
      throw conflict('duplicate_reply', 'This exact reply was already sent.');
    }
    throw err;
  }
  const res: ReplyResponse = { reply: toReplyInfo(row) };
  return ok(res, 201);
}

/** GET /api/v1/me/replies/:id */
export async function meReplyGet(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  const notThere = () => notFound('reply_not_found', 'No such reply.');
  if (!id) throw notThere();
  await expireOwnerReplies(user.userId, svc.db, ctx.now());
  const row = await getReply(user.userId, svc.db, id);
  if (!row) throw notThere();
  const res: ReplyResponse = { reply: toReplyInfo(row) };
  return ok(res);
}

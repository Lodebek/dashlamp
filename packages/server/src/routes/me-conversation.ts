/**
 * Reading a session's conversation from a phone or browser (signed-in person).
 *
 * POST /api/v1/me/sessions/:session_id/conversation   ask the session's PC for a page
 * GET  /api/v1/me/sessions/:session_id/conversation   the sealed pages the PC has uploaded so far
 *
 * The PC reads the transcript and seals each page for the person's own devices (core seal.ts); the
 * server stores and relays sealed pages it cannot open. Asking is a request the PC picks up on its
 * next sync (src/routes/pc.ts), so a PC that is off or asleep simply leaves it unanswered, and the
 * answer to GET says it is still pending until the request goes stale.
 */
import { CONVERSATION_PAGE_KEEP_SECONDS, CONVERSATION_REQUEST_SECONDS, FILE_KEEP_SECONDS } from '@dashlamp/core';
import type { ConversationAskResponse, ConversationReadResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { listConversation, livePcOfSession, saveConversationRequest } from '../data/conversations.js';
import { getMadeList } from '../data/files.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt } from '../http/validate.js';

/** The largest turn index a request or a page may name. */
export const MAX_TURN_INDEX = 1_000_000;

const noSession = () => notFound('session_not_found', 'No such session on your account. Refresh the list.');

function sessionIdOf(ctx: Ctx): string {
  const id = pathUuid(ctx.params['session_id']);
  if (!id) throw noSession();
  return id;
}

/** POST /api/v1/me/sessions/:session_id/conversation */
export async function meConversationAsk(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const sessionId = sessionIdOf(ctx);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['before']);
  if (!('before' in body)) throw badRequest('invalid_field', 'Field "before" must be a whole number or null.');
  const before = body['before'] === null ? null : reqInt(body, 'before', 0, MAX_TURN_INDEX);
  const pcId = await livePcOfSession(user.userId, svc.db, sessionId);
  if (!pcId) throw noSession();
  const saved = await saveConversationRequest(user.userId, svc.db, { pcId, sessionId, before, now: ctx.now() });
  const res: ConversationAskResponse = { requested_at: saved.requested_at, request: saved.seq, pc_device_id: pcId };
  return ok(res);
}

/** GET /api/v1/me/sessions/:session_id/conversation */
export async function meConversationRead(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const sessionId = sessionIdOf(ctx);
  const pcId = await livePcOfSession(user.userId, svc.db, sessionId);
  if (!pcId) throw noSession();
  const { pages, pending } = await listConversation(user.userId, svc.db, sessionId, {
    now: ctx.now(),
    keepSeconds: CONVERSATION_PAGE_KEEP_SECONDS,
    requestSeconds: CONVERSATION_REQUEST_SECONDS,
  });
  const files = await getMadeList(user.userId, svc.db, sessionId, { now: ctx.now(), keepSeconds: FILE_KEEP_SECONDS });
  const res: ConversationReadResponse = { pc_device_id: pcId, pages, pending, files };
  return ok(res);
}

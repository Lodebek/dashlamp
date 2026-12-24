/**
 * A phone marks results read or unread (attention contract, sections 2 and 5).
 *
 * POST /api/v1/me/sessions/:session_id/mark   { action: 'read' | 'unread', finished_at }
 * POST /api/v1/me/marks/read-all              {}
 *
 * The row changes at once, so every page agrees; the request is kept for the session's PC, which
 * receives it as plain data in its next sync and decides for itself (core ReadMark). It can change
 * the unread mark and nothing else, and never one that needs the person: a session that is asking
 * or working is refused here too.
 */
import { uuid } from '@dashlamp/core';
import type { MarkAllResponse, MarkResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { markAllBrowserTabsRead, markBrowserTab } from '../data/browser-tabs.js';
import { markAllSessionsRead, markSessionRead } from '../data/sessions.js';
import { readJsonBody } from '../http/body.js';
import { conflict, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt, reqString } from '../http/validate.js';

/** POST /api/v1/me/sessions/:session_id/mark */
export async function meSessionMark(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const sessionId = pathUuid(ctx.params['session_id']);
  if (!sessionId) throw notFound('session_not_found', 'No such session.');
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['action', 'finished_at']);
  const action = reqString(body, 'action', { max: 6, pattern: /^(read|unread)$/, patternHint: 'must be "read" or "unread"' });
  const finishedAt = reqInt(body, 'finished_at', 1, Number.MAX_SAFE_INTEGER);
  const read = action === 'read';
  let r = await markSessionRead(user.userId, svc.db, { sessionId, finishedAt, read, markId: uuid(), now: ctx.now() });
  // A chat tab from the browser extension has its own table; its mark is kept here and sent nowhere.
  if (!r.ok && r.reason === 'not_found') r = await markBrowserTab(user.userId, svc.db, { tabId: sessionId, finishedAt, read });
  if (!r.ok) {
    if (r.reason === 'not_found') throw notFound('session_not_found', 'No such session.');
    if (r.reason === 'finish_moved_on') throw conflict('finish_moved_on', 'That session finished again since you looked. Refresh and read it.');
    throw conflict('not_markable', 'That session is not waiting to be read: it needs you, is working, or its PC program is too old to mark.');
  }
  const res: MarkResponse = { session_id: sessionId, unread_since: r.unread_since };
  return ok(res);
}

/** POST /api/v1/me/marks/read-all */
export async function meMarkAllRead(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), []);
  const marked = (await markAllSessionsRead(user.userId, svc.db, ctx.now())) + (await markAllBrowserTabsRead(user.userId, svc.db));
  const res: MarkAllResponse = { marked };
  return ok(res);
}

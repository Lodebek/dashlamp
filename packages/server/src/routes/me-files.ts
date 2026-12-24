/**
 * Opening a file a session made, from a phone or browser (signed-in person).
 *
 * POST /api/v1/me/sessions/:session_id/files/:file_id            ask the session's PC for the file
 * GET  /api/v1/me/sessions/:session_id/files/:file_id            how much of it has arrived
 * GET  /api/v1/me/sessions/:session_id/files/:file_id/chunks/:n  one sealed chunk
 *
 * A file is named only by the id its PC gave it. No route accepts a name or a path, and the server
 * cannot read either: the list of files is sealed.
 */
import { FILE_KEEP_SECONDS, FILE_REQUEST_SECONDS, MAX_FILE_PARTS, MAX_WAITING_FILE_BYTES, TOO_MUCH_WAITING } from '@dashlamp/core';
import type { FileAskResponse, FileChunkResponse, FileStatusResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { livePcOfSession } from '../data/conversations.js';
import { askForFile, countFileRequests, fileProgress, getFileChunk, getFileRequest, waitingBytes } from '../data/files.js';
import { readJsonBody } from '../http/body.js';
import { ApiFailure, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid } from '../http/validate.js';

/** The most files one account may be waiting for at once. */
export const MAX_OPEN_FILE_REQUESTS = 40;

const noSession = () => notFound('session_not_found', 'No such session on your account. Refresh the list.');

async function target(ctx: Ctx): Promise<{ ownerId: string; sessionId: string; fileId: string; pcId: string }> {
  const user = await requireUser(ctx);
  const sessionId = pathUuid(ctx.params['session_id']);
  if (!sessionId) throw noSession();
  const fileId = pathUuid(ctx.params['file_id']);
  if (!fileId) throw notFound('file_not_found', 'No such file.');
  const pcId = await livePcOfSession(user.userId, ctx.svc.db, sessionId);
  if (!pcId) throw noSession();
  return { ownerId: user.userId, sessionId, fileId, pcId };
}

/** POST /api/v1/me/sessions/:session_id/files/:file_id */
export async function meFileAsk(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const t = await target(ctx);
  expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), []);
  const now = ctx.now();
  if (
    (await waitingBytes(t.ownerId, svc.db, { now, keepSeconds: FILE_KEEP_SECONDS })) >= MAX_WAITING_FILE_BYTES ||
    (await countFileRequests(t.ownerId, svc.db, { now, requestSeconds: FILE_REQUEST_SECONDS })) >= MAX_OPEN_FILE_REQUESTS
  ) {
    throw new ApiFailure(429, 'too_much_waiting', TOO_MUCH_WAITING);
  }
  await svc.db.transaction((tx) => askForFile(t.ownerId, tx, { pcId: t.pcId, sessionId: t.sessionId, fileId: t.fileId, now }));
  const res: FileAskResponse = { pc_device_id: t.pcId };
  return ok(res);
}

/** GET /api/v1/me/sessions/:session_id/files/:file_id */
export async function meFileStatus(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const t = await target(ctx);
  const now = ctx.now();
  const progress = await fileProgress(t.ownerId, svc.db, t.sessionId, t.fileId, { now, keepSeconds: FILE_KEEP_SECONDS });
  const asked = await getFileRequest(t.ownerId, svc.db, t.sessionId, t.fileId, { now, requestSeconds: FILE_REQUEST_SECONDS });
  const res: FileStatusResponse = {
    pc_device_id: t.pcId,
    parts: progress.parts,
    size: progress.size,
    have: progress.have,
    pending: !!asked && !asked.refused,
    refused: asked?.refused ?? null,
  };
  return ok(res);
}

/** GET /api/v1/me/sessions/:session_id/files/:file_id/chunks/:part */
export async function meFileChunk(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const t = await target(ctx);
  const raw = ctx.params['part'] ?? '';
  const part = /^\d{1,3}$/.test(raw) ? Number(raw) : -1;
  if (part < 0 || part >= MAX_FILE_PARTS) throw notFound('file_not_found', 'No such part of a file.');
  const chunk = await getFileChunk(t.ownerId, svc.db, t.sessionId, t.fileId, { part, now: ctx.now(), keepSeconds: FILE_KEEP_SECONDS });
  if (!chunk) throw notFound('file_not_found', 'That part of the file is not here.');
  const res: FileChunkResponse = { pc_device_id: t.pcId, ...chunk };
  return ok(res);
}

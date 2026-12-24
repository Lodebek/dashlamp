/**
 * The PC's routes for added files and for its own keys (PC token).
 *
 * POST /api/v1/pc/keys                          the public halves of its signing and opening keys
 * GET  /api/v1/pc/drops/:id                     one send: the sealed message and which chunks are here
 * GET  /api/v1/pc/drops/:id/chunks/:file/:part  one sealed chunk
 * POST /api/v1/pc/drops/:id/done                added, or refused and why; the chunks are deleted
 */
import { DROP_MAX_FILES, DROP_REFUSALS, FILE_KEEP_SECONDS, parsePcKeys, type DropRefusal } from '@dashlamp/core';
import type { ConversationUploadResponse } from '../api-types.js';
import { requireToken } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { savePcKeys } from '../data/devices.js';
import { finishDrop, getDrop, getDropChunk, listDropChunks, setDropStatus, type DropRow } from '../data/drops.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt } from '../http/validate.js';

const STORED: ConversationUploadResponse = { stored: true };
const noDrop = () => notFound('drop_not_found', 'No files are waiting under that id.');

/** POST /api/v1/pc/keys */
export async function pcKeys(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['keys']);
  const keys = parsePcKeys(body['keys']);
  if (!keys) throw badRequest('invalid_key', 'Those are not two public keys in the expected form.');
  await savePcKeys(pc.ownerId, svc.db, pc.deviceId!, keys);
  return ok(STORED);
}

async function target(ctx: Ctx): Promise<{ ownerId: string; pcId: string; row: DropRow }> {
  const pc = await requireToken(ctx, ['pc']);
  const id = pathUuid(ctx.params['id']);
  if (!id) throw noDrop();
  const row = await getDrop(pc.ownerId, ctx.svc.db, id, { now: ctx.now(), keepSeconds: FILE_KEEP_SECONDS });
  if (!row || row.pc_device_id !== pc.deviceId) throw noDrop();
  return { ownerId: pc.ownerId, pcId: pc.deviceId!, row };
}

/** GET /api/v1/pc/drops/:id */
export async function pcDropGet(ctx: Ctx): Promise<Response> {
  const t = await target(ctx);
  const { db } = ctx.svc;
  if ((t.row.status !== 'ready' && t.row.status !== 'taken') || !t.row.sealed) throw noDrop();
  // From here on the device can no longer take it back.
  await setDropStatus(t.ownerId, db, t.row.request_id, ['ready'], 'taken');
  const chunks = (await listDropChunks(t.ownerId, db, t.row.request_id)).map(([file, part]) => ({ file, part }));
  return ok({ pc_device_id: t.pcId, session_id: t.row.session_id, sealed: t.row.sealed, chunks });
}

/** GET /api/v1/pc/drops/:id/chunks/:file/:part */
export async function pcDropChunk(ctx: Ctx): Promise<Response> {
  const t = await target(ctx);
  const n = (raw: string | undefined) => (raw && /^\d{1,3}$/.test(raw) ? Number(raw) : -1);
  const sealed = await getDropChunk(t.ownerId, ctx.svc.db, t.row.request_id, n(ctx.params['file']), n(ctx.params['part']), { now: ctx.now(), keepSeconds: FILE_KEEP_SECONDS });
  if (!sealed) throw noDrop();
  return ok({ sealed });
}

/** POST /api/v1/pc/drops/:id/done */
export async function pcDropDone(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const t = await target(ctx);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['result', 'reason', 'file', 'held']);
  const result = body['result'];
  if (result !== 'added' && result !== 'refused') throw badRequest('invalid_field', 'Field "result" must be "added" or "refused".');
  const reason = body['reason'];
  if (result === 'refused' ? typeof reason !== 'string' || !DROP_REFUSALS.includes(reason as DropRefusal) : reason !== undefined) {
    throw badRequest('invalid_field', 'Field "reason" is not a known reason.');
  }
  const file = body['file'] === undefined ? null : reqInt(body, 'file', 0, DROP_MAX_FILES - 1);
  await svc.db.transaction((tx) =>
    finishDrop(t.ownerId, tx, t.row.request_id, { status: result, reason: result === 'refused' ? (reason as string) : null, file, held: body['held'] === true }),
  );
  return ok(STORED);
}

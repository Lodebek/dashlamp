/**
 * Adding files to a session, from a phone or browser (signed-in person).
 *
 * POST   /api/v1/me/drops             declare a send: the session, each file's size, the sealed signed message
 * POST   /api/v1/me/drops/:id/chunks  one sealed chunk
 * GET    /api/v1/me/drops/:id         how far it has got
 * DELETE /api/v1/me/drops/:id         take it back, while the PC has not taken it
 *
 * Declaring the same id again is how a send is resumed: the answer says which chunks are here. No
 * route takes a name or a path. The server cannot read the message or the files and decides nothing
 * about them: the PC verifies the signature and writes, or refuses.
 */
import {
  DROP_MAX_FILES,
  DROP_MAX_FILE_BYTES,
  dropLimitProblem,
  FILE_KEEP_SECONDS,
  filePartLength,
  filePartsOf,
  MAX_FILE_UPLOAD_BODY_BYTES,
  MAX_WAITING_FILE_BYTES,
  TOO_MUCH_WAITING,
  validateSealedChunkShape,
  validateSealedShape,
  type Sealed,
} from '@dashlamp/core';
import type { DropResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { livePcOfSession } from '../data/conversations.js';
import { countOpenDrops, deleteDropChunks, getDrop, listDropChunks, saveDrop, saveDropChunk, setDropStatus, type DropRow } from '../data/drops.js';
import { lockFiles, waitingBytes } from '../data/files.js';
import { sessionStatus } from '../data/sessions.js';
import type { Queryable } from '../db/types.js';
import { readJsonBody } from '../http/body.js';
import { ApiFailure, badRequest, conflict, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt, reqUuid } from '../http/validate.js';

/** The most sends one account may have unfinished at once. */
export const MAX_OPEN_DROPS = 10;

const noDrop = () => notFound('drop_not_found', 'No such files are waiting on your account. Add them again.');

/** A sealed thing for one reader: the PC it is going to. */
function sealedForPc(sealed: Sealed, pcId: string): boolean {
  return sealed.to.length === 1 && sealed.to[0]!.device_id === pcId;
}

async function view(ownerId: string, db: Queryable, row: DropRow): Promise<DropResponse> {
  return {
    request_id: row.request_id,
    pc_device_id: row.pc_device_id,
    status: row.status,
    reason: row.reason,
    file: row.file,
    held: row.held,
    have: await listDropChunks(ownerId, db, row.request_id),
  };
}

const kept = (now: number) => ({ now, keepSeconds: FILE_KEEP_SECONDS });

/** POST /api/v1/me/drops */
export async function meDropPost(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const owner = user.userId;
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['request_id', 'pc_device_id', 'session_id', 'sizes', 'sealed']);
  const requestId = reqUuid(body, 'request_id');
  const pcId = reqUuid(body, 'pc_device_id');
  const sessionId = reqUuid(body, 'session_id');
  const sizes = body['sizes'];
  if (!Array.isArray(sizes) || sizes.length < 1 || !sizes.every((s) => Number.isSafeInteger(s) && (s as number) >= 0)) {
    throw badRequest('invalid_field', 'Field "sizes" must be the size of each file.');
  }
  const limit = dropLimitProblem(sizes as number[]);
  if (limit) {
    const words = {
      too_many_files: `Add at most ${DROP_MAX_FILES} files at a time.`,
      file_too_large: `Each file can be at most ${DROP_MAX_FILE_BYTES / (1024 * 1024)} MB.`,
      too_much: 'Those files are too large to add together.',
    };
    throw new ApiFailure(413, limit.reason, words[limit.reason]);
  }
  const sealed = body['sealed'];
  if (!validateSealedShape(sealed) || !sealedForPc(sealed, pcId)) throw badRequest('invalid_sealed', 'The message is not sealed for that computer in the expected form.');
  const now = ctx.now();
  if ((await livePcOfSession(owner, svc.db, sessionId)) !== pcId) throw notFound('session_not_found', 'No such session on your account. Refresh the list.');
  if ((await sessionStatus(owner, svc.db, pcId, sessionId)) === 'DONE') throw conflict('session_closed', 'That session has ended. Nothing was added.');

  const res = await svc.db.transaction(async (tx) => {
    await lockFiles(owner, tx);
    const known = await getDrop(owner, tx, requestId, kept(now));
    if (known && (known.pc_device_id !== pcId || known.session_id !== sessionId || JSON.stringify(known.sizes) !== JSON.stringify(sizes))) {
      throw conflict('duplicate_request', 'That send was already used for other files.');
    }
    if (known && (known.status === 'added' || known.status === 'refused' || known.status === 'taken')) return view(owner, tx, known);
    if (!known || known.status === 'withdrawn') {
      const wire = (sizes as number[]).reduce((n, s) => n + Math.ceil((s * 4) / 3), 0);
      if ((await waitingBytes(owner, tx, kept(now))) + wire > MAX_WAITING_FILE_BYTES || (await countOpenDrops(owner, tx, kept(now))) >= MAX_OPEN_DROPS) {
        throw new ApiFailure(429, 'too_much_waiting', TOO_MUCH_WAITING);
      }
    }
    await saveDrop(owner, tx, { requestId, pcId, sessionId, sizes: sizes as number[], sealed, now });
    return view(owner, tx, (await getDrop(owner, tx, requestId, kept(now)))!);
  });
  return ok(res);
}

async function target(ctx: Ctx): Promise<{ owner: string; requestId: string }> {
  const user = await requireUser(ctx);
  const requestId = pathUuid(ctx.params['id']);
  if (!requestId) throw noDrop();
  return { owner: user.userId, requestId };
}

/** POST /api/v1/me/drops/:id/chunks */
export async function meDropChunk(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const { owner, requestId } = await target(ctx);
  // The same larger body limit as the PC's chunk route; the device cuts files to fit it.
  const body = expectObject(await readJsonBody(ctx.request, MAX_FILE_UPLOAD_BODY_BYTES), ['file', 'part', 'sealed']);
  const file = reqInt(body, 'file', 0, DROP_MAX_FILES - 1);
  const part = reqInt(body, 'part', 0, filePartsOf(DROP_MAX_FILE_BYTES) - 1);
  const sealed = body['sealed'];
  const now = ctx.now();
  const res = await svc.db.transaction(async (tx) => {
    await lockFiles(owner, tx);
    const row = await getDrop(owner, tx, requestId, kept(now));
    if (!row || row.status === 'withdrawn') throw noDrop();
    if (row.status !== 'uploading') return view(owner, tx, row);
    const size = row.sizes[file];
    if (size === undefined || part >= filePartsOf(size)) throw badRequest('invalid_field', 'That is not a part of these files.');
    // AES-GCM adds 16 bytes, so the sealed length of a chunk is known: the stated size cannot understate what is stored.
    if (!validateSealedChunkShape(sealed) || !sealedForPc(sealed, row.pc_device_id) || sealed.ct.length !== Math.ceil(((filePartLength(size, part) + 16) * 4) / 3)) {
      throw badRequest('invalid_sealed', 'The chunk is not a sealed chunk in the expected form.');
    }
    if ((await waitingBytes(owner, tx, kept(now))) + JSON.stringify(sealed).length > MAX_WAITING_FILE_BYTES) {
      throw new ApiFailure(429, 'too_much_waiting', TOO_MUCH_WAITING);
    }
    await saveDropChunk(owner, tx, { requestId, file, part, sealed, now });
    const have = await listDropChunks(owner, tx, requestId);
    if (have.length >= row.sizes.reduce((n, s) => n + filePartsOf(s), 0)) {
      await setDropStatus(owner, tx, requestId, ['uploading'], 'ready');
    }
    return view(owner, tx, (await getDrop(owner, tx, requestId, kept(now)))!);
  });
  return ok(res);
}

/** GET /api/v1/me/drops/:id */
export async function meDropGet(ctx: Ctx): Promise<Response> {
  const { owner, requestId } = await target(ctx);
  const row = await getDrop(owner, ctx.svc.db, requestId, kept(ctx.now()));
  if (!row) throw noDrop();
  return ok(await view(owner, ctx.svc.db, row));
}

/** DELETE /api/v1/me/drops/:id */
export async function meDropWithdraw(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const { owner, requestId } = await target(ctx);
  const res = await svc.db.transaction(async (tx) => {
    await lockFiles(owner, tx);
    await setDropStatus(owner, tx, requestId, ['uploading', 'ready'], 'withdrawn');
    const row = await getDrop(owner, tx, requestId, kept(ctx.now()));
    if (!row) throw noDrop();
    if (row.status === 'withdrawn') await deleteDropChunks(owner, tx, requestId);
    return view(owner, tx, row);
  });
  return ok(res);
}

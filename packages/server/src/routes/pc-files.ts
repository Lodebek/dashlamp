/**
 * The PC's two routes for files a session made (PC token).
 *
 * POST /api/v1/pc/made-list    the sealed list of a session's made files
 * POST /api/v1/pc/file-chunk   one sealed chunk of a file a device asked for, or that it cannot be had
 *
 * Both carry only sealed data, checked for shape and for who it is sealed for (this account's live
 * phones and browsers). A chunk is accepted only while a device's request for that file is open,
 * and only while the account stays under its cap of waiting chunks.
 */
import {
  FILE_KEEP_SECONDS,
  FILE_REQUEST_SECONDS,
  filePartLength,
  filePartsOf,
  MADE_MAX_FILE_BYTES,
  MAX_FILE_UPLOAD_BODY_BYTES,
  MAX_WAITING_FILE_BYTES,
  TOO_MUCH_WAITING,
  validateSealedChunkShape,
  validateSealedShape,
  type Sealed,
} from '@dashlamp/core';
import type { ConversationUploadResponse } from '../api-types.js';
import { requireToken } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { countLiveSigners, pcHasSession } from '../data/conversations.js';
import { getFileRequest, lockFiles, refuseFileRequest, saveFileChunk, saveMadeList, waitingBytes } from '../data/files.js';
import type { Queryable } from '../db/types.js';
import { readJsonBody } from '../http/body.js';
import { ApiFailure, badRequest, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, optSignature, reqInt, reqUuid } from '../http/validate.js';

const STORED: ConversationUploadResponse = { stored: true };

async function checkTarget(ownerId: string, db: Queryable, pcId: string, sessionId: string, sealed: Sealed): Promise<void> {
  if (!(await pcHasSession(ownerId, db, pcId, sessionId))) throw notFound('session_not_found', 'This PC does not report that session.');
  const ids = sealed.to.map((t) => t.device_id);
  if ((await countLiveSigners(ownerId, db, ids)) !== ids.length) {
    throw badRequest('invalid_recipient', 'This is sealed for a device that is not one of this account\'s live phones or browsers.');
  }
}

/** POST /api/v1/pc/made-list */
export async function pcMadeList(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['list']);
  const list = expectObject(body['list'], ['session_id', 'sealed', 'signature'], 'The list');
  const sessionId = reqUuid(list, 'session_id');
  const signature = optSignature(list);
  const sealed = list['sealed'];
  if (!validateSealedShape(sealed)) throw badRequest('invalid_sealed', 'The list is not a sealed text in the expected form.');
  const now = ctx.now();
  await svc.db.transaction(async (tx) => {
    await checkTarget(pc.ownerId, tx, pc.deviceId!, sessionId, sealed);
    await saveMadeList(pc.ownerId, tx, { pcId: pc.deviceId!, sessionId, sealed, signature, now });
  });
  return ok(STORED);
}

const notAsked = () => notFound('file_not_asked', 'No device is waiting for that file.');

/** POST /api/v1/pc/file-chunk */
export async function pcFileChunk(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const ownerId = pc.ownerId;
  const pcId = pc.deviceId!;
  // The one route with a larger body limit; the PC cuts files to fit it.
  const body = expectObject(await readJsonBody(ctx.request, MAX_FILE_UPLOAD_BODY_BYTES), ['chunk', 'unavailable']);
  const now = ctx.now();
  const live = { now, requestSeconds: FILE_REQUEST_SECONDS };

  if ('unavailable' in body) {
    const u = expectObject(body['unavailable'], ['session_id', 'file_id'], 'The answer');
    const sessionId = reqUuid(u, 'session_id');
    const fileId = reqUuid(u, 'file_id');
    await svc.db.transaction(async (tx) => {
      const asked = await getFileRequest(ownerId, tx, sessionId, fileId, live);
      if (!asked || asked.pc_device_id !== pcId) throw notAsked();
      await refuseFileRequest(ownerId, tx, sessionId, fileId, { refused: 'gone', now });
    });
    return ok(STORED);
  }

  const c = expectObject(body['chunk'], ['session_id', 'file_id', 'part', 'parts', 'size', 'sealed'], 'The chunk');
  const sessionId = reqUuid(c, 'session_id');
  const fileId = reqUuid(c, 'file_id');
  const size = reqInt(c, 'size', 1, MADE_MAX_FILE_BYTES);
  const parts = reqInt(c, 'parts', 1, filePartsOf(size));
  if (parts !== filePartsOf(size)) throw badRequest('invalid_field', 'Field "parts" does not fit "size".');
  const part = reqInt(c, 'part', 0, parts - 1);
  const sealed = c['sealed'];
  // AES-GCM adds 16 bytes, so the sealed length of a chunk is known: the stated size cannot understate what is stored.
  if (!validateSealedChunkShape(sealed) || sealed.ct.length !== Math.ceil(((filePartLength(size, part) + 16) * 4) / 3)) {
    throw badRequest('invalid_sealed', 'The chunk is not a sealed chunk in the expected form.');
  }

  const stored = await svc.db.transaction(async (tx) => {
    await checkTarget(ownerId, tx, pcId, sessionId, sealed);
    const asked = await getFileRequest(ownerId, tx, sessionId, fileId, live);
    if (!asked || asked.pc_device_id !== pcId || asked.refused) throw notAsked();
    await lockFiles(ownerId, tx);
    const waiting = await waitingBytes(ownerId, tx, { now, keepSeconds: FILE_KEEP_SECONDS });
    if (waiting + JSON.stringify(sealed).length > MAX_WAITING_FILE_BYTES) {
      // Recorded (and committed) so the device that asked is told why.
      await refuseFileRequest(ownerId, tx, sessionId, fileId, { refused: 'too_much_waiting', now });
      return false;
    }
    await saveFileChunk(ownerId, tx, { pcId, sessionId, fileId, part, parts, size, sealed, now });
    return true;
  });
  if (!stored) throw new ApiFailure(429, 'too_much_waiting', TOO_MUCH_WAITING);
  return ok(STORED);
}

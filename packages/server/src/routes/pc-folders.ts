/**
 * POST /api/v1/pc/folders (PC token): the sealed list of the folders this PC offers for starting a
 * session, or null to take it down. Only sealed data is carried, checked for shape and for who it
 * is sealed for. Which folders are offered is decided at the PC alone.
 */
import { validateSealedShape } from '@dashlamp/core';
import type { ConversationUploadResponse } from '../api-types.js';
import { requireToken } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { countLiveSigners } from '../data/conversations.js';
import { deleteFolderList, saveFolderList } from '../data/starts.js';
import { readJsonBody } from '../http/body.js';
import { badRequest } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject } from '../http/validate.js';

export async function pcFolders(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const pc = await requireToken(ctx, ['pc']);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['sealed']);
  const sealed = body['sealed'];
  if (sealed === null) {
    await deleteFolderList(pc.ownerId, svc.db, pc.deviceId!);
  } else {
    if (!validateSealedShape(sealed) || sealed.ct.length > 40_000) throw badRequest('invalid_sealed', 'The list is not a sealed text in the expected form.');
    const ids = sealed.to.map((t) => t.device_id);
    if ((await countLiveSigners(pc.ownerId, svc.db, ids)) !== ids.length) {
      throw badRequest('invalid_recipient', "The list is sealed for a device that is not one of this account's live phones or browsers.");
    }
    await saveFolderList(pc.ownerId, svc.db, pc.deviceId!, sealed, ctx.now());
  }
  const res: ConversationUploadResponse = { stored: true };
  return ok(res);
}

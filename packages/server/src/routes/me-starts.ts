/**
 * Starting a session on a PC (signed-in person).
 *
 * GET    /api/v1/me/folders     the sealed folder list of each PC
 * POST   /api/v1/me/starts      a start signed on a device, stored for its PC
 * GET    /api/v1/me/starts/:id  how it ended, once the PC has said
 * DELETE /api/v1/me/starts/:id  take it back, if no PC has taken it yet
 *
 * As with replies, what the server checks here is defence in depth: it reports mistakes at once and
 * means a stolen web session cannot queue anything without a device's private key. The PC is the
 * gate. It verifies the signature against keys trusted on the PC and only offers folders chosen at
 * the PC; no route here can add or change one.
 */
import {
  parseDeviceProof,
  canonicalJson,
  MAX_CLOCK_SKEW_SECONDS,
  START_LIFETIME_SECONDS,
  validateStartShape,
  verifyCanonical,
} from '@dashlamp/core';
import type { FoldersResponse, StartResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import { requireDeviceUnlocked } from '../lock.js';
import type { Ctx } from '../context.js';
import { getDevice, listPcs, listPhones } from '../data/devices.js';
import { countOpenStarts, getStart, insertStart, listFolderLists, withdrawStart } from '../data/starts.js';
import { readJsonBody } from '../http/body.js';
import { ApiFailure, badRequest, conflict, forbidden, notFound, unprocessable } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid } from '../http/validate.js';

/** The most starts one PC may have waiting at once. The PC has its own, stricter limits. */
export const MAX_WAITING_STARTS = 10;

/** GET /api/v1/me/folders */
export async function meFolders(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const res: FoldersResponse = { folders: await listFolderLists(user.userId, ctx.svc.db) };
  return ok(res);
}

/** POST /api/v1/me/starts */
export async function meStartPost(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const owner = user.userId;
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['start', 'signature', 'proof']);
  const proof = body['proof'] === undefined ? undefined : parseDeviceProof(body['proof']);
  const start = body['start'];
  const signature = body['signature'];
  // PostgreSQL cannot store a zero byte or half a surrogate pair.
  if (!validateStartShape(start) || proof === null || typeof signature !== 'string' || /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(start.text)) {
    throw badRequest('invalid_start', 'That request to start a session is not in the expected form.');
  }
  await requireDeviceUnlocked(ctx, owner, start.device_id);
  const now = ctx.now();
  const phone = (await listPhones(owner, svc.db)).find((p) => p.device_id === start.device_id);
  if (!phone || phone.revoked) throw forbidden('unknown_device', 'This device is not paired with your account any more.');
  if (!(await verifyCanonical(canonicalJson(start), signature, phone.public_key_jwk))) {
    throw forbidden('bad_signature', 'The signature does not match this device.');
  }
  if (start.expires_at - start.issued_at > START_LIFETIME_SECONDS || start.issued_at > now + MAX_CLOCK_SKEW_SECONDS || start.expires_at <= now) {
    throw unprocessable('expired', 'This request is out of date. Check the clock on this device and try again.');
  }
  const pc = (await listPcs(owner, svc.db)).find((p) => p.device_id === start.pc_device_id);
  if (!pc || pc.revoked) throw notFound('pc_not_found', 'That computer is not paired with your account any more.');
  if ((await countOpenStarts(owner, svc.db, pc.device_id, now)) >= MAX_WAITING_STARTS) {
    throw new ApiFailure(429, 'too_many_starts', 'Too many starts are already waiting for that computer. Try again in a few minutes.');
  }
  const stored = await insertStart(owner, svc.db, {
    requestId: start.request_id,
    pcId: pc.device_id,
    deviceId: phone.device_id,
    // The proof of an unlock rides beside what was signed, for the PC to check.
    signed: { start, signature, ...(proof ? { proof } : {}) },
    now,
    expiresAt: start.expires_at,
  });
  if (!stored) throw conflict('duplicate_request', 'That request was already sent. Nothing new was started.');
  const res: StartResponse = { request_id: start.request_id, pc_device_id: pc.device_id, status: 'queued', reason: null, session_id: null };
  return ok(res, 201);
}

async function answer(ctx: Ctx, ownerId: string, requestId: string): Promise<Response> {
  const row = await getStart(ownerId, ctx.svc.db, requestId, ctx.now());
  if (!row) throw notFound('start_not_found', 'No such request on your account.');
  const res: StartResponse = { request_id: row.request_id, pc_device_id: row.pc_device_id, status: row.status, reason: row.reason, session_id: row.session_id };
  return ok(res);
}

/** GET /api/v1/me/starts/:id */
export async function meStartGet(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  if (!id) throw notFound('start_not_found', 'No such request on your account.');
  return answer(ctx, user.userId, id);
}

/** DELETE /api/v1/me/starts/:id */
export async function meStartWithdraw(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  if (!id) throw notFound('start_not_found', 'No such request on your account.');
  await withdrawStart(user.userId, ctx.svc.db, id, ctx.now());
  return answer(ctx, user.userId, id);
}

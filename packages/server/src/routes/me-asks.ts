/**
 * Asking a PC to end a session or to show its code (signed-in person).
 *
 * POST /api/v1/me/asks      a request signed on a device ({ end } or { show_code }), stored for its PC
 * GET  /api/v1/me/asks/:id  how it ended, once the PC has said
 *
 * As with starts, what the server checks is defence in depth. The PC is the gate: it verifies the
 * signature against keys trusted on the PC, ends only a process it launched itself, and no field of
 * a request names a process.
 */
import {
  parseDeviceProof,
  askEnvelope,
  askKind,
  canonicalJson,
  END_LIFETIME_SECONDS,
  MAX_CLOCK_SKEW_SECONDS,
  SHOW_CODE_LIFETIME_SECONDS,
  validateEndShape,
  validateShowCodeShape,
  verifyCanonical,
  type SignedAsk,
} from '@dashlamp/core';
import type { AskResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import { requireDeviceUnlocked } from '../lock.js';
import type { Ctx } from '../context.js';
import { countOpenAsks, getAsk, insertAsk } from '../data/asks.js';
import { listPcs, listPhones } from '../data/devices.js';
import { readJsonBody } from '../http/body.js';
import { ApiFailure, badRequest, conflict, forbidden, notFound, unprocessable } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid } from '../http/validate.js';

/** The most such requests one PC may have waiting at once. */
export const MAX_WAITING_ASKS = 10;

/** POST /api/v1/me/asks */
export async function meAskPost(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const owner = user.userId;
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['end', 'show_code', 'signature', 'proof']);
  const bad = () => badRequest('invalid_request', 'That request is not in the expected form.');
  const kind = askKind(body);
  if (!kind || (body['proof'] !== undefined && !parseDeviceProof(body['proof']))) throw bad();
  if (!(kind === 'end' ? validateEndShape(body['end']) : validateShowCodeShape(body['show_code']))) throw bad();
  const signed = body as unknown as SignedAsk;
  const e = askEnvelope(signed);
  await requireDeviceUnlocked(ctx, owner, e.device_id);
  const now = ctx.now();
  const phone = (await listPhones(owner, svc.db)).find((p) => p.device_id === e.device_id);
  if (!phone || phone.revoked) throw forbidden('unknown_device', 'This device is not paired with your account any more.');
  if (!(await verifyCanonical(canonicalJson(e), signed.signature, phone.public_key_jwk))) {
    throw forbidden('bad_signature', 'The signature does not match this device.');
  }
  const lifetime = kind === 'end' ? END_LIFETIME_SECONDS : SHOW_CODE_LIFETIME_SECONDS;
  if (e.expires_at - e.issued_at > lifetime || e.issued_at > now + MAX_CLOCK_SKEW_SECONDS || e.expires_at <= now) {
    throw unprocessable('expired', 'This request is out of date. Check the clock on this device and try again.');
  }
  const pc = (await listPcs(owner, svc.db)).find((p) => p.device_id === e.pc_device_id);
  if (!pc || pc.revoked) throw notFound('pc_not_found', 'That computer is not paired with your account any more.');
  if ((await countOpenAsks(owner, svc.db, pc.device_id, now)) >= MAX_WAITING_ASKS) {
    throw new ApiFailure(429, 'too_many_requests', 'Too many requests are already waiting for that computer. Try again in a few minutes.');
  }
  if (!(await insertAsk(owner, svc.db, kind, signed, now))) throw conflict('duplicate_request', 'That request was already sent.');
  const res: AskResponse = { request_id: e.request_id, pc_device_id: pc.device_id, kind, status: 'queued', reason: null };
  return ok(res, 201);
}

/** GET /api/v1/me/asks/:id */
export async function meAskGet(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  const row = id ? await getAsk(user.userId, ctx.svc.db, id, ctx.now()) : null;
  if (!row) throw notFound('request_not_found', 'No such request on your account.');
  const res: AskResponse = row;
  return ok(res);
}

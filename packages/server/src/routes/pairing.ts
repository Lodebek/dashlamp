/**
 * Pairing a PC by short code (contract: "Pairing"). No key is ever copied by hand and no token is
 * ever stored in plaintext:
 *
 *   1. PC:     POST /api/v1/pair/start  { name, platform, code_hash, poll_hash }   (no auth, rate-limited)
 *   2. Person: POST /api/v1/me/pair/approve { code }                 -> shows the PC's name and platform
 *              POST /api/v1/me/pair/approve { code, confirm: true, name? }
 *                                                                    -> needs a recent sign-in; creates the PC,
 *                                                                       named `name` if the person chose one
 *   3. PC:     POST /api/v1/pair/claim  { poll_secret }   -> 'pending', or once: { token, pc_device_id }
 *
 * The PC's token is minted at claim time, so between approval and claim there is nothing secret in
 * the database to steal; only sha256(token) is ever stored.
 */
import { CAPS, capText, mintToken, normalizePairingCode, sanitizeLine, sha256Hex } from '@dashlamp/core';
import type { PairApprovedResponse, PairClaimResponse, PairLookupResponse, PairStartResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import { requireActionCheck } from '../lock.js';
import type { Ctx } from '../context.js';
import { pairingCodeKey } from '../crypto.js';
import { approvePairing, insertPc, insertToken } from '../data/devices.js';
import { findPairingByCodeKey, findPairingByPollHash, insertPairingRequest, markPairingClaimed } from '../data/preauth.js';
import { DataConflict } from '../data/shared.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, conflict, gone, notFound, signInAgain, tooManyRequests } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, optBool, optString, reqString } from '../http/validate.js';

const HEX64 = /^[0-9a-f]{64}$/;
const POLL_SECRET = /^[A-Za-z0-9_-]{43}$/;
const MAX_PLATFORM_CHARS = 40;

const codeUsed = () => conflict('pairing_code_used', 'That code has already been used. Run the pair command on your PC for a new code.');
const codeExpired = () =>
  gone('pairing_code_expired', 'That code has expired (codes last 10 minutes). Run the pair command on your PC for a new code.');

/** POST /api/v1/pair/start */
export async function pairStart(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const wait = svc.limits.pairStart.take(ctx.clientAddress);
  if (wait) throw tooManyRequests(wait);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['name', 'platform', 'code_hash', 'poll_hash']);
  const name = reqString(body, 'name', { max: CAPS.deviceName });
  const platform = reqString(body, 'platform', { max: MAX_PLATFORM_CHARS });
  const hexRule = { min: 64, max: 64, pattern: HEX64, patternHint: 'must be 64 lowercase hex digits (a SHA-256)' } as const;
  const codeHash = reqString(body, 'code_hash', hexRule);
  const pollHash = reqString(body, 'poll_hash', hexRule);
  if (codeHash === pollHash) throw badRequest('invalid_field', 'code_hash and poll_hash must differ.');

  const now = ctx.now();
  const expiresAt = now + svc.config.pairingCodeSeconds;
  try {
    await insertPairingRequest(svc.db, {
      codeKey: await pairingCodeKey(svc.config.tokenPepper, codeHash),
      pollHash,
      name,
      platform,
      now,
      expiresAt,
    });
  } catch (err) {
    if (err instanceof DataConflict) throw conflict('pairing_code_in_use', 'This code is already in use. Generate a new code on the PC.');
    throw err;
  }
  const res: PairStartResponse = { expires_at: expiresAt };
  return ok(res, 201);
}

/** What the PC shows as the approving account: the provider's label (an email), else the user id. One line, capped. */
async function accountLabel(ctx: Ctx, ownerId: string): Promise<string> {
  let label: string | null = null;
  try {
    label = (await ctx.svc.auth.describeUser?.(ownerId)) ?? null;
  } catch {
    label = null;
  }
  return capText(sanitizeLine(label ?? ownerId), 200) || ownerId.slice(0, 200);
}

/** POST /api/v1/pair/claim */
export async function pairClaim(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const wait = svc.limits.pairClaim.take(ctx.clientAddress);
  if (wait) throw tooManyRequests(wait);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['poll_secret']);
  const pollSecret = reqString(body, 'poll_secret', {
    min: 43,
    max: 43,
    trim: false,
    pattern: POLL_SECRET,
    patternHint: 'must be 32 bytes as base64url (43 characters)',
  });
  const pollHash = await sha256Hex(pollSecret);
  const now = ctx.now();

  const outcome = await svc.db.transaction(async (tx) => {
    const p = await findPairingByPollHash(tx, pollHash);
    if (!p) throw notFound('pairing_not_found', 'No pairing request matches this PC. Run the pair command again.');
    const alreadyClaimed = () =>
      conflict('pairing_already_claimed', 'This pairing was already completed. If that was not you, remove the PC in the web app.');
    if (p.claimed_at !== null) throw alreadyClaimed();
    if (p.approved_at === null) {
      if (p.expires_at <= now) throw codeExpired();
      return null;
    }
    if (p.device_revoked) throw gone('pairing_revoked', 'This PC was removed in the web app before it connected. Run the pair command again.');
    if (now - p.approved_at > svc.config.pairingClaimSeconds) {
      throw gone('pairing_claim_expired', 'The approval was not collected in time. Run the pair command again.');
    }
    const claimed = await markPairingClaimed(tx, p.pairing_id, now);
    if (!claimed) throw alreadyClaimed();
    const minted = await mintToken({ scope: 'pc', pepper: svc.config.tokenPepper });
    await insertToken(claimed.owner_id, tx, {
      scope: 'pc',
      keyId: minted.keyId,
      tokenHash: minted.tokenHash,
      label: p.pc_name,
      deviceId: claimed.device_id,
      now,
      expiresAt: null,
    });
    return { token: minted.token, deviceId: claimed.device_id, ownerId: claimed.owner_id };
  });
  if (outcome === null) {
    const pending: PairClaimResponse = { status: 'pending' };
    return ok(pending);
  }
  // Looked up after the transaction: the provider may be a network call.
  const res: PairClaimResponse = {
    status: 'approved',
    token: outcome.token,
    pc_device_id: outcome.deviceId,
    account_label: await accountLabel(ctx, outcome.ownerId),
  };
  return ok(res);
}

/** POST /api/v1/me/pair/approve */
export async function pairApprove(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['code', 'confirm', 'name']);
  const confirm = optBool(body, 'confirm') ?? false;
  if (confirm) await requireActionCheck(ctx, user.userId, body); // trusting a new device
  // The name the person wants the PC known by, instead of the one the PC proposed. Checked by the
  // same rule as the PC's own (pairStart). Only used when confirming; the lookup always shows what
  // the PC sent, so the person can tell which PC is asking.
  const chosenName = optString(body, 'name', { max: CAPS.deviceName });
  const now = ctx.now();
  if (confirm && now - user.authenticatedAt > svc.config.freshAuthSeconds) throw signInAgain();

  const limiterKey = `user:${user.userId}`;
  const wait = svc.limits.pairApprove.blocked(limiterKey);
  if (wait) throw tooManyRequests(wait);

  const code = normalizePairingCode(body['code']);
  if (code === null) {
    svc.limits.pairApprove.take(limiterKey);
    throw badRequest('invalid_pairing_code', 'A pairing code is 8 letters and digits, shown on your PC like ABCD-EF23.');
  }
  const codeKey = await pairingCodeKey(svc.config.tokenPepper, await sha256Hex(code));
  const p = await findPairingByCodeKey(svc.db, codeKey);
  if (!p) {
    svc.limits.pairApprove.take(limiterKey);
    throw notFound('pairing_code_not_found', 'That code does not match any PC waiting to pair. Check the code shown on your PC.');
  }
  if (p.approved_at !== null) throw codeUsed();
  if (p.expires_at <= now) throw codeExpired();

  if (!confirm) {
    const res: PairLookupResponse = { step: 'confirm', pairing: { name: p.pc_name, platform: p.pc_platform, expires_at: p.expires_at } };
    return ok(res);
  }

  const name = chosenName ?? p.pc_name;
  return svc.db.transaction(async (tx) => {
    const deviceId = await insertPc(user.userId, tx, { name, platform: p.pc_platform, now });
    const approved = await approvePairing(user.userId, tx, { pairingId: p.pairing_id, deviceId, now });
    if (!approved) throw codeUsed(); // somebody else won the race; the transaction rolls the PC back
    const res: PairApprovedResponse = { step: 'approved', pc_device_id: deviceId, name, platform: p.pc_platform };
    return ok(res, 201);
  });
}

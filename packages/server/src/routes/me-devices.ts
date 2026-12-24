/**
 * Devices and tokens for the signed-in person.
 *
 * Recent sign-in rule used across the /me routes: anything that GRANTS access (approving a PC,
 * registering a phone key, creating a token) or edits standing rules needs a sign-in newer than
 * ServerConfig.freshAuthSeconds. Anything that only REMOVES access (revoking a device or a token)
 * does not, so a lost phone can be cut off from any signed-in browser at once.
 */
import {
  CAPS,
  fingerprint,
  importPublicJwk,
  mintToken,
  NOTIFY_STATEMENT_MAX_SKEW_SECONDS,
  parsePublicJwk,
  readingKeyStatementText,
  verifyCanonical,
} from '@dashlamp/core';
import type {
  DeviceRegisterResponse,
  DeviceRenameResponse,
  ReadingKeyResponse,
  DeviceRevokeResponse,
  TokenCreatedResponse,
  TokenInfo,
  TokenRevokeResponse,
  TokensResponse,
} from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import { requireActionCheck } from '../lock.js';
import type { Ctx } from '../context.js';
import {
  countLiveTokens,
  getDevice,
  insertPhone,
  insertToken,
  listTokens,
  renamePc,
  saveReadingKey,
  revokeDevice,
  revokeToken,
  tokenExists,
  type TokenRow,
} from '../data/devices.js';
import { deletePushSubscription } from '../data/push.js';
import { rejectQueuedForDevice } from '../data/replies.js';
import { DataConflict } from '../data/shared.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt, reqString } from '../http/validate.js';

/** POST /api/v1/me/devices: register this phone or tablet's public signing key. */
export async function meDeviceRegister(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx, { fresh: true });
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['name', 'public_key_jwk']);
  await requireActionCheck(ctx, user.userId, body); // trusting a new device
  const name = reqString(body, 'name', { max: CAPS.deviceName });
  const jwk = parsePublicJwk(body['public_key_jwk']);
  if (!jwk) throw badRequest('invalid_public_key', 'public_key_jwk must be the public half of an ECDSA P-256 key, as WebCrypto exports it.');
  try {
    await importPublicJwk(jwk); // refuses points that are not on the curve
  } catch {
    throw badRequest('invalid_public_key', 'public_key_jwk is not a usable ECDSA P-256 public key.');
  }
  try {
    const device = await insertPhone(user.userId, svc.db, { name, publicKeyJwk: jwk, fingerprint: await fingerprint(jwk), now: ctx.now() });
    const res: DeviceRegisterResponse = { device };
    return ok(res, 201);
  } catch (err) {
    if (err instanceof DataConflict) throw conflict('phone_already_registered', 'This phone\'s key is already registered on your account.');
    throw err;
  }
}

/** DELETE /api/v1/me/devices/:id: revoke a phone or a PC. Idempotent. */
export async function meDeviceRevoke(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  const missing = () => notFound('device_not_found', 'No such device on your account.');
  if (!id) throw missing();
  const now = ctx.now();
  await svc.db.transaction(async (tx) => {
    const device = await getDevice(user.userId, tx, id);
    if (!device) throw missing();
    if (!device.revoked) {
      await revokeDevice(user.userId, tx, id, now);
      await rejectQueuedForDevice(user.userId, tx, id, now);
    }
    // A revoked device is told nothing more (also for one revoked before notifications existed).
    await deletePushSubscription(user.userId, tx, id);
  });
  const res: DeviceRevokeResponse = { device_id: id, revoked: true };
  return ok(res);
}

/**
 * PATCH /api/v1/me/devices/:id { name }: rename one of the person's PCs. A name grants nothing,
 * so this needs no recent sign-in. PCs only: a phone's name is shown in the PC's trust window and
 * passed to the agent with every reply from it, so changing it needs more thought than a rename.
 * A phone, a revoked PC and another account's device all get the same "not found".
 */
export async function meDeviceRename(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  const missing = () => notFound('device_not_found', 'No such device on your account.');
  if (!id) throw missing();
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['name']);
  // The same rule as the name a PC proposes when it pairs: trimmed, one line, 1 to 60 characters.
  const name = reqString(body, 'name', { max: CAPS.deviceName });
  const renamed = await renamePc(user.userId, svc.db, id, name);
  if (!renamed) throw missing();
  const res: DeviceRenameResponse = { device_id: renamed.device_id, name: renamed.name };
  return ok(res);
}

function toTokenInfo(t: TokenRow): TokenInfo {
  return {
    token_id: t.token_id,
    scope: t.scope,
    label: t.label,
    device_id: t.device_id,
    created_at: t.created_at,
    last_used_at: t.last_used_at,
    expires_at: t.expires_at,
    revoked: t.revoked,
  };
}

/** GET /api/v1/me/tokens */
export async function meTokensList(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const res: TokensResponse = { tokens: (await listTokens(user.userId, ctx.svc.db)).map(toTokenInfo) };
  return ok(res);
}

/** POST /api/v1/me/tokens: create an MCP token. The plaintext is in this response only. */
export async function meTokenCreate(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx, { fresh: true });
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['label']);
  const label = reqString(body, 'label', { max: 60 });
  return svc.db.transaction(async (tx) => {
    if ((await countLiveTokens(user.userId, tx, 'mcp')) >= svc.config.maxMcpTokens) {
      throw conflict('token_limit', `You already have ${svc.config.maxMcpTokens} MCP tokens. Revoke one you no longer use first.`);
    }
    const minted = await mintToken({ scope: 'mcp', pepper: svc.config.tokenPepper });
    const row = await insertToken(user.userId, tx, {
      scope: 'mcp',
      keyId: minted.keyId,
      tokenHash: minted.tokenHash,
      label,
      deviceId: null,
      now: ctx.now(),
      expiresAt: null,
    });
    const res: TokenCreatedResponse = { token: minted.token, token_info: toTokenInfo(row) };
    return ok(res, 201);
  });
}

/** DELETE /api/v1/me/tokens/:id. Idempotent. */
export async function meTokenRevoke(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const id = pathUuid(ctx.params['id']);
  const missing = () => notFound('token_not_found', 'No such token on your account.');
  if (!id) throw missing();
  if (!(await revokeToken(user.userId, svc.db, id, ctx.now())) && !(await tokenExists(user.userId, svc.db, id))) throw missing();
  const res: TokenRevokeResponse = { token_id: id, revoked: true };
  return ok(res);
}

/**
 * PUT /api/v1/me/devices/:device_id/reading-key: a phone or browser gives the key that PCs seal
 * conversations for. The phone signs a statement naming its id, the key and the time with its
 * signing key (core readingKeyStatementText), so a signed-in session alone cannot hand a phone's
 * conversations to a key of its own: the signature is the proof, as for notifications.
 */
export async function meReadingKeyPut(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['reading_key_jwk', 'issued_at', 'signature']);
  const key = parsePublicJwk(body['reading_key_jwk']);
  if (!key) throw badRequest('invalid_public_key', 'reading_key_jwk must be the public half of a P-256 key, as WebCrypto exports it.');
  try {
    await importPublicJwk(key); // refuses points that are not on the curve
  } catch {
    throw badRequest('invalid_public_key', 'reading_key_jwk is not a usable P-256 public key.');
  }
  const issuedAt = reqInt(body, 'issued_at', 0, Number.MAX_SAFE_INTEGER);
  const signature = reqString(body, 'signature', { max: 200, trim: false });

  const deviceId = pathUuid(ctx.params['device_id']);
  const device = deviceId ? await getDevice(user.userId, svc.db, deviceId) : null;
  if (!deviceId || !device || device.kind !== 'phone' || !device.public_key_jwk) {
    throw notFound('unknown_device', 'This device is not paired with your account. Pair it first, on the Devices page.');
  }
  if (device.revoked) throw forbidden('revoked_device', 'This device was revoked. Pair it again first, on the Devices page.');
  const now = ctx.now();
  if (Math.abs(now - issuedAt) > NOTIFY_STATEMENT_MAX_SKEW_SECONDS) {
    throw unprocessable('clock_skew', 'This device\'s clock looks wrong, so its reading key was not saved. Fix the clock and try again.');
  }
  const text = readingKeyStatementText({ device_id: deviceId, reading_key_jwk: key, issued_at: issuedAt });
  if (!(await verifyCanonical(text, signature, device.public_key_jwk))) {
    throw unprocessable('bad_signature', 'The signature does not match this device\'s key, so its reading key was not saved. If this keeps happening, pair the device again.');
  }
  if (!(await saveReadingKey(user.userId, svc.db, deviceId, { reading_key_jwk: key, issued_at: issuedAt, signature }))) {
    throw forbidden('revoked_device', 'This device was revoked. Pair it again first, on the Devices page.');
  }
  const res: ReadingKeyResponse = { device_id: deviceId, reading_key: { reading_key_jwk: key, issued_at: issuedAt, signature } };
  return ok(res);
}

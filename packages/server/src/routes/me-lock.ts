/**
 * Fingerprint or face unlock (signed-in person). These are the only routes a locked device is
 * answered on, apart from the ones sign-out needs.
 *
 * GET  /api/v1/me/lock            is this browser's lock on, and is it closed now
 * POST /api/v1/me/lock/challenge  a one-time challenge
 * POST /api/v1/me/lock            turn it on: a new passkey and the device's signed statement
 * POST /api/v1/me/lock/unlock     the passkey's answer to a challenge
 * POST /api/v1/me/lock/lock       the page locked itself
 * POST /api/v1/me/lock/use        the person is using it (at most once a minute)
 * PUT  /api/v1/me/lock/idle       5, 10 or 15 minutes
 * POST /api/v1/me/lock/off        turn it off: needs the passkey
 * POST /api/v1/me/lock/reset      the passkey is gone: after a fresh sign-in, remove the device too
 * POST /api/v1/me/lock/confirm    the extra check for a step the device itself takes
 */
import {
  base64url,
  canonicalJson,
  enrollChallenge,
  LOCK_IDLE_CHOICES,
  LOCK_IDLE_DEFAULT,
  lockOffChallenge,
  MAX_CLOCK_SKEW_SECONDS,
  parseAssertion,
  parseSignedLock,
  parseSignedLockOff,
  randomBytes,
  sha256Hex,
  unlockChallenge,
  verifyAssertion,
  verifyCanonical,
  verifyRegistration,
  type PasskeyKey,
} from '@dashlamp/core';
import { requireUser } from '../auth/guards.js';
import type { SessionUser } from '../auth/types.js';
import type { Ctx } from '../context.js';
import { getDevice, revokeDevice } from '../data/devices.js';
import { bindBrowser, deleteLock, getLock, insertNonce, markLocked, markUnlocked, markUsed, saveLock, setIdle, takeNonce, turnLockOff, type LockRow } from '../data/locks.js';
import { deletePushSubscription } from '../data/push.js';
import { rejectQueuedForDevice } from '../data/replies.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, conflict, forbidden, notFound, signInAgain, unprocessable } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, pathUuid, reqInt, reqString } from '../http/validate.js';
import { isLocked, lockCookie, newCookie, requireActionCheck, sessionHash, setLockCookie } from '../lock.js';

const NONCE_SECONDS = 300;

const refused = () => unprocessable('passkey_refused', 'The fingerprint or face answer was not accepted. Nothing was changed.');

/** The site the browser says it is on. A passkey only answers for its own site, so this is what it is checked against. */
function siteOrigin(ctx: Ctx): { origin: string; rpId: string } {
  const header = ctx.request.headers.get('origin');
  try {
    const url = new URL(header ?? '');
    return { origin: url.origin, rpId: url.hostname };
  } catch {
    throw badRequest('missing_origin', 'This request did not say which site it came from.');
  }
}

function view(lock: LockRow, now: number) {
  return { device_id: lock.device_id, credential_id: lock.credential_id, rp_id: lock.rp_id, idle_seconds: lock.idle_seconds, locked: isLocked(lock, now) };
}

/** Ties this browser to the device's lock from now on: a cookie, and the sign-in session it is using. */
async function bound(ctx: Ctx, user: SessionUser, deviceId: string, body: object, origin: string): Promise<Response> {
  const cookie = lockCookie(ctx.request) ?? newCookie();
  await bindBrowser(user.userId, ctx.svc.db, deviceId, await sha256Hex(cookie), await sessionHash(user));
  return setLockCookie(ok(body), cookie, origin);
}

export async function meLockGet(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx, { whileLocked: true });
  // The device the page believes it is, so that it stays locked even where the browser lost its cookie.
  const asked = ctx.url.searchParams.get('device_id');
  let lock = ctx.lock ?? null;
  const deviceId = asked ? pathUuid(asked) : null;
  if (!lock && deviceId) {
    const found = await getLock(user.userId, ctx.svc.db, deviceId);
    if (found?.enabled) lock = found;
  }
  return ok({ lock: lock ? view(lock, ctx.now()) : null, server_time: ctx.now() });
}

export async function meLockChallenge(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx, { whileLocked: true });
  const nonce = base64url.encode(randomBytes(32));
  await insertNonce(user.userId, ctx.svc.db, nonce, ctx.now() + NONCE_SECONDS);
  return ok({ nonce, server_time: ctx.now() });
}

export async function meLockOn(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['lock', 'signature', 'nonce', 'registration', 'idle_seconds']);
  const signed = parseSignedLock({ lock: body['lock'], signature: body['signature'] });
  if (!signed) throw badRequest('malformed_lock', 'This request is not in the expected format. Update the app and try again.');
  const l = signed.lock;
  const site = siteOrigin(ctx);
  if (l.origin !== site.origin || l.rp_id !== site.rpId) throw refused();
  const phone = await getDevice(user.userId, svc.db, l.device_id);
  if (!phone || phone.kind !== 'phone' || !phone.public_key_jwk) throw notFound('unknown_device', 'This device is not paired with your account. Pair it first, on the Devices page.');
  if (phone.revoked) throw forbidden('revoked_device', 'This device was revoked. Pair it again first, on the Devices page.');
  if (!(await verifyCanonical(canonicalJson(l), signed.signature, phone.public_key_jwk))) throw refused();
  const now = ctx.now();
  if (Math.abs(now - l.issued_at) > 10 * MAX_CLOCK_SKEW_SECONDS) throw unprocessable('clock_skew', 'This device\'s clock looks wrong. Fix the clock and try again.');
  const idle = body['idle_seconds'] === undefined ? LOCK_IDLE_DEFAULT : reqInt(body, 'idle_seconds', 0, 100_000);
  if (!LOCK_IDLE_CHOICES.includes(idle)) throw badRequest('invalid_field', 'idle_seconds must be 300, 600 or 900.');

  const key: PasskeyKey = { credential_id: l.credential_id, public_key: l.public_key, alg: l.alg, rp_id: l.rp_id, origin: l.origin, sign_count: l.sign_count };
  const same = (a: PasskeyKey) => a.credential_id === key.credential_id && a.public_key === key.public_key;
  const here = ctx.lock ?? null;
  const onDevice = await getLock(user.userId, svc.db, l.device_id);
  // A lock that is on is only ever replaced by the same passkey: anything else would be turning it off.
  if ((onDevice?.enabled && !same(onDevice)) || (here && !same(here))) {
    throw conflict('lock_already_on', 'A lock is already on for this device. Turn it off first.');
  }
  if (body['registration'] === undefined) {
    // The same passkey carried over to a device that was paired again, from a browser that is unlocked.
    if (!here) throw refused();
  } else {
    const r = expectObject(body['registration'], ['authenticator_data', 'client_data_json'], 'registration');
    const nonce = reqString(body, 'nonce', { max: 100, trim: false });
    if (!(await takeNonce(user.userId, svc.db, nonce, now))) throw refused();
    const made = await verifyRegistration(
      { credential_id: l.credential_id, public_key: l.public_key, alg: l.alg, authenticator_data: String(r['authenticator_data']), client_data_json: String(r['client_data_json']) },
      { challenge: await enrollChallenge({ device_id: l.device_id, nonce }), rp_id: l.rp_id, origin: l.origin },
    );
    if (!made.ok || made.sign_count !== l.sign_count) throw refused();
  }
  await saveLock(user.userId, svc.db, { deviceId: l.device_id, key: { ...key, sign_count: Math.max(key.sign_count, here?.sign_count ?? 0) }, notice: signed, changedAt: l.issued_at, idleSeconds: here?.idle_seconds ?? idle, now });
  if (here && here.device_id !== l.device_id) await deleteLock(user.userId, svc.db, here.device_id);
  const saved = (await getLock(user.userId, svc.db, l.device_id))!;
  return bound(ctx, user, l.device_id, { lock: view(saved, now) }, site.origin);
}

export async function meLockUnlock(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx, { whileLocked: true });
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['device_id', 'nonce', 'issued_at', 'assertion']);
  const deviceId = pathUuid(typeof body['device_id'] === 'string' ? body['device_id'] : undefined);
  const nonce = reqString(body, 'nonce', { max: 100, trim: false });
  const issuedAt = reqInt(body, 'issued_at', 0, Number.MAX_SAFE_INTEGER);
  const assertion = parseAssertion(body['assertion']);
  const lock = deviceId ? await getLock(user.userId, svc.db, deviceId) : null;
  if (!deviceId || !lock?.enabled) throw notFound('no_lock', 'There is no lock on this device.');
  const now = ctx.now();
  if (Math.abs(now - issuedAt) > 3 * MAX_CLOCK_SKEW_SECONDS) throw unprocessable('clock_skew', 'This device\'s clock looks wrong. Fix the clock and try again.');
  if (!assertion || !(await takeNonce(user.userId, svc.db, nonce, now))) throw refused();
  const result = await verifyAssertion(assertion, lock, await unlockChallenge({ device_id: deviceId, nonce, issued_at: issuedAt }));
  if (!result.ok) throw refused();
  await markUnlocked(user.userId, svc.db, deviceId, result.sign_count, now);
  const open = (await getLock(user.userId, svc.db, deviceId))!;
  return bound(ctx, user, deviceId, { lock: view(open, now) }, siteOrigin(ctx).origin);
}

export async function meLockLock(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx, { whileLocked: true });
  if (ctx.lock) await markLocked(user.userId, ctx.svc.db, ctx.lock.device_id, ctx.now());
  return ok({});
}

export async function meLockUse(ctx: Ctx): Promise<Response> {
  // Not whileLocked: a lock that has closed is not opened by being used.
  const user = await requireUser(ctx);
  if (ctx.lock) await markUsed(user.userId, ctx.svc.db, ctx.lock.device_id, ctx.now());
  return ok({});
}

export async function meLockIdle(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const body = expectObject(await readJsonBody(ctx.request, ctx.svc.config.maxBodyBytes), ['idle_seconds']);
  const idle = reqInt(body, 'idle_seconds', 0, 100_000);
  if (!LOCK_IDLE_CHOICES.includes(idle)) throw badRequest('invalid_field', 'idle_seconds must be 300, 600 or 900.');
  if (!ctx.lock) throw notFound('no_lock', 'There is no lock on this device.');
  await setIdle(user.userId, ctx.svc.db, ctx.lock.device_id, idle);
  return ok({ lock: view({ ...ctx.lock, idle_seconds: idle }, ctx.now()) });
}

export async function meLockOff(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['lock_off', 'signature', 'check']);
  const off = parseSignedLockOff(body);
  if (!off) throw forbidden('passkey_check_required', 'Turning the lock off needs your fingerprint or face. Nothing was changed.');
  const s = off.lock_off;
  const lock = await getLock(user.userId, svc.db, s.device_id);
  if (!lock?.enabled) throw notFound('no_lock', 'There is no lock on this device.');
  const phone = await getDevice(user.userId, svc.db, s.device_id);
  if (!phone?.public_key_jwk || !(await verifyCanonical(canonicalJson(s), off.signature, phone.public_key_jwk))) throw refused();
  const now = ctx.now();
  if (s.issued_at <= lock.changed_at - 10 * MAX_CLOCK_SKEW_SECONDS || Math.abs(now - s.issued_at) > 10 * MAX_CLOCK_SKEW_SECONDS) {
    throw unprocessable('clock_skew', 'This device\'s clock looks wrong. Fix the clock and try again.');
  }
  const check = await verifyAssertion(off.check, lock, await lockOffChallenge(s));
  if (!check.ok) throw refused();
  // A statement is only newer than the one before it, even within the same second.
  if (s.issued_at <= lock.changed_at) throw conflict('too_soon', 'The lock was only just turned on. Try again in a few seconds.');
  await turnLockOff(user.userId, svc.db, s.device_id, off, s.issued_at, now);
  return ok({ lock: null });
}

export async function meLockReset(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx, { fresh: true, whileLocked: true });
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['device_id']);
  const deviceId = pathUuid(typeof body['device_id'] === 'string' ? body['device_id'] : undefined);
  const lock = ctx.lock ?? (deviceId ? await getLock(user.userId, svc.db, deviceId) : null);
  if (!lock?.enabled) return ok({ lock: null });
  // A sign-in from before the device was last used proves nothing about who holds it now.
  if (user.authenticatedAt < Math.max(lock.used_at ?? 0, lock.locked_at ?? 0, lock.changed_at)) throw signInAgain();
  const now = ctx.now();
  await svc.db.transaction(async (tx) => {
    await revokeDevice(user.userId, tx, lock.device_id, now);
    await rejectQueuedForDevice(user.userId, tx, lock.device_id, now);
    await deletePushSubscription(user.userId, tx, lock.device_id);
    await deleteLock(user.userId, tx, lock.device_id);
  });
  return ok({ lock: null });
}

/** The server's yes for a step that happens on the device itself (confirming a computer's code). */
export async function meLockConfirm(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const body = expectObject(await readJsonBody(ctx.request, ctx.svc.config.maxBodyBytes), ['kind', 'pc_device_id', 'code']);
  reqString(body, 'kind', { max: 20 });
  reqString(body, 'pc_device_id', { max: 40 });
  reqString(body, 'code', { max: 40 });
  await requireActionCheck(ctx, user.userId, body);
  return ok({ confirmed: true });
}

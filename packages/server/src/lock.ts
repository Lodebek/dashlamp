/**
 * The server's half of the device lock. The page locks itself, but a page can be told anything, so
 * the server keeps its own account: a device with the lock on is answered only after its passkey
 * answered a challenge from here, until it has not been used for its idle time or 12 hours have
 * passed. A browser is matched to its lock by a cookie the lock set, and by the sign-in sessions
 * that were unlocked in it.
 */
import { actionChallenge, base64url, parseAssertion, randomBytes, sha256Hex, UNLOCK_MAX_SECONDS, verifyAssertion } from '@dashlamp/core';
import type { SessionUser } from './auth/types.js';
import type { Ctx } from './context.js';
import { browserLocks, getLock, setSignCount, takeNonce, type LockRow } from './data/locks.js';
import { ApiFailure, forbidden } from './http/errors.js';

export const LOCK_COOKIE = 'dashlamp_lock';
/** The request header that carries the extra fingerprint or face answer for one action. */
export const CHECK_HEADER = 'x-dashlamp-check';
/** The page reports use at most once a minute, so its last report can be this much older than its last use. */
export const USE_REPORT_SECONDS = 60;

export const deviceLocked = () => new ApiFailure(423, 'device_locked', 'DashLamp is locked on this device. Unlock it first.');
export const checkRequired = () => forbidden('passkey_check_required', 'This step needs your fingerprint or face. Nothing was changed.');

export function isLocked(lock: LockRow, now: number): boolean {
  if (lock.unlocked_at === null || lock.used_at === null) return true;
  return now - lock.unlocked_at >= UNLOCK_MAX_SECONDS || now - lock.used_at > lock.idle_seconds + USE_REPORT_SECONDS;
}

export function lockCookie(request: Request): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === LOCK_COOKIE) {
      const value = part.slice(eq + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

export const newCookie = (): string => base64url.encode(randomBytes(32));

export function setLockCookie(response: Response, value: string, origin: string): Response {
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  response.headers.append('set-cookie', `${LOCK_COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=34560000${secure}`);
  return response;
}

export async function sessionHash(user: SessionUser): Promise<string | null> {
  return user.sessionId ? sha256Hex(user.sessionId) : null;
}

/** The lock that is on for the browser asking: a closed one first, so two can never open each other. */
export async function browserLockFor(ctx: Ctx, user: SessionUser): Promise<LockRow | null> {
  const cookie = lockCookie(ctx.request);
  const locks = await browserLocks(user.userId, ctx.svc.db, cookie ? await sha256Hex(cookie) : null, await sessionHash(user));
  const now = ctx.now();
  return locks.find((l) => isLocked(l, now)) ?? locks[0] ?? null;
}

/** What a signed message from a device with the lock on needs too, from whichever browser it comes. */
export async function requireDeviceUnlocked(ctx: Ctx, ownerId: string, deviceId: string): Promise<void> {
  const lock = await getLock(ownerId, ctx.svc.db, deviceId);
  if (lock?.enabled && isLocked(lock, ctx.now())) throw deviceLocked();
}

/**
 * The one extra check for a risky step, from a browser whose lock is on: the passkey's answer to a
 * challenge that names this very request. Does nothing where there is no lock.
 */
export async function requireActionCheck(ctx: Ctx, ownerId: string, body: unknown): Promise<void> {
  const lock = ctx.lock;
  if (!lock) return;
  const header = ctx.request.headers.get(CHECK_HEADER);
  if (!header || header.length > 8000 || !/^[A-Za-z0-9_-]+$/.test(header)) throw checkRequired();
  let nonce: unknown;
  let assertion: ReturnType<typeof parseAssertion> = null;
  let challenge: Uint8Array;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64url.decode(header))) as { nonce?: unknown; assertion?: unknown };
    nonce = parsed.nonce;
    assertion = parseAssertion(parsed.assertion);
    if (typeof nonce !== 'string' || !assertion) throw new Error('shape');
    challenge = await actionChallenge({ device_id: lock.device_id, method: ctx.request.method, path: ctx.url.pathname, body, nonce });
  } catch {
    throw checkRequired();
  }
  if (!(await takeNonce(ownerId, ctx.svc.db, nonce, ctx.now()))) throw checkRequired();
  const result = await verifyAssertion(assertion, lock, challenge);
  if (!result.ok) throw checkRequired();
  await setSignCount(ownerId, ctx.svc.db, lock.device_id, result.sign_count);
}

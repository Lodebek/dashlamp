/**
 * Device locks (fingerprint or face unlock): the passkey's public half, when its device was last
 * unlocked and used, the browser it lives in, and one-time challenges. Owner-scoped: ownerId is
 * always $1.
 */
import type { LockNotice, PasskeyKey } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull } from './shared.js';

export interface LockRow extends PasskeyKey {
  device_id: string;
  enabled: boolean;
  idle_seconds: number;
  changed_at: number;
  cookie_hash: string | null;
  unlocked_at: number | null;
  used_at: number | null;
  locked_at: number | null;
}

const COLUMNS = `device_id, enabled, credential_id, public_key, alg, rp_id, origin, sign_count, idle_seconds, changed_at, cookie_hash,
            ${ep('unlocked_at')}, ${ep('used_at')}, ${ep('locked_at')}`;

function normalise(r: LockRow): LockRow {
  return {
    ...r,
    alg: num(r.alg),
    sign_count: num(r.sign_count),
    idle_seconds: num(r.idle_seconds),
    changed_at: num(r.changed_at),
    unlocked_at: numOrNull(r.unlocked_at),
    used_at: numOrNull(r.used_at),
    locked_at: numOrNull(r.locked_at),
  };
}

export async function getLock(ownerId: string, db: Queryable, deviceId: string): Promise<LockRow | null> {
  const { rows } = await db.query<LockRow>(`select ${COLUMNS} from public.device_locks where owner_id = $1 and device_id = $2`, [ownerId, deviceId]);
  return rows[0] ? normalise(rows[0]) : null;
}

/** The locks that are on for this browser: named by its lock cookie, or by its sign-in session. */
export async function browserLocks(ownerId: string, db: Queryable, cookieHash: string | null, sessionHash: string | null): Promise<LockRow[]> {
  const { rows } = await db.query<LockRow>(
    `select ${COLUMNS} from public.device_locks
      where owner_id = $1 and enabled
        and (cookie_hash = $2
             or device_id in (select s.device_id from public.lock_sessions s where s.owner_id = $1 and s.session_hash = $3))
      order by changed_at desc, device_id`,
    [ownerId, cookieHash, sessionHash],
  );
  return rows.map(normalise);
}

/** Turns a lock on (or moves it to a new passkey), unlocked as of now. */
export async function saveLock(
  ownerId: string,
  db: Queryable,
  r: { deviceId: string; key: PasskeyKey; notice: LockNotice; changedAt: number; idleSeconds: number; now: number },
): Promise<void> {
  const k = r.key;
  await db.query(
    `insert into public.device_locks
       (owner_id, device_id, enabled, credential_id, public_key, alg, rp_id, origin, sign_count, notice, changed_at, idle_seconds, unlocked_at, used_at, updated_at)
     values ($1, $2, true, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, to_timestamp($12), to_timestamp($12), to_timestamp($12))
     on conflict (owner_id, device_id) do update set
       enabled = true, credential_id = $3, public_key = $4, alg = $5, rp_id = $6, origin = $7, sign_count = $8, notice = $9::jsonb,
       changed_at = $10, idle_seconds = $11, unlocked_at = to_timestamp($12), used_at = to_timestamp($12), locked_at = null, updated_at = to_timestamp($12)`,
    [ownerId, r.deviceId, k.credential_id, k.public_key, k.alg, k.rp_id, k.origin, k.sign_count, JSON.stringify(r.notice), r.changedAt, r.idleSeconds, r.now],
  );
}

export async function turnLockOff(ownerId: string, db: Queryable, deviceId: string, notice: LockNotice, changedAt: number, now: number): Promise<void> {
  await db.query(
    `update public.device_locks
        set enabled = false, notice = $3::jsonb, changed_at = $4, cookie_hash = null, unlocked_at = null, used_at = null, updated_at = to_timestamp($5)
      where owner_id = $1 and device_id = $2`,
    [ownerId, deviceId, JSON.stringify(notice), changedAt, now],
  );
  await db.query(`delete from public.lock_sessions where owner_id = $1 and device_id = $2`, [ownerId, deviceId]);
}

export async function deleteLock(ownerId: string, db: Queryable, deviceId: string): Promise<void> {
  await db.query(`delete from public.device_locks where owner_id = $1 and device_id = $2`, [ownerId, deviceId]);
}

export async function markUnlocked(ownerId: string, db: Queryable, deviceId: string, signCount: number, now: number): Promise<void> {
  await db.query(
    `update public.device_locks set sign_count = $3, unlocked_at = to_timestamp($4), used_at = to_timestamp($4), locked_at = null
      where owner_id = $1 and device_id = $2`,
    [ownerId, deviceId, signCount, now],
  );
}

export async function setSignCount(ownerId: string, db: Queryable, deviceId: string, signCount: number): Promise<void> {
  await db.query(`update public.device_locks set sign_count = $3 where owner_id = $1 and device_id = $2`, [ownerId, deviceId, signCount]);
}

export async function markUsed(ownerId: string, db: Queryable, deviceId: string, now: number): Promise<void> {
  await db.query(`update public.device_locks set used_at = to_timestamp($3) where owner_id = $1 and device_id = $2`, [ownerId, deviceId, now]);
}

export async function markLocked(ownerId: string, db: Queryable, deviceId: string, now: number): Promise<void> {
  await db.query(
    `update public.device_locks set unlocked_at = null, used_at = null, locked_at = to_timestamp($3) where owner_id = $1 and device_id = $2`,
    [ownerId, deviceId, now],
  );
}

export async function setIdle(ownerId: string, db: Queryable, deviceId: string, idleSeconds: number): Promise<void> {
  await db.query(`update public.device_locks set idle_seconds = $3 where owner_id = $1 and device_id = $2`, [ownerId, deviceId, idleSeconds]);
}

/** Binds this browser (its cookie and its sign-in session) to a device's lock, and to no other. */
export async function bindBrowser(ownerId: string, db: Queryable, deviceId: string, cookieHash: string, sessionHash: string | null): Promise<void> {
  await db.query(`update public.device_locks set cookie_hash = null where owner_id = $1 and cookie_hash = $2 and device_id <> $3`, [ownerId, cookieHash, deviceId]);
  await db.query(`update public.device_locks set cookie_hash = $3 where owner_id = $1 and device_id = $2`, [ownerId, deviceId, cookieHash]);
  if (sessionHash === null) return;
  await db.query(
    `insert into public.lock_sessions (owner_id, session_hash, device_id) values ($1, $2, $3)
     on conflict (owner_id, session_hash) do update set device_id = $3`,
    [ownerId, sessionHash, deviceId],
  );
}

export async function insertNonce(ownerId: string, db: Queryable, nonce: string, expiresAt: number): Promise<void> {
  await db.query(`insert into public.lock_nonces (owner_id, nonce, expires_at) values ($1, $2, to_timestamp($3))`, [ownerId, nonce, expiresAt]);
}

/** Uses a challenge up. False when it was never given out, was used, or has run out. */
export async function takeNonce(ownerId: string, db: Queryable, nonce: string, now: number): Promise<boolean> {
  const { rows } = await db.query<{ nonce: string }>(
    `delete from public.lock_nonces where owner_id = $1 and nonce = $2 and expires_at > to_timestamp($3) returning nonce`,
    [ownerId, nonce, now],
  );
  return rows.length === 1;
}

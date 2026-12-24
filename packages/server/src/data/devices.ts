/** Devices (PCs and phones), pairing approval and API tokens. Owner-scoped: ownerId is always $1. */
import type { PcPublicKeys, PhoneDevicePublic, PublicKeyJwk, ReadingKeyPublic, LockNotice } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull, translating } from './shared.js';

export interface PcRow {
  device_id: string;
  name: string;
  platform: string;
  away: boolean;
  created_at: number;
  last_seen_at: number | null;
  revoked: boolean;
  /** The public halves of the PC's own keys, once it has published them. */
  keys?: PcPublicKeys;
}

interface PhoneRowRaw {
  device_id: string;
  name: string;
  public_key_jwk: PublicKeyJwk;
  fingerprint: string;
  created_at: number;
  revoked: boolean;
  reading_key_jwk?: PublicKeyJwk | null;
  reading_key_issued_at?: number | null;
  reading_key_sig?: string | null;
}

function toPhone(r: PhoneRowRaw): PhoneDevicePublic {
  const phone: PhoneDevicePublic = {
    device_id: r.device_id,
    name: r.name,
    public_key_jwk: r.public_key_jwk,
    fingerprint: r.fingerprint,
    created_at: num(r.created_at),
    revoked: r.revoked,
  };
  // A revoked device's reading key is never passed on: nothing should be sealed for it any more.
  if (!r.revoked && r.reading_key_jwk && r.reading_key_sig && r.reading_key_issued_at !== null && r.reading_key_issued_at !== undefined) {
    phone.reading_key = { reading_key_jwk: r.reading_key_jwk, issued_at: num(r.reading_key_issued_at), signature: r.reading_key_sig };
  }
  return phone;
}

export async function insertPhone(
  ownerId: string,
  db: Queryable,
  p: { name: string; publicKeyJwk: PublicKeyJwk; fingerprint: string; now: number },
): Promise<PhoneDevicePublic> {
  const { rows } = await translating(
    () =>
      db.query<PhoneRowRaw>(
        `insert into public.devices (owner_id, kind, name, public_key_jwk, fingerprint, created_at)
         values ($1, 'phone', $2, $3::jsonb, $4, to_timestamp($5))
         returning id as device_id, name, public_key_jwk, fingerprint, ${ep('created_at')}, false as revoked`,
        [ownerId, p.name, JSON.stringify(p.publicKeyJwk), p.fingerprint, p.now],
      ),
    { devices_owner_fingerprint_live_key: 'duplicate_phone_key' },
  );
  return toPhone(rows[0]!);
}

/** Every phone on the account, revoked ones included, so a PC learns about revocations. */
export async function listPhones(ownerId: string, db: Queryable): Promise<PhoneDevicePublic[]> {
  const { rows } = await db.query<PhoneRowRaw>(
    `select id as device_id, name, public_key_jwk, fingerprint, ${ep('created_at')}, (revoked_at is not null) as revoked,
            reading_key_jwk, ${ep('reading_key_issued_at')}, reading_key_sig
       from public.devices
      where owner_id = $1 and kind = 'phone'
      order by created_at, id`,
    [ownerId],
  );
  const phones = rows.map(toPhone);
  // What each device says about its lock, for the person's PCs to check for themselves.
  const { rows: locks } = await db.query<{ device_id: string; notice: LockNotice }>(
    `select device_id, notice from public.device_locks where owner_id = $1`,
    [ownerId],
  );
  const notices = new Map(locks.map((l) => [l.device_id, l.notice]));
  return phones.map((p) => {
    const lock = notices.get(p.device_id);
    return lock ? { ...p, lock } : p;
  });
}

/**
 * Stores a phone's reading key and the signature that vouches for it, replacing any earlier one.
 * The caller has checked the signature. Returns false when there is no such live phone.
 */
export async function saveReadingKey(
  ownerId: string,
  db: Queryable,
  deviceId: string,
  k: ReadingKeyPublic,
): Promise<boolean> {
  const { rows } = await db.query<{ device_id: string }>(
    `update public.devices
        set reading_key_jwk = $3::jsonb, reading_key_issued_at = to_timestamp($4), reading_key_sig = $5
      where owner_id = $1 and id = $2 and kind = 'phone' and revoked_at is null
      returning id as device_id`,
    [ownerId, deviceId, JSON.stringify(k.reading_key_jwk), k.issued_at, k.signature],
  );
  return rows.length === 1;
}

/**
 * A short mark that changes whenever a phone is added to or revoked from the account: the count of
 * phones, the count revoked and the newest creation time. The PC compares it with the last one it
 * saw and does a full sync when it differs. It carries no key and no name.
 */
export async function phonesMark(ownerId: string, db: Queryable): Promise<string> {
  const { rows } = await db.query<{ n: string | number; r: string | number; newest: string | number | null }>(
    `select count(*) as n, count(revoked_at) as r,
            floor(extract(epoch from greatest(max(created_at),
              (select max(l.updated_at) from public.device_locks l where l.owner_id = $1))))::float8 as newest
       from public.devices
      where owner_id = $1 and kind = 'phone'`,
    [ownerId],
  );
  const row = rows[0];
  return row ? `${Number(row.n)}.${Number(row.r)}.${Number(row.newest ?? 0)}` : '0.0.0';
}

export async function listPcs(ownerId: string, db: Queryable): Promise<PcRow[]> {
  const { rows } = await db.query<PcRow & { pc_keys: PcPublicKeys | null }>(
    `select id as device_id, name, platform, away, ${ep('created_at')}, ${ep('last_seen_at')},
            (revoked_at is not null) as revoked, pc_keys
       from public.devices
      where owner_id = $1 and kind = 'pc'
      order by created_at, id`,
    [ownerId],
  );
  return rows.map(({ pc_keys, ...r }) => ({ ...r, created_at: num(r.created_at), last_seen_at: numOrNull(r.last_seen_at), ...(pc_keys ? { keys: pc_keys } : {}) }));
}

export async function savePcKeys(ownerId: string, db: Queryable, pcId: string, keys: PcPublicKeys): Promise<void> {
  await db.query(`update public.devices set pc_keys = $3::jsonb where owner_id = $1 and id = $2 and kind = 'pc' and revoked_at is null`, [
    ownerId,
    pcId,
    JSON.stringify(keys),
  ]);
}

export interface DeviceRef {
  device_id: string;
  kind: 'pc' | 'phone';
  name: string;
  revoked: boolean;
  public_key_jwk: PublicKeyJwk | null;
}

export async function getDevice(ownerId: string, db: Queryable, deviceId: string): Promise<DeviceRef | null> {
  const { rows } = await db.query<DeviceRef>(
    `select id as device_id, kind, name, (revoked_at is not null) as revoked, public_key_jwk
       from public.devices
      where owner_id = $1 and id = $2`,
    [ownerId, deviceId],
  );
  return rows[0] ?? null;
}

/** Revokes a device and every token tied to it. Returns false when there is no such live device. */
export async function revokeDevice(ownerId: string, db: Queryable, deviceId: string, now: number): Promise<boolean> {
  const { rows } = await db.query<{ device_id: string }>(
    `update public.devices set revoked_at = to_timestamp($3)
      where owner_id = $1 and id = $2 and revoked_at is null
      returning id as device_id`,
    [ownerId, deviceId, now],
  );
  if (!rows[0]) return false;
  await db.query(
    `update public.api_tokens set revoked_at = to_timestamp($3)
      where owner_id = $1 and device_id = $2 and revoked_at is null`,
    [ownerId, deviceId, now],
  );
  return true;
}

/**
 * Gives a live PC a new name, chosen by the person in the web app. Phones, revoked PCs and ids
 * that are not this owner's match nothing and return null, so the caller cannot tell them apart.
 */
export async function renamePc(
  ownerId: string,
  db: Queryable,
  deviceId: string,
  name: string,
): Promise<{ device_id: string; name: string } | null> {
  const { rows } = await db.query<{ device_id: string; name: string }>(
    `update public.devices set name = $3
      where owner_id = $1 and id = $2 and kind = 'pc' and revoked_at is null
      returning id as device_id, name`,
    [ownerId, deviceId, name],
  );
  return rows[0] ?? null;
}

export async function insertPc(
  ownerId: string,
  db: Queryable,
  p: { name: string; platform: string; now: number },
): Promise<string> {
  const { rows } = await db.query<{ device_id: string }>(
    `insert into public.devices (owner_id, kind, name, platform, created_at)
     values ($1, 'pc', $2, $3, to_timestamp($4))
     returning id as device_id`,
    [ownerId, p.name, p.platform, p.now],
  );
  return rows[0]!.device_id;
}

export async function markPcSeen(ownerId: string, db: Queryable, pcId: string, away: boolean, now: number): Promise<void> {
  await db.query(
    `update public.devices set last_seen_at = to_timestamp($4), away = $3
      where owner_id = $1 and id = $2 and kind = 'pc'`,
    [ownerId, pcId, away, now],
  );
}

/** A reply poll also proves the PC is alive; recorded at most every 30 seconds. */
export async function touchPcSeen(ownerId: string, db: Queryable, pcId: string, now: number): Promise<void> {
  await db.query(
    `update public.devices set last_seen_at = to_timestamp($3)
      where owner_id = $1 and id = $2 and kind = 'pc'
        and (last_seen_at is null or last_seen_at < to_timestamp($3) - interval '30 seconds')`,
    [ownerId, pcId, now],
  );
}

/**
 * Gives a pending pairing request to this owner. Only succeeds while nobody has approved it and it
 * has not expired, so of two people racing for one code exactly one wins.
 */
export async function approvePairing(
  ownerId: string,
  db: Queryable,
  p: { pairingId: string; deviceId: string; now: number },
): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `update public.pairing_codes
        set owner_id = $1, device_id = $3, approved_at = to_timestamp($4)
      where id = $2 and owner_id is null and expires_at > to_timestamp($4)
      returning id`,
    [ownerId, p.pairingId, p.deviceId, p.now],
  );
  return rows.length === 1;
}

// ---------------------------------------------------------------------------------------------
// API tokens
// ---------------------------------------------------------------------------------------------

export interface TokenRow {
  token_id: string;
  scope: 'pc' | 'mcp' | 'demo';
  label: string;
  device_id: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
  revoked: boolean;
}

export async function insertToken(
  ownerId: string,
  db: Queryable,
  t: { scope: 'pc' | 'mcp' | 'demo'; keyId: string; tokenHash: string; label: string; deviceId: string | null; now: number; expiresAt: number | null },
): Promise<TokenRow> {
  const { rows } = await translating(
    () =>
      db.query<TokenRow>(
        `insert into public.api_tokens (owner_id, scope, key_id, token_hash, label, device_id, created_at, expires_at)
         values ($1, $2, $3, $4, $5, $6, to_timestamp($7), to_timestamp($8))
         returning id as token_id, scope, label, device_id, ${ep('created_at')}, ${ep('last_used_at')},
                   ${ep('expires_at')}, false as revoked`,
        [ownerId, t.scope, t.keyId, t.tokenHash, t.label, t.deviceId, t.now, t.expiresAt],
      ),
    { api_tokens_key_id_key: 'key_id_collision', api_tokens_token_hash_key: 'key_id_collision' },
  );
  return normaliseToken(rows[0]!);
}

function normaliseToken(r: TokenRow): TokenRow {
  return { ...r, created_at: num(r.created_at), last_used_at: numOrNull(r.last_used_at), expires_at: numOrNull(r.expires_at) };
}

export async function listTokens(ownerId: string, db: Queryable): Promise<TokenRow[]> {
  const { rows } = await db.query<TokenRow>(
    `select id as token_id, scope, label, device_id, ${ep('created_at')}, ${ep('last_used_at')}, ${ep('expires_at')},
            (revoked_at is not null) as revoked
       from public.api_tokens
      where owner_id = $1
      order by created_at desc, id`,
    [ownerId],
  );
  return rows.map(normaliseToken);
}

export async function countLiveTokens(ownerId: string, db: Queryable, scope: 'pc' | 'mcp' | 'demo'): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.api_tokens where owner_id = $1 and scope = $2 and revoked_at is null`,
    [ownerId, scope],
  );
  return num(rows[0]?.n ?? 0);
}

export async function revokeToken(ownerId: string, db: Queryable, tokenId: string, now: number): Promise<boolean> {
  const { rows } = await db.query<{ token_id: string }>(
    `update public.api_tokens set revoked_at = to_timestamp($3)
      where owner_id = $1 and id = $2 and revoked_at is null
      returning id as token_id`,
    [ownerId, tokenId, now],
  );
  return rows.length === 1;
}

export async function tokenExists(ownerId: string, db: Queryable, tokenId: string): Promise<boolean> {
  const { rows } = await db.query(`select 1 as found from public.api_tokens where owner_id = $1 and id = $2`, [ownerId, tokenId]);
  return rows.length === 1;
}

/** Records use at most once a minute, to keep writes off the hot path. */
export async function touchToken(ownerId: string, db: Queryable, tokenId: string, now: number): Promise<void> {
  await db.query(
    `update public.api_tokens set last_used_at = to_timestamp($3)
      where owner_id = $1 and id = $2
        and (last_used_at is null or last_used_at < to_timestamp($3) - interval '60 seconds')`,
    [ownerId, tokenId, now],
  );
}

/**
 * The ONLY statements that run before an owner is known. Each one is narrow:
 *   - token lookup by its hash (after the token's MAC already passed, see src/auth/token.ts);
 *   - the unauthenticated half of pairing, addressed by a hash only the PC can produce.
 * They touch nothing but api_tokens, pairing_codes and the devices row a token or pairing names.
 * Everything else lives in the owner-scoped files next to this one.
 */
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull, translating } from './shared.js';

export interface TokenRecord {
  token_id: string;
  owner_id: string;
  scope: 'pc' | 'mcp' | 'demo';
  key_id: string;
  device_id: string | null;
  expires_at: number | null;
  revoked: boolean;
  device_revoked: boolean;
}

export async function findTokenByHash(db: Queryable, tokenHash: string): Promise<TokenRecord | null> {
  const { rows } = await db.query<TokenRecord>(
    `select t.id as token_id, t.owner_id, t.scope, t.key_id, t.device_id,
            ${ep('t.expires_at')}, (t.revoked_at is not null) as revoked,
            coalesce(d.revoked_at is not null, false) as device_revoked
       from public.api_tokens t
       left join public.devices d on d.owner_id = t.owner_id and d.id = t.device_id
      where t.token_hash = $1`,
    [tokenHash],
  );
  const r = rows[0];
  return r ? { ...r, expires_at: numOrNull(r.expires_at) } : null;
}

export interface NewPairingRequest {
  codeKey: string;
  pollHash: string;
  name: string;
  platform: string;
  now: number;
  expiresAt: number;
}

export async function insertPairingRequest(db: Queryable, p: NewPairingRequest): Promise<void> {
  await translating(
    () =>
      db.query(
        `insert into public.pairing_codes (code_hash, poll_hash, pc_name, pc_platform, created_at, expires_at)
         values ($1, $2, $3, $4, to_timestamp($5), to_timestamp($6))`,
        [p.codeKey, p.pollHash, p.name, p.platform, p.now, p.expiresAt],
      ),
    { pairing_codes_code_hash_key: 'pairing_collision', pairing_codes_poll_hash_key: 'pairing_collision' },
  );
}

export interface PairingRecord {
  pairing_id: string;
  pc_name: string;
  pc_platform: string;
  expires_at: number;
  owner_id: string | null;
  device_id: string | null;
  approved_at: number | null;
  claimed_at: number | null;
  device_revoked: boolean;
}

async function findPairing(db: Queryable, column: 'code_hash' | 'poll_hash', value: string): Promise<PairingRecord | null> {
  const { rows } = await db.query<PairingRecord>(
    `select p.id as pairing_id, p.pc_name, p.pc_platform, ${ep('p.expires_at')}, p.owner_id, p.device_id,
            ${ep('p.approved_at')}, ${ep('p.claimed_at')},
            coalesce(d.revoked_at is not null, false) as device_revoked
       from public.pairing_codes p
       left join public.devices d on d.owner_id = p.owner_id and d.id = p.device_id
      where p.${column} = $1`,
    [value],
  );
  const r = rows[0];
  if (!r) return null;
  return { ...r, expires_at: num(r.expires_at), approved_at: numOrNull(r.approved_at), claimed_at: numOrNull(r.claimed_at) };
}

export function findPairingByCodeKey(db: Queryable, codeKey: string): Promise<PairingRecord | null> {
  return findPairing(db, 'code_hash', codeKey);
}

export function findPairingByPollHash(db: Queryable, pollHash: string): Promise<PairingRecord | null> {
  return findPairing(db, 'poll_hash', pollHash);
}

/** Marks an approved pairing as claimed. Atomic: of two racing claims exactly one gets a row back. */
export async function markPairingClaimed(
  db: Queryable,
  pairingId: string,
  now: number,
): Promise<{ owner_id: string; device_id: string } | null> {
  const { rows } = await db.query<{ owner_id: string; device_id: string }>(
    `update public.pairing_codes
        set claimed_at = to_timestamp($2)
      where id = $1 and approved_at is not null and claimed_at is null
      returning owner_id, device_id`,
    [pairingId, now],
  );
  return rows[0] ?? null;
}

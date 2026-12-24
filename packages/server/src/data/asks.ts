/**
 * Requests to end a device-started session or to show a PC's code, on their way from a device to a
 * PC. Owner-scoped: ownerId is always $1. The server relays; the PC decides.
 */
import { askEnvelope, type AskAck, type AskKind, type SignedAsk } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';

export type AskStatus = 'queued' | 'taken' | 'done' | 'refused' | 'expired';

export interface AskRow {
  request_id: string;
  pc_device_id: string;
  kind: AskKind;
  status: AskStatus;
  reason: string | null;
}

/** False when this account already has a request with that id. */
export async function insertAsk(ownerId: string, db: Queryable, kind: AskKind, signed: SignedAsk, now: number): Promise<boolean> {
  const e = askEnvelope(signed);
  const { rows } = await db.query(
    `insert into public.pc_asks (owner_id, request_id, pc_device_id, device_id, kind, signed, created_at, expires_at)
     values ($1, $2, $3, $4, $5, $6::jsonb, to_timestamp($7), to_timestamp($8))
     on conflict (owner_id, request_id) do nothing
     returning request_id`,
    [ownerId, e.request_id, e.pc_device_id, e.device_id, kind, JSON.stringify(signed), now, e.expires_at],
  );
  return rows.length > 0;
}

export async function countOpenAsks(ownerId: string, db: Queryable, pcId: string, now: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.pc_asks
      where owner_id = $1 and pc_device_id = $2 and status in ('queued', 'taken') and expires_at > to_timestamp($3)`,
    [ownerId, pcId, now],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function getAsk(ownerId: string, db: Queryable, requestId: string, now: number): Promise<AskRow | null> {
  const { rows } = await db.query<AskRow>(
    `select request_id, pc_device_id, kind, reason,
            case when status in ('queued', 'taken') and expires_at <= to_timestamp($3) then 'expired' else status end as status
       from public.pc_asks where owner_id = $1 and request_id = $2`,
    [ownerId, requestId, now],
  );
  return rows[0] ?? null;
}

/** The requests waiting for this PC. Each stays listed until the PC answers it or it expires. */
export async function takeAsksForPc(ownerId: string, db: Queryable, pcId: string, now: number): Promise<SignedAsk[]> {
  const { rows } = await db.query<{ signed: SignedAsk }>(
    `update public.pc_asks set status = 'taken'
      where owner_id = $1 and pc_device_id = $2 and status in ('queued', 'taken') and expires_at > to_timestamp($3)
     returning signed`,
    [ownerId, pcId, now],
  );
  return rows.map((r) => r.signed);
}

/** The PC's answer. Only the PC the request named can answer. */
export async function applyAskAcks(ownerId: string, db: Queryable, pcId: string, acks: readonly AskAck[], now: number): Promise<void> {
  for (const a of acks) {
    await db.query(
      `update public.pc_asks set status = $4, reason = $5, signed = null, settled_at = to_timestamp($6)
        where owner_id = $1 and pc_device_id = $2 and request_id = $3 and status in ('queued', 'taken', 'expired')`,
      [ownerId, pcId, a.request_id, a.result, a.reason ?? null, now],
    );
  }
}

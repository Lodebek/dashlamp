/**
 * Requests to start a session, on their way from a device to a PC, and the sealed lists of the
 * folders PCs offer. Owner-scoped: ownerId is always $1. The server relays; the PC decides.
 */
import type { Sealed, SignedStart, StartAck } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep } from './shared.js';

export type StartStatus = 'queued' | 'taken' | 'started' | 'refused' | 'withdrawn' | 'expired';

export interface StartRow {
  request_id: string;
  pc_device_id: string;
  status: StartStatus;
  reason: string | null;
  session_id: string | null;
  expires_at: number;
}

/** False when this account already has a request with that id. */
export async function insertStart(
  ownerId: string,
  db: Queryable,
  s: { requestId: string; pcId: string; deviceId: string; signed: SignedStart; now: number; expiresAt: number },
): Promise<boolean> {
  const { rows } = await db.query(
    `insert into public.start_requests (owner_id, request_id, pc_device_id, device_id, signed, created_at, expires_at)
     values ($1, $2, $3, $4, $5::jsonb, to_timestamp($6), to_timestamp($7))
     on conflict (owner_id, request_id) do nothing
     returning request_id`,
    [ownerId, s.requestId, s.pcId, s.deviceId, JSON.stringify(s.signed), s.now, s.expiresAt],
  );
  return rows.length > 0;
}

export async function countOpenStarts(ownerId: string, db: Queryable, pcId: string, now: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.start_requests
      where owner_id = $1 and pc_device_id = $2 and status in ('queued', 'taken') and expires_at > to_timestamp($3)`,
    [ownerId, pcId, now],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function getStart(ownerId: string, db: Queryable, requestId: string, now: number): Promise<StartRow | null> {
  const { rows } = await db.query<StartRow>(
    `select request_id, pc_device_id, session_id, reason, ${ep('expires_at')},
            case when status in ('queued', 'taken') and expires_at <= to_timestamp($3) then 'expired' else status end as status
       from public.start_requests where owner_id = $1 and request_id = $2`,
    [ownerId, requestId, now],
  );
  const r = rows[0];
  return r ? { ...r, expires_at: Number(r.expires_at) } : null;
}

/** Takes a request back, only while no PC has taken it: after this, nothing will start. */
export async function withdrawStart(ownerId: string, db: Queryable, requestId: string, now: number): Promise<boolean> {
  const { rows } = await db.query(
    `update public.start_requests set status = 'withdrawn', signed = null, settled_at = to_timestamp($3)
      where owner_id = $1 and request_id = $2 and status = 'queued'
     returning request_id`,
    [ownerId, requestId, now],
  );
  return rows.length > 0;
}

/** The requests waiting for this PC. Each stays listed until the PC answers it or it expires. */
export async function takeStartsForPc(ownerId: string, db: Queryable, pcId: string, now: number): Promise<SignedStart[]> {
  const { rows } = await db.query<{ signed: SignedStart; created_at: number }>(
    `update public.start_requests set status = 'taken'
      where owner_id = $1 and pc_device_id = $2 and status in ('queued', 'taken') and expires_at > to_timestamp($3)
     returning signed, ${ep('created_at')}`,
    [ownerId, pcId, now],
  );
  return rows.sort((a, b) => Number(a.created_at) - Number(b.created_at)).map((r) => r.signed);
}

/** The PC's answer. The words are erased with it. Only the PC the request named can answer. */
export async function applyStartAcks(ownerId: string, db: Queryable, pcId: string, acks: readonly StartAck[], now: number): Promise<void> {
  for (const a of acks) {
    await db.query(
      `update public.start_requests set status = $4, reason = $5, session_id = $6, signed = null, settled_at = to_timestamp($7)
        where owner_id = $1 and pc_device_id = $2 and request_id = $3 and status in ('queued', 'taken', 'expired')`,
      [ownerId, pcId, a.request_id, a.result, a.reason ?? null, a.session_id ?? null, now],
    );
  }
}

export async function saveFolderList(ownerId: string, db: Queryable, pcId: string, sealed: Sealed, now: number): Promise<void> {
  await db.query(
    `insert into public.folder_lists (owner_id, pc_device_id, sealed, uploaded_at) values ($1, $2, $3::jsonb, to_timestamp($4))
     on conflict (owner_id, pc_device_id) do update set sealed = excluded.sealed, uploaded_at = excluded.uploaded_at`,
    [ownerId, pcId, JSON.stringify(sealed), now],
  );
}

export async function deleteFolderList(ownerId: string, db: Queryable, pcId: string): Promise<void> {
  await db.query(`delete from public.folder_lists where owner_id = $1 and pc_device_id = $2`, [ownerId, pcId]);
}

export async function listFolderLists(ownerId: string, db: Queryable): Promise<{ pc_device_id: string; sealed: Sealed }[]> {
  const { rows } = await db.query<{ pc_device_id: string; sealed: Sealed }>(
    `select f.pc_device_id, f.sealed from public.folder_lists f
       join public.devices d on d.owner_id = f.owner_id and d.id = f.pc_device_id
      where f.owner_id = $1 and d.owner_id = $1 and d.revoked_at is null`,
    [ownerId],
  );
  return rows;
}

/**
 * Files a device is adding to a session, as the server relays them: the send (sizes and the sealed
 * signed message), its sealed chunks, and the PC's answer. Owner-scoped: ownerId is always $1.
 *
 * Nothing here can read a name or a byte of a file. The server knows only how big each one is.
 */
import type { DropRequest, Sealed } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { num, numOrNull } from './shared.js';

export type DropStatus = 'uploading' | 'ready' | 'taken' | 'added' | 'refused' | 'withdrawn';

export interface DropRow {
  request_id: string;
  pc_device_id: string;
  session_id: string;
  sizes: number[];
  sealed: Sealed | null;
  status: DropStatus;
  reason: string | null;
  file: number | null;
  held: boolean;
}

/** The send, unless it is older than `keepSeconds`. */
export async function getDrop(ownerId: string, db: Queryable, requestId: string, p: { now: number; keepSeconds: number }): Promise<DropRow | null> {
  const { rows } = await db.query<DropRow>(
    `select request_id, pc_device_id, session_id, sizes, sealed, status, reason, file_index as file, held
       from public.drop_requests
      where owner_id = $1 and request_id = $2 and created_at > to_timestamp($3) - make_interval(secs => $4)`,
    [ownerId, requestId, p.now, p.keepSeconds],
  );
  const r = rows[0];
  return r ? { ...r, file: numOrNull(r.file) } : null;
}

/** Sends not yet finished on this account. */
export async function countOpenDrops(ownerId: string, db: Queryable, p: { now: number; keepSeconds: number }): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.drop_requests
      where owner_id = $1 and status in ('uploading', 'ready', 'taken') and created_at > to_timestamp($2) - make_interval(secs => $3)`,
    [ownerId, p.now, p.keepSeconds],
  );
  return num(rows[0]?.n ?? 0);
}

/** Records a send, or takes a new sealed message for one that is still open or was taken back. */
export async function saveDrop(
  ownerId: string,
  db: Queryable,
  d: { requestId: string; pcId: string; sessionId: string; sizes: number[]; sealed: Sealed; now: number },
): Promise<void> {
  await db.query(
    `insert into public.drop_requests (owner_id, request_id, pc_device_id, session_id, sizes, sealed, created_at)
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, to_timestamp($7))
     on conflict (owner_id, request_id) do update
       set sealed = excluded.sealed, created_at = excluded.created_at,
           status = case when drop_requests.status = 'withdrawn' then 'uploading' else drop_requests.status end`,
    [ownerId, d.requestId, d.pcId, d.sessionId, JSON.stringify(d.sizes), JSON.stringify(d.sealed), d.now],
  );
}

export async function listDropChunks(ownerId: string, db: Queryable, requestId: string): Promise<[number, number][]> {
  const { rows } = await db.query<{ file: number; part: number }>(
    `select file, part from public.drop_chunks where owner_id = $1 and request_id = $2 order by file, part`,
    [ownerId, requestId],
  );
  return rows.map((r) => [num(r.file), num(r.part)]);
}

export async function saveDropChunk(
  ownerId: string,
  db: Queryable,
  c: { requestId: string; file: number; part: number; sealed: Sealed; now: number },
): Promise<void> {
  await db.query(
    `insert into public.drop_chunks (owner_id, request_id, file, part, sealed, bytes, uploaded_at)
     values ($1, $2, $3, $4, $5::jsonb, octet_length($5::text), to_timestamp($6))
     on conflict (owner_id, request_id, file, part) do update
       set sealed = excluded.sealed, bytes = excluded.bytes, uploaded_at = excluded.uploaded_at`,
    [ownerId, c.requestId, c.file, c.part, JSON.stringify(c.sealed), c.now],
  );
}

export async function getDropChunk(ownerId: string, db: Queryable, requestId: string, file: number, part: number, p: { now: number; keepSeconds: number }): Promise<Sealed | null> {
  const { rows } = await db.query<{ sealed: Sealed }>(
    `select sealed from public.drop_chunks
      where owner_id = $1 and request_id = $2 and file = $3 and part = $4 and uploaded_at > to_timestamp($5) - make_interval(secs => $6)`,
    [ownerId, requestId, file, part, p.now, p.keepSeconds],
  );
  return rows[0]?.sealed ?? null;
}

/** Moves a send on, but only from one of the states named. */
export async function setDropStatus(ownerId: string, db: Queryable, requestId: string, from: readonly DropStatus[], to: DropStatus): Promise<void> {
  await db.query(`update public.drop_requests set status = $4 where owner_id = $1 and request_id = $2 and status = any($3::text[])`, [
    ownerId,
    requestId,
    [...from],
    to,
  ]);
}

export async function deleteDropChunks(ownerId: string, db: Queryable, requestId: string): Promise<void> {
  await db.query(`delete from public.drop_chunks where owner_id = $1 and request_id = $2`, [ownerId, requestId]);
}

/** The PC's answer: how it ended. The sealed message and the chunks go. */
export async function finishDrop(
  ownerId: string,
  db: Queryable,
  requestId: string,
  a: { status: 'added' | 'refused'; reason: string | null; file: number | null; held: boolean },
): Promise<void> {
  await deleteDropChunks(ownerId, db, requestId);
  await db.query(
    `update public.drop_requests set status = $3, reason = $4, file_index = $5, held = $6, sealed = null
      where owner_id = $1 and request_id = $2 and status in ('ready', 'taken')`,
    [ownerId, requestId, a.status, a.reason, a.file, a.held],
  );
}

/** Sends complete and waiting for this PC, oldest first. Only for sessions this PC reports. */
export async function listDropRequests(
  ownerId: string,
  db: Queryable,
  pcId: string,
  p: { now: number; keepSeconds: number; limit: number },
): Promise<DropRequest[]> {
  const { rows } = await db.query<DropRequest>(
    `select r.request_id, r.session_id
       from public.drop_requests r
       join public.sessions s on s.owner_id = $1 and s.pc_device_id = $2 and s.session_id = r.session_id
      where r.owner_id = $1 and r.pc_device_id = $2 and r.status in ('ready', 'taken') and r.created_at > to_timestamp($3) - make_interval(secs => $4)
      order by r.created_at, r.request_id
      limit $5`,
    [ownerId, pcId, p.now, p.keepSeconds, p.limit],
  );
  return rows.map((r) => ({ request_id: r.request_id, session_id: r.session_id }));
}

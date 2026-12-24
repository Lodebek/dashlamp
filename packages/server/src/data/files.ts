/**
 * Files a session made, as the server relays them: the sealed list a PC uploads, the requests a
 * device makes for one file by its id, and the sealed chunks the PC sends in answer. Owner-scoped:
 * ownerId is always $1.
 *
 * Nothing here can read a name or a byte of a file. The server knows only how big each one is.
 */
import type { FileRequest, Sealed } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num } from './shared.js';

export type FileRefusal = 'too_much_waiting' | 'gone';

export async function saveMadeList(
  ownerId: string,
  db: Queryable,
  l: { pcId: string; sessionId: string; sealed: Sealed; signature: string | null; now: number },
): Promise<void> {
  await db.query(
    `insert into public.made_lists (owner_id, pc_device_id, session_id, sealed, uploaded_at, pc_signature)
     values ($1, $2, $3, $4::jsonb, to_timestamp($5), $6)
     on conflict (owner_id, session_id) do update
       set pc_device_id = excluded.pc_device_id, sealed = excluded.sealed, uploaded_at = excluded.uploaded_at, pc_signature = excluded.pc_signature`,
    [ownerId, l.pcId, l.sessionId, JSON.stringify(l.sealed), l.now, l.signature],
  );
}

export async function getMadeList(
  ownerId: string,
  db: Queryable,
  sessionId: string,
  p: { now: number; keepSeconds: number },
): Promise<{ sealed: Sealed; uploaded_at: number; signature?: string } | null> {
  const { rows } = await db.query<{ sealed: Sealed; uploaded_at: number; signature: string | null }>(
    `select sealed, ${ep('uploaded_at')}, pc_signature as signature from public.made_lists
      where owner_id = $1 and session_id = $2 and uploaded_at > to_timestamp($3) - make_interval(secs => $4)`,
    [ownerId, sessionId, p.now, p.keepSeconds],
  );
  const r = rows[0];
  return r ? { sealed: r.sealed, uploaded_at: num(r.uploaded_at), ...(r.signature ? { signature: r.signature } : {}) } : null;
}

/** Makes this account's uploads take turns, so two at once cannot both slip under the cap. Call inside a transaction. */
export async function lockFiles(ownerId: string, db: Queryable): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended($1, 42))`, [ownerId]);
}

/** Sealed chunk data this account has waiting (not yet expired). */
export async function waitingBytes(ownerId: string, db: Queryable, p: { now: number; keepSeconds: number }): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select coalesce(sum(bytes), 0)::bigint as n from (
       select bytes from public.file_chunks where owner_id = $1 and uploaded_at > to_timestamp($2) - make_interval(secs => $3)
       union all
       select bytes from public.drop_chunks where owner_id = $1 and uploaded_at > to_timestamp($2) - make_interval(secs => $3)
     ) waiting`,
    [ownerId, p.now, p.keepSeconds],
  );
  return num(rows[0]?.n ?? 0);
}

/** How many file requests are waiting on this account. */
export async function countFileRequests(ownerId: string, db: Queryable, p: { now: number; requestSeconds: number }): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.file_requests
      where owner_id = $1 and active_at > to_timestamp($2) - make_interval(secs => $3)`,
    [ownerId, p.now, p.requestSeconds],
  );
  return num(rows[0]?.n ?? 0);
}

/** A device wants a file: drop any chunks of it (they may be sealed for other devices) and ask the PC. */
export async function askForFile(
  ownerId: string,
  db: Queryable,
  r: { pcId: string; sessionId: string; fileId: string; now: number },
): Promise<void> {
  await deleteFileChunks(ownerId, db, r.sessionId, r.fileId);
  await db.query(
    `insert into public.file_requests (owner_id, pc_device_id, session_id, file_id, requested_at, active_at)
     values ($1, $2, $3, $4, to_timestamp($5), to_timestamp($5))
     on conflict (owner_id, session_id, file_id) do update
       set pc_device_id = excluded.pc_device_id, requested_at = excluded.requested_at, active_at = excluded.active_at, refused = null`,
    [ownerId, r.pcId, r.sessionId, r.fileId, r.now],
  );
}

/** Requests still waiting for this PC, oldest first. Only for sessions this PC reports. */
export async function listFileRequests(
  ownerId: string,
  db: Queryable,
  pcId: string,
  p: { now: number; requestSeconds: number; limit: number },
): Promise<FileRequest[]> {
  const { rows } = await db.query<{ session_id: string; file_id: string; requested_at: number }>(
    `select r.session_id, r.file_id, ${ep('r.requested_at')}
       from public.file_requests r
       join public.sessions s on s.owner_id = $1 and s.pc_device_id = $2 and s.session_id = r.session_id
      where r.owner_id = $1 and r.pc_device_id = $2 and r.refused is null and r.active_at > to_timestamp($3) - make_interval(secs => $4)
      order by r.requested_at, r.file_id
      limit $5`,
    [ownerId, pcId, p.now, p.requestSeconds, p.limit],
  );
  return rows.map((r) => ({ session_id: r.session_id, file_id: r.file_id, requested_at: num(r.requested_at) }));
}

export async function getFileRequest(
  ownerId: string,
  db: Queryable,
  sessionId: string,
  fileId: string,
  p: { now: number; requestSeconds: number },
): Promise<{ pc_device_id: string; refused: FileRefusal | null } | null> {
  const { rows } = await db.query<{ pc_device_id: string; refused: FileRefusal | null }>(
    `select pc_device_id, refused from public.file_requests
      where owner_id = $1 and session_id = $2 and file_id = $3 and active_at > to_timestamp($4) - make_interval(secs => $5)`,
    [ownerId, sessionId, fileId, p.now, p.requestSeconds],
  );
  return rows[0] ?? null;
}

/** The request will not be answered; whatever had arrived of the file goes. */
export async function refuseFileRequest(
  ownerId: string,
  db: Queryable,
  sessionId: string,
  fileId: string,
  p: { refused: FileRefusal; now: number },
): Promise<void> {
  await deleteFileChunks(ownerId, db, sessionId, fileId);
  await db.query(
    `update public.file_requests set refused = $4, active_at = to_timestamp($5) where owner_id = $1 and session_id = $2 and file_id = $3`,
    [ownerId, sessionId, fileId, p.refused, p.now],
  );
}

export async function deleteFileChunks(ownerId: string, db: Queryable, sessionId: string, fileId: string): Promise<void> {
  await db.query(`delete from public.file_chunks where owner_id = $1 and session_id = $2 and file_id = $3`, [ownerId, sessionId, fileId]);
}

/** Stores one chunk and says how many of the file's chunks are now here. The request goes once all are. */
export async function saveFileChunk(
  ownerId: string,
  db: Queryable,
  c: { pcId: string; sessionId: string; fileId: string; part: number; parts: number; size: number; sealed: Sealed; now: number },
): Promise<number> {
  // Chunks of another version of the file (it changed while being sent again) cannot be mixed in.
  await db.query(
    `delete from public.file_chunks where owner_id = $1 and session_id = $2 and file_id = $3 and (parts <> $4 or size <> $5)`,
    [ownerId, c.sessionId, c.fileId, c.parts, c.size],
  );
  await db.query(
    `insert into public.file_chunks (owner_id, pc_device_id, session_id, file_id, part, parts, size, sealed, bytes, uploaded_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, octet_length($8::text), to_timestamp($9))
     on conflict (owner_id, session_id, file_id, part) do update
       set pc_device_id = excluded.pc_device_id, sealed = excluded.sealed, bytes = excluded.bytes, uploaded_at = excluded.uploaded_at`,
    [ownerId, c.pcId, c.sessionId, c.fileId, c.part, c.parts, c.size, JSON.stringify(c.sealed), c.now],
  );
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.file_chunks where owner_id = $1 and session_id = $2 and file_id = $3`,
    [ownerId, c.sessionId, c.fileId],
  );
  const have = num(rows[0]?.n ?? 0);
  if (have >= c.parts) {
    await db.query(`delete from public.file_requests where owner_id = $1 and session_id = $2 and file_id = $3`, [ownerId, c.sessionId, c.fileId]);
  } else {
    await db.query(`update public.file_requests set active_at = to_timestamp($4) where owner_id = $1 and session_id = $2 and file_id = $3`, [
      ownerId,
      c.sessionId,
      c.fileId,
      c.now,
    ]);
  }
  return have;
}

/** How much of a file has arrived and is still kept. */
export async function fileProgress(
  ownerId: string,
  db: Queryable,
  sessionId: string,
  fileId: string,
  p: { now: number; keepSeconds: number },
): Promise<{ parts: number; size: number; have: number }> {
  const { rows } = await db.query<{ parts: number | null; size: number | null; have: number }>(
    `select max(parts) as parts, max(size) as size, count(*)::int as have from public.file_chunks
      where owner_id = $1 and session_id = $2 and file_id = $3 and uploaded_at > to_timestamp($4) - make_interval(secs => $5)`,
    [ownerId, sessionId, fileId, p.now, p.keepSeconds],
  );
  const r = rows[0];
  return { parts: num(r?.parts ?? 0), size: num(r?.size ?? 0), have: num(r?.have ?? 0) };
}

export async function getFileChunk(
  ownerId: string,
  db: Queryable,
  sessionId: string,
  fileId: string,
  p: { part: number; now: number; keepSeconds: number },
): Promise<{ sealed: Sealed; part: number; parts: number; size: number } | null> {
  const { rows } = await db.query<{ sealed: Sealed; part: number; parts: number; size: number }>(
    `select sealed, part, parts, size from public.file_chunks
      where owner_id = $1 and session_id = $2 and file_id = $3 and part = $4 and uploaded_at > to_timestamp($5) - make_interval(secs => $6)`,
    [ownerId, sessionId, fileId, p.part, p.now, p.keepSeconds],
  );
  const r = rows[0];
  return r ? { sealed: r.sealed, part: num(r.part), parts: num(r.parts), size: num(r.size) } : null;
}

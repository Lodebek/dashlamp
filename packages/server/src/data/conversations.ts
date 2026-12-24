/**
 * Reading a session's conversation from a phone: the requests a phone makes, and the sealed pages
 * a PC uploads in answer. Owner-scoped: ownerId is always $1.
 *
 * Nothing here can read a page. The server stores the sealed object the PC made and hands it back
 * as it is; only the person's own devices hold a key that opens it.
 */
import type { ConversationRequest, Sealed } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num } from './shared.js';

/**
 * The PC a session runs on, when the session is this owner's and that PC is live. Null for a
 * session that is not theirs, does not exist, or belongs to a removed PC, so the caller cannot
 * tell these apart.
 */
export async function livePcOfSession(ownerId: string, db: Queryable, sessionId: string): Promise<string | null> {
  const { rows } = await db.query<{ pc_device_id: string }>(
    `select s.pc_device_id
       from public.sessions s
       join public.devices d on d.owner_id = $1 and d.id = s.pc_device_id and d.revoked_at is null
      where s.owner_id = $1 and s.session_id = $2
      limit 1`,
    [ownerId, sessionId],
  );
  return rows[0]?.pc_device_id ?? null;
}

/** True when this PC reports this session (the owner's, on this PC). */
export async function pcHasSession(ownerId: string, db: Queryable, pcId: string, sessionId: string): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 as found from public.sessions where owner_id = $1 and pc_device_id = $2 and session_id = $3`,
    [ownerId, pcId, sessionId],
  );
  return rows.length === 1;
}

/** Records that a phone wants this session's conversation, replacing any request already waiting. */
export async function saveConversationRequest(
  ownerId: string,
  db: Queryable,
  r: { pcId: string; sessionId: string; before: number | null; now: number },
): Promise<{ requested_at: number; seq: number }> {
  const { rows } = await db.query<{ requested_at: number; seq: number }>(
    `insert into public.conversation_requests (owner_id, pc_device_id, session_id, "before", requested_at)
     values ($1, $2, $3, $4::integer, to_timestamp($5))
     on conflict (owner_id, session_id) do update
       set pc_device_id = excluded.pc_device_id, "before" = excluded."before", requested_at = excluded.requested_at, seq = excluded.seq
     returning ${ep('requested_at')}, seq`,
    [ownerId, r.pcId, r.sessionId, r.before, r.now],
  );
  return { requested_at: num(rows[0]!.requested_at), seq: num(rows[0]!.seq) };
}

export interface StoredPage {
  first: number;
  total: number;
  sealed: Sealed;
  uploaded_at: number;
  /** The PC's signature over the page; absent from a PC program that does not sign. */
  signature?: string;
  /** The number of the request this page answers; absent from a PC program that does not say. */
  answers?: number;
}

/** The pages kept for a session that are newer than `keepSeconds`, first turn first, and whether a request is still waiting. */
export async function listConversation(
  ownerId: string,
  db: Queryable,
  sessionId: string,
  p: { now: number; keepSeconds: number; requestSeconds: number },
): Promise<{ pages: StoredPage[]; pending: boolean }> {
  const { rows } = await db.query<StoredPage>(
    `select first, total, sealed, ${ep('uploaded_at')}, pc_signature as signature, answers
       from public.conversation_pages
      where owner_id = $1 and session_id = $2 and uploaded_at > to_timestamp($3) - make_interval(secs => $4)
      order by first`,
    [ownerId, sessionId, p.now, p.keepSeconds],
  );
  const waiting = await db.query(
    `select 1 as found from public.conversation_requests
      where owner_id = $1 and session_id = $2 and requested_at > to_timestamp($3) - make_interval(secs => $4)`,
    [ownerId, sessionId, p.now, p.requestSeconds],
  );
  return { pages: rows.map(({ signature, answers, ...r }) => ({ ...r, first: num(r.first), total: num(r.total), uploaded_at: num(r.uploaded_at), ...(signature ? { signature } : {}), ...(answers != null ? { answers: num(answers) } : {}) })), pending: waiting.rows.length === 1 };
}

/** Requests still waiting for this PC, oldest first. Only for sessions this PC reports. */
export async function listConversationRequests(
  ownerId: string,
  db: Queryable,
  pcId: string,
  p: { now: number; requestSeconds: number; limit: number },
): Promise<ConversationRequest[]> {
  const { rows } = await db.query<{ session_id: string; before: number | null; requested_at: number; seq: number }>(
    `select r.session_id, r."before" as before, ${ep('r.requested_at')}, r.seq
       from public.conversation_requests r
       join public.sessions s on s.owner_id = $1 and s.pc_device_id = $2 and s.session_id = r.session_id
      where r.owner_id = $1 and r.pc_device_id = $2 and r.requested_at > to_timestamp($3) - make_interval(secs => $4)
      order by r.requested_at, r.session_id
      limit $5`,
    [ownerId, pcId, p.now, p.requestSeconds, p.limit],
  );
  return rows.map((r) => ({ session_id: r.session_id, before: r.before === null ? null : num(r.before), requested_at: num(r.requested_at), seq: num(r.seq) }));
}

/** How many of these ids are live phones or browsers of this owner. */
export async function countLiveSigners(ownerId: string, db: Queryable, deviceIds: readonly string[]): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.devices
      where owner_id = $1 and kind = 'phone' and revoked_at is null and id::text = any($2::text[])`,
    [ownerId, [...deviceIds]],
  );
  return num(rows[0]?.n ?? 0);
}

/** This PC will send no page: its waiting request for the session is dropped, so it is no longer "pending". */
export async function dropConversationRequest(ownerId: string, db: Queryable, r: { pcId: string; sessionId: string; answers: number | null }): Promise<void> {
  await db.query(
    `delete from public.conversation_requests
      where owner_id = $1 and pc_device_id = $2 and session_id = $3 and ($4::bigint is null or seq <= $4::bigint)`,
    [ownerId, r.pcId, r.sessionId, r.answers],
  );
}

/**
 * Stores a sealed page, replacing the one with the same first turn, then keeps only the `keep`
 * most recently uploaded pages of the session and drops the request the page answers.
 */
export async function savePage(
  ownerId: string,
  db: Queryable,
  g: { pcId: string; sessionId: string; first: number; total: number; sealed: Sealed; signature: string | null; answers: number | null; now: number; keep: number },
): Promise<void> {
  await db.query(
    `insert into public.conversation_pages (owner_id, pc_device_id, session_id, first, total, sealed, uploaded_at, pc_signature, answers)
     values ($1, $2, $3, $4, $5, $6::jsonb, to_timestamp($7), $8, $9::bigint)
     on conflict (owner_id, session_id, first) do update
       set pc_device_id = excluded.pc_device_id, total = excluded.total, sealed = excluded.sealed, uploaded_at = excluded.uploaded_at, pc_signature = excluded.pc_signature, answers = excluded.answers`,
    [ownerId, g.pcId, g.sessionId, g.first, g.total, JSON.stringify(g.sealed), g.now, g.signature, g.answers],
  );
  await db.query(
    `delete from public.conversation_pages
      where owner_id = $1 and session_id = $2
        and first not in (select p.first from public.conversation_pages p
                           where p.owner_id = $1 and p.session_id = $2
                           order by p.uploaded_at desc, p.first limit $3)`,
    [ownerId, g.sessionId, g.keep],
  );
  // A request made after the one this page answers stays, so it gets a page of its own.
  await db.query(`delete from public.conversation_requests where owner_id = $1 and session_id = $2 and ($3::bigint is null or seq <= $3::bigint)`, [
    ownerId,
    g.sessionId,
    g.answers,
  ]);
}

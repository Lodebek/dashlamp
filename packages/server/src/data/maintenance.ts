/**
 * Housekeeping that is about time, not about any one person: wiping relayed replies nobody
 * collected, dropping old closed waits and finished pairing requests, and clearing sealed
 * conversation pages and requests that are old or whose session is gone. Runs opportunistically
 * (the hosted platform has no scheduled functions), at most every few minutes per server instance.
 * These statements never return rows to a caller.
 */
import { CONVERSATION_PAGE_KEEP_SECONDS, CONVERSATION_REQUEST_SECONDS } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { HELD_REPLY_SECONDS } from './replies.js';

/**
 * A queued reply past its expiry loses its payload and becomes "expired", except one the PC is
 * holding for a session that is still working.
 */
export async function wipeExpiredReplies(db: Queryable, now: number): Promise<void> {
  await db.query(
    `update public.pending_replies r
        set status = 'expired', signed = null, settled_at = to_timestamp($1)
      where r.status = 'queued' and r.expires_at <= to_timestamp($1)
        and not (r.created_at > to_timestamp($2) and exists (
          select 1 from public.sessions s
           where s.owner_id = r.owner_id and s.pc_device_id = r.pc_device_id and s.session_id = r.session_id and s.status = 'WORKING'))`,
    [now, now - HELD_REPLY_SECONDS],
  );
}

/** Closed waits are kept a day so a late reply can be told the session moved on. */
export async function purgeOldClosedWaits(db: Queryable, now: number): Promise<void> {
  await db.query(`delete from public.waits where closed_at < to_timestamp($1) - interval '1 day'`, [now]);
}

/** Removes pairing requests nobody approved, and finished ones, once they are an hour past expiry. */
export async function deleteStalePairings(db: Queryable, now: number): Promise<void> {
  await db.query(
    `delete from public.pairing_codes
      where expires_at < to_timestamp($1) - interval '1 hour'
        and (owner_id is null or claimed_at is not null)`,
    [now],
  );
}

/**
 * Sealed conversation pages are kept for an hour and requests wait two minutes for their PC; both
 * also go once their session is no longer listed by its PC (a sync that drops a session deletes it).
 */
export async function deleteStaleConversations(db: Queryable, now: number): Promise<void> {
  await db.query(
    `delete from public.conversation_pages
      where uploaded_at < to_timestamp($1) - make_interval(secs => $2)
         or not exists (select 1 from public.sessions s where s.owner_id = conversation_pages.owner_id and s.session_id = conversation_pages.session_id)`,
    [now, CONVERSATION_PAGE_KEEP_SECONDS],
  );
  await db.query(
    `delete from public.conversation_requests
      where requested_at < to_timestamp($1) - make_interval(secs => $2)
         or not exists (select 1 from public.sessions s where s.owner_id = conversation_requests.owner_id and s.session_id = conversation_requests.session_id)`,
    [now, CONVERSATION_REQUEST_SECONDS],
  );
}

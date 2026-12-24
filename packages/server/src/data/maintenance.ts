/**
 * Housekeeping that is about time, not about any one person: wiping relayed replies nobody
 * collected, dropping old closed waits and finished pairing requests, and clearing sealed
 * conversation pages and requests that are old or whose session is gone. Runs opportunistically
 * (the hosted platform has no scheduled functions), at most every few minutes per server instance.
 * These statements never return rows to a caller.
 */
import { CONVERSATION_PAGE_KEEP_SECONDS, CONVERSATION_REQUEST_SECONDS, FILE_KEEP_SECONDS, FILE_REQUEST_SECONDS } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { BROWSER_TAB_KEEP_SECONDS } from './browser-tabs.js';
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

/**
 * Sealed lists and chunks of made files are kept for an hour, a request for a file for two minutes
 * after it was made or last fed; all go once their session is no longer listed by its PC.
 */
export async function deleteStaleFiles(db: Queryable, now: number): Promise<void> {
  await db.query(
    `delete from public.made_lists
      where uploaded_at < to_timestamp($1) - make_interval(secs => $2)
         or not exists (select 1 from public.sessions s where s.owner_id = made_lists.owner_id and s.session_id = made_lists.session_id)`,
    [now, FILE_KEEP_SECONDS],
  );
  await db.query(
    `delete from public.file_chunks
      where uploaded_at < to_timestamp($1) - make_interval(secs => $2)
         or not exists (select 1 from public.sessions s where s.owner_id = file_chunks.owner_id and s.session_id = file_chunks.session_id)`,
    [now, FILE_KEEP_SECONDS],
  );
  await db.query(
    `delete from public.file_requests
      where active_at < to_timestamp($1) - make_interval(secs => $2)
         or not exists (select 1 from public.sessions s where s.owner_id = file_requests.owner_id and s.session_id = file_requests.session_id)`,
    [now, FILE_REQUEST_SECONDS],
  );
}

/** Sends of added files and their sealed chunks are kept an hour, and go with their session. */
export async function deleteStaleDrops(db: Queryable, now: number): Promise<void> {
  await db.query(
    `delete from public.drop_chunks where uploaded_at < to_timestamp($1) - make_interval(secs => $2)`,
    [now, FILE_KEEP_SECONDS],
  );
  await db.query(
    `delete from public.drop_requests
      where created_at < to_timestamp($1) - make_interval(secs => $2)
         or not exists (select 1 from public.sessions s where s.owner_id = drop_requests.owner_id and s.session_id = drop_requests.session_id)`,
    [now, FILE_KEEP_SECONDS],
  );
}

/** A browser that stopped reporting is closed, or has had the extension removed: its chat tabs go. */
export async function deleteStaleBrowserTabs(db: Queryable, now: number): Promise<void> {
  await db.query(`delete from public.browser_tabs where synced_at < to_timestamp($1)`, [now - BROWSER_TAB_KEEP_SECONDS]);
}

/**
 * A request to start a session loses the person's words once it has expired unanswered, and the
 * row (how it ended) is removed after a day.
 */
export async function deleteStaleStarts(db: Queryable, now: number): Promise<void> {
  await db.query(
    `update public.start_requests set status = 'expired', signed = null, settled_at = to_timestamp($1)
      where status in ('queued', 'taken') and expires_at <= to_timestamp($1)`,
    [now],
  );
  await db.query(`delete from public.start_requests where created_at < to_timestamp($1) - interval '1 day'`, [now]);
}

/** Requests to end a session or show a code: unanswered ones expire, and the row is removed after a day. */
export async function deleteStaleLockNonces(db: Queryable, now: number): Promise<void> {
  await db.query(`delete from public.lock_nonces where expires_at <= to_timestamp($1)`, [now]);
}

export async function deleteStaleAsks(db: Queryable, now: number): Promise<void> {
  await db.query(
    `update public.pc_asks set status = 'expired', signed = null, settled_at = to_timestamp($1)
      where status in ('queued', 'taken') and expires_at <= to_timestamp($1)`,
    [now],
  );
  await db.query(`delete from public.pc_asks where created_at < to_timestamp($1) - interval '1 day'`, [now]);
}

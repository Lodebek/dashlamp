/**
 * Projects, sessions and waits: the PC's picture of what is running and what is waiting.
 * Owner-scoped: ownerId is always $1.
 */
import type { AdapterId, SessionStatus, WaitKind } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull } from './shared.js';

/** Makes sure a project row exists for every slug; returns nothing (callers join by slug). */
export async function ensureProjects(ownerId: string, db: Queryable, slugs: readonly string[]): Promise<void> {
  if (slugs.length === 0) return;
  await db.query(
    `insert into public.projects (owner_id, slug, name)
     select $1, s.slug, s.slug from unnest($2::text[]) as s(slug)
     on conflict (owner_id, slug) do nothing`,
    [ownerId, [...new Set(slugs)]],
  );
}

export async function projectIdForSlug(ownerId: string, db: Queryable, slug: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(`select id from public.projects where owner_id = $1 and slug = $2`, [ownerId, slug]);
  return rows[0]?.id ?? null;
}

export async function sessionStatus(ownerId: string, db: Queryable, pcId: string, sessionId: string): Promise<string | null> {
  const { rows } = await db.query<{ status: string }>(
    `select status from public.sessions where owner_id = $1 and pc_device_id = $2 and session_id = $3`,
    [ownerId, pcId, sessionId],
  );
  return rows[0]?.status ?? null;
}

export interface SessionWrite {
  session_id: string;
  project_slug: string;
  adapter: AdapterId;
  title: string;
  status: Exclude<SessionStatus, 'UNRESPONSIVE'>;
  current_task: string | null;
  last_event_seq: number;
  updated_at: number;
  /** Attention fields. `reports_unread` is false for a PC program that does not send them. */
  reports_unread: boolean;
  finished_at: number | null;
  unread_since: number | null;
  failed: boolean;
  ran_seconds: number | null;
  ready: boolean;
  can_end: boolean;
  no_reply: string | null;
}

/**
 * Replaces everything held for this PC with `sessions`: rows not in the list are deleted, the rest
 * are inserted or updated. Call inside a transaction together with replaceWaits.
 */
export async function replaceSessions(
  ownerId: string,
  db: Queryable,
  pcId: string,
  sessions: readonly SessionWrite[],
  now: number,
): Promise<void> {
  await db.query(
    `delete from public.sessions
      where owner_id = $1 and pc_device_id = $2 and not (session_id = any($3::uuid[]))`,
    [ownerId, pcId, sessions.map((s) => s.session_id)],
  );
  await upsertSessions(ownerId, db, pcId, sessions, now);
}

/** Adds or updates these sessions of a PC and leaves every other one as it is. */
export async function upsertSessions(
  ownerId: string,
  db: Queryable,
  pcId: string,
  sessions: readonly SessionWrite[],
  now: number,
): Promise<void> {
  if (sessions.length === 0) return;
  await ensureProjects(ownerId, db, sessions.map((s) => s.project_slug));
  await db.query(
    `insert into public.sessions as cur
       (owner_id, pc_device_id, session_id, project_id, adapter, title, status, current_task, last_event_seq, updated_at, synced_at,
        reports_unread, finished_at, unread_since, failed, ran_seconds, ready, can_end, no_reply)
     select $1, $2, s.session_id, p.id, s.adapter, s.title, s.status, s.current_task, s.last_event_seq,
            to_timestamp(s.updated_at), to_timestamp($4),
            s.reports_unread, to_timestamp(s.finished_at), to_timestamp(s.unread_since), s.failed, s.ran_seconds, s.ready, s.can_end, s.no_reply
       from jsonb_to_recordset($3::jsonb) as s(session_id uuid, project_slug text, adapter text, title text, status text,
                                               current_task text, last_event_seq bigint, updated_at float8,
                                               reports_unread boolean, finished_at float8, unread_since float8,
                                               failed boolean, ran_seconds integer, ready boolean, can_end boolean, no_reply text)
       join public.projects p on p.owner_id = $1 and p.slug = s.project_slug
     on conflict (owner_id, pc_device_id, session_id) do update
       set project_id = excluded.project_id, adapter = excluded.adapter, title = excluded.title,
           status = excluded.status, current_task = excluded.current_task, last_event_seq = excluded.last_event_seq,
           updated_at = excluded.updated_at, synced_at = excluded.synced_at,
           reports_unread = excluded.reports_unread, finished_at = excluded.finished_at, failed = excluded.failed,
           ran_seconds = excluded.ran_seconds, ready = excluded.ready, can_end = excluded.can_end, no_reply = excluded.no_reply,
           -- A phone's read or unread that the PC has been told of, or not yet, outranks the PC's own picture of
           -- that same finish for a minute, so the page does not flip back while the PC catches up.
           unread_since = case
             when cur.mark_id is not null
              and cur.mark_finished_at is not distinct from excluded.finished_at
              and (cur.mark_delivered_at is null or cur.mark_delivered_at > to_timestamp($4) - interval '60 seconds')
             then cur.unread_since
             else excluded.unread_since end`,
    [ownerId, pcId, JSON.stringify(sessions), now],
  );
}

export interface WaitWrite {
  wait_event_id: string;
  session_id: string;
  kind: WaitKind;
  answerable: boolean;
  assistant_excerpt: string;
  detail_json: string;
  redactions: string[];
  incomplete: boolean;
  opened_at: number;
}

/** A wait that this sync closed, and whether the phones had been told about it. */
export interface ClosedWait {
  wait_event_id: string;
  session_id: string;
  notified: boolean;
}

/**
 * Replaces this PC's open waits with `waits`. Waits that are no longer listed are closed and their
 * text wiped in the same statement (a CHECK constraint makes "closed" and "wiped" one fact).
 * Returns the waits it closed.
 */
export async function replaceWaits(
  ownerId: string,
  db: Queryable,
  pcId: string,
  waits: readonly WaitWrite[],
  now: number,
  /** Only the waits of these sessions may be closed; null for all of this PC's. */
  onlySessions: readonly string[] | null = null,
): Promise<ClosedWait[]> {
  const { rows: closed } = await db.query<ClosedWait>(
    `update public.waits
        set closed_at = to_timestamp($4), assistant_excerpt = '', detail_json = '{}'
      where owner_id = $1 and pc_device_id = $2 and closed_at is null and not (wait_event_id = any($3::uuid[]))
        and ($5::uuid[] is null or session_id = any($5::uuid[]))
      returning wait_event_id, session_id, (notified_at is not null) as notified`,
    [ownerId, pcId, waits.map((w) => w.wait_event_id), now, onlySessions],
  );
  if (waits.length === 0) return closed;
  await db.query(
    `insert into public.waits
       (owner_id, pc_device_id, wait_event_id, session_id, kind, answerable, assistant_excerpt, detail_json, redactions,
        incomplete, opened_at, closed_at)
     select $1, $2, w.wait_event_id, w.session_id, w.kind, w.answerable, w.assistant_excerpt, w.detail_json,
            array(select jsonb_array_elements_text(w.redactions)), w.incomplete, to_timestamp(w.opened_at), null
       from jsonb_to_recordset($3::jsonb) as w(wait_event_id uuid, session_id uuid, kind text, answerable boolean,
                                               assistant_excerpt text, detail_json text, redactions jsonb,
                                               incomplete boolean, opened_at float8)
     on conflict (owner_id, pc_device_id, wait_event_id) do update
       set session_id = excluded.session_id, kind = excluded.kind, answerable = excluded.answerable,
           assistant_excerpt = excluded.assistant_excerpt, detail_json = excluded.detail_json,
           redactions = excluded.redactions, incomplete = excluded.incomplete, opened_at = excluded.opened_at,
           closed_at = null`,
    [ownerId, pcId, JSON.stringify(waits)],
  );
  return closed;
}

export interface SessionRow {
  pc_device_id: string;
  session_id: string;
  project_slug: string;
  adapter: AdapterId;
  title: string;
  status: Exclude<SessionStatus, 'UNRESPONSIVE'>;
  current_task: string | null;
  last_event_seq: number;
  updated_at: number;
  synced_at: number;
  reports_unread: boolean;
  finished_at: number | null;
  unread_since: number | null;
  failed: boolean;
  ran_seconds: number | null;
  ready: boolean;
  can_end: boolean;
  no_reply: string | null;
}

export async function listSessions(ownerId: string, db: Queryable): Promise<SessionRow[]> {
  const { rows } = await db.query<SessionRow>(
    `select s.pc_device_id, s.session_id, p.slug as project_slug, s.adapter, s.title, s.status, s.current_task,
            s.last_event_seq::float8 as last_event_seq, ${ep('s.updated_at')}, ${ep('s.synced_at')},
            s.reports_unread, ${ep('s.finished_at')}, ${ep('s.unread_since')}, s.failed, s.ran_seconds, s.ready, s.can_end, s.no_reply
       from public.sessions s
       join public.projects p on p.owner_id = $1 and p.id = s.project_id
      where s.owner_id = $1
      order by s.updated_at desc, s.session_id`,
    [ownerId],
  );
  return rows.map((r) => ({
    ...r,
    last_event_seq: num(r.last_event_seq),
    updated_at: num(r.updated_at),
    synced_at: num(r.synced_at),
    finished_at: numOrNull(r.finished_at),
    unread_since: numOrNull(r.unread_since),
  }));
}

export type MarkResult = { ok: true; unread_since: number | null } | { ok: false; reason: 'not_found' | 'finish_moved_on' | 'not_markable' };

/**
 * A phone marks a finish read or unread. Only an idle session that reports read state and whose
 * latest finish is the one named; a session that needs the person or is working is refused. The row
 * changes at once (so every page agrees) and the request is kept for the PC's next sync.
 */
export async function markSessionRead(
  ownerId: string,
  db: Queryable,
  s: { sessionId: string; finishedAt: number; read: boolean; markId: string; now: number },
): Promise<MarkResult> {
  const { rows: found } = await db.query<{ status: string; reports_unread: boolean; finished_at: number | null }>(
    `select status, reports_unread, ${ep('finished_at')} from public.sessions where owner_id = $1 and session_id = $2 limit 1`,
    [ownerId, s.sessionId],
  );
  const row = found[0];
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'IDLE' || !row.reports_unread || row.finished_at === null) return { ok: false, reason: 'not_markable' };
  if (num(row.finished_at) !== s.finishedAt) return { ok: false, reason: 'finish_moved_on' };
  const { rows } = await db.query<{ unread_since: number | null }>(
    `update public.sessions
        set unread_since = case when $4::boolean then null else finished_at end,
            mark_id = $5, mark_action = case when $4::boolean then 'read' else 'unread' end,
            mark_finished_at = finished_at, mark_requested_at = to_timestamp($6), mark_delivered_at = null
      where owner_id = $1 and session_id = $2 and status = 'IDLE' and reports_unread and finished_at = to_timestamp($3)
      returning ${ep('unread_since')}`,
    [ownerId, s.sessionId, s.finishedAt, s.read, s.markId, s.now],
  );
  if (rows.length === 0) return { ok: false, reason: 'finish_moved_on' };
  return { ok: true, unread_since: numOrNull(rows[0]!.unread_since) };
}

/** Marks every unread finished or failed session read (never one that needs the person). Returns how many. */
export async function markAllSessionsRead(ownerId: string, db: Queryable, now: number): Promise<number> {
  const { rows } = await db.query<{ session_id: string }>(
    `update public.sessions
        set unread_since = null, mark_id = gen_random_uuid(), mark_action = 'read', mark_finished_at = finished_at,
            mark_requested_at = to_timestamp($2), mark_delivered_at = null
      where owner_id = $1 and status = 'IDLE' and reports_unread and unread_since is not null
      returning session_id`,
    [ownerId, now],
  );
  return rows.length;
}

export interface ReadMarkRow {
  mark_id: string;
  session_id: string;
  action: 'read' | 'unread';
  finished_at: number;
}

/**
 * The marks this PC has not outlived: for its sessions, whose finish is still the one named, asked
 * for less than `maxAge` seconds ago. Notes the first delivery time (it bounds how long the phone's
 * word outranks the PC's picture; see replaceSessions).
 */
export async function listReadMarksForPc(ownerId: string, db: Queryable, pcId: string, now: number, maxAge: number, limit: number): Promise<ReadMarkRow[]> {
  const { rows } = await db.query<ReadMarkRow>(
    `update public.sessions
        set mark_delivered_at = coalesce(mark_delivered_at, to_timestamp($3))
      where owner_id = $1 and pc_device_id = $2 and mark_id is not null and mark_finished_at is not distinct from finished_at
        and mark_requested_at > to_timestamp($3) - make_interval(secs => $4)
        and session_id in (select session_id from public.sessions where owner_id = $1 and pc_device_id = $2 and mark_id is not null
                            order by mark_requested_at limit $5)
      returning mark_id, session_id, mark_action as action, ${ep('mark_finished_at', 'finished_at')}`,
    [ownerId, pcId, now, maxAge, limit],
  );
  return rows.map((r) => ({ ...r, finished_at: num(r.finished_at) }));
}

export interface WaitRow {
  pc_device_id: string;
  wait_event_id: string;
  session_id: string;
  kind: WaitKind;
  answerable: boolean;
  assistant_excerpt: string;
  detail_json: string;
  redactions: string[];
  incomplete: boolean;
  opened_at: number;
  closed_at: number | null;
  queued_reply_id: string | null;
}

const WAIT_COLUMNS = `w.pc_device_id, w.wait_event_id, w.session_id, w.kind, w.answerable, w.assistant_excerpt, w.detail_json,
            w.redactions, w.incomplete, ${ep('w.opened_at')}, ${ep('w.closed_at')},
            (select r.reply_id from public.pending_replies r
              where r.owner_id = $1 and r.pc_device_id = w.pc_device_id and r.wait_event_id = w.wait_event_id
                and r.status = 'queued' limit 1) as queued_reply_id`;

function normaliseWait(r: WaitRow): WaitRow {
  return { ...r, opened_at: num(r.opened_at), closed_at: r.closed_at === null ? null : num(r.closed_at) };
}

export async function listOpenWaits(ownerId: string, db: Queryable): Promise<WaitRow[]> {
  const { rows } = await db.query<WaitRow>(
    `select ${WAIT_COLUMNS}
       from public.waits w
      where w.owner_id = $1 and w.closed_at is null
      order by w.opened_at, w.wait_event_id`,
    [ownerId],
  );
  return rows.map(normaliseWait);
}

export async function getWait(ownerId: string, db: Queryable, pcId: string, waitEventId: string): Promise<WaitRow | null> {
  const { rows } = await db.query<WaitRow>(
    `select ${WAIT_COLUMNS}
       from public.waits w
      where w.owner_id = $1 and w.pc_device_id = $2 and w.wait_event_id = $3`,
    [ownerId, pcId, waitEventId],
  );
  return rows[0] ? normaliseWait(rows[0]) : null;
}

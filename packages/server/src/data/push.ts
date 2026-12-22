/**
 * Notification addresses (Web Push subscriptions, one per phone or tablet) and which waits the
 * phones were told about. Owner-scoped: ownerId is always $1.
 */
import type { WaitKind } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num, translating } from './shared.js';

export interface PushSubscriptionRow {
  device_id: string;
  endpoint: string;
  created_at: number;
}

/** What a send needs. Only subscriptions of live (not revoked) phones are ever listed as targets. */
export interface PushTargetRow {
  id: string;
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The phone's saved notification preferences, as stored (see push/prefs.ts for reading them). */
  prefs: unknown;
}

/**
 * Stores this device's address, replacing the one it had. The same address on another of this
 * owner's devices (a browser that was paired again) moves here. An address held by another
 * account is refused (DataConflict 'push_endpoint_taken').
 */
export async function savePushSubscription(
  ownerId: string,
  db: Queryable,
  s: { deviceId: string; endpoint: string; p256dh: string; auth: string; now: number },
): Promise<PushSubscriptionRow> {
  await db.query(`delete from public.push_subscriptions where owner_id = $1 and endpoint = $2 and device_id <> $3`, [
    ownerId,
    s.endpoint,
    s.deviceId,
  ]);
  const { rows } = await translating(
    () =>
      db.query<PushSubscriptionRow>(
        `insert into public.push_subscriptions (owner_id, device_id, endpoint, p256dh, auth_secret, created_at)
         values ($1, $2, $3, $4, $5, to_timestamp($6))
         on conflict (owner_id, device_id) do update
           set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth_secret = excluded.auth_secret,
               created_at = excluded.created_at
         returning device_id, endpoint, ${ep('created_at')}`,
        [ownerId, s.deviceId, s.endpoint, s.p256dh, s.auth, s.now],
      ),
    { push_subscriptions_endpoint_key: 'push_endpoint_taken' },
  );
  const r = rows[0]!;
  return { ...r, created_at: num(r.created_at) };
}

/** Removes this device's address. Returns false when it had none. */
export async function deletePushSubscription(ownerId: string, db: Queryable, deviceId: string): Promise<boolean> {
  const { rows } = await db.query<{ device_id: string }>(
    `delete from public.push_subscriptions where owner_id = $1 and device_id = $2 returning device_id`,
    [ownerId, deviceId],
  );
  return rows.length > 0;
}

export async function listPushSubscriptions(ownerId: string, db: Queryable): Promise<PushSubscriptionRow[]> {
  const { rows } = await db.query<PushSubscriptionRow>(
    `select device_id, endpoint, ${ep('created_at')} from public.push_subscriptions where owner_id = $1 order by created_at, id`,
    [ownerId],
  );
  return rows.map((r) => ({ ...r, created_at: num(r.created_at) }));
}

export async function listPushTargets(ownerId: string, db: Queryable): Promise<PushTargetRow[]> {
  const { rows } = await db.query<PushTargetRow>(
    `select s.id, s.device_id, s.endpoint, s.p256dh, s.auth_secret as auth, d.notify_prefs as prefs
       from public.push_subscriptions s
       join public.devices d on d.owner_id = $1 and d.id = s.device_id and d.kind = 'phone' and d.revoked_at is null
      where s.owner_id = $1
      order by s.created_at, s.id`,
    [ownerId],
  );
  return rows;
}

/**
 * Deletes subscriptions a push service called gone (404 or 410). Matched on the address too, so a
 * row that a phone replaced in the meantime is left alone.
 */
export async function deleteGoneSubscriptions(ownerId: string, db: Queryable, gone: readonly { id: string; endpoint: string }[]): Promise<number> {
  if (gone.length === 0) return 0;
  const { rows } = await db.query<{ id: string }>(
    `delete from public.push_subscriptions s
      using jsonb_to_recordset($2::jsonb) as g(id uuid, endpoint text)
      where s.owner_id = $1 and s.id = g.id and s.endpoint = g.endpoint
      returning s.id`,
    [ownerId, JSON.stringify(gone)],
  );
  return rows.length;
}

/** Of `sessionIds`, those of this PC that still have an open wait the phones were told about. */
export async function sessionsStillAnnounced(ownerId: string, db: Queryable, pcId: string, sessionIds: readonly string[]): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const { rows } = await db.query<{ session_id: string }>(
    `select distinct session_id from public.waits
      where owner_id = $1 and pc_device_id = $2 and closed_at is null and notified_at is not null
        and session_id = any($3::uuid[])`,
    [ownerId, pcId, [...sessionIds]],
  );
  return new Set(rows.map((r) => r.session_id));
}

/** One thing on a PC that may deserve a push: a question, a failure, or a finished turn. */
export interface AttentionCandidate {
  session_id: string;
  title: string;
  /** The project's name: what a notification calls the session. */
  project: string;
  kind: 'needs' | 'failed' | 'new';
  /** One per event: a wait, or a finish. */
  key: string;
  wait_kind: WaitKind | null;
  wait_event_id: string | null;
  /** When it started waiting or finished. */
  since: number;
  ran_seconds: number | null;
  /** For a needs-you: the question as stored (already redacted by the PC); null otherwise. */
  excerpt: string | null;
  /** For a result: the finish a phone must name to mark it read (the mark route's finished_at); null otherwise. */
  finished_at: number | null;
  /** '<device id>|<event key>' for every push already decided. */
  pushed: string[];
}

interface CandidateRow {
  session_id: string;
  title: string;
  project_name: string;
  status: string;
  failed: boolean;
  ran_seconds: number | null;
  finished_at: number | null;
  unread_since: number | null;
  pushed: string[];
  wait_event_id: string | null;
  wait_kind: WaitKind | null;
  excerpt: string | null;
  opened_at: number | null;
}

/** Sessions of this PC that need the person (with an open wait) or hold an unread finish or failure. */
export async function listAttentionCandidates(ownerId: string, db: Queryable, pcId: string): Promise<AttentionCandidate[]> {
  const { rows } = await db.query<CandidateRow>(
    `select s.session_id, s.title, p.name as project_name, s.status, s.failed, s.ran_seconds, ${ep('s.finished_at')}, ${ep('s.unread_since')}, s.pushed,
            w.wait_event_id, w.kind as wait_kind, w.assistant_excerpt as excerpt, ${ep('w.opened_at')}
       from public.sessions s
       join public.projects p on p.owner_id = s.owner_id and p.id = s.project_id
       left join public.waits w on w.owner_id = $1 and w.pc_device_id = s.pc_device_id and w.session_id = s.session_id and w.closed_at is null
      where s.owner_id = $1 and s.pc_device_id = $2
        and ((s.status in ('NEEDS_YOU', 'PERMISSION', 'QUESTION') and w.wait_event_id is not null)
             or (s.status = 'IDLE' and s.reports_unread and s.unread_since is not null))
      order by (w.kind = 'stop'), w.opened_at, s.session_id`,
    [ownerId, pcId],
  );
  const out = new Map<string, AttentionCandidate>();
  for (const r of rows) {
    if (out.has(r.session_id)) continue; // a session with two open waits is one event (the oldest)
    if (r.status === 'IDLE') {
      const finished = num(r.unread_since ?? r.finished_at);
      out.set(r.session_id, {
        session_id: r.session_id,
        title: r.title,
        project: r.project_name,
        kind: r.failed ? 'failed' : 'new',
        key: `${r.failed ? 'failed' : 'new'}|${finished}`,
        wait_kind: null,
        wait_event_id: null,
        since: finished,
        ran_seconds: r.ran_seconds,
        excerpt: null,
        finished_at: r.finished_at === null ? null : num(r.finished_at),
        pushed: r.pushed,
      });
    } else {
      out.set(r.session_id, {
        session_id: r.session_id,
        title: r.title,
        project: r.project_name,
        kind: 'needs',
        key: `needs|${r.wait_event_id}`,
        wait_kind: r.wait_kind,
        wait_event_id: r.wait_event_id,
        since: num(r.opened_at),
        ran_seconds: null,
        excerpt: r.excerpt,
        finished_at: null,
        pushed: r.pushed,
      });
    }
  }
  return [...out.values()];
}

/** Notes that these pushes were decided (sent, or finally not wanted): '<device id>|<event key>', the newest 30 kept. */
export async function recordPushed(ownerId: string, db: Queryable, pcId: string, sessionId: string, entries: readonly string[]): Promise<void> {
  if (entries.length === 0) return;
  await db.query(
    `update public.sessions as sx
        set pushed = coalesce((select array_agg(q.x order by q.n) from (
              select t.x, t.n from unnest(sx.pushed || $4::text[]) with ordinality as t(x, n) order by t.n desc limit 30) q), '{}')
      where owner_id = $1 and pc_device_id = $2 and session_id = $3`,
    [ownerId, pcId, sessionId, [...entries]],
  );
}

export interface SettledResult {
  device_id: string;
  session_id: string;
  /** Still idle, so it was read; otherwise the session moved on. */
  read: boolean;
}

/**
 * Result notifications that were sent and are now out of date: the result was read (on a phone or at
 * the PC) or the session moved on. The "sent" notes are removed here, so each is taken down once.
 */
export async function takeSettledResults(ownerId: string, db: Queryable, pcId: string): Promise<SettledResult[]> {
  const { rows } = await db.query<{ session_id: string; status: string; pushed: string[] }>(
    `select s.session_id, s.status, s.pushed from public.sessions s
      where s.owner_id = $1 and s.pc_device_id = $2 and exists (select 1 from unnest(s.pushed) as e(x) where e.x like '%|sent')
        and not (s.status = 'IDLE' and s.unread_since is not null)`,
    [ownerId, pcId],
  );
  if (rows.length === 0) return [];
  await db.query(
    `update public.sessions as s set pushed = coalesce((select array_agg(q.x order by q.n)
        from unnest(s.pushed) with ordinality as q(x, n) where q.x not like '%|sent'), '{}')
      where owner_id = $1 and pc_device_id = $2 and session_id = any($3::uuid[])`,
    [ownerId, pcId, rows.map((r) => r.session_id)],
  );
  return rows.flatMap((r) =>
    [...new Set(r.pushed.filter((e) => e.endsWith('|sent')).map((e) => e.slice(0, e.indexOf('|'))))].map((device_id) => ({
      device_id,
      session_id: r.session_id,
      read: r.status === 'IDLE',
    })),
  );
}

/** Notes the time the phones were first told about these waits (so a "clear" can follow when they close). */
export async function markWaitsNotified(ownerId: string, db: Queryable, pcId: string, waitEventIds: readonly string[], now: number): Promise<void> {
  if (waitEventIds.length === 0) return;
  await db.query(
    `update public.waits set notified_at = coalesce(notified_at, to_timestamp($3))
      where owner_id = $1 and pc_device_id = $2 and wait_event_id = any($4::uuid[])`,
    [ownerId, pcId, now, [...waitEventIds]],
  );
}

/** Ends a watch on one session for one phone. */
export async function removeWatch(ownerId: string, db: Queryable, deviceId: string, sessionId: string): Promise<void> {
  await db.query(
    `update public.devices set notify_prefs = jsonb_set(notify_prefs, '{watch}', coalesce(notify_prefs -> 'watch', '[]'::jsonb) - $3::text)
      where owner_id = $1 and id = $2 and notify_prefs ? 'watch'`,
    [ownerId, deviceId, sessionId],
  );
}

/** Sessions that need you, or finished or failed unread: what the app icon counts. */
export async function attentionCount(ownerId: string, db: Queryable): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.sessions s
      where s.owner_id = $1 and (s.status in ('NEEDS_YOU', 'PERMISSION', 'QUESTION') or (s.status = 'IDLE' and s.reports_unread and s.unread_since is not null))`,
    [ownerId],
  );
  return rows[0]?.n ?? 0;
}

export async function getNotifyPrefs(ownerId: string, db: Queryable, deviceId: string): Promise<unknown | undefined> {
  const { rows } = await db.query<{ notify_prefs: unknown }>(
    `select notify_prefs from public.devices where owner_id = $1 and id = $2 and kind = 'phone' and revoked_at is null`,
    [ownerId, deviceId],
  );
  return rows[0] ? rows[0].notify_prefs : undefined;
}

export async function saveNotifyPrefs(ownerId: string, db: Queryable, deviceId: string, prefs: unknown): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `update public.devices set notify_prefs = $3::jsonb where owner_id = $1 and id = $2 and kind = 'phone' and revoked_at is null returning id`,
    [ownerId, deviceId, JSON.stringify(prefs)],
  );
  return rows.length > 0;
}

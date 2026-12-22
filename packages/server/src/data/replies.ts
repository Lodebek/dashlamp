/**
 * Relayed replies. The server stores the phone's signed bytes until the PC says what happened, then
 * wipes them. Owner-scoped: ownerId is always $1.
 */
import type { ReplyAction, ReplyAck, ReplyRejection, SignedReply } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull, translating } from './shared.js';

export type ReplyStatus = 'queued' | 'delivered' | 'rejected' | 'expired' | 'withdrawn';

export interface ReplyRow {
  reply_id: string;
  device_id: string;
  pc_device_id: string;
  session_id: string;
  wait_event_id: string;
  action: ReplyAction;
  status: ReplyStatus;
  reason: ReplyRejection | null;
  created_at: number;
  expires_at: number;
  settled_at: number | null;
}

const REPLY_COLUMNS = `reply_id, device_id, pc_device_id, session_id, wait_event_id, action, status, reason,
            ${ep('created_at')}, ${ep('expires_at')}, ${ep('settled_at')}`;

function normalise(r: ReplyRow): ReplyRow {
  return { ...r, created_at: num(r.created_at), expires_at: num(r.expires_at), settled_at: numOrNull(r.settled_at) };
}

export async function insertReply(
  ownerId: string,
  db: Queryable,
  r: { signed: SignedReply; now: number; expiresAt: number },
): Promise<ReplyRow> {
  const e = r.signed.envelope;
  const { rows } = await translating(
    () =>
      db.query<ReplyRow>(
        `insert into public.pending_replies
           (owner_id, reply_id, device_id, pc_device_id, session_id, wait_event_id, action, signed, status, created_at, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'queued', to_timestamp($9), to_timestamp($10))
         returning ${REPLY_COLUMNS}`,
        [ownerId, e.reply_id, e.device_id, e.pc_device_id, e.session_id, e.wait_event_id, e.action, JSON.stringify(r.signed), r.now, r.expiresAt],
      ),
    { pending_replies_one_queued_per_wait: 'reply_already_queued', pending_replies_pkey: 'duplicate_reply_id' },
  );
  return normalise(rows[0]!);
}

export async function getReply(ownerId: string, db: Queryable, replyId: string): Promise<ReplyRow | null> {
  const { rows } = await db.query<ReplyRow>(
    `select ${REPLY_COLUMNS} from public.pending_replies where owner_id = $1 and reply_id = $2`,
    [ownerId, replyId],
  );
  return rows[0] ? normalise(rows[0]) : null;
}

export async function listRecentReplies(ownerId: string, db: Queryable, limit: number): Promise<ReplyRow[]> {
  const { rows } = await db.query<ReplyRow>(
    `select ${REPLY_COLUMNS} from public.pending_replies where owner_id = $1 order by created_at desc, reply_id limit $2`,
    [ownerId, limit],
  );
  return rows.map(normalise);
}

/** Test and audit helper: is the signed payload still stored? */
export async function replyPayloadStored(ownerId: string, db: Queryable, replyId: string): Promise<boolean> {
  const { rows } = await db.query<{ stored: boolean }>(
    `select (signed is not null) as stored from public.pending_replies where owner_id = $1 and reply_id = $2`,
    [ownerId, replyId],
  );
  return rows[0]?.stored === true;
}

/** Signed replies waiting for this PC, oldest first. */
export async function listQueuedSignedForPc(ownerId: string, db: Queryable, pcId: string, now: number): Promise<SignedReply[]> {
  const { rows } = await db.query<{ signed: SignedReply }>(
    `select signed from public.pending_replies
      where owner_id = $1 and pc_device_id = $2 and status = 'queued' and expires_at > to_timestamp($3)
      order by created_at, reply_id`,
    [ownerId, pcId, now],
  );
  return rows.map((r) => r.signed);
}

/**
 * The PC's verdicts. Only replies addressed to this PC are touched. A verdict can settle a reply the
 * server had already given up on (expired or withdrawn), because the PC is the one that knows.
 */
export async function applyAcks(ownerId: string, db: Queryable, pcId: string, acks: readonly ReplyAck[], now: number): Promise<void> {
  if (acks.length === 0) return;
  await db.query(
    `update public.pending_replies r
        set status = a.result,
            reason = case when a.result = 'rejected' then a.reason else null end,
            signed = null,
            settled_at = to_timestamp($4)
       from jsonb_to_recordset($3::jsonb) as a(reply_id uuid, result text, reason text)
      where r.owner_id = $1 and r.pc_device_id = $2 and r.reply_id = a.reply_id
        and r.status in ('queued', 'expired', 'withdrawn')`,
    [ownerId, pcId, JSON.stringify(acks.map((a) => ({ reply_id: a.reply_id, result: a.result, reason: a.reason ?? null }))), now],
  );
}

/** Queued replies whose wait is no longer open on this PC: the session moved on. */
export async function withdrawRepliesForClosedWaits(ownerId: string, db: Queryable, pcId: string, now: number): Promise<void> {
  await db.query(
    `update public.pending_replies r
        set status = 'withdrawn', signed = null, settled_at = to_timestamp($3)
      where r.owner_id = $1 and r.pc_device_id = $2 and r.status = 'queued'
        and not exists (select 1 from public.waits w
                         where w.owner_id = $1 and w.pc_device_id = r.pc_device_id
                           and w.wait_event_id = r.wait_event_id and w.closed_at is null)`,
    [ownerId, pcId, now],
  );
}

/** After a device is revoked, nothing it signed (or that was addressed to it) stays queued. */
export async function rejectQueuedForDevice(ownerId: string, db: Queryable, deviceId: string, now: number): Promise<void> {
  await db.query(
    `update public.pending_replies
        set status = 'rejected', reason = 'revoked_device', signed = null, settled_at = to_timestamp($3)
      where owner_id = $1 and status = 'queued' and (device_id = $2 or pc_device_id = $2)`,
    [ownerId, deviceId, now],
  );
}

/**
 * How long the PC holds a reply for a session that is still working (the PC program's own limit).
 * Such a reply stays "queued" here past its expiry: the PC accepted it in time and delivers it when
 * the session stops.
 */
export const HELD_REPLY_SECONDS = 12 * 3600;

/**
 * A newer reply for a working session replaces the one already waiting: the newest wins. Only the
 * relay row changes; the PC still verifies the new one itself.
 */
export async function withdrawQueuedForWait(ownerId: string, db: Queryable, pcId: string, waitId: string, now: number): Promise<void> {
  await db.query(
    `update public.pending_replies set status = 'withdrawn', signed = null, settled_at = to_timestamp($4)
      where owner_id = $1 and pc_device_id = $2 and wait_event_id = $3 and status = 'queued'`,
    [ownerId, pcId, waitId, now],
  );
}

/** Lazy cleanup for one owner: queued replies past expiry lose their payload. */
export async function expireOwnerReplies(ownerId: string, db: Queryable, now: number): Promise<void> {
  await db.query(
    `update public.pending_replies r
        set status = 'expired', signed = null, settled_at = to_timestamp($2)
      where r.owner_id = $1 and r.status = 'queued' and r.expires_at <= to_timestamp($2)
        and not (r.created_at > to_timestamp($3) and exists (
          select 1 from public.sessions s
           where s.owner_id = $1 and s.pc_device_id = r.pc_device_id and s.session_id = r.session_id and s.status = 'WORKING'))`,
    [ownerId, now, now - HELD_REPLY_SECONDS],
  );
}

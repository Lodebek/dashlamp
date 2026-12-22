/**
 * The account change counter ("the mark"): one whole number per account that only goes up.
 *
 * Database triggers raise it whenever something changes that a PC or a page would want to know
 * about (the migration that creates account_marks lists exactly what). The web app serves it from
 * its own cache at /api/v1/mark/<key>, so asking "anything new?" every few seconds does not keep
 * the database awake: the hosted database sleeps after five minutes without a request and is only
 * paid for while awake.
 *
 * The number is a hint. Nothing is authorised by it, and it says nothing about what changed.
 */
import type { Queryable } from '../db/types.js';

/** The counter as the database has it. An account nothing has happened to yet reads 0. */
export async function readMark(ownerId: string, db: Queryable): Promise<number> {
  const r = await db.query<{ mark: string | number }>(`select mark from public.account_marks where owner_id = $1`, [ownerId]);
  const n = Number(r.rows[0]?.mark ?? 0);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** The counter, and when a page last asked this account's PCs to check in (null: never). */
export async function readMarkState(ownerId: string, db: Queryable): Promise<{ mark: number; knocked_at: number | null }> {
  const r = await db.query<{ mark: string | number; knocked_at: string | number | null }>(
    `select mark, floor(extract(epoch from knocked_at))::float8 as knocked_at from public.account_marks where owner_id = $1`,
    [ownerId],
  );
  const row = r.rows[0];
  const n = Number(row?.mark ?? 0);
  const k = row?.knocked_at === null || row?.knocked_at === undefined ? null : Number(row.knocked_at);
  return { mark: Number.isSafeInteger(n) && n >= 0 ? n : 0, knocked_at: k !== null && Number.isFinite(k) ? k : null };
}

/**
 * Asks this account's PCs to check in: raises the counter, which every PC is watching, and notes
 * when. Returns the counter after it.
 */
export async function knock(ownerId: string, db: Queryable, now: number): Promise<number> {
  const r = await db.query<{ mark: string | number }>(
    `insert into public.account_marks (owner_id, mark, knocked_at) values ($1, 1, to_timestamp($2))
     on conflict (owner_id) do update
       set mark = public.account_marks.mark + 1, updated_at = now(), knocked_at = to_timestamp($2)
     returning mark`,
    [ownerId, now],
  );
  return Number(r.rows[0]?.mark ?? 0);
}

/**
 * Called as a PC checks in, before its check-in time is written. If a page was waiting to hear
 * from this PC (it has not checked in since the last knock), the counter goes up once more so the
 * page learns the PC is there. A PC that has already answered does nothing here, so two PCs on one
 * account cannot keep waking each other.
 */
export async function answerKnock(ownerId: string, db: Queryable, pcId: string): Promise<void> {
  await db.query(
    `update public.account_marks m set mark = m.mark + 1, updated_at = now()
      where m.owner_id = $1 and m.knocked_at is not null
        and exists (select 1 from public.devices d
                     where d.owner_id = $1 and d.id = $2 and d.kind = 'pc'
                       and (d.last_seen_at is null or d.last_seen_at < m.knocked_at))`,
    [ownerId, pcId],
  );
}

/** How long one "someone is looking" lasts. The page repeats it every half minute while it is looked at. */
export const LOOK_SECONDS = 90;
/** A look is renewed only once this little of the last one is left, so a page that repeats often writes rarely. */
export const LOOK_RENEW_BELOW_SECONDS = 45;

/**
 * Notes that a person is looking at a page of this account until `now + LOOK_SECONDS`, and raises
 * the counter so the account's PCs hear of it. Does nothing (and writes nothing) while an earlier
 * look still has more than LOOK_RENEW_BELOW_SECONDS left. Returns the time it lasts until.
 *
 * The time is only ever used to decide how often a PC checks the counter.
 */
export async function look(ownerId: string, db: Queryable, now: number): Promise<number> {
  const until = now + LOOK_SECONDS;
  const r = await db.query<{ until: string | number }>(
    `insert into public.account_marks as m (owner_id, mark, looking_until) values ($1, 1, to_timestamp($2))
     on conflict (owner_id) do update
       set mark = m.mark + 1, updated_at = now(), looking_until = to_timestamp($2)
       where m.looking_until is null or m.looking_until < to_timestamp($3)
     returning floor(extract(epoch from looking_until))::float8 as until`,
    [ownerId, until, now + LOOK_RENEW_BELOW_SECONDS],
  );
  if (r.rows[0]) return Number(r.rows[0].until);
  const s = await db.query<{ until: string | number | null }>(
    `select floor(extract(epoch from looking_until))::float8 as until from public.account_marks where owner_id = $1`,
    [ownerId],
  );
  const v = Number(s.rows[0]?.until ?? until);
  return Number.isFinite(v) ? v : until;
}

/** How many more seconds a page is looked at, as of `now`; 0 when nobody is. */
export async function lookingFor(ownerId: string, db: Queryable, now: number): Promise<number> {
  const r = await db.query<{ until: string | number | null }>(
    `select floor(extract(epoch from looking_until))::float8 as until from public.account_marks where owner_id = $1`,
    [ownerId],
  );
  const until = r.rows[0]?.until;
  if (until === null || until === undefined) return 0;
  const left = Number(until) - now;
  return Number.isFinite(left) && left > 0 ? Math.min(Math.ceil(left), LOOK_SECONDS) : 0;
}

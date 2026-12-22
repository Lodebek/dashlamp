/**
 * The few statements that are about the database itself rather than anybody's data: a liveness
 * ping, a feature probe, and (dev and tests only) creating users in the shimmed auth schema.
 * None of them reads or writes a tenant table, so none takes an owner.
 */
import type { Db, Queryable } from '../db/types.js';

/** One trivial round trip. Used by GET /api/health/db. */
export async function pingDatabase(db: Queryable): Promise<void> {
  await db.query('select 1 as ok');
}

/** True when the pg_trgm extension is installed (see migrations/*_enable_trigram_search.sql). */
export async function hasTrigram(db: Queryable): Promise<boolean> {
  const { rows } = await db.query<{ present: boolean }>(
    "select exists (select 1 from pg_catalog.pg_extension where extname = 'pg_trgm') as present",
  );
  return rows[0]?.present === true;
}

/**
 * DEV AND TESTS ONLY: create a user row in the shimmed auth."user" table. On the hosted platform
 * users are created by its sign-in service and this table belongs to the platform.
 */
export async function ensureDevUser(db: Db, userId: string, email?: string): Promise<void> {
  await db.query(
    'insert into auth."user" (id, email, name) values ($1, $2, $1) on conflict (id) do nothing',
    [userId, email ?? `${userId}@example.invalid`],
  );
}

/** DEV AND TESTS ONLY: delete a user; every owned row goes with it through ON DELETE CASCADE. */
export async function deleteDevUser(db: Db, userId: string): Promise<void> {
  await db.query('delete from auth."user" where id = $1', [userId]);
}

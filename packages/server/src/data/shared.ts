/**
 * Helpers shared by the data-access files. No statements here.
 *
 * Conventions in src/data (enforced by test/data-module.test.ts):
 *   - every exported function in an owner-scoped file takes `ownerId: string` as its FIRST parameter;
 *   - every statement in those files binds ownerId as $1 and constrains every table it touches with
 *     owner_id = $1 (or writes owner_id = $1 on insert);
 *   - times come from the caller's clock (unix seconds) and enter SQL as to_timestamp($n), so tests can
 *     move time; they leave SQL as whole seconds through ep().
 */
import { dbErrorInfo, SQLSTATE } from '../db/types.js';

/** Epoch seconds of a timestamptz column, as a JS number in every driver. */
export function ep(column: string, alias?: string): string {
  const name = alias ?? column.slice(column.lastIndexOf('.') + 1);
  return `floor(extract(epoch from ${column}))::float8 as ${name}`;
}

export type ConflictKind =
  | 'duplicate_phone_key'
  | 'reply_already_queued'
  | 'duplicate_reply_id'
  | 'rule_cap'
  | 'pairing_collision'
  | 'key_id_collision'
  | 'push_endpoint_taken';

/** A constraint the database refused, translated into something the route can explain. */
export class DataConflict extends Error {
  constructor(readonly kind: ConflictKind) {
    super(kind);
    this.name = 'DataConflict';
  }
}

/** Runs `fn`; turns the listed unique-constraint names (or the rule-cap trigger) into DataConflict. */
export async function translating<T>(fn: () => Promise<T>, uniques: Record<string, ConflictKind>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const info = dbErrorInfo(err);
    if (info.code === SQLSTATE.ruleCap) throw new DataConflict('rule_cap');
    if (info.code === SQLSTATE.uniqueViolation && info.constraint && uniques[info.constraint]) {
      throw new DataConflict(uniques[info.constraint]!);
    }
    throw err;
  }
}

export function num(v: unknown): number {
  return typeof v === 'number' ? v : Number(v);
}

export function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : num(v);
}

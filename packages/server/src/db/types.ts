/**
 * The only database surface the server uses. Two drivers implement it:
 *   - createPgliteDb (embedded PostgreSQL for local work and tests, no Docker), in ./pglite.ts
 *   - createPgPoolDb (a standard `pg` Pool; the hosted path), in ./pg-pool.ts
 */

export interface QueryResult<T> {
  rows: T[];
}

export interface Queryable {
  /** One statement, positional parameters ($1, $2, ...). Never build SQL from request data. */
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends Queryable {
  /**
   * Runs `fn` inside one transaction: commit when it resolves, roll back when it throws.
   * A transaction started inside another one joins the outer transaction.
   */
  transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R>;
  /** A multi-statement script without parameters. Used by the migration runner only. */
  exec(script: string): Promise<void>;
  close(): Promise<void>;
}

/** The parts of a driver error the server may look at. Never shown to a client. */
export interface DbErrorInfo {
  code?: string;
  constraint?: string;
}

export function dbErrorInfo(err: unknown): DbErrorInfo {
  if (typeof err !== 'object' || err === null) return {};
  const e = err as { code?: unknown; constraint?: unknown };
  const info: DbErrorInfo = {};
  if (typeof e.code === 'string') info.code = e.code;
  if (typeof e.constraint === 'string') info.constraint = e.constraint;
  return info;
}

/** SQLSTATE codes the server maps to plain-language errors. */
export const SQLSTATE = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
  /** Raised by the standing_rules trigger: more than 5 enabled rules in one scope. */
  ruleCap: 'AD001',
  /** Raised by the decision_events trigger: the table is append-only. */
  appendOnly: 'AD002',
} as const;

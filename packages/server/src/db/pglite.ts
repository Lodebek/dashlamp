/**
 * Embedded PostgreSQL (PGlite, PostgreSQL compiled to WebAssembly) for local development and tests.
 * In memory when no dataDir is given; file-backed otherwise. Loads pg_trgm when the build has it and
 * carries on without it when it does not (search then falls back to ILIKE).
 */
import { PGlite, type PGliteOptions, type Transaction } from '@electric-sql/pglite';
import type { Db, QueryResult } from './types.js';

export interface PgliteDbOptions {
  /** Folder for a persistent database. Omit for an in-memory database. */
  dataDir?: string;
  /** Load the pg_trgm extension if available (default true). */
  trigram?: boolean;
}

export interface PgliteDb extends Db {
  /** The underlying PGlite instance, for tests that need to act as another role. */
  readonly pglite: PGlite;
}

async function loadExtensions(wanted: boolean): Promise<PGliteOptions['extensions']> {
  if (!wanted) return {};
  try {
    const mod = (await import('@electric-sql/pglite/contrib/pg_trgm')) as { pg_trgm: NonNullable<PGliteOptions['extensions']>[string] };
    return { pg_trgm: mod.pg_trgm };
  } catch {
    return {};
  }
}

type PgliteQueryable = Pick<PGlite, 'query' | 'exec'> | Transaction;

function wrap(q: PgliteQueryable, root: PGlite, inTransaction: boolean): PgliteDb {
  const db: PgliteDb = {
    pglite: root,
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<T>> {
      const result = await q.query<T>(sql, params as unknown[]);
      return { rows: result.rows };
    },
    async exec(script: string): Promise<void> {
      await q.exec(script);
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R> {
      if (inTransaction) return fn(db);
      return root.transaction(async (tx) => fn(wrap(tx, root, true)));
    },
    async close(): Promise<void> {
      if (!inTransaction) await root.close();
    },
  };
  return db;
}

export async function createPgliteDb(options: PgliteDbOptions = {}): Promise<PgliteDb> {
  const extensions = await loadExtensions(options.trigram ?? true);
  const pglite = options.dataDir
    ? await PGlite.create(options.dataDir, { extensions })
    : await PGlite.create({ extensions });
  return wrap(pglite, pglite, false);
}

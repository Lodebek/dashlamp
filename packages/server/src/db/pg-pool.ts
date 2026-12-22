/**
 * Driver for a standard `pg` Pool: the hosted path. On Amplify Gen 3 the pool is built from the
 * platform's connector (platform notes, section 2):
 *
 *   import pg from 'pg'
 *   import { createDatabaseConnector } from '@aws-amplifygen3/db-js'
 *   const pool = new pg.Pool(await createDatabaseConnector().pgConfig())
 *   const db = createPgPoolDb(pool)
 *
 * That login bypasses row-level security, which is why every query the server runs lives in
 * src/data and filters by owner_id itself.
 *
 * `pg` is an optional peer dependency and is never imported here: the pool is described
 * structurally, so this package builds and tests without it.
 */
import type { Db, QueryResult } from './types.js';

export interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  release(err?: Error | boolean): void;
}

export interface PgPoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}

function clientDb(client: PgClientLike): Db {
  const db: Db = {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<T>> {
      const result = await client.query(sql, [...params]);
      return { rows: result.rows as T[] };
    },
    async exec(script: string): Promise<void> {
      // No parameters: node-postgres uses the simple query protocol, which accepts several statements.
      await client.query(script);
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R> {
      return fn(db); // already inside one
    },
    async close(): Promise<void> {
      /* the outer transaction releases the client */
    },
  };
  return db;
}

export function createPgPoolDb(pool: PgPoolLike): Db {
  return {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<T>> {
      const result = await pool.query(sql, [...params]);
      return { rows: result.rows as T[] };
    },
    async exec(script: string): Promise<void> {
      await pool.query(script);
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R> {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('begin');
        const result = await fn(clientDb(client));
        await client.query('commit');
        return result;
      } catch (err) {
        try {
          await client.query('rollback');
        } catch {
          broken = true; // do not return a connection in an unknown state to the pool
        }
        throw err;
      } finally {
        client.release(broken);
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

/**
 * Migration runner for local development and tests. The hosted platform applies the same files
 * itself on deploy; this runner mirrors its rules so a mistake shows up here first:
 *
 *   - file names are <14-digit UTC timestamp>_<description>.sql; anything else in the folder fails
 *   - files apply in name order, each in its own transaction, and are recorded with a checksum
 *   - an applied file whose content changed fails with checksum_mismatch (never edit an applied file)
 *   - a new file that sorts before an applied one fails with out_of_order
 *   - a file must not contain COMMIT, and must contain at least one statement
 *
 * With `shim: true` it first runs dev/platform-shim.sql, which creates look-alikes of the platform's
 * roles and auth schema so the same files apply to plain PostgreSQL. Never use the shim against the
 * hosted database.
 */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { sha256Hex } from '@dashlamp/core';
import type { Db } from './types.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));
export const PLATFORM_SHIM_FILE = fileURLToPath(new URL('../../dev/platform-shim.sql', import.meta.url));

const NAME_PATTERN = /^\d{14}_[a-z0-9_]+\.sql$/;

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export class MigrationError extends Error {
  constructor(
    readonly code: 'bad_name' | 'empty_migration' | 'commit_in_migration' | 'checksum_mismatch' | 'out_of_order',
    message: string,
  ) {
    super(message);
    this.name = 'MigrationError';
  }
}

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

export async function readMigrations(dir: string = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    if (!NAME_PATTERN.test(name)) {
      throw new MigrationError('bad_name', `Migration file name must look like 20261219100000_description.sql: ${name}`);
    }
    const sql = await readFile(path.join(dir, name), 'utf8');
    const code = stripComments(sql);
    if (code.trim() === '') {
      throw new MigrationError('empty_migration', `Migration ${name} has no statements; it would be recorded as applied and could never be fixed.`);
    }
    if (/(^|;)\s*commit\s*(;|$)/im.test(code)) {
      throw new MigrationError('commit_in_migration', `Migration ${name} contains COMMIT; each file already runs in its own transaction.`);
    }
    files.push({ name, sql, checksum: await sha256Hex(sql) });
  }
  return files;
}

export interface ApplyOptions {
  dir?: string;
  /** Create the dev-only platform look-alikes first. Local and test databases only. */
  shim?: boolean;
  log?: (line: string) => void;
}

export interface ApplyResult {
  applied: string[];
  alreadyApplied: string[];
}

export async function applyPlatformShim(db: Db): Promise<void> {
  await db.exec(await readFile(PLATFORM_SHIM_FILE, 'utf8'));
}

export async function applyMigrations(db: Db, options: ApplyOptions = {}): Promise<ApplyResult> {
  const log = options.log ?? (() => {});
  if (options.shim) await applyPlatformShim(db);

  await db.exec(`
    create schema if not exists dev_meta;
    create table if not exists dev_meta.applied_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    );
  `);

  const files = await readMigrations(options.dir);
  const appliedRows = (
    await db.query<{ name: string; checksum: string }>('select name, checksum from dev_meta.applied_migrations order by name')
  ).rows;
  const applied = new Map(appliedRows.map((r) => [r.name, r.checksum]));
  const lastApplied = appliedRows.length ? appliedRows[appliedRows.length - 1]!.name : '';

  const result: ApplyResult = { applied: [], alreadyApplied: [] };
  for (const file of files) {
    const known = applied.get(file.name);
    if (known !== undefined) {
      if (known !== file.checksum) {
        throw new MigrationError('checksum_mismatch', `Migration ${file.name} changed after it was applied. Add a new migration instead of editing this one.`);
      }
      result.alreadyApplied.push(file.name);
      continue;
    }
    if (file.name < lastApplied) {
      throw new MigrationError('out_of_order', `Migration ${file.name} sorts before ${lastApplied}, which is already applied. Give it a later timestamp.`);
    }
    await db.transaction(async (tx) => {
      await tx.exec(file.sql);
      await tx.query('insert into dev_meta.applied_migrations (name, checksum) values ($1, $2)', [file.name, file.checksum]);
    });
    log(`applied ${file.name}`);
    result.applied.push(file.name);
  }
  return result;
}

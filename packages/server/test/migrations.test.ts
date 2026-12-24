/**
 * The migration files and the dev runner: platform naming and rules, RLS on every table, the
 * structural guarantees (composite owner foreign keys, CHECKs) and the two triggers.
 */
import { mkdtemp, writeFile, readFile, rm, copyFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS_DIR, MigrationError, readMigrations } from '../src/db/migrate.js';
import { createPgliteDb, type PgliteDb } from '../src/db/pglite.js';
import { ensureDevUser, deleteDevUser } from '../src/data/platform.js';
import { migratedDb } from './helpers.js';

const TABLES = [
  'devices',
  'pairing_codes',
  'api_tokens',
  'projects',
  'sessions',
  'waits',
  'pending_replies',
  'decisions',
  'decision_events',
  'standing_rules',
  'parking_lot',
  'push_subscriptions',
  'conversation_requests',
  'conversation_pages',
  'made_lists',
  'file_requests',
  'file_chunks',
  'drop_requests',
  'drop_chunks',
  'start_requests',
  'folder_lists',
  'pc_asks',
  'browser_tabs',
];

let db: PgliteDb;
beforeAll(async () => {
  db = await migratedDb();
});
afterAll(async () => {
  await db.close();
});

async function sqlError(fn: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await fn();
  } catch (err) {
    return err as { code?: string; message: string };
  }
  throw new Error('expected the statement to fail');
}

describe('migration files', () => {
  it('follow the platform naming rule and contain no COMMIT', async () => {
    const files = await readMigrations();
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      expect(f.name).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
      const code = f.sql.replace(/--[^\n]*/g, '');
      expect(code).not.toMatch(/^\s*commit\s*;/im);
      expect(code).not.toMatch(/create\s+role/i);
      expect(code).not.toMatch(/alter\s+system/i);
      expect(code).not.toMatch(/(create|alter|drop)\s+(table|function|trigger|schema)\s+(if\s+not\s+exists\s+)?auth\b/i);
    }
  });

  it('are recorded with checksums and are idempotent on a second run', async () => {
    const again = await applyMigrations(db, { shim: true });
    expect(again.applied).toEqual([]);
    expect(again.alreadyApplied.length).toBe((await readMigrations()).length);
  });

  describe('runner rules (mirroring the platform)', () => {
    let dir: string;
    beforeAll(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'dashlamp-mig-'));
    });
    afterAll(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    async function freshDir(files: Record<string, string>): Promise<string> {
      const d = await mkdtemp(path.join(dir, 'case-'));
      for (const [name, sql] of Object.entries(files)) await writeFile(path.join(d, name), sql);
      return d;
    }

    it('refuses a badly named file', async () => {
      const d = await freshDir({ 'create_things.sql': 'select 1;' });
      await expect(readMigrations(d)).rejects.toMatchObject({ code: 'bad_name' });
    });

    it('refuses a comment-only file', async () => {
      const d = await freshDir({ '20270101000000_empty.sql': '-- nothing here\n' });
      await expect(readMigrations(d)).rejects.toMatchObject({ code: 'empty_migration' });
    });

    it('refuses COMMIT inside a file', async () => {
      const d = await freshDir({ '20270101000000_bad.sql': 'create table t1 (id int);\ncommit;\n' });
      await expect(readMigrations(d)).rejects.toMatchObject({ code: 'commit_in_migration' });
    });

    it('detects an edited applied file (checksum_mismatch) and an out-of-order file', async () => {
      const d = await freshDir({ '20270101000000_one.sql': 'create table mig_one (id int);' });
      const scratch = await createPgliteDb({ trigram: false });
      try {
        await applyMigrations(scratch, { dir: d });
        await writeFile(path.join(d, '20270101000000_one.sql'), 'create table mig_one (id bigint);');
        await expect(applyMigrations(scratch, { dir: d })).rejects.toBeInstanceOf(MigrationError);
        await writeFile(path.join(d, '20270101000000_one.sql'), 'create table mig_one (id int);');
        await writeFile(path.join(d, '20261231000000_early.sql'), 'create table mig_early (id int);');
        await expect(applyMigrations(scratch, { dir: d })).rejects.toMatchObject({ code: 'out_of_order' });
      } finally {
        await scratch.close();
      }
    });

    it('rolls back a failing file completely and records nothing', async () => {
      const d = await freshDir({ '20270101000000_half.sql': 'create table mig_half (id int);\nselect * from no_such_table;' });
      const scratch = await createPgliteDb({ trigram: false });
      try {
        await expect(applyMigrations(scratch, { dir: d })).rejects.toBeTruthy();
        const t = await scratch.query("select to_regclass('public.mig_half') as t");
        expect(t.rows[0]).toEqual({ t: null });
        const rec = await scratch.query('select count(*)::int as n from dev_meta.applied_migrations');
        expect(rec.rows[0]).toEqual({ n: 0 });
      } finally {
        await scratch.close();
      }
    });

    it('the real migrations apply to a database that has never seen them', async () => {
      const d = await mkdtemp(path.join(dir, 'real-'));
      for (const f of await readdir(MIGRATIONS_DIR)) await copyFile(path.join(MIGRATIONS_DIR, f), path.join(d, f));
      const scratch = await createPgliteDb({ trigram: false });
      try {
        const r = await applyMigrations(scratch, { dir: d, shim: true });
        expect(r.applied.length).toBe((await readdir(d)).length);
      } finally {
        await scratch.close();
      }
      expect((await readFile(path.join(d, (await readdir(d))[0]!), 'utf8')).length).toBeGreaterThan(0);
    });
  });
});

describe('row-level security is on everywhere', () => {
  it.each(TABLES)('%s has RLS enabled and one policy per operation for authenticated', async (table) => {
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where oid = ('public.' || $1)::regclass",
      [table],
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);
    const policies = await db.query<{ cmd: string; roles: string[]; qual: string | null; with_check: string | null }>(
      'select cmd, roles, qual, with_check from pg_policies where schemaname = $1 and tablename = $2 order by cmd',
      ['public', table],
    );
    expect(policies.rows.map((p) => p.cmd).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    for (const p of policies.rows) {
      expect(p.roles).toEqual(['authenticated']);
      const expr = `${p.qual ?? ''} ${p.with_check ?? ''}`;
      expect(expr).toMatch(/auth\.uid\(\)/);
      expect(expr).toMatch(/owner_id/);
      expect(expr).not.toMatch(/\btrue\b/);
    }
  });

  it('grants nothing to anon and no write privilege to authenticated on any table', async () => {
    const grants = await db.query<{ grantee: string; table_name: string; privilege_type: string }>(
      `select grantee, table_name, privilege_type from information_schema.table_privileges
        where table_schema = 'public' and grantee in ('anon', 'authenticated')`,
    );
    expect(grants.rows.filter((g) => g.grantee === 'anon')).toEqual([]);
    expect(grants.rows.filter((g) => g.privilege_type !== 'SELECT')).toEqual([]);
    expect(grants.rows.map((g) => g.table_name)).not.toContain('pairing_codes');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('push_subscriptions');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('conversation_requests');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('conversation_pages');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('made_lists');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('file_requests');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('file_chunks');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('drop_requests');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('drop_chunks');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('start_requests');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('folder_lists');
    expect(grants.rows.map((g) => g.table_name)).not.toContain('pc_asks');
  });

  it('never lets authenticated read secret hashes or relayed payloads', async () => {
    const cols = await db.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.column_privileges
        where table_schema = 'public' and grantee = 'authenticated' and privilege_type = 'SELECT'`,
    );
    const readable = cols.rows.map((c) => `${c.table_name}.${c.column_name}`);
    expect(readable).not.toContain('api_tokens.token_hash');
    expect(readable).not.toContain('api_tokens.key_id');
    expect(readable).not.toContain('pending_replies.signed');
    expect(readable.some((c) => c.startsWith('pairing_codes.'))).toBe(false);
    expect(readable.some((c) => c.startsWith('push_subscriptions.'))).toBe(false);
    expect(readable.some((c) => c.startsWith('conversation_'))).toBe(false);
    expect(readable.some((c) => c.startsWith('made_') || c.startsWith('file_'))).toBe(false);
  });
});

describe('structural guarantees', () => {
  beforeAll(async () => {
    await ensureDevUser(db, 'struct-a');
    await ensureDevUser(db, 'struct-b');
    await db.query(
      `insert into public.devices (id, owner_id, kind, name, platform) values
         ('00000000-0000-4000-8000-0000000000a1', 'struct-a', 'pc', 'A PC', 'win32'),
         ('00000000-0000-4000-8000-0000000000b1', 'struct-b', 'pc', 'B PC', 'win32')`,
    );
    await db.query(
      `insert into public.projects (id, owner_id, slug, name) values
         ('00000000-0000-4000-8000-0000000000a2', 'struct-a', 'proj', 'proj'),
         ('00000000-0000-4000-8000-0000000000b2', 'struct-b', 'proj', 'proj')`,
    );
  });

  it('a row can never point at another owner\'s row, even for a client that bypasses RLS', async () => {
    const err = await sqlError(() =>
      db.query(
        `insert into public.sessions (owner_id, pc_device_id, session_id, project_id, adapter, title, status, updated_at)
         values ('struct-a', '00000000-0000-4000-8000-0000000000b1', gen_random_uuid(), '00000000-0000-4000-8000-0000000000a2',
                 'claude-code', 't', 'WORKING', now())`,
      ),
    );
    expect(err.code).toBe('23503'); // foreign key violation: (owner_id, pc_device_id) must exist for struct-a
    const err2 = await sqlError(() =>
      db.query(
        `insert into public.standing_rules (owner_id, project_id, body) values ('struct-a', '00000000-0000-4000-8000-0000000000b2', 'x')`,
      ),
    );
    expect(err2.code).toBe('23503');
  });

  it('a global decision has no project and a project decision has one', async () => {
    const err = await sqlError(() =>
      db.query(
        `insert into public.decisions (owner_id, scope, project_id, summary, source)
         values ('struct-a', 'global', '00000000-0000-4000-8000-0000000000a2', 'x', 'web')`,
      ),
    );
    expect(err.code).toBe('23514');
    const err2 = await sqlError(() =>
      db.query(`insert into public.decisions (owner_id, scope, project_id, summary, source) values ('struct-a', 'project', null, 'x', 'web')`),
    );
    expect(err2.code).toBe('23514');
  });

  it('length caps are enforced by the database as a backstop', async () => {
    const err = await sqlError(() =>
      db.query(`insert into public.standing_rules (owner_id, body) values ('struct-a', repeat('x', 161))`),
    );
    expect(err.code).toBe('23514');
    const err2 = await sqlError(() =>
      db.query(`insert into public.parking_lot (owner_id, body, source) values ('struct-a', repeat('x', 301), 'web')`),
    );
    expect(err2.code).toBe('23514');
  });

  it('a relayed reply cannot keep its payload once it leaves the queue', async () => {
    await db.query(`insert into public.devices (id, owner_id, kind, name, public_key_jwk, fingerprint) values
      ('00000000-0000-4000-8000-0000000000a3', 'struct-a', 'phone', 'A phone', '{"kty":"EC"}', 'aaaa-bbbb-cccc-dddd-eeee')`);
    const err = await sqlError(() =>
      db.query(`insert into public.pending_replies
        (owner_id, reply_id, device_id, pc_device_id, session_id, wait_event_id, action, signed, status, created_at, expires_at, settled_at)
        values ('struct-a', gen_random_uuid(), '00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000a1',
                gen_random_uuid(), gen_random_uuid(), 'reply', '{"x":1}', 'delivered', now(), now(), now())`),
    );
    expect(err.code).toBe('23514');
  });

  it('a closed wait cannot keep its text', async () => {
    const err = await sqlError(() =>
      db.query(`insert into public.waits (owner_id, pc_device_id, wait_event_id, session_id, kind, answerable, assistant_excerpt, opened_at, closed_at)
        values ('struct-a', '00000000-0000-4000-8000-0000000000a1', gen_random_uuid(), gen_random_uuid(), 'stop', true, 'secret plan', now(), now())`),
    );
    expect(err.code).toBe('23514');
  });
});

describe('decision_events is append-only', () => {
  let seq: number;
  beforeAll(async () => {
    await ensureDevUser(db, 'events-a');
    const d = await db.query<{ id: string }>(
      `insert into public.decisions (owner_id, scope, summary, status, source) values ('events-a', 'global', 'use pnpm', 'ACTIVE', 'web') returning id`,
    );
    const e = await db.query<{ event_seq: number }>(
      `insert into public.decision_events (owner_id, decision_id, event_type, summary) values ('events-a', $1, 'APPROVED', 'use pnpm')
       returning event_seq::float8 as event_seq`,
      [d.rows[0]!.id],
    );
    seq = e.rows[0]!.event_seq;
  });

  it('refuses UPDATE', async () => {
    const err = await sqlError(() => db.query(`update public.decision_events set summary = 'rewritten' where event_seq = $1`, [seq]));
    expect(err.code).toBe('AD002');
  });

  it('refuses DELETE', async () => {
    const err = await sqlError(() => db.query(`delete from public.decision_events where event_seq = $1`, [seq]));
    expect(err.code).toBe('AD002');
  });

  it('refuses TRUNCATE', async () => {
    const err = await sqlError(() => db.query('truncate public.decision_events'));
    expect(err.code).toBe('AD002');
  });

  it('refuses deleting a decision that has history (the cascade would delete events)', async () => {
    const err = await sqlError(() => db.query(`delete from public.decisions where owner_id = 'events-a'`));
    expect(err.code).toBe('AD002');
  });

  it('lets the whole account go, history included, when the user is deleted', async () => {
    await deleteDevUser(db, 'events-a');
    const left = await db.query(`select count(*)::int as n from public.decision_events where owner_id = 'events-a'`);
    expect(left.rows[0]).toEqual({ n: 0 });
  });

  it('takes event_seq from its own sequence', async () => {
    const r = await db.query<{ seq: string }>(
      `select pg_get_serial_sequence('public.decision_events', 'event_seq') as seq`,
    );
    expect(r.rows[0]?.seq).toBe('public.decision_event_seq');
  });
});

describe('standing_rules cap trigger', () => {
  beforeAll(async () => {
    await ensureDevUser(db, 'rules-a');
    await db.query(`insert into public.projects (id, owner_id, slug, name) values ('00000000-0000-4000-8000-00000000c0de', 'rules-a', 'p1', 'p1')`);
  });

  it('allows 5 enabled global rules, refuses the 6th, and counts each project separately', async () => {
    for (let i = 0; i < 5; i++) await db.query(`insert into public.standing_rules (owner_id, body) values ('rules-a', $1)`, [`global ${i}`]);
    const err = await sqlError(() => db.query(`insert into public.standing_rules (owner_id, body) values ('rules-a', 'sixth')`));
    expect(err.code).toBe('AD001');
    // A disabled rule does not count.
    await db.query(`insert into public.standing_rules (owner_id, body, enabled) values ('rules-a', 'parked', false)`);
    // The project has its own 5.
    for (let i = 0; i < 5; i++) {
      await db.query(`insert into public.standing_rules (owner_id, project_id, body) values ('rules-a', '00000000-0000-4000-8000-00000000c0de', $1)`, [
        `project ${i}`,
      ]);
    }
    const err2 = await sqlError(() =>
      db.query(`insert into public.standing_rules (owner_id, project_id, body) values ('rules-a', '00000000-0000-4000-8000-00000000c0de', 'p6')`),
    );
    expect(err2.code).toBe('AD001');
  });

  it('refuses enabling a disabled rule when the scope is full', async () => {
    const err = await sqlError(() => db.query(`update public.standing_rules set enabled = true where owner_id = 'rules-a' and body = 'parked'`));
    expect(err.code).toBe('AD001');
  });

  it('allows editing an enabled rule in a full scope', async () => {
    await db.query(`update public.standing_rules set body = 'global 0 (edited)' where owner_id = 'rules-a' and body = 'global 0'`);
  });
});

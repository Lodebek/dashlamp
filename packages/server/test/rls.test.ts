/**
 * Row-level security, tested at the database itself (security invariant 5, second layer).
 *
 * The hosted platform lets a signed-in browser query tables directly as the role "authenticated",
 * with auth.uid() naming the user. Here the dev shim provides the same role and function, and each
 * test runs inside a transaction that is always rolled back:
 *     set local role authenticated; select set_config('request.jwt.claim.sub', '<user>', true);
 *
 * Two layers are proven separately:
 *   1. The real grants: authenticated may only SELECT, only safe columns, only its own rows.
 *   2. The policies alone: grant every privilege temporarily and attack anyway. Alice still cannot
 *      see, insert, change, take over or delete Bob's rows in any table, while she can work on her own.
 */
import type { Transaction } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { harness, tenant, type Harness, type Tenant } from './helpers.js';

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
  'browser_tabs',
  'start_requests',
  'folder_lists',
  'pc_asks',
  'device_locks',
  'lock_sessions',
  'lock_nonces',
] as const;
type Table = (typeof TABLES)[number];
/** Tables "authenticated" has no grant on at all: nothing in them is useful to a browser. */
const NO_GRANT: ReadonlySet<Table> = new Set(['pairing_codes', 'push_subscriptions', 'conversation_requests', 'conversation_pages', 'made_lists', 'file_requests', 'file_chunks', 'drop_requests', 'drop_chunks', 'start_requests', 'folder_lists', 'pc_asks', 'device_locks', 'lock_sessions', 'lock_nonces']);

let h: Harness;
let alice: Tenant;
let bob: Tenant;

interface Ids {
  owner: string;
  pc: string;
  phone: string;
  project: string;
  decision: string;
}
let ids: Record<'alice' | 'bob', Ids>;

beforeAll(async () => {
  h = await harness();
  alice = await tenant(h, 'alice');
  bob = await tenant(h, 'bob');
  for (const t of [alice, bob]) {
    await h.call('POST', '/api/mcp', {
      as: { token: t.mcp },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'park_idea', arguments: { body: `${t.user}'s idea` } } },
    });
  }
  const idsFor = async (t: Tenant): Promise<Ids> => {
    const [project] = await h.sql<{ id: string }>('select id from public.projects where owner_id = $1 limit 1', [t.user]);
    return { owner: t.user, pc: t.pc.pcId, phone: t.phone.deviceId, project: project!.id, decision: t.activeDecisionId };
  };
  ids = { alice: await idsFor(alice), bob: await idsFor(bob) };
  // A notification address for each phone (the API that stores them is tested in notifications.test.ts).
  for (const t of [alice, bob]) {
    await h.sql(
      `insert into public.push_subscriptions (owner_id, device_id, endpoint, p256dh, auth_secret) values ($1, $2, $3, repeat('A', 87), repeat('A', 22))`,
      [t.user, t.phone.deviceId, `https://fcm.googleapis.com/fcm/send/${t.user}`],
    );
  }
  // A conversation request and a sealed page for each (the API that stores them is tested in conversation.test.ts).
  for (const t of [alice, bob]) {
    await h.sql(
      `insert into public.conversation_requests (owner_id, pc_device_id, session_id) values ($1, $2, $3)`,
      [t.user, t.pc.pcId, t.stopSession.session_id],
    );
    await h.sql(
      `insert into public.conversation_pages (owner_id, pc_device_id, session_id, first, total, sealed) values ($1, $2, $3, 0, 1, $4::jsonb)`,
      [t.user, t.pc.pcId, t.stopSession.session_id, JSON.stringify({ ct: 'AAAA' })],
    );
  }
  // A sealed list of made files, a request for one and a chunk of it (the API is tested in files.test.ts).
  for (const t of [alice, bob]) {
    const where = [t.user, t.pc.pcId, t.stopSession.session_id];
    await h.sql(`insert into public.made_lists (owner_id, pc_device_id, session_id, sealed) values ($1, $2, $3, '{"ct":"AAAA"}'::jsonb)`, where);
    await h.sql(`insert into public.file_requests (owner_id, pc_device_id, session_id, file_id) values ($1, $2, $3, gen_random_uuid())`, where);
    await h.sql(
      `insert into public.file_chunks (owner_id, pc_device_id, session_id, file_id, part, parts, size, sealed, bytes)
       values ($1, $2, $3, gen_random_uuid(), 0, 1, 1, '{"ct":"AAAA"}'::jsonb, 4)`,
      where,
    );
  }
  // A request to start a session and a sealed folder list for each (the API is tested in starts.test.ts).
  for (const t of [alice, bob]) {
    await h.sql(`insert into public.start_requests (owner_id, request_id, pc_device_id, device_id, expires_at) values ($1, gen_random_uuid(), $2, $3, now())`, [t.user, t.pc.pcId, t.phone.deviceId]);
    await h.sql(`insert into public.folder_lists (owner_id, pc_device_id, sealed) values ($1, $2, '{"ct":"AAAA"}'::jsonb)`, [t.user, t.pc.pcId]);
    await h.sql(`insert into public.pc_asks (owner_id, request_id, pc_device_id, device_id, kind, expires_at) values ($1, gen_random_uuid(), $2, $3, 'end', now())`, [t.user, t.pc.pcId, t.phone.deviceId]);
  }
  // A send of added files and a chunk of it for each (the API is tested in drops.test.ts).
  for (const t of [alice, bob]) {
    await h.sql(`insert into public.drop_requests (owner_id, request_id, pc_device_id, session_id, sizes) values ($1, $2, $3, $4, '[1]'::jsonb)`, [t.user, seededDrop(t.user), t.pc.pcId, t.stopSession.session_id]);
    await h.sql(`insert into public.drop_chunks (owner_id, request_id, file, part, sealed, bytes) values ($1, $2, 0, 0, '{"ct":"AAAA"}'::jsonb, 4)`, [t.user, seededDrop(t.user)]);
  }
  // A device lock, a session held to it and a challenge for each (the API is tested in locks.test.ts).
  for (const t of [alice, bob]) {
    await h.sql(
      `insert into public.device_locks (owner_id, device_id, credential_id, public_key, alg, rp_id, origin, notice, changed_at)
       values ($1, $2, 'c', 'k', -7, 'dashlamp.test', 'http://dashlamp.test', '{}'::jsonb, 1)`,
      [t.user, t.phone.deviceId],
    );
    await h.sql(`insert into public.lock_sessions (owner_id, session_hash, device_id) values ($1, repeat('a', 64), $2)`, [t.user, t.phone.deviceId]);
    await h.sql(`insert into public.lock_nonces (owner_id, nonce, expires_at) values ($1, 'n', now())`, [t.user]);
  }
  // A chat tab for each (the API that stores them is tested in browser-tabs.test.ts).
  for (const t of [alice, bob]) {
    await h.sql(
      `insert into public.browser_tabs (owner_id, browser_id, tab_id, browser_name, device_name, site, title, state, state_since, updated_at, synced_at)
       values ($1, gen_random_uuid(), gen_random_uuid(), 'Chrome', 'PC', 'Claude', 'A chat', 'ready', now(), now(), now())`,
      [t.user],
    );
  }
  // Every table holds rows for both users, so "Alice sees none of Bob's" is not vacuous.
  for (const table of TABLES) {
    for (const owner of ['alice', 'bob']) {
      const [row] = await h.sql<{ n: number }>(`select count(*)::int as n from public.${table} where owner_id = $1`, [owner]);
      expect(row!.n, `${table} rows for ${owner}`).toBeGreaterThan(0);
    }
  }
});

class Rollback extends Error {}

interface Attempt {
  ok: boolean;
  rows: Array<Record<string, unknown>>;
  code?: string;
}

/** One statement inside a savepoint, so a refusal does not end the transaction. */
async function attempt(tx: Transaction, sql: string, params: unknown[] = []): Promise<Attempt> {
  await tx.query('savepoint attempt');
  try {
    const r = await tx.query<Record<string, unknown>>(sql, params);
    await tx.query('release savepoint attempt');
    return { ok: true, rows: r.rows };
  } catch (err) {
    await tx.query('rollback to savepoint attempt');
    return { ok: false, rows: [], code: (err as { code?: string }).code };
  }
}

/** Run `fn` as the given database role and user, then roll everything back. */
async function as(
  role: 'authenticated' | 'anon',
  user: string | null,
  fn: (tx: Transaction) => Promise<void>,
  options: { grantEverything?: boolean } = {},
): Promise<void> {
  try {
    await h.db.pglite.transaction(async (tx) => {
      if (options.grantEverything) {
        await tx.query('grant select, insert, update, delete on all tables in schema public to authenticated');
        await tx.query('grant usage on all sequences in schema public to authenticated');
        await tx.query('grant select on auth."user" to authenticated');
      }
      await tx.query(`set local role ${role}`);
      if (user !== null) await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
      await fn(tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

/** A complete, otherwise valid row for each table, owned by `who` (every reference points at `who`'s rows). */
function insertFor(table: Table, who: Ids): [string, unknown[]] {
  switch (table) {
    case 'devices':
      return [`insert into public.devices (owner_id, kind, name, platform) values ($1, 'pc', 'Planted PC', 'linux') returning id`, [who.owner]];
    case 'pairing_codes':
      return [
        `insert into public.pairing_codes (code_hash, poll_hash, pc_name, pc_platform, expires_at, owner_id, device_id, approved_at)
         values (md5(random()::text) || md5(random()::text), md5(random()::text) || md5(random()::text), 'Planted', 'linux',
                 now() + interval '1 hour', $1, $2, now()) returning id`,
        [who.owner, who.pc],
      ];
    case 'api_tokens':
      return [
        `insert into public.api_tokens (owner_id, scope, key_id, token_hash, label)
         values ($1, 'mcp', substr(md5(random()::text), 1, 16), md5(random()::text) || md5(random()::text), 'Planted') returning id`,
        [who.owner],
      ];
    case 'projects':
      return [`insert into public.projects (owner_id, slug, name) values ($1, 'planted-' || substr(md5(random()::text), 1, 8), 'Planted') returning id`, [who.owner]];
    case 'sessions':
      return [
        `insert into public.sessions (owner_id, pc_device_id, session_id, project_id, adapter, title, status, updated_at)
         values ($1, $2, gen_random_uuid(), $3, 'claude-code', 'Planted', 'IDLE', now()) returning session_id`,
        [who.owner, who.pc, who.project],
      ];
    case 'waits':
      return [
        `insert into public.waits (owner_id, pc_device_id, wait_event_id, session_id, kind, answerable, assistant_excerpt, opened_at)
         values ($1, $2, gen_random_uuid(), gen_random_uuid(), 'stop', true, 'Planted', now()) returning wait_event_id`,
        [who.owner, who.pc],
      ];
    case 'pending_replies':
      return [
        `insert into public.pending_replies (owner_id, reply_id, device_id, pc_device_id, session_id, wait_event_id, action, signed, created_at, expires_at)
         values ($1, gen_random_uuid(), $2, $3, gen_random_uuid(), gen_random_uuid(), 'reply', '{"planted":true}'::jsonb, now(), now() + interval '10 minutes')
         returning reply_id`,
        [who.owner, who.phone, who.pc],
      ];
    case 'decisions':
      return [`insert into public.decisions (owner_id, scope, summary, status, source) values ($1, 'global', 'Planted', 'ACTIVE', 'web') returning id`, [who.owner]];
    case 'decision_events':
      return [
        `insert into public.decision_events (owner_id, decision_id, event_type, summary) values ($1, $2, 'APPROVED', 'Planted') returning event_seq`,
        [who.owner, who.decision],
      ];
    case 'standing_rules':
      return [`insert into public.standing_rules (owner_id, body, enabled) values ($1, 'Planted rule', false) returning id`, [who.owner]];
    case 'parking_lot':
      return [`insert into public.parking_lot (owner_id, body, source) values ($1, 'Planted', 'web') returning id`, [who.owner]];
    case 'conversation_requests':
      return [
        `insert into public.conversation_requests (owner_id, pc_device_id, session_id) values ($1, $2, gen_random_uuid()) returning session_id`,
        [who.owner, who.pc],
      ];
    case 'made_lists':
      return [
        `insert into public.made_lists (owner_id, pc_device_id, session_id, sealed) values ($1, $2, gen_random_uuid(), '{"ct":"AAAA"}'::jsonb) returning session_id`,
        [who.owner, who.pc],
      ];
    case 'file_requests':
      return [
        `insert into public.file_requests (owner_id, pc_device_id, session_id, file_id) values ($1, $2, gen_random_uuid(), gen_random_uuid()) returning file_id`,
        [who.owner, who.pc],
      ];
    case 'file_chunks':
      return [
        `insert into public.file_chunks (owner_id, pc_device_id, session_id, file_id, part, parts, size, sealed, bytes)
         values ($1, $2, gen_random_uuid(), gen_random_uuid(), 0, 1, 1, '{"ct":"AAAA"}'::jsonb, 4) returning file_id`,
        [who.owner, who.pc],
      ];
    case 'start_requests':
      return [
        `insert into public.start_requests (owner_id, request_id, pc_device_id, device_id, expires_at)
         values ($1, gen_random_uuid(), $2, $3, now()) returning request_id`,
        [who.owner, who.pc, who.phone],
      ];
    case 'drop_requests':
      return [
        `insert into public.drop_requests (owner_id, request_id, pc_device_id, session_id, sizes) values ($1, gen_random_uuid(), $2, gen_random_uuid(), '[1]'::jsonb) returning request_id`,
        [who.owner, who.pc],
      ];
    case 'drop_chunks':
      return [
        `insert into public.drop_chunks (owner_id, request_id, file, part, sealed, bytes) values ($1, $2, 0, 1, '{"ct":"AAAA"}'::jsonb, 4) returning request_id`,
        [who.owner, seededDrop(who.owner)],
      ];
    // On the PC's device id: the phone already has its one lock.
    case 'device_locks':
      return [
        `insert into public.device_locks (owner_id, device_id, credential_id, public_key, alg, rp_id, origin, notice, changed_at)
         values ($1, $2, 'planted', 'planted', -7, 'planted.test', 'https://planted.test', '{"planted":true}'::jsonb, 1) returning device_id`,
        [who.owner, who.pc],
      ];
    case 'lock_sessions':
      return [
        `insert into public.lock_sessions (owner_id, session_hash, device_id) values ($1, md5(random()::text) || md5(random()::text), $2) returning device_id`,
        [who.owner, who.phone],
      ];
    case 'lock_nonces':
      return [`insert into public.lock_nonces (owner_id, nonce, expires_at) values ($1, md5(random()::text), now()) returning nonce`, [who.owner]];
    case 'pc_asks':
      return [
        `insert into public.pc_asks (owner_id, request_id, pc_device_id, device_id, kind, expires_at)
         values ($1, gen_random_uuid(), $2, $3, 'show_code', now()) returning request_id`,
        [who.owner, who.pc, who.phone],
      ];
    case 'folder_lists':
      // On the phone's device id: each PC has its one list.
      return [
        `insert into public.folder_lists (owner_id, pc_device_id, sealed) values ($1, $2, '{"ct":"AAAA"}'::jsonb) returning pc_device_id`,
        [who.owner, who.phone],
      ];
    case 'browser_tabs':
      return [
        `insert into public.browser_tabs (owner_id, browser_id, tab_id, browser_name, device_name, site, title, state, state_since, updated_at, synced_at)
         values ($1, gen_random_uuid(), gen_random_uuid(), 'Chrome', 'PC', 'Claude', 'Planted', 'ready', now(), now(), now()) returning tab_id`,
        [who.owner],
      ];
    case 'conversation_pages':
      return [
        `insert into public.conversation_pages (owner_id, pc_device_id, session_id, first, total, sealed)
         values ($1, $2, gen_random_uuid(), 0, 1, '{"ct":"AAAA"}'::jsonb) returning session_id`,
        [who.owner, who.pc],
      ];
    case 'push_subscriptions':
      // On the PC's device id: the phone already has its one address.
      return [
        `insert into public.push_subscriptions (owner_id, device_id, endpoint, p256dh, auth_secret)
         values ($1, $2, 'https://fcm.googleapis.com/fcm/send/planted-' || md5(random()::text), repeat('A', 87), repeat('A', 22)) returning id`,
        [who.owner, who.pc],
      ];
  }
}

/** A harmless column to "update" in each table (sets it to itself). */
const TOUCH: Record<Table, string> = {
  devices: 'name',
  pairing_codes: 'pc_name',
  api_tokens: 'label',
  projects: 'name',
  sessions: 'title',
  waits: 'answerable',
  pending_replies: 'expires_at',
  decisions: 'summary',
  decision_events: 'summary',
  standing_rules: 'body',
  parking_lot: 'body',
  push_subscriptions: 'endpoint',
  conversation_requests: 'requested_at',
  conversation_pages: 'uploaded_at',
  made_lists: 'uploaded_at',
  file_requests: 'requested_at',
  file_chunks: 'uploaded_at',
  browser_tabs: 'title',
  start_requests: 'status',
  folder_lists: 'uploaded_at',
  pc_asks: 'status',
  drop_requests: 'status',
  drop_chunks: 'uploaded_at',
  device_locks: 'idle_seconds',
  lock_sessions: 'created_at',
  lock_nonces: 'expires_at',
};

const seededDrop = (owner: string): string => (owner === 'alice' ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222');

async function bobsRows(tx: Transaction): Promise<string> {
  await tx.query('reset role');
  const out: Record<string, unknown> = {};
  for (const t of TABLES) out[t] = (await tx.query(`select * from public.${t} where owner_id = 'bob' order by 1, 2`)).rows;
  await tx.query('set local role authenticated');
  return JSON.stringify(out);
}

describe('layer 1: the real grants', () => {
  it('Alice reads only her own rows, in every table she may read', async () => {
    await as('authenticated', 'alice', async (tx) => {
      for (const table of TABLES) {
        const r = await attempt(tx, `select owner_id from public.${table}`);
        if (NO_GRANT.has(table)) {
          expect(r.code, table).toBe('42501'); // no grant at all
          continue;
        }
        expect(r.ok, table).toBe(true);
        expect(r.rows.length, table).toBeGreaterThan(0);
        expect(new Set(r.rows.map((x) => x['owner_id'])), table).toEqual(new Set(['alice']));
        const byId = await attempt(tx, `select owner_id from public.${table} where owner_id = 'bob'`);
        expect(byId.rows, `${table} where owner_id = 'bob'`).toEqual([]);
      }
    });
  });

  it('Alice cannot read token hashes or relayed reply payloads, even her own', async () => {
    await as('authenticated', 'alice', async (tx) => {
      expect((await attempt(tx, 'select token_hash from public.api_tokens')).code).toBe('42501');
      expect((await attempt(tx, 'select key_id from public.api_tokens')).code).toBe('42501');
      expect((await attempt(tx, 'select signed from public.pending_replies')).code).toBe('42501');
      expect((await attempt(tx, 'select * from public.api_tokens')).code).toBe('42501');
    });
  });

  it('Alice can write nothing directly: every insert, update and delete is refused', async () => {
    await as('authenticated', 'alice', async (tx) => {
      for (const table of TABLES) {
        const [sql, params] = insertFor(table, ids.alice);
        expect((await attempt(tx, sql, params)).code, `insert ${table}`).toBe('42501');
        expect((await attempt(tx, `update public.${table} set ${TOUCH[table]} = ${TOUCH[table]}`)).code, `update ${table}`).toBe('42501');
        expect((await attempt(tx, `delete from public.${table}`)).code, `delete ${table}`).toBe('42501');
      }
    });
  });

  it('with no signed-in user, authenticated sees nothing', async () => {
    await as('authenticated', null, async (tx) => {
      for (const table of TABLES.filter((t) => !NO_GRANT.has(t))) {
        expect((await attempt(tx, `select owner_id from public.${table}`)).rows, table).toEqual([]);
      }
    });
  });

  it('anon is refused every table', async () => {
    await as('anon', null, async (tx) => {
      for (const table of TABLES) expect((await attempt(tx, `select 1 from public.${table}`)).code, table).toBe('42501');
    });
  });
});

describe('layer 2: the policies alone (every privilege granted for the test)', () => {
  for (const table of TABLES) {
    it(`${table}: Alice cannot read, plant, change, take over or delete Bob's rows`, async () => {
      await as(
        'authenticated',
        'alice',
        async (tx) => {
          const before = await bobsRows(tx);

          const read = await attempt(tx, `select * from public.${table} where owner_id = 'bob'`);
          expect(read.ok).toBe(true);
          expect(read.rows).toEqual([]);

          const [plantSql, plantParams] = insertFor(table, ids.bob);
          const plant = await attempt(tx, plantSql, plantParams);
          expect(plant.ok).toBe(false);
          expect(plant.code).toBe('42501'); // new row violates row-level security policy

          const change = await attempt(tx, `update public.${table} set ${TOUCH[table]} = ${TOUCH[table]} where owner_id = 'bob' returning 1`);
          expect(change.rows).toEqual([]);

          const del = await attempt(tx, `delete from public.${table} where owner_id = 'bob' returning 1`);
          expect(del.rows).toEqual([]);

          // Give one of her own rows to Bob: refused by the policy's WITH CHECK (decision_events
          // refuses every update before the policy is even asked).
          const giveAway = await attempt(tx, `update public.${table} set owner_id = 'bob' where owner_id = 'alice'`);
          expect(giveAway.ok).toBe(false);
          expect(table === 'decision_events' ? ['AD002'] : ['42501']).toContain(giveAway.code);

          expect(await bobsRows(tx)).toBe(before);
        },
        { grantEverything: true },
      );
    });
  }

  it('the policies are not simply "deny all": Alice can work on her own rows when granted', async () => {
    await as(
      'authenticated',
      'alice',
      async (tx) => {
        for (const table of TABLES) {
          const [sql, params] = insertFor(table, ids.alice);
          const own = await attempt(tx, sql, params);
          expect(own.ok, `insert own ${table}: ${own.code}`).toBe(true);
          if (table === 'decision_events') continue; // append-only, by trigger
          const upd = await attempt(tx, `update public.${table} set ${TOUCH[table]} = ${TOUCH[table]} where owner_id = 'alice' returning 1`);
          expect(upd.rows.length, `update own ${table}`).toBeGreaterThan(0);
        }
        const del = await attempt(tx, `delete from public.parking_lot where owner_id = 'alice' returning 1`);
        expect(del.rows.length).toBeGreaterThan(0);
      },
      { grantEverything: true },
    );
  });
});

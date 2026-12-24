/**
 * Structural rules checked by reading the source, so they cannot quietly erode:
 *   - SQL lives only in src/data (and the migration runner). Routes never hold a query.
 *   - Every function in the owner-scoped data files takes `ownerId: string` first, and every
 *     statement in them binds that owner as $1 and filters on owner_id.
 *   - The only things spliced into SQL text are fixed column lists, never values.
 *   - The route table is exactly the contract's, and nothing in the routes or the schema can carry
 *     a command for a PC to run (security invariant 1).
 *   - The server's only outbound call is a Web Push send, from one file, to a fixed list of push
 *     services; only the dev server's command line can add one loopback origin, for tests.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildRouter } from '../src/api.js';
import { harness, tenant } from './helpers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
}
const rel = (f: string) => relative(SRC, f).split(sep).join('/');
const FILES = walk(SRC).map((f) => ({ path: rel(f), text: readFileSync(f, 'utf8') }));

/** Source with comments removed (good enough for this codebase's style). */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const SQL = /\b(select\s+[\s\S]{0,200}?\bfrom\s+[a-z_."]+|insert\s+into|delete\s+from|update\s+[a-z_."]+\s+set|create\s+(table|index|function|policy|role)|alter\s+(table|role|system)|drop\s+(table|function)|truncate\s+)/i;

function stringLiterals(text: string): string[] {
  return [...code(text).matchAll(/`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g)].map((m) => m[0]);
}

const SQL_ALLOWED = (p: string) => p.startsWith('data/') || p === 'db/migrate.ts';
const OWNER_SCOPED = ['data/devices.ts', 'data/sessions.ts', 'data/replies.ts', 'data/decisions.ts', 'data/push.ts', 'data/marks.ts', 'data/conversations.ts', 'data/asks.ts',
  'data/browser-tabs.ts', 'data/files.ts', 'data/starts.ts', 'data/drops.ts', 'data/locks.ts'];
const NO_OWNER_BY_DESIGN: Record<string, string> = {
  'data/preauth.ts': 'runs before the owner is known: token lookup by hash, pairing lookup by code or poll secret',
  'data/maintenance.ts': 'time-based housekeeping across all owners (wipe expired payloads, purge old closed waits, clear old conversation pages)',
  'data/platform.ts': 'database liveness and feature probes, dev-only user bootstrap; no tenant tables',
  'data/shared.ts': 'helpers, no statements',
};

describe('SQL lives only in the data module', () => {
  it('no other source file contains a SQL statement or calls .query()', () => {
    const offenders: string[] = [];
    for (const f of FILES) {
      if (SQL_ALLOWED(f.path) || f.path.startsWith('db/pg') ) continue;
      if (/\.query\s*[<(]/.test(code(f.text))) offenders.push(`${f.path}: calls .query`);
      for (const s of stringLiterals(f.text)) if (SQL.test(s)) offenders.push(`${f.path}: ${s.slice(0, 80)}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the database drivers execute only what they are given', () => {
    for (const p of ['db/pglite.ts', 'db/pg-pool.ts']) {
      const f = FILES.find((x) => x.path === p)!;
      expect(stringLiterals(f.text).filter((s) => SQL.test(s)), p).toEqual([]);
    }
  });

  it('every data file is either owner-scoped or explains why not', () => {
    const dataFiles = FILES.filter((f) => f.path.startsWith('data/')).map((f) => f.path).sort();
    expect(dataFiles).toEqual([...OWNER_SCOPED, ...Object.keys(NO_OWNER_BY_DESIGN)].sort());
  });
});

describe('owner-scoped data functions', () => {
  for (const p of OWNER_SCOPED) {
    const f = FILES.find((x) => x.path === p)!;
    const src = code(f.text);

    it(`${p}: every exported function takes ownerId: string first`, () => {
      const fns = [...src.matchAll(/export\s+(?:async\s+)?function\s+(\w+)\s*\(\s*([^,)]*)/g)];
      expect(fns.length).toBeGreaterThan(0);
      for (const [, name, first] of fns) expect(first!.trim(), name).toBe('ownerId: string');
    });

    it(`${p}: every statement binds ownerId as $1 and filters on owner_id`, () => {
      const calls = src.match(/\.query\s*(<[^>]*>)?\s*\(/g) ?? [];
      const statements = [...src.matchAll(/\.query\s*(?:<[^>]*>)?\s*\(\s*(`(?:[^`\\]|\\.)*`|'[^']*')\s*,\s*\[\s*([\w.]+)/g)];
      // Every .query( call has a literal statement and a parameter list starting with ownerId.
      expect(statements.length, 'a .query() call without a literal statement and [ownerId, ...]').toBe(calls.length);
      for (const [, sql, firstParam] of statements) {
        expect(firstParam, sql!.slice(0, 80)).toBe('ownerId');
        expect(sql, 'binds $1').toContain('$1');
        const tableRefs = (sql!.match(/\bpublic\.\w+/g) ?? []).length;
        const ownerRefs = (sql!.match(/owner_id/g) ?? []).length;
        expect(ownerRefs, `each table reference needs an owner condition: ${sql!.slice(0, 120)}`).toBeGreaterThanOrEqual(tableRefs);
      }
    });

    it(`${p}: only fixed column lists are spliced into SQL text`, () => {
      const literals = [...src.matchAll(/`(?:[^`\\]|\\.)*`/g)].map((m) => m[0]).filter((s) => SQL.test(s));
      for (const sql of literals) {
        for (const [interp] of sql.matchAll(/\$\{[^}]*\}/g)) {
          expect(interp, sql.slice(0, 80)).toMatch(/^\$\{(?:[A-Z_]+|ep\('[\w.]+'(?:, '\w+')?\))\}$/);
        }
      }
    });
  }

  it('helper column lists in owner-scoped files also filter by owner', () => {
    const sessions = FILES.find((x) => x.path === 'data/sessions.ts')!.text;
    const waitColumns = /const WAIT_COLUMNS = `([^`]*)`/.exec(sessions)![1]!;
    expect(waitColumns).toContain('r.owner_id = $1');
  });
});

describe('the route table', () => {
  it('is exactly the contract', () => {
    const routes = buildRouter().list().map((r) => `${r.method} ${r.pattern}`);
    expect(routes.sort()).toEqual(
      [
        'GET /api/v1/me/lock',
        'POST /api/v1/me/lock',
        'POST /api/v1/me/lock/challenge',
        'POST /api/v1/me/lock/unlock',
        'POST /api/v1/me/lock/lock',
        'POST /api/v1/me/lock/use',
        'PUT /api/v1/me/lock/idle',
        'POST /api/v1/me/lock/off',
        'POST /api/v1/me/lock/reset',
        'POST /api/v1/me/lock/confirm',
        'GET /api/health',
        'GET /api/health/db',
        'POST /api/v1/sweep',
        'POST /api/v1/pair/start',
        'POST /api/v1/pair/claim',
        'GET /api/v1/mark/:key',
        'POST /api/v1/pc/sync',
        'GET /api/v1/pc/replies',
        'GET /api/v1/me/queue',
        'POST /api/v1/me/looking',
        'POST /api/v1/me/browser-tabs',
        'POST /api/v1/me/replies',
        'GET /api/v1/me/replies/:id',
        'POST /api/v1/me/devices',
        'PATCH /api/v1/me/devices/:id',
        'DELETE /api/v1/me/devices/:id',
        'POST /api/v1/me/pair/approve',
        'GET /api/v1/me/rules',
        'POST /api/v1/me/rules',
        'PATCH /api/v1/me/rules/:id',
        'DELETE /api/v1/me/rules/:id',
        'GET /api/v1/me/decisions',
        'POST /api/v1/me/decisions/:id/approve',
        'POST /api/v1/me/decisions/:id/kill',
        'POST /api/v1/me/decisions/:id/supersede',
        'GET /api/v1/me/tokens',
        'POST /api/v1/me/tokens',
        'DELETE /api/v1/me/tokens/:id',
        'GET /api/v1/me/notifications',
        'POST /api/v1/me/notifications',
        'POST /api/v1/me/notifications/:id/test',
        'DELETE /api/v1/me/notifications/:id',
        'PUT /api/v1/me/devices/:device_id/reading-key',
        'GET /api/v1/me/notify-prefs/:device_id',
        'PUT /api/v1/me/notify-prefs/:device_id',
        'POST /api/v1/me/sessions/:session_id/mark',
        'POST /api/v1/me/marks/read-all',
        'POST /api/v1/me/sessions/:session_id/conversation',
        'GET /api/v1/me/sessions/:session_id/conversation',
        'POST /api/v1/pc/conversation',
        'POST /api/v1/pc/made-list',
        'POST /api/v1/pc/file-chunk',
        'POST /api/v1/pc/starts',
        'POST /api/v1/pc/folders',
        'GET /api/v1/me/folders',
        'POST /api/v1/me/asks',
        'GET /api/v1/me/asks/:id',
        'POST /api/v1/me/starts',
        'GET /api/v1/me/starts/:id',
        'DELETE /api/v1/me/starts/:id',
        'POST /api/v1/me/sessions/:session_id/files/:file_id',
        'GET /api/v1/me/sessions/:session_id/files/:file_id',
        'GET /api/v1/me/sessions/:session_id/files/:file_id/chunks/:part',
        'POST /api/v1/pc/keys',
        'GET /api/v1/pc/drops/:id',
        'GET /api/v1/pc/drops/:id/chunks/:file/:part',
        'POST /api/v1/pc/drops/:id/done',
        'POST /api/v1/me/drops',
        'POST /api/v1/me/drops/:id/chunks',
        'GET /api/v1/me/drops/:id',
        'DELETE /api/v1/me/drops/:id',
        'POST /api/mcp',
      ].sort(),
    );
  });
});

describe('nothing can carry a command to a PC (security invariant 1)', () => {
  const EXECUTE_WORDS = /\b(command|cmd|exec|execute|shell|script|spawn|eval|run_?\w*|argv|args)\b/i;

  it('no route path names execution', () => {
    for (const r of buildRouter().list()) expect(r.pattern).not.toMatch(EXECUTE_WORDS);
  });

  it('no table has a column that could hold a command', () => {
    const migrations = readdirSync(join(ROOT, 'migrations')).map((f) => readFileSync(join(ROOT, 'migrations', f), 'utf8'));
    for (const sql of migrations) {
      for (const m of code(sql.replace(/--.*$/gm, '')).matchAll(/^\s+([a-z_]+)\s+(text|jsonb|uuid|boolean|integer|bigint|timestamptz|text\[\])\b/gm)) {
        expect(m[1], 'column name').not.toMatch(EXECUTE_WORDS);
      }
    }
  });

  it('what the PC receives is only signed replies, decision events, rules, phone public keys, conversation requests and read marks', async () => {
    const h = await harness();
    const t = await tenant(h, 'dana');
    const sync = await h.sync(t.pc, { sessions: [t.stopSession, t.permSession], waits: [t.stopWait, t.permWait] });
    expect(Object.keys(sync.body).sort()).toEqual(['conversation_requests', 'events', 'file_requests', 'looking_for_seconds', 'mark', 'mark_key', 'ok', 'pc_device_id', 'phones', 'read_marks', 'replies', 'rules', 'server_time']);
    // Conversation requests name a session and a turn number; the page itself goes the other way, sealed.
    expect(sync.body.conversation_requests).toEqual([]);
    // The change counter (added December 20, 2026, so the PC can stop asking the database "anything
    // new?"): a whole number the PC only compares, and a key it only ever places in the address
    // /api/v1/mark/<key> on its own server. Neither can carry text, let alone a command.
    expect(Number.isSafeInteger(sync.body.mark) && sync.body.mark >= 0).toBe(true);
    expect(sync.body.mark_key).toMatch(/^[A-Za-z0-9_-]{1,200}\.[0-9a-f]{32}$/);
    // Read marks (added December 21, 2026, the attention contract section 5): a deliberate, documented
    // widening. Each is a session id, a finish time and "read" or "unread", unsigned. The PC applies it
    // only to a session and finish it has, changes only the unread mark, and rate-limits and logs it.
    expect(sync.body.read_marks).toEqual([]);
    // How many seconds a person is looking at a page (added December 20, 2026): a whole number the
    // PC only turns into how often it reads the counter. It cannot carry text, let alone a command.
    expect(Number.isSafeInteger(sync.body.looking_for_seconds) && sync.body.looking_for_seconds >= 0).toBe(true);
    // A relayed reply is exactly what the phone signed: the server adds nothing to it.
    expect(Object.keys(sync.body.replies[0]!).sort()).toEqual(['envelope', 'signature']);
    expect(Object.keys(sync.body.phones[0]!).sort()).toEqual(['created_at', 'device_id', 'fingerprint', 'name', 'public_key_jwk', 'revoked']);
    const poll = await h.call('GET', '/api/v1/pc/replies', { as: { token: t.pc.token } });
    expect(Object.keys(poll.body).sort()).toEqual(['looking_for_seconds', 'mark', 'mark_key', 'ok', 'phones_mark', 'replies', 'server_time']);
    expect(poll.body.mark).toBe(sync.body.mark);
    expect(poll.body.mark_key).toBe(sync.body.mark_key);
    // The mark is three whole numbers (phones, revoked, newest creation time). The PC compares it with
    // the last one it saw and syncs if it differs; it cannot carry text, let alone a command.
    expect(poll.body.phones_mark).toMatch(/^\d{1,12}\.\d{1,12}\.\d{1,12}$/);
  });
});

describe('the only outbound call: Web Push, to known push services', () => {
  const PUSH = 'push/webpush.ts';
  const push = () => FILES.find((x) => x.path === PUSH)!;

  it('fetch is called in exactly one file, and no other file can open a connection', () => {
    const fetching = FILES.filter((f) => /\bfetch\s*\(/.test(code(f.text))).map((f) => f.path);
    expect(fetching).toEqual([PUSH]);
    expect(code(push().text).match(/\bfetch\s*\(/g)).toHaveLength(1);
    const NETWORK = /from\s+'(node:)?(https?|http2|net|tls|dgram|undici)'|require\(\s*'(node:)?(https?|http2|net|tls|dgram|undici)'/;
    const importing = FILES.filter((f) => NETWORK.test(code(f.text))).map((f) => f.path);
    // The dev server listens with node:http; it does not call out.
    expect(importing).toEqual(['dev-server.ts']);
    expect(code(FILES.find((x) => x.path === 'dev-server.ts')!.text)).not.toMatch(/\b(request|get)\s*\(\s*['"`]https?:|http\.(request|get)\s*\(/);
  });

  it('the list of push services is fixed in code, private to the push module, and never modified', () => {
    const src = code(push().text);
    expect(src).toContain("const EXACT_HOSTS: ReadonlySet<string> = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);");
    expect(src).toContain("const HOST_SUFFIXES: readonly string[] = ['.push.apple.com', '.notify.windows.com'];");
    expect(src).not.toMatch(/export\s+const\s+(EXACT_HOSTS|HOST_SUFFIXES)/);
    expect(src).not.toMatch(/(EXACT_HOSTS|HOST_SUFFIXES)\s*(\.(add|push|splice|unshift|delete|clear)\b|\[[^\]]*\]\s*=)/);
    for (const f of FILES) if (f.path !== PUSH) expect(f.text, f.path).not.toMatch(/EXACT_HOSTS|HOST_SUFFIXES/);
  });

  it('the address is checked against server configuration only, when stored and again before every send', () => {
    const calls = FILES.flatMap((f) => [...code(f.text).matchAll(/(?<!function )pushEndpointProblem\(([^)]*)\)/g)].map((m) => `${f.path}: ${m[1]}`));
    expect(calls.sort()).toEqual([
      'push/webpush.ts: target.endpoint, options.devOrigin',
      'routes/me-notifications.ts: endpoint, svc.push.devOrigin',
    ]);
    // Every send goes through the check: the one fetch comes after it in the same function.
    const send = /async function send\([\s\S]*?\n {2}\}\n/.exec(code(push().text))![0];
    expect(send.indexOf('pushEndpointProblem(')).toBeGreaterThan(-1);
    expect(send.indexOf('pushEndpointProblem(')).toBeLessThan(send.indexOf('fetch('));
    expect(send).toContain("redirect: 'error'");
  });

  it('only the dev server can allow an extra origin, from its command line, never from the environment', () => {
    // `devExtraOrigin: value` (not the `devExtraOrigin?: string` of the type) appears in one file.
    const setting = FILES.filter((f) => /devExtraOrigin\s*:/.test(code(f.text))).map((f) => f.path).sort();
    expect(setting).toEqual(['dev-server.ts']);
    const dev = code(FILES.find((x) => x.path === 'dev-server.ts')!.text);
    expect(dev).toMatch(/const extra = args\['push-allow-origin'\];/);
    expect(dev).toMatch(/devExtraOrigin: extra\b/);
    expect(dev).not.toMatch(/process\.env[^\n]*(PUSH_ALLOW|ALLOW_ORIGIN|EXTRA_ORIGIN)/i);
    // The hosted copy builds its configuration elsewhere: it must never mention the option.
    const hosted = readFileSync(join(ROOT, '..', '..', 'apps', 'web', 'src', 'server', 'hosted-api.ts'), 'utf8');
    expect(hosted).not.toMatch(/devExtraOrigin|push-allow-origin/);
  });
});

describe('the hosted copy of the schema', () => {
  // In a monorepo deploy the hosting platform reads migrations from the repository root and from
  // nowhere else. Those files are copies of this package's (npm run sync:migrations).
  const HOSTED = join(ROOT, '..', '..', 'migrations');
  const sqlFiles = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  it('is the same set of files, byte for byte', () => {
    const ours = sqlFiles(join(ROOT, 'migrations'));
    expect(sqlFiles(HOSTED), 'run: npm run sync:migrations').toEqual(ours);
    for (const name of ours) {
      expect(readFileSync(join(HOSTED, name)).equals(readFileSync(join(ROOT, 'migrations', name))), `${name} differs between the two folders`).toBe(true);
    }
  });

  it('uses unix line endings, so a checksum recorded on deploy never changes with the machine', () => {
    for (const name of sqlFiles(HOSTED)) expect(readFileSync(join(HOSTED, name), 'utf8'), name).not.toContain('\r');
  });
});

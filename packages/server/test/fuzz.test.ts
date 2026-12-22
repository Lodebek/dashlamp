/**
 * Hostile input on every route, and what errors are allowed to say.
 *
 * Every field of every request body is replaced in turn with wrong types, oversized and empty
 * strings, control and bidirectional-override characters, SQL and LIKE metacharacters, broken
 * Unicode, deep nesting and prototype-pollution keys; bodies are replaced with non-objects, invalid
 * JSON, the wrong content type, invalid UTF-8 and oversized payloads; ids and query parameters get
 * the same treatment. The rule: never a 5xx, every refusal is a 4xx carrying the error envelope
 * { ok: false, errorCode, message }, and no error ever shows a stack trace, SQL or a file path.
 */
import { notifyRegistrationText, signCanonical, uuid } from '@dashlamp/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api.js';
import { createDevAuth } from '../src/auth/dev.js';
import type { Logger } from '../src/context.js';
import type { Db } from '../src/db/types.js';
import { generateVapidKeys } from '../src/push/webpush.js';
import { BASE, harness, PEPPER, T0, tenant, type CallResult, type Harness, type Tenant } from './helpers.js';

function nest(depth: number): unknown {
  let v: unknown = 'x';
  for (let i = 0; i < depth; i++) v = { a: v };
  return v;
}

const VALUES: Array<[string, unknown]> = [
  ['a number', 12345],
  ['a negative number', -1],
  ['a fraction', 1.5],
  ['a huge number', 1e308],
  ['true', true],
  ['null', null],
  ['an array', [1, 2, 3]],
  ['an object', { a: 1 }],
  ['an empty string', ''],
  ['a 100 KB string', 'x'.repeat(100_000)],
  ['control characters', 'abc\u0000\u0007\u001b[31mred'],
  ['a bidi override', 'abc\u202Edcba\u2066x\u2069'],
  ['a line break', 'one\ntwo'],
  ['SQL', "'; drop table public.devices; --"],
  ['more SQL', '" or 1=1; select * from auth."user" --'],
  ['LIKE wildcards', '%_\\'],
  ['a lone surrogate', '\ud800'],
  ['deep nesting', nest(40)],
  ['a __proto__ key', JSON.parse('{"__proto__":{"admin":true}}')],
  ['the nil uuid', '00000000-0000-0000-0000-000000000000'],
];

const LEAKS: Array<[string, RegExp]> = [
  ['stack frame', /\n\s+at |\bat [\w.<>$]+ \(|\bat file:/],
  ['file path', /[A-Za-z]:\\|\/(src|dist|node_modules|test)\/|\.(ts|js|mjs):\d/],
  ['SQL text', /\b(select|insert|update|delete)\b[^"]{0,80}\b(from|into|set|where)\b/i],
  ['table name', /\bpublic\.\w+|\bauth\."?user|owner_id|pending_replies|decision_events|standing_rules/],
  ['database error', /violates|constraint|relation "|syntax error|SQLSTATE|errcode|duplicate key|pglite|postgres/i],
];

/** Tallies, so the suite can show it really sent what it claims. */
const seen = { calls: 0, refused: 0, statuses: new Map<number, number>() };

function expectSafe(r: CallResult, label: string): void {
  seen.calls++;
  if (r.status >= 400) seen.refused++;
  seen.statuses.set(r.status, (seen.statuses.get(r.status) ?? 0) + 1);
  expect(r.status, `${label}: ${r.text.slice(0, 300)}`).toBeLessThan(500);
  if (r.status >= 400) {
    const envelope = r.body && r.body.ok === false && typeof r.body.errorCode === 'string' && typeof r.body.message === 'string';
    const rpcError = r.body && r.body.jsonrpc === '2.0' && typeof r.body.error?.message === 'string';
    expect(envelope || rpcError, `${label}: error without an envelope: ${r.text.slice(0, 300)}`).toBe(true);
    for (const [what, re] of LEAKS) expect(re.test(r.text), `${label}: error shows a ${what}: ${r.text.slice(0, 300)}`).toBe(false);
  }
  expect(r.headers.get('cache-control'), label).toBe('private, no-store, max-age=0');
}

let h: Harness;
let t: Tenant;

type Who = 'user' | 'pc' | 'mcp' | 'none';
interface Target {
  method: string;
  path: string;
  who: Who;
  body: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Nested objects whose fields are fuzzed too: [field name, index into the array or null]. */
  nested?: Array<[string, number | null]>;
}

const asFor = (who: Who) =>
  who === 'user' ? { user: t.user } : who === 'pc' ? { token: t.pc.token } : who === 'mcp' ? { token: t.mcp } : undefined;

let targets: Target[];

const VAPID = generateVapidKeys();

beforeAll(async () => {
  // Notifications on, with the one allowed test address on a loopback port where nothing listens.
  h = await harness({
    config: { push: { vapidPublicKey: VAPID.publicKey, vapidPrivateKey: VAPID.privateKey, subject: 'https://dashlamp.test', devExtraOrigin: 'http://127.0.0.1:9' } },
  });
  t = await tenant(h, 'alice');
  targets = [
    { method: 'POST', path: '/api/v1/pair/start', who: 'none', body: () => ({ name: 'PC', platform: 'win32', code_hash: 'a'.repeat(64), poll_hash: 'b'.repeat(64) }) },
    { method: 'POST', path: '/api/v1/pair/claim', who: 'none', body: () => ({ poll_secret: 'c'.repeat(43) }) },
    {
      method: 'POST',
      path: '/api/v1/pc/sync',
      who: 'pc',
      body: () => ({
        away: true,
        sessions: [t.stopSession, t.permSession],
        waits: [t.stopWait, t.permWait],
        acks: [{ reply_id: uuid(), result: 'rejected', reason: 'bad_signature' }],
        have_event_seq: 0,
      }),
      nested: [
        ['sessions', 0],
        ['waits', 1],
        ['acks', 0],
      ],
    },
    {
      method: 'POST',
      path: '/api/v1/me/replies',
      who: 'user',
      body: async () => {
        const s = await h.sign(t.phone, { pcId: t.pc.pcId, sessionId: t.permSession.session_id, waitEventId: t.permWait.wait_event_id }, { action: 'permission_allow', payload: {} });
        return s as unknown as Record<string, unknown>;
      },
      nested: [['envelope', null]],
    },
    { method: 'POST', path: '/api/v1/me/devices', who: 'user', body: () => ({ name: 'Tablet', public_key_jwk: t.phone.jwk }), nested: [['public_key_jwk', null]] },
    { method: 'PATCH', path: `/api/v1/me/devices/${'PCID'}`, who: 'user', body: () => ({ name: 'Renamed PC' }) },
    { method: 'POST', path: '/api/v1/me/pair/approve', who: 'user', body: () => ({ code: 'ABCD-EF23', confirm: false, name: 'Office PC' }) },
    { method: 'POST', path: '/api/v1/me/rules', who: 'user', body: () => ({ body: 'A rule', priority: 100, enabled: false, project_slug: 'web-app' }) },
    { method: 'PATCH', path: `/api/v1/me/rules/${'RULE'}`, who: 'user', body: () => ({ body: 'Edited', priority: 5, enabled: false }) },
    { method: 'POST', path: `/api/v1/me/decisions/${'PROPOSED'}/approve`, who: 'user', body: () => ({}) },
    { method: 'POST', path: `/api/v1/me/decisions/${'PROPOSED'}/kill`, who: 'user', body: () => ({}) },
    { method: 'POST', path: `/api/v1/me/decisions/${'ACTIVE'}/supersede`, who: 'user', body: () => ({ summary: 'Replacement' }) },
    { method: 'POST', path: '/api/v1/me/tokens', who: 'user', body: () => ({ label: 'Fuzz client' }) },
    {
      method: 'POST',
      path: '/api/v1/me/notifications',
      who: 'user',
      body: async () => {
        const r = { device_id: t.phone.deviceId, endpoint: 'http://127.0.0.1:9/push/fuzz', p256dh: generateVapidKeys().publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA', issued_at: h.now() };
        return { ...r, signature: await signCanonical(notifyRegistrationText(r), t.phone.keys.privateKey) };
      },
    },
    { method: 'POST', path: '/api/mcp', who: 'mcp', body: () => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_decision', arguments: { summary: 'x' } } }), nested: [['params', null]] },
  ];
});

const resolvePath = (p: string) =>
  p.replace('RULE', t.ruleId).replace('PROPOSED', t.proposedDecisionId).replace('ACTIVE', t.activeDecisionId).replace('PCID', t.pc.pcId);

async function send(target: Target, body: unknown, label: string): Promise<void> {
  const r = await h.call(target.method, resolvePath(target.path), { as: asFor(target.who), body, address: uuid() });
  expectSafe(r, label);
}

describe('every field of every body', () => {
  const ROUTE_NAMES = [
    'POST /api/v1/pair/start',
    'POST /api/v1/pair/claim',
    'POST /api/v1/pc/sync',
    'POST /api/v1/me/replies',
    'POST /api/v1/me/devices',
    'PATCH /api/v1/me/devices/PCID',
    'POST /api/v1/me/pair/approve',
    'POST /api/v1/me/rules',
    'PATCH /api/v1/me/rules/RULE',
    'POST /api/v1/me/decisions/PROPOSED/approve',
    'POST /api/v1/me/decisions/PROPOSED/kill',
    'POST /api/v1/me/decisions/ACTIVE/supersede',
    'POST /api/v1/me/tokens',
    'POST /api/v1/me/notifications',
    'POST /api/mcp',
  ];
  for (const name of ROUTE_NAMES) {
    it(name, async () => {
      const target = targets.find((x) => `${x.method} ${x.path}` === name)!;
      const base = await target.body();
      // Not an object at all.
      for (const [what, v] of VALUES) {
        if (typeof v === 'object' && v !== null && !Array.isArray(v)) continue;
        await send(target, v, `${name} body = ${what}`);
      }
      // An unknown extra field.
      await send(target, { ...base, is_admin: true }, `${name} + unknown field`);
      // Each top-level field, then each field of the nested objects.
      for (const key of Object.keys(base)) {
        for (const [what, v] of VALUES) await send(target, { ...base, [key]: v }, `${name} ${key} = ${what}`);
        const without = { ...base };
        delete without[key];
        await send(target, without, `${name} without ${key}`);
      }
      for (const [field, index] of target.nested ?? []) {
        const container = base[field] as unknown;
        const inner = (index === null ? container : (container as unknown[])[index]) as Record<string, unknown>;
        for (const key of Object.keys(inner)) {
          for (const [what, v] of VALUES) {
            const mutated = { ...inner, [key]: v };
            let replaced: unknown = mutated;
            if (index !== null) {
              const arr = [...(container as unknown[])];
              arr[index] = mutated;
              replaced = arr;
            }
            await send(target, { ...base, [field]: replaced }, `${name} ${field}${index === null ? '' : `[${index}]`}.${key} = ${what}`);
          }
        }
      }
    });
  }

  it('sync with too many items in each list', async () => {
    const target = targets.find((x) => x.path === '/api/v1/pc/sync')!;
    const base = await target.body();
    for (const key of ['sessions', 'waits', 'acks']) {
      await send(target, { ...base, [key]: Array.from({ length: 101 }, () => (base[key] as unknown[])[0]) }, `sync ${key} x101`);
    }
  });
});

describe('raw bodies', () => {
  const RAW: Array<[string, string | Uint8Array<ArrayBuffer>, string]> = [
    ['invalid JSON', '{"a":', 'application/json'],
    ['trailing garbage', '{}garbage', 'application/json'],
    ['a bare string', '"hello"', 'application/json'],
    ['5000 levels of arrays', '['.repeat(5000) + ']'.repeat(5000), 'application/json'],
    ['5000 levels of objects', '{"a":'.repeat(5000) + '1' + '}'.repeat(5000), 'application/json'],
    ['a body over the size limit', JSON.stringify({ body: 'x'.repeat(300 * 1024) }), 'application/json'],
    ['invalid UTF-8', new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]), 'application/json'],
    ['a form post (CSRF shape)', 'body=x', 'application/x-www-form-urlencoded'],
    ['text/plain JSON (CSRF shape)', '{"body":"x"}', 'text/plain'],
    ['a NUL byte', '{"body":"a\u0000b"}', 'application/json'],
  ];
  it('every body-taking route refuses each one with a 4xx', async () => {
    for (const target of targets) {
      for (const [what, raw, type] of RAW) {
        const req = new Request(BASE + resolvePath(target.path), {
          method: target.method,
          headers: { 'content-type': type, ...(await authHeaders(target.who)) },
          body: raw,
        });
        const res = await h.api.handle(req, { clientAddress: uuid() });
        const text = await res.text();
        let body: unknown = null;
        try {
          body = JSON.parse(text);
        } catch {
          /* checked below */
        }
        const label = `${target.method} ${target.path}: ${what}`;
        if (what === 'a NUL byte' && res.status < 400) continue; // a valid body for some routes; the NUL is stripped or refused later
        expect(res.status, `${label}: ${text.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
        expectSafe({ status: res.status, body, text, headers: res.headers }, label);
      }
    }
  });
});

async function authHeaders(who: Who): Promise<Record<string, string>> {
  if (who === 'user') return h.auth.headersFor(t.user, h.now());
  if (who === 'pc') return { authorization: `Bearer ${t.pc.token}` };
  if (who === 'mcp') return { authorization: `Bearer ${t.mcp}` };
  return {};
}

describe('ids in the path and query parameters', () => {
  const IDS = ['not-an-id', "1' or '1'='1", '%00', '..%2F..%2Fetc%2Fpasswd', 'x'.repeat(5000), '%E2%80%AE', uuid().toUpperCase(), '00000000-0000-0000-0000-000000000000'];
  it('every route with an id', async () => {
    const withId: Array<[string, string, unknown?]> = [
      ['GET', '/api/v1/me/replies/ID'],
      ['DELETE', '/api/v1/me/devices/ID'],
      ['PATCH', '/api/v1/me/devices/ID', { name: 'Renamed PC' }],
      ['PATCH', '/api/v1/me/rules/ID', { enabled: false }],
      ['DELETE', '/api/v1/me/rules/ID'],
      ['POST', '/api/v1/me/decisions/ID/approve', {}],
      ['POST', '/api/v1/me/decisions/ID/kill', {}],
      ['POST', '/api/v1/me/decisions/ID/supersede', { summary: 'x' }],
      ['DELETE', '/api/v1/me/tokens/ID'],
    ];
    for (const [method, pattern, body] of withId) {
      for (const id of IDS) {
        const r = await h.call(method, pattern.replace('ID', id), { as: { user: t.user }, ...(body === undefined ? {} : { body }) });
        expectSafe(r, `${method} ${pattern} id=${id.slice(0, 40)}`);
        expect(r.status, `${method} ${pattern} id=${id.slice(0, 40)}`).toBeGreaterThanOrEqual(400);
      }
    }
  });

  it('decision search parameters', async () => {
    const values = ['%', '_', "'", '\\', 'x'.repeat(101), '%E2%80%AE', '%00', 'DROP', '-1', '1e9', '1.5', ''];
    for (const name of ['q', 'status', 'limit', 'order', 'q[]']) {
      for (const v of values) {
        const r = await h.call('GET', `/api/v1/me/decisions?${encodeURIComponent(name)}=${v.startsWith('%') ? v : encodeURIComponent(v)}`, { as: { user: t.user } });
        expectSafe(r, `decisions ?${name}=${v.slice(0, 20)}`);
      }
    }
    const repeated = await h.call('GET', '/api/v1/me/decisions?q=a&q=b', { as: { user: t.user } });
    expectSafe(repeated, 'repeated q');
  });
});

describe('error responses in general', () => {
  it('unknown paths and wrong methods get the envelope (404, 405 with Allow)', async () => {
    const missing = await h.call('GET', '/api/v1/nope');
    expect(missing.status).toBe(404);
    expectSafe(missing, '404');
    const wrong = await h.call('PUT', '/api/v1/me/rules');
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('GET, POST');
    expectSafe(wrong, '405');
  });

  it('every response, success or failure, carries the no-store and Vary headers', async () => {
    for (const [method, path, as] of [
      ['GET', '/api/health', undefined],
      ['GET', '/api/v1/me/queue', { user: t.user }],
      ['GET', '/api/v1/me/queue', undefined],
      ['GET', '/api/v1/pc/replies', { token: t.pc.token }],
    ] as const) {
      const r = await h.call(method, path, { as });
      expect(r.headers.get('cache-control')).toBe('private, no-store, max-age=0');
      expect(r.headers.get('vary')).toBe('Authorization, Cookie');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('an unexpected failure is a plain 500: no stack, no SQL, no parameters, logged server-side only', async () => {
    const secretParam = 'very-secret-parameter-value';
    const failing: Db = {
      async query() {
        const err = new Error(`relation "public.devices" does not exist in select * from public.devices where owner_id = $1`);
        Object.assign(err, { code: '42P01', query: 'select * from public.devices where owner_id = $1', params: [secretParam] });
        throw err;
      },
      exec: async () => {},
      transaction: (fn) => fn(failing),
      close: async () => {},
    };
    const logged: Array<Record<string, unknown> | undefined> = [];
    const log: Logger = { info: () => {}, warn: () => {}, error: (_m, f) => logged.push(f) };
    const auth = createDevAuth({ secret: 'dev-secret-for-tests-only-0123456789', clock: () => T0 * 1000 });
    const api = createApi({ db: failing, auth, config: { tokenPepper: PEPPER }, clock: () => T0 * 1000, log });
    const res = await api.handle(new Request(`${BASE}/api/v1/me/queue`, { headers: await auth.headersFor('alice') }));
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ ok: false, errorCode: 'internal_error', message: expect.any(String) });
    expectSafe({ status: 400, body: JSON.parse(text), text, headers: res.headers }, '500 body');
    expect(text).not.toContain(secretParam);
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0])).not.toContain(secretParam);
    expect(logged[0]).toMatchObject({ code: '42P01' });
  });
});

describe('coverage of this file', () => {
  it('sent thousands of hostile requests, nearly all refused, none failed', () => {
    expect(seen.calls).toBeGreaterThan(1500);
    expect(seen.refused / seen.calls).toBeGreaterThan(0.9);
    expect([...seen.statuses.keys()].every((s) => s < 500)).toBe(true);
  });
});

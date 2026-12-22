/**
 * Security invariant 6: a token is checked by HMAC with the server's pepper BEFORE any database
 * lookup. Junk, truncated, tampered and forged tokens are refused with zero database queries, so a
 * flood of guesses costs the database nothing. Wrong-kind tokens are refused (403) the same way.
 * The database spy counts every query, script and transaction the API would send.
 */
import { mintToken } from '@dashlamp/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, PEPPER, type Harness, type Pc } from './helpers.js';

let h: Harness;
let pc: Pc;
let mcp: string;

beforeEach(async () => {
  h = await harness();
  await h.user('alice');
  pc = await h.pairPc('alice');
  mcp = await h.mcpToken('alice');
  await h.sync(pc); // let housekeeping run now, so it cannot run during a measured call
  h.spy.reset();
});

const ROUTES: Array<{ method: string; path: string; body?: unknown }> = [
  { method: 'POST', path: '/api/v1/pc/sync', body: { away: true, sessions: [], waits: [], acks: [], have_event_seq: 0 } },
  { method: 'GET', path: '/api/v1/pc/replies' },
  { method: 'POST', path: '/api/mcp', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
];

function flipLast(token: string): string {
  const last = token[token.length - 1];
  return token.slice(0, -1) + (last === 'A' ? 'B' : 'A');
}

describe('refused before the database', () => {
  const junk: Array<[string, () => Promise<Record<string, string>>]> = [
    ['no Authorization header', async () => ({})],
    ['a Basic header', async () => ({ authorization: 'Basic YWxpY2U6c2VjcmV0' })],
    ['an empty bearer', async () => ({ authorization: 'Bearer ' })],
    ['random text', async () => ({ authorization: 'Bearer hunter2' })],
    ['SQL in the token', async () => ({ authorization: "Bearer ' or 1=1 --" })],
    ['a 10 KB token', async () => ({ authorization: `Bearer ${'a'.repeat(10_000)}` })],
    ['a truncated real token', async () => ({ authorization: `Bearer ${pc.token.slice(0, -4)}` })],
    ['a real token with one character changed', async () => ({ authorization: `Bearer ${flipLast(pc.token)}` })],
    ['a real MCP token with one character changed', async () => ({ authorization: `Bearer ${flipLast(mcp)}` })],
    [
      'a well-formed token minted with another pepper (a forgery)',
      async () => ({ authorization: `Bearer ${(await mintToken({ scope: 'pc', pepper: 'an-attacker-guess-at-the-pepper-0123456789' })).token}` }),
    ],
  ];

  for (const route of ROUTES) {
    for (const [label, headersFor] of junk) {
      it(`${route.method} ${route.path}: ${label} -> 401, zero queries`, async () => {
        const headers = await headersFor();
        h.spy.reset();
        const r = await h.call(route.method, route.path, { as: { headers }, ...(route.body ? { body: route.body } : {}) });
        expect(r.status).toBe(401);
        expect(r.body).toMatchObject({ ok: false });
        expect(['missing_token', 'invalid_token']).toContain(r.body.errorCode);
        expect(r.headers.get('www-authenticate')).toBe('Bearer');
        expect(h.spy.count).toBe(0);
      });
    }
  }
});

describe('wrong kind of token: 403 before the database', () => {
  it('an MCP token on the PC routes', async () => {
    for (const route of ROUTES.slice(0, 2)) {
      h.spy.reset();
      const r = await h.call(route.method, route.path, { as: { token: mcp }, ...(route.body ? { body: route.body } : {}) });
      expect(r.status).toBe(403);
      expect(r.body.errorCode).toBe('wrong_token_scope');
      expect(h.spy.count).toBe(0);
    }
  });

  it('a PC token on the MCP route', async () => {
    const r = await h.call('POST', '/api/mcp', { as: { token: pc.token }, body: ROUTES[2]!.body });
    expect(r.status).toBe(403);
    expect(h.spy.count).toBe(0);
  });

  it('a demo token (valid MAC) is accepted by no route', async () => {
    const demo = (await mintToken({ scope: 'demo', pepper: PEPPER, expiresAt: h.now() + 3600 })).token;
    for (const route of ROUTES) {
      const r = await h.call(route.method, route.path, { as: { token: demo }, ...(route.body ? { body: route.body } : {}) });
      expect(r.status).toBe(403);
    }
    expect(h.spy.count).toBe(0);
  });
});

describe('only a correctly signed token reaches the database', () => {
  it('a genuine but unknown token costs exactly one lookup, then 401', async () => {
    const unknown = (await mintToken({ scope: 'pc', pepper: PEPPER })).token;
    const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: unknown } });
    expect(r.status).toBe(401);
    expect(r.body.errorCode).toBe('invalid_token');
    expect(h.spy.count).toBe(1);
  });

  it('a stored token whose key id was swapped is refused', async () => {
    // Same secret part, different key id: the MAC covers the key id, so this fails the pre-check.
    const parts = pc.token.split('_');
    expect(parts.length).toBeGreaterThan(2);
    const swapped = pc.token.replace(parts[2]!, parts[2]!.split('').reverse().join(''));
    const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: swapped } });
    expect(r.status).toBe(401);
    expect(h.spy.count).toBe(0);
  });

  it('the genuine token works', async () => {
    const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } });
    expect(r.status).toBe(200);
  });
});

describe('guessing is rate limited per address', () => {
  it('after 20 bad tokens the address gets 429 with Retry-After, still without the database', async () => {
    for (let i = 0; i < 20; i++) {
      const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: `junk${i}` }, address: '203.0.113.9' });
      expect(r.status).toBe(401);
    }
    const limited = await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token }, address: '203.0.113.9' });
    expect(limited.status).toBe(429);
    expect(limited.body.errorCode).toBe('rate_limited');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(h.spy.count).toBe(0);
    // Another address is unaffected.
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token }, address: '203.0.113.10' })).status).toBe(200);
    // And the limit lifts.
    h.advance(61);
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token }, address: '203.0.113.9' })).status).toBe(200);
  });
});

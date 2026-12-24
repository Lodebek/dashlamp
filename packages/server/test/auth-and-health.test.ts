/**
 * Sign-in providers and the health routes.
 *   - Dev sign-in cannot be forged, replayed forever, or switched on in production by accident.
 *   - The hosted-platform placeholder fails closed when the platform's answer is not what we expect.
 *   - /api/health never touches the database; /api/health/db does exactly one trivial query.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createApi } from '../src/api.js';
import { createAmplifyAuth } from '../src/auth/amplify.js';
import { createDevAuth, DEV_SESSION_COOKIE, DEV_SESSION_HEADER } from '../src/auth/dev.js';
import type { Db } from '../src/db/types.js';
import { BASE, harness, PEPPER, T0 } from './helpers.js';

const SECRET = 'dev-secret-for-tests-only-0123456789';
const clock = () => T0 * 1000;
const req = (headers: Record<string, string>) => new Request(`${BASE}/api/v1/me/queue`, { headers });

describe('dev sign-in', () => {
  const originalEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it('refuses to start when NODE_ENV is production, unless explicitly allowed', () => {
    process.env.NODE_ENV = 'production';
    expect(() => createDevAuth({ secret: SECRET })).toThrow(/production/);
    expect(() => createDevAuth({ secret: SECRET, allowInProduction: true })).not.toThrow();
  });

  it('refuses a short secret', () => {
    expect(() => createDevAuth({ secret: 'short' })).toThrow();
  });

  it('reads the header and the cookie', async () => {
    const auth = createDevAuth({ secret: SECRET, clock });
    const value = await auth.sessionValue('alice', T0 - 5);
    expect(await auth.getUser(req({ [DEV_SESSION_HEADER]: value }))).toEqual({ userId: 'alice', authenticatedAt: T0 - 5, sessionId: expect.any(String) });
    expect(await auth.getUser(req({ cookie: `other=1; ${DEV_SESSION_COOKIE}=${value}` }))).toEqual({ userId: 'alice', authenticatedAt: T0 - 5, sessionId: expect.any(String) });
    expect(await auth.setCookie('alice')).toMatch(/HttpOnly; SameSite=Lax/);
  });

  it('a value edited to name someone else, or to look recent, is refused', async () => {
    const auth = createDevAuth({ secret: SECRET, clock });
    const value = await auth.sessionValue('alice', T0 - 3600);
    const [v, , at, mac] = value.split('.');
    const asBob = [v, Buffer.from('bob').toString('base64url'), at, mac].join('.');
    const fresher = [v, value.split('.')[1], String(T0), mac].join('.');
    for (const bad of [asBob, fresher, value.slice(0, -2), 'v1.YWxpY2U.1.AAAA', 'garbage', 'x'.repeat(1000)]) {
      expect(await auth.getUser(req({ [DEV_SESSION_HEADER]: bad }))).toBeNull();
    }
  });

  it('a value signed with another secret is refused', async () => {
    const mine = createDevAuth({ secret: SECRET, clock });
    const theirs = createDevAuth({ secret: 'another-secret-entirely-0123456789', clock });
    expect(await mine.getUser(req({ [DEV_SESSION_HEADER]: await theirs.sessionValue('alice') }))).toBeNull();
  });

  it('expired sessions and sessions from the future are refused', async () => {
    const auth = createDevAuth({ secret: SECRET, clock, maxAgeSeconds: 3600 });
    expect(await auth.getUser(req({ [DEV_SESSION_HEADER]: await auth.sessionValue('alice', T0 - 3601) }))).toBeNull();
    expect(await auth.getUser(req({ [DEV_SESSION_HEADER]: await auth.sessionValue('alice', T0 + 3600) }))).toBeNull();
  });

  it('no session: null', async () => {
    expect(await createDevAuth({ secret: SECRET }).getUser(req({}))).toBeNull();
  });
});

describe('hosted sign-in (createAmplifyAuth)', () => {
  /** A token shaped like the platform's: only the middle part (the claims) is read. */
  const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
  const session = (userId: unknown, claims: Record<string, unknown> | null) => ({
    data: { session: { access_token: claims ? jwt(claims) : 'not-a-token', user: { id: userId } } },
    error: null,
  });
  const auth = (result: unknown, extra: Partial<Parameters<typeof createAmplifyAuth>[0]> = {}) =>
    createAmplifyAuth({ serverAuthFor: async () => ({ getSession: async () => result as never }), ...extra });

  it('takes the sign-in time from the token when it carries one', async () => {
    const claims = { sub: 'u_123', session_id: 's_1', amr: [{ method: 'password', timestamp: T0 - 900 }, { method: 'totp', timestamp: T0 - 30 }] };
    expect(await auth(session('u_123', claims)).getUser(req({}))).toEqual({ userId: 'u_123', authenticatedAt: T0 - 30, sessionId: 's_1' });
  });

  it('otherwise asks when the session started, once per session', async () => {
    const asked: string[] = [];
    const a = auth(session('u_123', { sub: 'u_123', session_id: 's_1', amr: ['password'] }), {
      sessionStartedAt: async (userId, sessionId) => {
        asked.push(`${userId}/${sessionId}`);
        return T0 - 120;
      },
    });
    expect(await a.getUser(req({}))).toEqual({ userId: 'u_123', authenticatedAt: T0 - 120, sessionId: 's_1' });
    expect(await a.getUser(req({}))).toEqual({ userId: 'u_123', authenticatedAt: T0 - 120, sessionId: 's_1' });
    expect(asked).toEqual(['u_123/s_1']);
  });

  it('signed out is not an error: a null session means no user and no complaint', async () => {
    const seen: string[] = [];
    for (const r of [null, undefined, {}, { data: null }, { data: { session: null }, error: null }, { error: { message: 'x' } }]) {
      expect(await auth(r, { onShapeMismatch: (w) => seen.push(w) }).getUser(req({}))).toBeNull();
    }
    expect(seen).toEqual([]);
  });

  it('fails closed: an answer without a text user id means signed out, and says so', async () => {
    const seen: string[] = [];
    for (const r of [{ data: { session: 'x' } }, { data: { session: {} } }, session(42, { sub: 'u' }), session('', { sub: 'u' }), session('x'.repeat(201), null)]) {
      expect(await auth(r, { onShapeMismatch: (w) => seen.push(w) }).getUser(req({}))).toBeNull();
    }
    expect(seen.length).toBe(5);
  });

  it('fails closed: a token that names someone else means signed out', async () => {
    expect(await auth(session('alice', { sub: 'bob', session_id: 's_1', amr: [{ method: 'password', timestamp: T0 }] })).getUser(req({}))).toBeNull();
  });

  it('fails closed: no sign-in time means every recent-sign-in route refuses', async () => {
    const cases = [
      auth(session('u_1', null)), // token unreadable
      auth(session('u_1', { sub: 'u_1' })), // no amr times, no session id
      auth(session('u_1', { sub: 'u_1', session_id: 's_1' })), // no lookup given
      auth(session('u_1', { sub: 'u_1', session_id: 's_1' }), { sessionStartedAt: async () => null }),
      auth(session('u_1', { sub: 'u_1', session_id: 's_1' }), { sessionStartedAt: async () => Promise.reject(new Error('down')) }),
      auth(session('u_1', { sub: 'u_1', session_id: 's_1', amr: [{ method: 'password', timestamp: 'soon' }] })),
    ];
    for (const a of cases) expect(await a.getUser(req({}))).toMatchObject({ userId: 'u_1', authenticatedAt: 0 });
  });

  it('reads the session id under the name the live service uses (sid)', async () => {
    const asked: string[] = [];
    const a = auth(session('u_1', { sub: 'u_1', sid: 's_live' }), {
      sessionStartedAt: async (_user: string, id: string) => {
        asked.push(id);
        return T0 - 20;
      },
    });
    expect((await a.getUser(req({})))?.authenticatedAt).toBe(T0 - 20);
    expect(asked).toEqual(['s_live']);
  });

  it('a lookup that failed is asked again next time, not remembered', async () => {
    let calls = 0;
    const a = auth(session('u_1', { sub: 'u_1', session_id: 's_1' }), {
      sessionStartedAt: async () => (++calls === 1 ? null : T0 - 5),
    });
    expect((await a.getUser(req({})))?.authenticatedAt).toBe(0);
    expect((await a.getUser(req({})))?.authenticatedAt).toBe(T0 - 5);
  });

  it('a platform error means signed out, not a crash', async () => {
    const throwing = createAmplifyAuth({ serverAuthFor: async () => ({ getSession: async () => Promise.reject(new Error('down')) }) });
    expect(await throwing.getUser(req({}))).toBeNull();
    const noAuth = createAmplifyAuth({ serverAuthFor: async () => Promise.reject(new Error('not configured')) });
    expect(await noAuth.getUser(req({}))).toBeNull();
  });

  it('describeUser exists only when the host supplies it, and never throws', async () => {
    expect(auth(null).describeUser).toBeUndefined();
    expect(await auth(null, { describeUser: async () => 'person@example.test' }).describeUser?.('u_1')).toBe('person@example.test');
    expect(await auth(null, { describeUser: async () => Promise.reject(new Error('down')) }).describeUser?.('u_1')).toBeNull();
    expect(await auth(null, { describeUser: async () => '' }).describeUser?.('u_1')).toBeNull();
  });
});

describe('health', () => {
  it('/api/health answers without touching the database', async () => {
    const h = await harness();
    h.spy.reset();
    const r = await h.call('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, service: expect.any(String), time: T0 });
    expect(h.spy.count).toBe(0);
  });

  it('/api/health works with no database at all', async () => {
    const broken: Db = {
      query: () => Promise.reject(new Error('no database')),
      exec: () => Promise.reject(new Error('no database')),
      transaction: () => Promise.reject(new Error('no database')),
      close: async () => {},
    };
    const api = createApi({ db: broken, auth: createDevAuth({ secret: SECRET }), config: { tokenPepper: PEPPER } });
    expect((await api.handle(new Request(`${BASE}/api/health`))).status).toBe(200);
    const db = await api.handle(new Request(`${BASE}/api/health/db`));
    expect(db.status).toBe(503);
    expect(db.headers.get('retry-after')).toBe('5');
    expect(await db.json()).toMatchObject({ ok: false, errorCode: 'db_unavailable' });
  });

  it('/api/health/db makes exactly one query and reports how long it took', async () => {
    const h = await harness();
    h.spy.reset();
    const r = await h.call('GET', '/api/health/db');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, db: 'up' });
    expect(r.body.db_ms).toBeTypeOf('number');
    expect(r.body.db_ms).toBeGreaterThanOrEqual(0);
    expect(h.spy.count).toBe(1);
  });
});

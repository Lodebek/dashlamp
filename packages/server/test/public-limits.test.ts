/**
 * The routes that reach the database with no sign-in (the live check and the keep-alive visit)
 * are limited per address, and query at most once in a while however often they are called.
 */
import { describe, expect, it } from 'vitest';
import { harness } from './helpers.js';

describe('GET /api/health/db', () => {
  it('limits one address, without querying for the refused calls', async () => {
    const h = await harness({ config: { publicPingSeconds: 0 } });
    h.spy.reset();
    for (let i = 0; i < 6; i++) expect((await h.call('GET', '/api/health/db')).status).toBe(200);
    expect(h.spy.count).toBe(6);
    const refused = await h.call('GET', '/api/health/db');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(h.spy.count).toBe(6);
    expect((await h.call('GET', '/api/health/db', { address: '203.0.113.9' })).status).toBe(200);
    h.advance(61);
    expect((await h.call('GET', '/api/health/db')).status).toBe(200);
  });

  it('keeps a result for an hour, for every address, and says how old it is', async () => {
    const h = await harness();
    h.spy.reset();
    expect((await h.call('GET', '/api/health/db')).body.age_s).toBe(0);
    h.advance(120);
    expect((await h.call('GET', '/api/health/db', { address: '203.0.113.9' })).body.age_s).toBe(120);
    expect(h.spy.count).toBe(1);
    h.advance(3600);
    expect((await h.call('GET', '/api/health/db')).body.age_s).toBe(0);
    expect(h.spy.count).toBe(2);
  });
});

describe('POST /api/v1/sweep', () => {
  it('needs no sign-in, runs one query and returns nothing about anyone', async () => {
    const h = await harness();
    h.spy.reset();
    const r = await h.call('POST', '/api/v1/sweep');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, db: 'up' });
    expect(h.spy.count).toBe(1);
  });

  it('a visit every six hours queries every time', async () => {
    const h = await harness();
    h.spy.reset();
    for (let i = 0; i < 4; i++) {
      expect((await h.call('POST', '/api/v1/sweep')).status).toBe(200);
      h.advance(6 * 3600);
    }
    expect(h.spy.count).toBe(4);
  });

  it('hammering it neither queries again nor gets past the limit', async () => {
    const h = await harness();
    h.spy.reset();
    for (let i = 0; i < 6; i++) expect((await h.call('POST', '/api/v1/sweep')).status).toBe(200);
    expect((await h.call('POST', '/api/v1/sweep')).status).toBe(429);
    expect(h.spy.count).toBe(1);
  });

  it('is a POST only', async () => {
    const h = await harness();
    expect((await h.call('GET', '/api/v1/sweep')).status).toBe(405);
  });
});

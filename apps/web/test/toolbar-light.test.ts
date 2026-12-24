/**
 * The browser toolbar light (apps/extension) reads the queue without the page-version header,
 * because a store-installed extension cannot keep up with the site's page version. The hosted
 * route lets exactly that one read through and still refuses everything else from an "old page".
 *
 * These tests call the real route handler (src/app/api/[...path]/route.ts). Only the API behind
 * it is replaced, by one that answers 200 to whatever reaches it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handle = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));

vi.mock('@/server/hosted-api', () => ({
  hostedApi: async () => ({ handle }),
  NotConfiguredError: class NotConfiguredError extends Error {},
}));

const SITE = 'https://example-copy.amplify.app';

async function call(method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; errorCode: string | null; reached: boolean }> {
  const route = await import('../src/app/api/[...path]/route');
  const fn = (route as unknown as Record<string, (r: Request) => Promise<Response>>)[method];
  if (!fn) throw new Error(`no ${method} export`);
  const before = handle.mock.calls.length;
  const body = method === 'GET' ? undefined : JSON.stringify({});
  const res = await fn(new Request(`${SITE}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body }));
  const parsed = (await res.json().catch(() => null)) as { errorCode?: string } | null;
  return { status: res.status, errorCode: parsed?.errorCode ?? null, reached: handle.mock.calls.length > before };
}

const LIGHT = { 'x-dashlamp-client': 'light/1' };

describe('the toolbar light reading the queue', () => {
  beforeEach(() => handle.mockClear());

  it('is let through without the page-version header', async () => {
    const r = await call('GET', '/api/v1/me/queue', LIGHT);
    expect(r).toEqual({ status: 200, errorCode: null, reached: true });
  });

  it('is let through with a query string too (the path is what counts)', async () => {
    const r = await call('GET', '/api/v1/me/queue?x=1', LIGHT);
    expect(r.reached).toBe(true);
  });

  it('a later version of the light is let through as well', async () => {
    expect((await call('GET', '/api/v1/me/queue', { 'x-dashlamp-client': 'light/12' })).reached).toBe(true);
  });
});

describe('everything else is still judged as before', () => {
  beforeEach(() => handle.mockClear());

  it('the queue read with neither header is refused as an old page', async () => {
    const r = await call('GET', '/api/v1/me/queue');
    expect(r).toEqual({ status: 409, errorCode: 'page_out_of_date', reached: false });
  });

  it('the page itself, with its current version, still gets through', async () => {
    const { PAGE_VERSION, PAGE_VERSION_HEADER } = await import('../src/lib/page-version');
    expect((await call('GET', '/api/v1/me/queue', { [PAGE_VERSION_HEADER]: String(PAGE_VERSION) })).reached).toBe(true);
  });

  it('no write is loosened: POST, PATCH and DELETE with the light header are refused', async () => {
    for (const [method, path] of [
      ['POST', '/api/v1/me/queue'],
      ['POST', '/api/v1/me/replies'],
      ['POST', '/api/v1/me/devices'],
      ['PATCH', '/api/v1/me/rules/00000000-0000-4000-8000-000000000000'],
      ['DELETE', '/api/v1/me/devices/00000000-0000-4000-8000-000000000000'],
    ] as const) {
      const r = await call(method, path, LIGHT);
      expect(r, `${method} ${path}`).toEqual({ status: 409, errorCode: 'page_out_of_date', reached: false });
    }
  });

  it('other reads are not opened up: devices, rules, replies and decisions with the light header are refused', async () => {
    for (const path of ['/api/v1/me/devices', '/api/v1/me/rules', '/api/v1/me/replies/00000000-0000-4000-8000-000000000000', '/api/v1/me/decisions', '/api/v1/me/queue/', '/api/v1/me/queuex']) {
      const r = await call('GET', path, LIGHT);
      expect(r, path).toEqual({ status: 409, errorCode: 'page_out_of_date', reached: false });
    }
  });

  it('only the exact client name counts', async () => {
    for (const value of ['light', 'light/0', 'light/', 'light/1 extra', 'Light/1', 'other/1', 'light/12345', '']) {
      const r = await call('GET', '/api/v1/me/queue', { 'x-dashlamp-client': value });
      expect(r, JSON.stringify(value)).toEqual({ status: 409, errorCode: 'page_out_of_date', reached: false });
    }
  });

  it('the cross-site guard is unchanged: a cross-site write is refused before anything else', async () => {
    const r = await call('POST', '/api/v1/me/replies', { ...LIGHT, 'sec-fetch-site': 'cross-site' });
    expect(r).toEqual({ status: 403, errorCode: 'cross_site_request', reached: false });
  });
});

describe('the extension reporting its chat tabs', () => {
  beforeEach(() => handle.mockClear());

  it('is let through, and only as a POST naming itself', async () => {
    expect((await call('POST', '/api/v1/me/browser-tabs', LIGHT)).reached).toBe(true);
    expect((await call('POST', '/api/v1/me/browser-tabs', { ...LIGHT, 'sec-fetch-site': 'none' })).reached).toBe(true);
    expect(await call('POST', '/api/v1/me/browser-tabs')).toEqual({ status: 409, errorCode: 'page_out_of_date', reached: false });
    expect((await call('DELETE', '/api/v1/me/browser-tabs', LIGHT)).reached).toBe(false);
  });

  it('is still refused when a web page on another site sends it', async () => {
    const r = await call('POST', '/api/v1/me/browser-tabs', { ...LIGHT, 'sec-fetch-site': 'cross-site' });
    expect(r).toEqual({ status: 403, errorCode: 'cross_site_request', reached: false });
  });
});

describe('fromToolbarLight on its own', () => {
  it('names only the queue read and the chat-tab report, with a light/<n> client', async () => {
    const { fromToolbarLight } = await import('../src/lib/page-version');
    expect(fromToolbarLight('GET', '/api/v1/me/queue', 'light/1')).toBe(true);
    expect(fromToolbarLight('HEAD', '/api/v1/me/queue', 'light/1')).toBe(false);
    expect(fromToolbarLight('GET', '/api/v1/me/queue', null)).toBe(false);
    expect(fromToolbarLight('GET', '/api/v1/pc/sync', 'light/1')).toBe(false);
  });
});

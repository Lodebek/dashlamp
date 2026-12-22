/**
 * A tab left open must not keep running an old version of the app against a new server.
 * The server names its deployment on every answer; the app reloads when that name changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/data/session', () => ({ markFreshNeeded: vi.fn(), markSignedIn: vi.fn(), markSignedOut: vi.fn() }));

type Field = { type: string; value: string };

function answer(build: string | null): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (build) headers.set('x-dashlamp-build', build);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}

describe('an open tab and a new deployment', () => {
  let reload: ReturnType<typeof vi.fn>;
  let fields: Field[];
  let next: string | null;

  beforeEach(() => {
    vi.resetModules();
    reload = vi.fn();
    fields = [];
    next = 'A';
    vi.stubGlobal('fetch', vi.fn(async () => answer(next)));
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { reload },
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    });
    vi.stubGlobal('document', { querySelectorAll: () => fields });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('does nothing while the same deployment keeps answering', async () => {
    const { apiFetch } = await import('../src/data/http');
    await apiFetch('GET', '/me/queue');
    await apiFetch('GET', '/me/queue');
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads once a newer deployment answers', async () => {
    const { apiFetch } = await import('../src/data/http');
    await apiFetch('GET', '/me/queue');
    next = 'B';
    await apiFetch('GET', '/me/queue');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits while a reply is typed and unsent, then reloads', async () => {
    const { apiFetch } = await import('../src/data/http');
    await apiFetch('GET', '/me/queue');
    next = 'B';
    fields = [{ type: 'textarea', value: 'half a reply' }];
    await apiFetch('GET', '/me/queue');
    expect(reload).not.toHaveBeenCalled();
    fields = [{ type: 'textarea', value: '' }];
    await apiFetch('GET', '/me/queue');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a picked option alone does not hold the reload back, and a missing header is ignored', async () => {
    const { apiFetch } = await import('../src/data/http');
    await apiFetch('GET', '/me/queue');
    next = null;
    await apiFetch('GET', '/me/queue');
    expect(reload).not.toHaveBeenCalled();
    next = 'B';
    fields = [{ type: 'radio', value: 'blue' }];
    await apiFetch('GET', '/me/queue');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads on a refused answer too (401 from a newer deployment)', async () => {
    const { apiFetch } = await import('../src/data/http');
    await apiFetch('GET', '/me/queue');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, errorCode: 'not_signed_in', message: 'x' }), { status: 401, headers: { 'x-dashlamp-build': 'B' } })));
    await expect(apiFetch('GET', '/me/queue')).rejects.toThrow();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('says which version of the page it is on every call', async () => {
    const { apiFetch } = await import('../src/data/http');
    const { PAGE_VERSION, PAGE_VERSION_HEADER } = await import('../src/lib/page-version');
    await apiFetch('POST', '/me/replies', { text: 'x' });
    const init = vi.mocked(fetch).mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)[PAGE_VERSION_HEADER]).toBe(String(PAGE_VERSION));
  });

  it('reloads when the server says the page is too old, but not twice in a minute', async () => {
    const { apiFetch } = await import('../src/data/http');
    const old = () => new Response(JSON.stringify({ ok: false, errorCode: 'page_out_of_date', message: 'old' }), { status: 409 });
    vi.stubGlobal('fetch', vi.fn(async () => old()));
    await expect(apiFetch('GET', '/me/queue')).rejects.toThrow('old');
    await expect(apiFetch('GET', '/me/queue')).rejects.toThrow('old');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('which calls the server treats as coming from an old page', () => {
  it('a page call with no version, or an older one, is old', async () => {
    const { fromOldPage, PAGE_VERSION } = await import('../src/lib/page-version');
    expect(fromOldPage('/api/v1/me/queue', null)).toBe(true);
    expect(fromOldPage('/api/v1/me/replies', String(PAGE_VERSION - 1))).toBe(true);
    expect(fromOldPage('/api/v1/me/queue', 'abc')).toBe(true);
  });

  it('the current page, a newer one, and programs are let through', async () => {
    const { fromOldPage, PAGE_VERSION } = await import('../src/lib/page-version');
    expect(fromOldPage('/api/v1/me/queue', String(PAGE_VERSION))).toBe(false);
    expect(fromOldPage('/api/v1/me/queue', String(PAGE_VERSION + 1))).toBe(false);
    expect(fromOldPage('/api/v1/pc/sync', null)).toBe(false);
    expect(fromOldPage('/api/v1/mcp', null)).toBe(false);
    expect(fromOldPage('/api/health', null)).toBe(false);
  });
});

describe('a delivered reply and the question open now', () => {
  it('the same question it was sent for: the confirmation stays', async () => {
    const { isEarlierReply } = await import('../src/lib/answerable');
    expect(isEarlierReply({ state: 'delivered', updated_at: 100 }, { wait_event_id: 'q1', opened_at: 90 }, 'q1')).toBe(false);
  });

  it('a new question after it: the confirmation steps aside, so the new one can be answered', async () => {
    const { isEarlierReply } = await import('../src/lib/answerable');
    expect(isEarlierReply({ state: 'delivered', updated_at: 100 }, { wait_event_id: 'q2', opened_at: 100 }, 'q1')).toBe(true);
  });

  it('the page was opened afterwards: times decide', async () => {
    const { isEarlierReply } = await import('../src/lib/answerable');
    expect(isEarlierReply({ state: 'delivered', updated_at: 100 }, { wait_event_id: 'q2', opened_at: 101 }, null)).toBe(true);
    expect(isEarlierReply({ state: 'delivered', updated_at: 100 }, { wait_event_id: 'q1', opened_at: 60 }, null)).toBe(false);
  });

  it('the page was opened afterwards and the server heard of the delivery late: the reply says what it answered', async () => {
    const { isEarlierReply } = await import('../src/lib/answerable');
    // The next question opened (PC clock, second 34) before the server recorded the delivery (second 35).
    expect(isEarlierReply({ state: 'delivered', updated_at: 35, wait_event_id: 'q1' }, { wait_event_id: 'q2', opened_at: 34 }, null)).toBe(true);
    // And the other way round: clocks that disagree must not unlock the question the reply did answer.
    expect(isEarlierReply({ state: 'delivered', updated_at: 100, wait_event_id: 'q1' }, { wait_event_id: 'q1', opened_at: 130 }, null)).toBe(false);
  });

  it('a reply still on its way, a refused one, or no open question never unlocks anything', async () => {
    const { isEarlierReply } = await import('../src/lib/answerable');
    expect(isEarlierReply({ state: 'queued', updated_at: 100 }, { wait_event_id: 'q2', opened_at: 200 }, 'q1')).toBe(false);
    expect(isEarlierReply({ state: 'refused', updated_at: 100 }, { wait_event_id: 'q2', opened_at: 200 }, 'q1')).toBe(false);
    expect(isEarlierReply({ state: 'delivered', updated_at: 100 }, null, 'q1')).toBe(false);
  });
});

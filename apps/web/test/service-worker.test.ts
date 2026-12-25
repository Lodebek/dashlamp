/**
 * public/sw.js, run in a sandbox with a pretend browser around it. The same file runs in real
 * Chrome in packages/e2e/test/notifications.test.ts; this covers the cases a browser cannot be
 * made to produce on demand (a push that is not JSON, a hostile URL, a window that cannot be moved).
 *
 * The rules: a fetch listener that answers only the share request, and no cache; every push that is not a "clear" shows a notification
 * (Safari revokes a subscription for pushes that show nothing); a clear closes only its own tag;
 * a tap opens only this app's session pages.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { fakeIndexedDB } from './fake-indexeddb';

const SOURCE = readFileSync(fileURLToPath(new URL('../public/sw.js', import.meta.url)), 'utf8');
const ORIGIN = 'https://app.example';
const SID = '0f8fad5b-d9cb-469f-a165-70867728950e';

interface Shown {
  title: string;
  options: { body?: string; tag?: string; renotify?: boolean; silent?: boolean; vibrate?: number[]; requireInteraction?: boolean; icon?: string; badge?: string; timestamp?: number; actions?: { action: string; title: string }[]; data?: { url?: string } };
  closed: boolean;
}

interface FakeWindow {
  url: string;
  focused: number;
  navigatedTo: string[];
  controlled: boolean;
}

function worker(windows: FakeWindow[] = [], navigator: unknown = undefined, fetchImpl: (url: string, init: any) => Promise<{ ok: boolean }> = async () => ({ ok: true }), indexedDB: unknown = fakeIndexedDB()) {
  const calls = { skipWaiting: 0, claim: 0, fetches: [] as { url: string; init: any }[] };
  const listeners = new Map<string, (e: any) => void>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  const client = (w: FakeWindow): any => ({
    get url() {
      return w.url;
    },
    focus: async () => {
      w.focused++;
      return client(w);
    },
    navigate: async (url: string) => {
      if (!w.controlled) throw new TypeError('not controlled');
      w.navigatedTo.push(url);
      w.url = url;
      return client(w);
    },
  });
  const self: any = {
    location: new URL(`${ORIGIN}/sw.js`),
    navigator,
    indexedDB,
    addEventListener: (type: string, fn: (e: any) => void) => listeners.set(type, fn),
    skipWaiting: () => {
      calls.skipWaiting++;
    },
    registration: {
      showNotification: async (title: string, options: Shown['options']) => {
        if (options.tag) for (const s of shown) if (s.options.tag === options.tag) s.closed = true;
        shown.push({ title, options, closed: false });
      },
      getNotifications: async ({ tag }: { tag?: string } = {}) =>
        shown.filter((s) => !s.closed && (!tag || s.options.tag === tag)).map((s) => ({ close: () => (s.closed = true) })),
      pushManager: { subscribe: async () => ({}) },
    },
    clients: {
      claim: async () => {
        calls.claim++;
      },
      matchAll: async () => windows.map(client),
      openWindow: async (url: string) => {
        opened.push(url);
        return null;
      },
    },
  };
  const fakeFetch = async (url: string, init: any) => {
    calls.fetches.push({ url, init });
    return fetchImpl(url, init);
  };
  vm.runInNewContext(SOURCE, { self, URL, console, fetch: fakeFetch, TextEncoder, btoa, Number, JSON, Response, Set, encodeURIComponent });
  const fire = async (type: string, event: Record<string, unknown>) => {
    let wait: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  };
  const push = (data: unknown) =>
    fire('push', {
      data:
        data === undefined
          ? null
          : {
              json: () => (typeof data === 'string' ? JSON.parse(data) : data),
            },
    });
  const record = () => (indexedDB as ReturnType<typeof fakeIndexedDB>).rows('dashlamp-notification-record', 'entries');
  return { listeners, shown, opened, calls, fire, push, record, visible: () => shown.filter((s) => !s.closed) };
}

const wait = { v: 1, type: 'wait', session_id: SID, title: 'DashLamp', body: 'Fix the login page is asking a question', url: `/app/session/${SID}`, tag: `session-${SID}` };

describe('the notifications worker', () => {
  it('handles push, notificationclick and pushsubscriptionchange, and answers only the share request and has no cache', async () => {
    const w = worker();
    expect([...w.listeners.keys()].sort()).toEqual(['activate', 'fetch', 'install', 'notificationclick', 'push', 'pushsubscriptionchange']);
    expect(SOURCE).not.toMatch(/\bcaches\b/);
    expect(SOURCE.match(/respondWith/g)).toHaveLength(1);
    const ask = async (method: string, url: string, form: Record<string, string> = {}) => {
      let answer: Promise<Response> | undefined;
      w.listeners.get('fetch')!({
        request: { method, url, formData: async () => ({ get: (k: string) => form[k] ?? null }) },
        respondWith: (r: Promise<Response>) => (answer = r),
      });
      return answer ? (await answer).headers.get('location') : null;
    };
    for (const [method, url] of [['GET', `${ORIGIN}/app/share`], ['GET', `${ORIGIN}/app`], ['POST', `${ORIGIN}/api/v1/me/replies`], ['POST', 'https://elsewhere.example/app/share']] as const) {
      expect(await ask(method, url)).toBeNull();
    }
    expect(await ask('POST', `${ORIGIN}/app/share`, { title: 'A note', text: 'Fix the & link', url: 'https://x.example/?a=1' })).toBe(
      `${ORIGIN}/app/new#shared=${encodeURIComponent('A note\nFix the & link\nhttps://x.example/?a=1')}`,
    );
    expect(await ask('POST', `${ORIGIN}/app/share`)).toBe(`${ORIGIN}/app/new`);
    // The one network call is "Mark read" on a result notification, and nothing else calls fetch.
    expect(SOURCE.match(/\bfetch\s*\(/g)).toHaveLength(1);
  });

  it('shows the notification the server sent, one per session', async () => {
    const w = worker();
    await w.push(wait);
    await w.push({ ...wait, body: 'Fix the login page wants approval' });
    expect(w.visible()).toHaveLength(1);
    expect(w.visible()[0]).toMatchObject({ title: 'DashLamp', options: { body: 'Fix the login page wants approval', tag: `session-${SID}`, renotify: true, data: { url: `/app/session/${SID}` } } });
  });

  it('level 1 is as noticeable as a web notification may be', async () => {
    const w = worker();
    await w.push({ ...wait, level: 1 });
    const o = w.visible()[0]!.options;
    expect(o).toMatchObject({ silent: false, requireInteraction: true, renotify: true, tag: `session-${SID}`, badge: '/icons/badge-96.png' });
    expect(o.actions).toBeUndefined(); // a Needs you is answered in the app: no button
    expect(o.vibrate?.length).toBeGreaterThan(1);
    // No large picture: it would take a third of the width from the words.
    expect(o).not.toHaveProperty('icon');
    expect(o).not.toHaveProperty('image');
    expect(typeof o.timestamp).toBe('number');
    // No level at all (an older server) is read as level 1.
    await w.push({ ...wait, body: 'older server' });
    expect(w.visible()[0]!.options.requireInteraction).toBe(true);
  });

  it('level 2 arrives quietly: no sound, no buzz, no waiting for a tap', async () => {
    const w = worker();
    await w.push({ v: 1, type: 'result', session_id: SID, title: 'DashLamp', body: 'Fix the login page has new results', url: `/app/session/${SID}`, tag: `session-${SID}`, level: 2 });
    const o = w.visible()[0]!.options;
    expect(o).toMatchObject({ silent: true, tag: `session-${SID}`, renotify: false });
    expect(o.vibrate).toBeUndefined();
    expect(o.requireInteraction).toBeUndefined();
    expect(o.actions).toBeUndefined();
  });

  it('the test notification has the level 1 look and no tag', async () => {
    const w = worker();
    await w.push({ v: 1, type: 'test', session_id: '', title: 'DashLamp', body: 'Test notification.', url: '/app', tag: '', level: 1 });
    const o = w.visible()[0]!.options;
    expect(o).toMatchObject({ silent: false, requireInteraction: true });
    expect(o.tag).toBeUndefined();
    expect(o.renotify).toBeUndefined();
  });

  it('the service worker takes over at once and checks for an update at install and activate', async () => {
    const w = worker();
    await w.fire('install', {});
    await w.fire('activate', {});
    expect(w.calls.skipWaiting).toBe(1);
    expect(w.calls.claim).toBe(1);
  });

  it('knows the same page version as the app, so its Mark read is not refused as an old page', () => {
    const v = /export const PAGE_VERSION = (\d+);/.exec(readFileSync(fileURLToPath(new URL('../src/lib/page-version.ts', import.meta.url)), 'utf8'))![1];
    expect(SOURCE).toContain(`const PAGE_VERSION = ${v};`);
  });

  describe('the buttons', () => {
    const result = { v: 1, type: 'result', session_id: SID, title: 'demo finished', body: 'Ran 45 min. Tap to read the results.', url: `/app/session/${SID}`, tag: `session-${SID}`, level: 2, mark_finished_at: 1_800_000_000 };
    const tapRead = (w: ReturnType<typeof worker>, data: unknown) => {
      const closed: boolean[] = [];
      return w.fire('notificationclick', { action: 'read', notification: { data, close: () => closed.push(true) } }).then(() => closed);
    };

    it('a result offers Mark read only when it names the finish; Needs you offers no button', async () => {
      const w = worker();
      await w.push(result);
      expect(w.visible()[0]!.options.actions).toEqual([{ action: 'read', title: 'Mark read' }]);
      const w2 = worker();
      await w2.push({ ...result, mark_finished_at: undefined });
      expect(w2.visible()[0]!.options.actions).toBeUndefined();
      const w3 = worker();
      await w3.push({ ...wait, level: 1 });
      expect(w3.visible()[0]!.options.actions).toBeUndefined();
      const w4 = worker();
      await w4.push({ ...result, mark_finished_at: 'soon' });
      expect(w4.visible()[0]!.options.actions).toBeUndefined();
    });

    it('Mark read sends the same wrapped request the app does, closes the notification and opens nothing', async () => {
      const w = worker();
      await w.push(result);
      const data = (w.shown[0]!.options as { data: unknown }).data;
      const closed = await tapRead(w, data);
      expect(closed).toEqual([true]);
      expect(w.calls.fetches).toHaveLength(1);
      const f = w.calls.fetches[0]!;
      expect(f.url).toBe(`/api/v1/me/sessions/${SID}/mark`);
      expect(f.init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
      expect(f.init.headers['x-dashlamp-page']).toBe('2');
      const wrapped = JSON.parse(f.init.body) as { $b64: string };
      expect(JSON.parse(Buffer.from(wrapped.$b64, 'base64url').toString('utf8'))).toEqual({ action: 'read', finished_at: 1_800_000_000 });
      expect(w.opened).toEqual([]);
    });

    it('when the request fails or is refused, the tap opens the session instead', async () => {
      for (const impl of [async () => ({ ok: false }), async () => Promise.reject(new TypeError('offline'))]) {
        const w = worker([], undefined, impl as never);
        await w.push(result);
        await tapRead(w, (w.shown[0]!.options as { data: unknown }).data);
        expect(w.opened).toEqual([`${ORIGIN}/app/session/${SID}`]);
      }
    });

    it('a hostile or missing mark never makes a request', async () => {
      const w = worker();
      await tapRead(w, { url: `/app/session/${SID}`, mark: { session: '../../x', finishedAt: 5 } });
      await tapRead(w, { url: `/app/session/${SID}` });
      expect(w.calls.fetches).toHaveLength(0);
      expect(w.opened).toHaveLength(2);
    });
  });

  it('always shows something, whatever arrives', async () => {
    for (const data of [undefined, 'not json', { type: 'something new' }, { type: 'wait', title: '', body: 42 }, []]) {
      const w = worker();
      await w.push(data);
      expect(w.visible(), JSON.stringify(data)).toHaveLength(1);
      expect(w.visible()[0]!.title).toBe('DashLamp');
      expect(w.visible()[0]!.options.data?.url).toBe('/app');
    }
  });

  it('a clear closes only that session\'s notification', async () => {
    const w = worker();
    const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    await w.push(wait);
    await w.push({ ...wait, session_id: other, url: `/app/session/${other}`, tag: `session-${other}` });
    await w.push({ v: 1, type: 'clear', session_id: SID, tag: `session-${SID}` });
    expect(w.visible().map((s) => s.options.tag)).toEqual([`session-${other}`]);
  });

  it('opens only this app\'s session pages', async () => {
    for (const url of ['https://evil.example/x', '//evil.example/x', 'javascript:alert(1)', '/app/session/../../admin', '/somewhere']) {
      const w = worker();
      await w.push({ ...wait, url });
      expect(w.visible()[0]!.options.data?.url, url).toBe('/app');
    }
  });

  it('a tap: focuses the page if it is open, moves an open app page there, or opens a window', async () => {
    const target = `${ORIGIN}/app/session/${SID}`;
    const tap = (w: ReturnType<typeof worker>) => w.fire('notificationclick', { notification: { data: { url: `/app/session/${SID}` }, close: () => undefined } });

    const there: FakeWindow = { url: target, focused: 0, navigatedTo: [], controlled: true };
    const a = worker([there]);
    await tap(a);
    expect([there.focused, there.navigatedTo, a.opened]).toEqual([1, [], []]);

    const queue: FakeWindow = { url: `${ORIGIN}/app`, focused: 0, navigatedTo: [], controlled: true };
    const b = worker([queue]);
    await tap(b);
    expect([queue.focused, queue.navigatedTo, b.opened]).toEqual([1, [target], []]);

    const stranger: FakeWindow = { url: `${ORIGIN}/app`, focused: 0, navigatedTo: [], controlled: false };
    const c = worker([stranger]);
    await tap(c);
    expect(c.opened).toEqual([target]);

    const d = worker([]);
    await tap(d);
    expect(d.opened).toEqual([target]);
  });

  it('a result push shows a notification of its own kind', async () => {
    const w = worker();
    await w.push({ v: 1, type: 'result', session_id: SID, title: 'DashLamp', body: 'Fix the login page finished', url: `/app/session/${SID}`, tag: `session-${SID}` });
    expect(w.visible()).toHaveLength(1);
    expect(w.visible()[0]!.options.body).toBe('Fix the login page finished');
    const bare = worker();
    await bare.push({ v: 1, type: 'result' });
    expect(bare.visible()[0]!.options.body).toBe('A session has a result for you.');
  });
});

describe('the record of pushes received', () => {
  const clear = { v: 1, type: 'clear', session_id: SID, tag: `session-${SID}` };

  it('one line per push: the kind and what was done, and nothing that says which session', async () => {
    const w = worker();
    await w.push(wait);
    await w.push(clear);
    await w.push(clear);
    await w.push({ ...wait, type: 'result', level: 2 });
    await w.push({ v: 1, type: 'test', title: 'DashLamp', body: 'Test notification.', tag: '' });
    await w.push('not json');
    expect(w.record().map(({ at, ...e }) => e)).toEqual([
      { type: 'needs', level: 1, shown: true },
      { type: 'clear', shown: false, closed: 1 },
      { type: 'clear', shown: false, closed: 0 },
      { type: 'result', level: 2, shown: true },
      { type: 'test', level: 1, shown: true },
      { type: 'other', level: 1, shown: true },
    ]);
    expect(w.record().every((e) => typeof e.at === 'number')).toBe(true);
    expect(JSON.stringify(w.record())).not.toMatch(/0f8fad5b|DashLamp|login/);
  });

  it('keeps the newest thirty', async () => {
    const w = worker();
    for (let i = 0; i < 33; i++) await w.push(i === 0 ? clear : wait);
    expect(w.record()).toHaveLength(30);
    expect(w.record().every((e) => e.type === 'needs')).toBe(true);
  });

  it('storage that is missing, throws or fails never costs the notification', async () => {
    const failing = {
      open: () => {
        const req: any = {};
        queueMicrotask(() => req.onerror());
        return req;
      },
    };
    for (const broken of [null, { open: () => { throw new Error('no'); } }, failing]) {
      const w = worker([], undefined, undefined, broken);
      await w.push(wait);
      expect(w.visible()).toHaveLength(1);
      await w.push(clear);
      expect(w.visible()).toHaveLength(0);
    }
  });

  it('writes only after the notification is up, so storage that never answers cannot delay it', async () => {
    let upAtOpen = -1;
    const w: ReturnType<typeof worker> = worker([], undefined, undefined, {
      open: () => {
        upAtOpen = w.visible().length;
        return {};
      },
    });
    void w.push(wait);
    await new Promise((r) => setTimeout(r, 0));
    expect(w.visible()).toHaveLength(1);
    expect(upAtOpen).toBe(1);
  });
});

describe('the app icon count carried by a push', () => {
  function badgeNav() {
    const calls: Array<[string, number?]> = [];
    return {
      calls,
      nav: {
        setAppBadge: async (n?: number) => void calls.push(['set', n]),
        clearAppBadge: async () => void calls.push(['clear']),
      },
    };
  }

  it('sets the count from any push that carries one, and still shows the notification', async () => {
    const { nav, calls } = badgeNav();
    const w = worker([], nav);
    await w.push({ ...wait, badge: 5 });
    await w.push({ v: 1, type: 'result', session_id: SID, body: 'done', url: `/app/session/${SID}`, tag: `session-${SID}`, badge: 7 });
    expect(calls).toEqual([['set', 5], ['set', 7]]);
    expect(w.visible()).toHaveLength(1);
  });

  it('a clear push can carry the count too (zero clears it) and closes only its own notification', async () => {
    const { nav, calls } = badgeNav();
    const w = worker([], nav);
    await w.push(wait);
    await w.push({ v: 1, type: 'clear', session_id: SID, tag: `session-${SID}`, badge: 2 });
    await w.push({ v: 1, type: 'clear', session_id: SID, tag: `session-${SID}`, badge: 0 });
    expect(calls).toEqual([['set', 2], ['clear']]);
    expect(w.visible()).toHaveLength(0);
  });

  it('ignores a count that is not a non-negative whole number', async () => {
    const { nav, calls } = badgeNav();
    const w = worker([], nav);
    for (const badge of [-1, 1.5, '3', null, Number.NaN, Infinity]) await w.push({ ...wait, badge });
    await w.push(wait);
    expect(calls).toEqual([]);
  });

  it('never throws and never costs the notification: a browser without badges, or one that fails', async () => {
    const without = worker([], {});
    await without.push({ ...wait, badge: 3 });
    expect(without.visible()).toHaveLength(1);
    const none = worker([], undefined);
    await none.push({ ...wait, badge: 3 });
    expect(none.visible()).toHaveLength(1);
    const failing = worker([], { setAppBadge: async () => { throw new Error('no'); }, clearAppBadge: () => { throw new Error('no'); } });
    await failing.push({ ...wait, badge: 3 });
    await failing.push({ ...wait, badge: 0 });
    expect(failing.visible()).toHaveLength(1);
  });
});

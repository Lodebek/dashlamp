import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRecord, clearSlowLoads, describeLoad, fileName, isSlow, keepSlowLoad, readSlowLoads, type Entry, type LoadRecord } from '../src/lib/slow-load';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
});

const nav = (extra: Record<string, unknown> = {}): Entry => ({ name: 'https://x.test/app', entryType: 'navigation', startTime: 0, responseEnd: 9400, type: 'navigate', ...extra });
const paint = (ms: number): Entry => ({ name: 'first-contentful-paint', entryType: 'paint', startTime: ms });
const res = (name: string, duration: number, responseEnd: number, initiatorType = 'link'): Entry => ({ name, entryType: 'resource', startTime: responseEnd - duration, duration, responseEnd, initiatorType });
const build = (entries: Entry[], extra: Partial<Parameters<typeof buildRecord>[0]> = {}) =>
  buildRecord({ entries, path: '/app', at: Date.UTC(2026, 11, 22, 4, 52), now: 12_000, hidden: false, ...extra });

describe('a slow load record', () => {
  it('turns the timings into numbers and file names, and a sentence', () => {
    const r = build([
      nav(),
      paint(9800),
      res('https://x.test/_next/static/a.css?v=secret', 100, 9500),
      res('https://x.test/_next/static/b.js', 300, 9700, 'script'),
      res('https://x.test/api/v1/me/queue', 500, 10400, 'fetch'),
      res('https://x.test/api/v1/me/looking', 700, 10900, 'fetch'),
    ]);
    expect(r.slowestStyle).toEqual({ file: 'a.css', ms: 100 });
    expect(r.slowestScript).toEqual({ file: 'b.js', ms: 300 });
    expect(r.firstData).toBe(10400);
    expect(JSON.stringify(r)).not.toMatch(/https|secret|x\.test/);
    expect(isSlow(r, true)).toBe(true);
    expect(describeLoad(r)).toContain('page took 9.8 s to appear. Waiting for the page itself: 9.4 s. Styles: 0.1 s. First data: 0.6 s after that.');
  });

  it('copes with a browser that gives no paint or navigation entries', () => {
    const safari = build([nav(), res('/api/v1/me/queue', 100, 9900, 'fetch')]);
    expect(safari.firstContentfulPaint).toBeUndefined();
    expect(isSlow(safari, true)).toBe(true);
    expect(describeLoad(safari)).toContain('does not say when it appeared');
    const nothing = build([], { now: 2000 });
    expect(nothing.nav).toEqual({});
    expect(isSlow(nothing, true)).toBe(false);
    expect(describeLoad(nothing)).toContain('No data had arrived after 2.0 s.');
  });

  it('keeps the background worker, the delivery and a reload', () => {
    const r = build([nav({ workerStart: 12.4, deliveryType: 'cache', type: 'reload', transferSize: 0, responseEnd: 40 }), paint(3500)]);
    expect(r.nav).toMatchObject({ workerStart: 12, transferSize: 0 });
    expect(r.delivery).toBe('cache');
    expect(describeLoad(r)).toContain('reloaded page took 3.5 s');
  });

  it('keeps nothing for a quick load, and waits longer for data than for paint', () => {
    const quick = build([nav({ responseEnd: 100 }), paint(400), res('/api/v1/me/queue', 100, 900, 'fetch')]);
    expect(isSlow(quick, true)).toBe(false);
    const slowData = build([nav({ responseEnd: 100 }), paint(400), res('/api/v1/me/queue', 8000, 8500, 'fetch')]);
    expect(isSlow(slowData, true)).toBe(true);
    expect(isSlow(slowData, false)).toBe(false);
    // Still nothing after twelve seconds is slow too.
    expect(isSlow(build([nav({ responseEnd: 100 }), paint(400)]), true)).toBe(true);
  });

  it('says when the tab was in the background, and drops queries and ids from the page', () => {
    const r = build([paint(5000)], { hidden: true, path: '/app/session/01234567-89ab-cdef-0123-456789abcdef?x=1' });
    expect(r.page).toBe('/app/session/:id');
    expect(describeLoad(r)).toContain('in the background');
    expect(fileName('https://a.test/b/c.css?d#e')).toBe('c.css');
  });

  it('keeps the newest five until cleared, and ignores damaged storage', () => {
    for (let i = 1; i <= 7; i++) keepSlowLoad({ at: i, page: '/app', nav: {}, waited: i } satisfies LoadRecord);
    expect(readSlowLoads().map((r) => r.at)).toEqual([7, 6, 5, 4, 3]);
    clearSlowLoads();
    expect(readSlowLoads()).toEqual([]);
    store.set('dashlamp-slow-loads', '{nonsense');
    expect(readSlowLoads()).toEqual([]);
  });
});

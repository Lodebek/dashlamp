import { describe, expect, it } from 'vitest';
import { clearBadge, setBadge } from '../src/lib/badge';

function fake(opts: { reject?: boolean; throws?: boolean; partial?: boolean } = {}) {
  const calls: Array<[string, number?]> = [];
  const nav: Record<string, unknown> = {};
  if (!opts.partial) {
    nav.setAppBadge = (n?: number) => {
      calls.push(['set', n]);
      if (opts.throws) throw new Error('no');
      return opts.reject ? Promise.reject(new Error('no')) : Promise.resolve();
    };
    nav.clearAppBadge = () => {
      calls.push(['clear']);
      return Promise.resolve();
    };
  }
  return { nav, calls };
}

describe('the app icon badge', () => {
  it('sets the count, and clears at zero', () => {
    const { nav, calls } = fake();
    setBadge(4, nav);
    setBadge(0, nav);
    expect(calls).toEqual([['set', 4], ['clear']]);
  });

  it('clearBadge clears; odd counts become whole non-negative numbers', () => {
    const { nav, calls } = fake();
    clearBadge(nav);
    setBadge(-3, nav);
    setBadge(2.9, nav);
    setBadge(Number.NaN, nav);
    expect(calls).toEqual([['clear'], ['clear'], ['set', 2], ['clear']]);
  });

  it('never throws: a browser without it, one that throws, one that rejects, or no navigator at all', async () => {
    expect(() => setBadge(3, fake({ partial: true }).nav)).not.toThrow();
    expect(() => setBadge(3, fake({ throws: true }).nav)).not.toThrow();
    expect(() => setBadge(3, fake({ reject: true }).nav)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0)); // an unhandled rejection would fail the run
    expect(() => setBadge(3)).not.toThrow(); // node has no setAppBadge on its navigator
  });
});

/**
 * The page's side of the change counter: it must announce a change exactly when real data needs
 * reading again, keep quiet otherwise (every announcement costs a database read), and step aside
 * when the cached number cannot be trusted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeSeq, COUNTER_POLL_MS, counterOn, counterProblem, look, noteMark, onChange, resetChangeSignalForTests, seenMark } from '../src/lib/change-signal';

const KEY = `${Buffer.from('user-1').toString('base64url')}.${'0f'.repeat(16)}`;

let cached: number | 'gone' | 'down' = 1;
const calls: Array<{ url: string; init: RequestInit }> = [];
const fetcher = async (url: string, init: RequestInit): Promise<Response> => {
  calls.push({ url, init });
  if (cached === 'gone') return new Response(JSON.stringify({ ok: false, errorCode: 'no_such_counter' }), { status: 404 });
  if (cached === 'down') return new Response('nope', { status: 503 });
  return new Response(JSON.stringify({ ok: true, mark: cached }), { status: 200 });
};

let told = 0;
let off: () => void = () => undefined;
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  resetChangeSignalForTests(fetcher);
  cached = 1;
  calls.length = 0;
  told = 0;
  off = onChange(() => void told++);
});
afterEach(() => {
  off();
  resetChangeSignalForTests();
  vi.useRealTimers();
});

describe('the change signal', () => {
  it('does nothing until a real read has given it the key', async () => {
    expect(counterOn()).toBe(false);
    await look();
    expect(calls).toHaveLength(0);
  });

  it('reads the cached counter without the sign-in cookie, from the key it was given', async () => {
    noteMark(1, KEY);
    await look();
    expect(calls[0]!.url).toBe(`/api/v1/mark/${KEY}`);
    expect(calls[0]!.init.credentials).toBe('omit');
    expect(calls[0]!.init.cache).toBe('no-store');
    expect(seenMark()).toBe(1);
  });

  it('ignores a key or a number that is not the expected shape', async () => {
    for (const [mark, key] of [[1, '../../admin'], [1, `${KEY}/x`], [-1, KEY], [1.5, KEY], ['1', KEY], [1, undefined]] as Array<[unknown, unknown]>) {
      noteMark(mark, key);
    }
    expect(counterOn()).toBe(false);
  });

  it('tells the listeners once on the first look, then says nothing while the number has not moved', async () => {
    noteMark(7, KEY);
    cached = 7;
    await look();
    // Once: data read before this first look may predate a change the queue read already counted.
    expect(told).toBe(1);
    for (let i = 0; i < 5; i++) await look();
    expect(told).toBe(1);
  });

  it('announces a move once, and not again once a real read has covered it', async () => {
    noteMark(7, KEY);
    cached = 7;
    await look();
    told = 0;
    cached = 8;
    await look();
    await look();
    expect(told).toBe(1);
    noteMark(8, KEY); // the real read the announcement caused
    await look();
    expect(told).toBe(1);
  });

  it('announces a move even when a queue read has already covered it (other data may not have)', async () => {
    // The order that left a session page stale: the page reads a session's detail, a change
    // lands, and the queue read that follows already counts that change. The queue is up to
    // date; the detail is not. The counter moving is what gets the detail read again.
    noteMark(7, KEY);
    cached = 7;
    await look();
    told = 0;
    noteMark(8, KEY); // the queue read saw the change before the cached number did
    cached = 8;
    await look();
    expect(told).toBe(1);
    await look();
    expect(told).toBe(1);
  });

  it('announces again if the real read still has not covered the change a little later', async () => {
    noteMark(7, KEY);
    cached = 7;
    await look();
    told = 0;
    cached = 8;
    await look();
    expect(told).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * COUNTER_POLL_MS); // the timer's own looks
    expect(told).toBe(2);
  });

  it('a failing route is tried again and changes nothing', async () => {
    noteMark(7, KEY);
    cached = 'down';
    await look();
    expect(counterOn()).toBe(true);
    expect(told).toBe(0);
    expect(seenMark()).toBeNull();
    cached = 9;
    await look();
    expect(told).toBe(1);
  });

  it('no such counter: gives up, and tells the listeners so they poll again', async () => {
    noteMark(7, KEY);
    cached = 'gone';
    await look();
    expect(counterOn()).toBe(false);
    expect(counterProblem()).toBe('no_counter');
    expect(told).toBe(1);
    const n = calls.length;
    await look();
    expect(calls).toHaveLength(n); // and stops asking
  });

  it('a cached number that stays behind a real read is called stale after 20 seconds, not before', async () => {
    noteMark(9, KEY);
    cached = 8;
    await look();
    expect(told).toBe(1); // the first look
    await vi.advanceTimersByTimeAsync(19_000);
    expect(counterOn()).toBe(true);
    expect(told).toBe(1);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(counterProblem()).toBe('stale');
    expect(told).toBe(2); // and once more, to say "poll on a timer again"
  });

  it('a cached number that catches up in time is fine', async () => {
    noteMark(9, KEY);
    cached = 8;
    await look();
    await vi.advanceTimersByTimeAsync(10_000);
    cached = 9;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(counterOn()).toBe(true);
    expect(told).toBe(2); // the first look, and the cached number moving from 8 to 9
  });

  it('another account signing in on the same tab starts from nothing', async () => {
    noteMark(50, KEY);
    cached = 50;
    await look();
    const other = `${Buffer.from('user-2').toString('base64url')}.${'1e'.repeat(16)}`;
    noteMark(3, other);
    expect(seenMark()).toBeNull();
    told = 0;
    cached = 3;
    await look();
    expect(calls[calls.length - 1]!.url).toBe(`/api/v1/mark/${other}`);
    expect(told).toBe(1); // a first look again, for the new account
    await look();
    expect(told).toBe(1);
  });
});

describe('the change count, for anything that shares a request', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    resetChangeSignalForTests(fetcher);
    cached = 1;
  });
  afterEach(() => {
    resetChangeSignalForTests();
    vi.useRealTimers();
  });

  it('goes up exactly when the listeners are told, so a request from before can be recognised', async () => {
    const off2 = onChange(() => undefined);
    noteMark(7, KEY);
    cached = 7;
    await look(); // the first look tells once
    const afterFirst = changeSeq();
    await look();
    await look();
    expect(changeSeq()).toBe(afterFirst); // nothing moved, nobody told
    cached = 8;
    await look();
    expect(changeSeq()).toBe(afterFirst + 1);
    cached = 'gone';
    await look(); // giving up tells too: the hooks must read again
    expect(changeSeq()).toBe(afterFirst + 2);
    off2();
  });
});

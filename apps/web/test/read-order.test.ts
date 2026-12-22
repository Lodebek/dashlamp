/**
 * Overlapping reads of the same data: the page must end up showing the newest answer, whatever
 * order the answers arrive in. (December 20: a session's second question did not appear for a
 * minute, because an earlier read answered after a later one and put the older data back.)
 */
import { describe, expect, it } from 'vitest';
import { giveUpAfter, readOrder } from '../src/lib/read-order';

/** A stand-in for the page: reads `source` after `delayMs`, and shows what the read rules allow. */
function page() {
  const order = readOrder();
  const p = { shown: null as string | null, error: null as string | null };
  const read = async (answer: Promise<string>): Promise<void> => {
    const id = order.begin();
    try {
      const data = await answer;
      if (order.accept(id)) {
        p.shown = data;
        p.error = null;
      }
    } catch (e) {
      if (order.accept(id)) p.error = (e as Error).message;
    }
  };
  return { p, read };
}
const later = <T>(ms: number, value: T): Promise<T> => new Promise((r) => setTimeout(() => r(value), ms));
const failLater = (ms: number, why: string): Promise<string> => new Promise((_, rej) => setTimeout(() => rej(new Error(why)), ms));

describe('answers to overlapping reads', () => {
  it('in order: each one is shown', async () => {
    const { p, read } = page();
    await read(later(1, 'first'));
    await read(later(1, 'second'));
    expect(p.shown).toBe('second');
  });

  it('the earlier read answering last does not put older data back', async () => {
    const { p, read } = page();
    const slowOld = read(later(40, 'before the change'));
    const fastNew = read(later(5, 'after the change'));
    await fastNew;
    expect(p.shown).toBe('after the change');
    await slowOld;
    expect(p.shown).toBe('after the change');
  });

  it('an earlier read that answers first is still shown, until the later one arrives', async () => {
    const { p, read } = page();
    const a = read(later(5, 'older'));
    const b = read(later(40, 'newer'));
    await a;
    expect(p.shown).toBe('older');
    await b;
    expect(p.shown).toBe('newer');
  });

  it('an earlier read failing late does not show an error over newer data', async () => {
    const { p, read } = page();
    const slowFail = read(failLater(40, 'timed out'));
    const fastNew = read(later(5, 'fine'));
    await Promise.all([slowFail, fastNew]);
    expect(p.shown).toBe('fine');
    expect(p.error).toBeNull();
  });

  it('the newest read failing is reported', async () => {
    const { p, read } = page();
    await read(later(1, 'fine'));
    await read(failLater(1, 'offline'));
    expect(p.error).toBe('offline');
    expect(p.shown).toBe('fine'); // the old data stays on screen
  });

  it('three at once, answering newest first', async () => {
    const { p, read } = page();
    await Promise.all([read(later(60, 'one')), read(later(30, 'two')), read(later(5, 'three'))]);
    expect(p.shown).toBe('three');
  });
});

describe('giving up on a read', () => {
  it('makes a signal that fires after the given time', async () => {
    const signal = giveUpAfter(20);
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);
    await later(60, null);
    expect(signal!.aborted).toBe(true);
  });
});

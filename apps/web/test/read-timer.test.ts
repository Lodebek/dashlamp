import { describe, expect, it } from 'vitest';
import { createReadTimer, READ_AFTER_MS, type ReadFacts } from '../src/lib/read-timer';

function clock() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (h: unknown) => void pending.delete(h as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...pending]) {
        if (t.at <= now) {
          pending.delete(id);
          t.fn();
        }
      }
    },
    pendingCount: () => pending.size,
  };
}

const ON: ReadFacts = { endOnScreen: true, pageVisible: true, eligible: true, key: 's1:100' };

function setup() {
  const c = clock();
  const fired: string[] = [];
  const t = createReadTimer({ onElapsed: (k) => fired.push(k), setTimer: c.setTimer, clearTimer: c.clearTimer });
  return { c, fired, t };
}

describe('the five-second read timer', () => {
  it('fires once after five unbroken seconds of the end on screen, page visible, eligible', () => {
    const { c, fired, t } = setup();
    t.update(ON);
    c.advance(READ_AFTER_MS - 1);
    expect(fired).toEqual([]);
    c.advance(1);
    expect(fired).toEqual(['s1:100']);
    c.advance(60_000);
    t.update(ON); // same facts again: no second mark
    c.advance(60_000);
    expect(fired).toHaveLength(1);
  });

  it('clears nothing if you leave early, scroll away, or hide the page; the count starts over', () => {
    for (const off of [{ endOnScreen: false }, { pageVisible: false }, { eligible: false }] as const) {
      const { c, fired, t } = setup();
      t.update(ON);
      c.advance(4000);
      t.update({ ...ON, ...off });
      c.advance(10_000);
      expect(fired, JSON.stringify(off)).toEqual([]);
      expect(c.pendingCount()).toBe(0);
      t.update(ON);
      c.advance(4999);
      expect(fired).toEqual([]);
      c.advance(1);
      expect(fired).toHaveLength(1);
    }
  });

  it('repeated updates with the same facts do not restart the count', () => {
    const { c, fired, t } = setup();
    t.update(ON);
    c.advance(3000);
    t.update(ON);
    c.advance(2000);
    expect(fired).toHaveLength(1);
  });

  it('a new finish (new key) starts its own five seconds', () => {
    const { c, fired, t } = setup();
    t.update(ON);
    c.advance(2000);
    t.update({ ...ON, key: 's1:200' });
    c.advance(4999);
    expect(fired).toEqual([]);
    c.advance(1);
    expect(fired).toEqual(['s1:200']);
  });

  it('never fires when nothing was ever on screen, and dispose cancels', () => {
    const { c, fired, t } = setup();
    t.update({ ...ON, endOnScreen: false });
    c.advance(60_000);
    expect(fired).toEqual([]);
    t.update(ON);
    t.dispose();
    c.advance(60_000);
    expect(fired).toEqual([]);
  });
});

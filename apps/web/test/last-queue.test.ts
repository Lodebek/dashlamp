import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueView } from '../src/data/types';

const store = new Map<string, string>();
const queue = (extra: Partial<QueueView> = {}): QueueView =>
  ({ items: [], pcs: [], setup: { done: 1, total: 1 }, backend: 'awake', ...extra }) as unknown as QueueView;

/** A fresh copy of the module: signing out closes it for the rest of the page. */
async function load() {
  vi.resetModules();
  return import('../src/lib/last-queue');
}

beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
});

describe('the last list kept for this tab', () => {
  it('gives back what was saved, with the time it was fetched', async () => {
    const m = await load();
    m.saveLastQueue(queue(), 1000);
    expect(m.readLastQueue(1060)).toEqual({ at: 1000, queue: queue() });
  });

  it('is gone after being forgotten, and after half a day', async () => {
    const m = await load();
    m.saveLastQueue(queue(), 1000);
    expect(m.readLastQueue(1000 + m.LAST_QUEUE_MAX_AGE_S + 1)).toBeNull();
    m.forgetLastQueue();
    expect(m.readLastQueue(1000)).toBeNull();
  });

  it('cannot be put back by a read that lands during sign-out', async () => {
    const m = await load();
    m.forgetLastQueue({ signingOut: true });
    m.saveLastQueue(queue(), 1000);
    expect(store.size).toBe(0);
  });

  it('keeps no answer from a service that was still waking', async () => {
    const m = await load();
    m.saveLastQueue(queue({ backend: 'waking' } as Partial<QueueView>), 1000);
    expect(store.size).toBe(0);
  });

  it('ignores damaged text and storage that refuses', async () => {
    const m = await load();
    store.set(m.LAST_QUEUE_KEY, '{nonsense');
    expect(m.readLastQueue(1)).toBeNull();
    store.set(m.LAST_QUEUE_KEY, '{"at":1,"queue":{}}');
    expect(m.readLastQueue(1)).toBeNull();
    vi.stubGlobal('window', {});
    expect(m.readLastQueue(1)).toBeNull();
    expect(() => m.saveLastQueue(queue(), 1)).not.toThrow();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeWatcher } from '../src/change-watcher.js';

/** A pretend server: the database's counter, and the cached copy the watcher reads. */
function world(start = 0) {
  const w = {
    db: start,
    cached: start as number | null,
    reads: 0,
    syncs: 0,
    syncFails: false,
    readFails: false,
    broken: [] as string[],
    /** Something changed for the account, and the cache was told. */
    change(): void {
      w.db++;
      w.cached = w.db;
    },
    /** Something changed, and the cache never heard of it. */
    changeUnnoticed(): void {
      w.db++;
    },
  };
  return w;
}

function watcher(w: ReturnType<typeof world>, intervalMs = 3000, staleAfterMs = 20_000): ChangeWatcher {
  return new ChangeWatcher({
    readMark: async () => {
      w.reads++;
      if (w.readFails) throw new Error('network');
      return w.cached;
    },
    sync: async () => {
      w.syncs++;
      return w.syncFails ? null : w.db;
    },
    intervalMs: () => intervalMs,
    staleAfterMs,
    onBroken: (why) => w.broken.push(why),
  });
}

describe('ChangeWatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('syncs once at the start, then only reads the cached counter while nothing changes', async () => {
    const w = world(4);
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.syncs).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.syncs).toBe(1); // twenty more looks, no database
    expect(w.reads).toBe(21);
    cw.stop();
  });

  it('syncs when the counter moves, once per change', async () => {
    const w = world();
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    w.change();
    await vi.advanceTimersByTimeAsync(3000);
    expect(w.syncs).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(w.syncs).toBe(2);
    w.change();
    w.change();
    await vi.advanceTimersByTimeAsync(3000);
    expect(w.syncs).toBe(3); // two changes between looks cost one sync
    cw.stop();
  });

  it("does not sync again for a change the PC's own sync already covered", async () => {
    const w = world();
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    // The PC uploaded something: that sync moved the counter and returned the new value.
    w.change();
    cw.noteSynced(w.db);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(w.syncs).toBe(1);
    cw.stop();
  });

  it('tries the sync again at the next look when it failed', async () => {
    const w = world();
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    w.change();
    w.syncFails = true;
    await vi.advanceTimersByTimeAsync(6000);
    expect(w.syncs).toBe(3); // start, then two failed tries
    w.syncFails = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(w.syncs).toBe(4);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(w.syncs).toBe(4);
    cw.stop();
  });

  it('a cache that is behind for a moment is fine', async () => {
    const w = world();
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    w.changeUnnoticed();
    cw.noteSynced(w.db); // a sync for another reason saw the database ahead of the cache
    await vi.advanceTimersByTimeAsync(9000);
    w.cached = w.db; // the cache catches up
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.broken).toEqual([]);
    expect(cw.running).toBe(true);
    cw.stop();
  });

  it('a cache that stays behind is reported broken, and the watcher stops', async () => {
    const w = world();
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    w.changeUnnoticed();
    cw.noteSynced(w.db);
    await vi.advanceTimersByTimeAsync(18_000);
    expect(w.broken).toEqual([]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(w.broken).toEqual(['stale']);
    expect(cw.running).toBe(false);
    const reads = w.reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.reads).toBe(reads);
  });

  it('a server with no counter to read is reported, and the watcher stops', async () => {
    const w = world();
    w.cached = null;
    const cw = watcher(w);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.broken).toEqual(['no_counter']);
    expect(cw.running).toBe(false);
    expect(w.syncs).toBe(0);
  });

  it('backs off while the counter cannot be read, and recovers', async () => {
    const w = world();
    const cw = watcher(w, 1000);
    cw.start();
    await vi.advanceTimersByTimeAsync(0);
    w.readFails = true;
    const before = w.reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.reads - before).toBeLessThan(10); // 1 s, 2 s, 4 s, 8 s ... not sixty tries
    w.readFails = false;
    w.change();
    await vi.advanceTimersByTimeAsync(64_000);
    expect(w.syncs).toBe(2);
    expect(w.broken).toEqual([]);
    cw.stop();
  });

  it('stop during a look means nothing more happens', async () => {
    const w = world();
    const cw = watcher(w);
    cw.start();
    cw.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(w.syncs).toBe(0);
    expect(cw.running).toBe(false);
  });

  describe('the pace changing (a question opens after a quiet spell)', () => {
    /** A watcher whose pace the test can change, as the daemon's does. */
    function paced(w: ReturnType<typeof world>, pace: { ms: number }): ChangeWatcher {
      return new ChangeWatcher({
        readMark: async () => {
          w.reads++;
          return w.cached;
        },
        sync: async () => {
          w.syncs++;
          return w.db;
        },
        intervalMs: () => pace.ms,
        onBroken: (why) => w.broken.push(why),
      });
    }

    it('a long pause already under way is cut short when the pace quickens', async () => {
      const w = world();
      const pace = { ms: 30_000 };
      const cw = paced(w, pace);
      cw.start();
      await vi.advanceTimersByTimeAsync(0); // the first look; the next is 30 seconds away
      await vi.advanceTimersByTimeAsync(5_000);
      pace.ms = 3_000; // a question opened
      cw.repace();
      w.change(); // and its answer arrives
      await vi.advanceTimersByTimeAsync(3_000);
      expect(w.syncs).toBe(2);
      cw.stop();
    });

    it('without being told, the old pause would have run its course (why repace exists)', async () => {
      const w = world();
      const pace = { ms: 30_000 };
      const cw = paced(w, pace);
      cw.start();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5_000);
      pace.ms = 3_000;
      w.change();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(w.syncs).toBe(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(w.syncs).toBe(2);
      cw.stop();
    });

    it('never pushes a look further away, and repeated calls do not keep postponing it', async () => {
      const w = world();
      const pace = { ms: 3_000 };
      const cw = paced(w, pace);
      cw.start();
      await vi.advanceTimersByTimeAsync(0);
      const reads = w.reads;
      pace.ms = 30_000; // things went quiet: the look already scheduled still happens on time
      cw.repace();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(w.reads).toBe(reads + 1);
      // Called every second, as the daemon does: the look 3 seconds out is not reset each time.
      pace.ms = 3_000;
      for (let i = 0; i < 40; i++) {
        cw.repace();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(w.reads).toBeGreaterThanOrEqual(reads + 1 + 4);
      cw.stop();
    });

    it('does nothing when stopped', async () => {
      const w = world();
      const cw = paced(w, { ms: 1_000 });
      cw.repace();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(w.reads).toBe(0);
    });
  });
});

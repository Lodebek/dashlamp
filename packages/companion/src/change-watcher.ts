/**
 * Learning that something changed for this account without waking the database.
 *
 * The hosted database sleeps after five minutes without a request and costs nothing while asleep.
 * A PC that asks it "anything new?" every few seconds keeps it awake all month. So the server
 * keeps one whole number per account, the change counter, which goes up whenever something
 * changes that a PC or a page would want to know (a reply was sent, a phone was added, a rule
 * changed). The web app serves that number from its own cache, which costs no database time, and
 * drops the cached copy whenever the number moves.
 *
 * This watcher reads the cached number on an interval. A real sync, which does use the database,
 * happens only when the number has moved past what the last sync already covered.
 *
 * The cached number is a hint and nothing more. Nothing is trusted because of it; every reply the
 * following sync brings still goes through verifyReply. A wrong number can cost a sync or delay
 * one. It cannot do anything else.
 *
 * Because a cache can be wrong, the watcher checks it: every real sync returns the number as the
 * database has it, and if the cached number is still behind that after `staleAfterMs`, the watcher
 * reports the cache broken and stops, and the daemon goes back to asking the database directly.
 */

export interface ChangeWatcherOptions {
  /**
   * Reads the cached counter. Resolves to null when the server has no such thing to read (an
   * older server, or it refused the key). Throws on a network or server failure.
   */
  readMark: () => Promise<number | null>;
  /**
   * Makes a real sync. Resolves to the counter as the database had it, or null when the sync
   * failed or the server sent no counter. Never throws.
   */
  sync: () => Promise<number | null>;
  /** How long to wait before the next look, decided afresh each time. */
  intervalMs: () => number;
  /** How long the cached counter may stay behind the database before it is called broken. */
  staleAfterMs?: number;
  /** A shorter wait after this many failures in a row, or null for the usual back-off. */
  retryMs?: (failures: number) => number | null;
  /** Longest wait between looks after repeated failures. */
  maxBackoffMs?: number;
  /** Called once, just after the watcher has stopped itself. */
  onBroken?: (why: 'no_counter' | 'stale') => void;
  onError?: (e: unknown, consecutiveFailures: number) => void;
  clock?: () => number;
}

export class ChangeWatcher {
  private timer: NodeJS.Timeout | null = null;
  private generation = 0;
  private failures = 0;
  private _running = false;
  /** The highest counter a completed sync has covered. */
  private covered: number | null = null;
  /** When the cached counter was first seen behind `covered`, or null while it is not behind. */
  private behindSince: number | null = null;
  /** When the pending timer fires, in real time (timers do not follow an injected clock). */
  private dueAt = 0;
  private readonly clock: () => number;
  private readonly staleAfterMs: number;

  constructor(private readonly opts: ChangeWatcherOptions) {
    this.clock = opts.clock ?? Date.now;
    this.staleAfterMs = opts.staleAfterMs ?? 20_000;
  }

  get running(): boolean {
    return this._running;
  }

  start(): void {
    if (this._running) return;
    this._running = true;
    this.failures = 0;
    this.behindSince = null;
    const gen = ++this.generation;
    this.schedule(gen, 0);
  }

  stop(): void {
    if (!this._running) return;
    this._running = false;
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Tells the watcher that a sync made for another reason (something to upload, a command from
   * the terminal) has finished, and what the counter was in the database then. The cached number
   * reaching that value is then no news.
   */
  noteSynced(mark: number | null): void {
    if (mark === null || !Number.isSafeInteger(mark) || mark < 0) return;
    if (this.covered === null || mark > this.covered) this.covered = mark;
  }

  private schedule(gen: number, delayMs: number): void {
    this.dueAt = Date.now() + delayMs;
    this.timer = setTimeout(() => void this.tick(gen), delayMs);
  }

  /**
   * The pace may have changed. If the look that is already scheduled is further away than the
   * pace now asks for, bring it forward.
   *
   * Without this, a PC that had been idle (one look every 30 seconds) sat out the rest of that
   * 30 seconds after a question opened, and an answer sent straight away took up to half a minute
   * to arrive (seen December 20: 23 seconds). A look that is already under way is left alone; it
   * picks the new pace when it finishes. So is a wait that was lengthened because looks are failing.
   */
  repace(): void {
    if (!this._running || this.timer === null || this.failures > 0) return;
    const want = Math.max(20, this.opts.intervalMs());
    if (this.dueAt - Date.now() <= want) return;
    clearTimeout(this.timer);
    this.schedule(this.generation, want);
  }

  private broken(why: 'no_counter' | 'stale'): void {
    this.stop();
    this.opts.onBroken?.(why);
  }

  private async tick(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    this.timer = null; // fired: nothing is scheduled until this look has finished
    try {
      const cached = await this.opts.readMark();
      if (gen !== this.generation) return;
      this.failures = 0;
      if (cached === null) return this.broken('no_counter');

      if (this.covered === null || cached > this.covered) {
        // News, or the first look: the only way to know what the database holds is to ask it.
        this.behindSince = null;
        const real = await this.opts.sync();
        if (gen !== this.generation) return;
        if (real !== null) {
          this.noteSynced(real);
          // The cached copy said `cached`; whatever it said is covered now, even if the database
          // (which only goes up) reported less because the sync raced a change.
          if (cached > (this.covered ?? -1)) this.covered = cached;
        }
        // A failed sync leaves `covered` alone, so the next look tries again.
      } else if (cached < this.covered) {
        // The cache has not caught up with a change a sync already saw. Normal for a moment.
        this.behindSince ??= this.clock();
        if (this.clock() - this.behindSince >= this.staleAfterMs) return this.broken('stale');
      } else {
        this.behindSince = null;
      }
    } catch (e) {
      this.failures++;
      this.opts.onError?.(e, this.failures);
    }
    if (gen !== this.generation) return;
    const base = Math.max(20, this.opts.intervalMs());
    const quick = this.failures === 0 ? null : (this.opts.retryMs?.(this.failures) ?? null);
    const wait = quick !== null ? quick : this.failures === 0 ? base : Math.min(base * 2 ** Math.min(this.failures, 6), this.opts.maxBackoffMs ?? 60_000);
    this.schedule(gen, wait);
  }
}

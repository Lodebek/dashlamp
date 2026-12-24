/**
 * How replies reach the PC while the user is away. The daemon only ever calls start() and stop()
 * and receives replies through the sink, so a push-based channel (a WebSocket, a long poll, a
 * native push relay) can replace the polling one without touching anything else.
 *
 * A channel only moves bytes. Every reply it delivers still goes through verifyReply.
 */
export interface ReplyChannel {
  /** Begin delivering replies. Calling it while running does nothing. */
  start(): void;
  /** Stop delivering. Calling it while stopped does nothing. */
  stop(): void;
  readonly running: boolean;
}

/** Receives what the channel fetched: unverified replies and the server's clock. */
export type ReplySink = (replies: unknown[], serverTime: number | null) => Promise<void>;

export interface PollingChannelOptions {
  /** Fetches once. Throws on network or server failure. */
  fetchOnce: () => Promise<{ replies: unknown[]; server_time: number | null }>;
  sink: ReplySink;
  intervalMs: number;
  /** A shorter wait after this many failures in a row, or null for the usual back-off. */
  retryMs?: (failures: number) => number | null;
  /** Longest wait between attempts after repeated failures. */
  maxBackoffMs?: number;
  onError?: (e: unknown, consecutiveFailures: number) => void;
}

/** Polls GET /api/v1/pc/replies on an interval, backing off on failure. Never throws. */
export class PollingReplyChannel implements ReplyChannel {
  private timer: NodeJS.Timeout | null = null;
  private generation = 0;
  private failures = 0;
  private _running = false;

  constructor(private readonly opts: PollingChannelOptions) {}

  get running(): boolean {
    return this._running;
  }

  start(): void {
    if (this._running) return;
    this._running = true;
    this.failures = 0;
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

  private schedule(gen: number, delayMs: number): void {
    this.timer = setTimeout(() => void this.tick(gen), delayMs);
  }

  private async tick(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    try {
      const r = await this.opts.fetchOnce();
      this.failures = 0;
      if (gen !== this.generation) return;
      if (r.replies.length > 0) await this.opts.sink(r.replies, r.server_time);
    } catch (e) {
      this.failures++;
      this.opts.onError?.(e, this.failures);
    }
    if (gen !== this.generation) return;
    const quick = this.failures === 0 ? null : (this.opts.retryMs?.(this.failures) ?? null);
    const backoff = quick !== null
      ? quick
      : this.failures === 0
        ? this.opts.intervalMs
        : Math.min(this.opts.intervalMs * 2 ** Math.min(this.failures, 6), this.opts.maxBackoffMs ?? 60_000);
    this.schedule(gen, backoff);
  }
}

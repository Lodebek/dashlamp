/**
 * Fixed-window, in-memory rate limiter. Deliberately simple: it protects the unauthenticated
 * pairing routes and slows down token guessing. On a serverless host each instance keeps its own
 * counts, so the effective limit is per instance; the token MAC check (no database) is what keeps
 * guessing cheap to refuse regardless.
 */
export interface RateLimitRule {
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
}

export class RateLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly rule: RateLimitRule,
    private readonly nowMs: () => number,
    private readonly maxKeys = 10_000,
  ) {}

  /** Counts one attempt. Returns 0 when allowed, otherwise the seconds until the window resets. */
  take(key: string): number {
    const now = this.nowMs();
    const windowMs = this.rule.windowSeconds * 1000;
    let entry = this.hits.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      if (!entry && this.hits.size >= this.maxKeys) this.prune(now, windowMs);
      entry = { windowStart: now, count: 0 };
      this.hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > this.rule.limit) {
      return Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000));
    }
    return 0;
  }

  /** True when the key is already over its limit, without counting an attempt. */
  blocked(key: string): number {
    const entry = this.hits.get(key);
    if (!entry) return 0;
    const now = this.nowMs();
    const windowMs = this.rule.windowSeconds * 1000;
    if (now - entry.windowStart >= windowMs) return 0;
    return entry.count >= this.rule.limit ? Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000)) : 0;
  }

  private prune(now: number, windowMs: number): void {
    for (const [k, v] of this.hits) if (now - v.windowStart >= windowMs) this.hits.delete(k);
    if (this.hits.size >= this.maxKeys) this.hits.clear(); // under a flood, forget rather than grow
  }
}

/**
 * In-memory fixed-window rate limiter. One instance per rule (for example,
 * "10 sign-in emails per IP per 15 minutes"); keys are whatever the rule
 * counts by (IP, email, user). Fine for the single-instance demo server;
 * a multi-instance deployment would move this into a shared store.
 */
export interface RateLimitRule {
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
  /** Upper bound on tracked keys, so a flood of new keys can't grow memory. */
  maxKeys?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** Seconds until the window resets (0 when allowed). */
  retryAfterSec: number;
}

interface Window {
  start: number;
  count: number;
}

export class RateLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly maxKeys: number;

  constructor(private readonly rule: RateLimitRule) {
    this.maxKeys = rule.maxKeys ?? 10_000;
  }

  /** Count one request for `key` and say whether it is within the limit. */
  hit(key: string, nowMs: number): RateLimitResult {
    let w = this.windows.get(key);
    if (!w || nowMs - w.start >= this.rule.windowMs) {
      if (!w) this.makeRoom(nowMs);
      w = { start: nowMs, count: 0 };
      this.windows.set(key, w);
    }
    if (w.count >= this.rule.limit) {
      return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((w.start + this.rule.windowMs - nowMs) / 1000)) };
    }
    w.count += 1;
    return { allowed: true, remaining: this.rule.limit - w.count, retryAfterSec: 0 };
  }

  get size(): number {
    return this.windows.size;
  }

  private makeRoom(nowMs: number): void {
    if (this.windows.size < this.maxKeys) return;
    for (const [k, w] of this.windows) {
      if (nowMs - w.start >= this.rule.windowMs) this.windows.delete(k);
    }
    // Still full of live windows: drop the oldest (Map keeps insertion order).
    while (this.windows.size >= this.maxKeys) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) break;
      this.windows.delete(oldest);
    }
  }
}

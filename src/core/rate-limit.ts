/**
 * Sliding-window in-memory rate limiter.
 *
 * Supports per-user global limits and per-channel limits.
 * No external dependencies (no Redis, no npm packages).
 */

export type RateLimitConfig = {
  perUser?: {
    maxRequests: number;
    windowMs: number;
  };
  perChannel?: Record<
    string,
    {
      maxRequests: number;
      windowMs: number;
    }
  >;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterMs?: number;
};

export class RateLimiter {
  private userBuckets = new Map<string, number[]>();
  private channelBuckets = new Map<string, number[]>();

  constructor(private config: RateLimitConfig) {}

  /**
   * Check whether a request is allowed under configured limits.
   * Does NOT record the request — call `record()` after a successful check.
   */
  check(params: { userId: string; channel: string; now?: number }): RateLimitResult {
    const now = params.now ?? Date.now();

    // Check per-user limit
    if (this.config.perUser) {
      const key = params.userId;
      const timestamps = this.pruneAndGet(this.userBuckets, key, this.config.perUser.windowMs, now);
      if (timestamps.length >= this.config.perUser.maxRequests) {
        const oldest = timestamps[0]!;
        return { allowed: false, retryAfterMs: oldest + this.config.perUser.windowMs - now };
      }
    }

    // Check per-channel limit
    const channelLimit = this.config.perChannel?.[params.channel];
    if (channelLimit) {
      const key = `${params.channel}:${params.userId}`;
      const timestamps = this.pruneAndGet(this.channelBuckets, key, channelLimit.windowMs, now);
      if (timestamps.length >= channelLimit.maxRequests) {
        const oldest = timestamps[0]!;
        return { allowed: false, retryAfterMs: oldest + channelLimit.windowMs - now };
      }
    }

    return { allowed: true };
  }

  /**
   * Record a request timestamp in the relevant buckets.
   * Call this after `check()` returns `{ allowed: true }`.
   */
  record(params: { userId: string; channel: string; now?: number }): void {
    const now = params.now ?? Date.now();

    // Add timestamp to user bucket
    if (this.config.perUser) {
      const key = params.userId;
      const arr = this.userBuckets.get(key) ?? [];
      arr.push(now);
      this.userBuckets.set(key, arr);
    }

    // Add timestamp to channel bucket
    if (this.config.perChannel?.[params.channel]) {
      const key = `${params.channel}:${params.userId}`;
      const arr = this.channelBuckets.get(key) ?? [];
      arr.push(now);
      this.channelBuckets.set(key, arr);
    }
  }

  /**
   * Remove expired entries from all buckets.
   * Call periodically to prevent unbounded memory growth.
   */
  cleanup(now?: number): void {
    const ts = now ?? Date.now();
    this.cleanupBuckets(this.userBuckets, this.config.perUser?.windowMs ?? 0, ts);
    if (this.config.perChannel) {
      for (const [channel, limit] of Object.entries(this.config.perChannel)) {
        this.cleanupBucketsForPrefix(this.channelBuckets, `${channel}:`, limit.windowMs, ts);
      }
    }
  }

  private pruneAndGet(
    buckets: Map<string, number[]>,
    key: string,
    windowMs: number,
    now: number,
  ): number[] {
    const arr = buckets.get(key) ?? [];
    const cutoff = now - windowMs;
    const pruned = arr.filter((t) => t > cutoff);
    buckets.set(key, pruned);
    return pruned;
  }

  private cleanupBuckets(
    buckets: Map<string, number[]>,
    windowMs: number,
    now: number,
  ): void {
    if (windowMs <= 0) return;
    const cutoff = now - windowMs;
    for (const [key, arr] of buckets) {
      const pruned = arr.filter((t) => t > cutoff);
      if (pruned.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, pruned);
      }
    }
  }

  private cleanupBucketsForPrefix(
    buckets: Map<string, number[]>,
    prefix: string,
    windowMs: number,
    now: number,
  ): void {
    const cutoff = now - windowMs;
    for (const [key, arr] of buckets) {
      if (!key.startsWith(prefix)) continue;
      const pruned = arr.filter((t) => t > cutoff);
      if (pruned.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, pruned);
      }
    }
  }
}

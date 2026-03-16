import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiter } from "./rate-limit.js";

describe("RateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows requests within per-user limits", () => {
    const limiter = new RateLimiter({
      perUser: { maxRequests: 3, windowMs: 60_000 },
    });

    const params = { userId: "user-1", channel: "telegram" };
    expect(limiter.check(params).allowed).toBe(true);
    limiter.record(params);
    expect(limiter.check(params).allowed).toBe(true);
    limiter.record(params);
    expect(limiter.check(params).allowed).toBe(true);
    limiter.record(params);

    // 4th request should be denied
    const result = limiter.check(params);
    expect(result.allowed).toBe(false);
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  it("returns correct retryAfterMs for per-user limit", () => {
    const now = 100_000;
    const limiter = new RateLimiter({
      perUser: { maxRequests: 2, windowMs: 10_000 },
    });

    const params = { userId: "user-1", channel: "discord" };

    // First request at t=100_000
    limiter.record({ ...params, now });
    // Second request at t=103_000
    limiter.record({ ...params, now: now + 3_000 });

    // Third request at t=105_000 should be denied
    const result = limiter.check({ ...params, now: now + 5_000 });
    expect(result.allowed).toBe(false);
    // Oldest is at 100_000, window is 10_000, so retry after 100_000 + 10_000 - 105_000 = 5_000
    expect(result.retryAfterMs).toBe(5_000);
  });

  it("denies when per-channel limit exceeded", () => {
    const limiter = new RateLimiter({
      perChannel: {
        telegram: { maxRequests: 2, windowMs: 30_000 },
      },
    });

    const params = { userId: "user-1", channel: "telegram" };
    limiter.record(params);
    limiter.record(params);

    const result = limiter.check(params);
    expect(result.allowed).toBe(false);
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  it("per-channel limits are independent per channel", () => {
    const limiter = new RateLimiter({
      perChannel: {
        telegram: { maxRequests: 1, windowMs: 60_000 },
        discord: { maxRequests: 1, windowMs: 60_000 },
      },
    });

    const userId = "user-1";

    // Exhaust telegram limit
    limiter.record({ userId, channel: "telegram" });
    expect(limiter.check({ userId, channel: "telegram" }).allowed).toBe(false);

    // Discord should still be allowed
    expect(limiter.check({ userId, channel: "discord" }).allowed).toBe(true);
  });

  it("allows requests after window expires (time-based)", () => {
    const now = 100_000;
    const windowMs = 10_000;
    const limiter = new RateLimiter({
      perUser: { maxRequests: 1, windowMs },
    });

    const params = { userId: "user-1", channel: "cli" };

    // Record at t=100_000
    limiter.record({ ...params, now });

    // Denied at t=105_000 (still within window)
    expect(limiter.check({ ...params, now: now + 5_000 }).allowed).toBe(false);

    // Allowed at t=110_001 (window expired)
    expect(limiter.check({ ...params, now: now + windowMs + 1 }).allowed).toBe(true);
  });

  it("cleanup removes expired entries", () => {
    const now = 100_000;
    const limiter = new RateLimiter({
      perUser: { maxRequests: 5, windowMs: 10_000 },
    });

    // Record some timestamps
    limiter.record({ userId: "user-1", channel: "cli", now });
    limiter.record({ userId: "user-2", channel: "cli", now: now + 1_000 });

    // Cleanup at t=115_000 — both entries should be removed (older than 10s window)
    limiter.cleanup(now + 15_000);

    // Now user-1 should be allowed (bucket was cleaned)
    // We can verify by filling up to maxRequests — if cleanup worked,
    // the old entry is gone.
    for (let i = 0; i < 5; i++) {
      expect(limiter.check({ userId: "user-1", channel: "cli", now: now + 15_000 + i }).allowed).toBe(true);
      limiter.record({ userId: "user-1", channel: "cli", now: now + 15_000 + i });
    }

    // 6th should be denied
    expect(limiter.check({ userId: "user-1", channel: "cli", now: now + 15_004 }).allowed).toBe(false);
  });

  it("handles no config (no limits = always allowed)", () => {
    const limiter = new RateLimiter({});

    const params = { userId: "user-1", channel: "telegram" };
    for (let i = 0; i < 100; i++) {
      expect(limiter.check(params).allowed).toBe(true);
      limiter.record(params);
    }
  });

  it("checks per-user limit before per-channel limit", () => {
    const limiter = new RateLimiter({
      perUser: { maxRequests: 1, windowMs: 60_000 },
      perChannel: {
        telegram: { maxRequests: 5, windowMs: 60_000 },
      },
    });

    const params = { userId: "user-1", channel: "telegram" };
    limiter.record(params);

    // Per-user limit (1) should kick in before per-channel (5)
    const result = limiter.check(params);
    expect(result.allowed).toBe(false);
  });

  it("per-user limits are independent per user", () => {
    const limiter = new RateLimiter({
      perUser: { maxRequests: 1, windowMs: 60_000 },
    });

    limiter.record({ userId: "user-1", channel: "cli" });
    expect(limiter.check({ userId: "user-1", channel: "cli" }).allowed).toBe(false);

    // Different user should be allowed
    expect(limiter.check({ userId: "user-2", channel: "cli" }).allowed).toBe(true);
  });

  it("per-channel limits scope by userId", () => {
    const limiter = new RateLimiter({
      perChannel: {
        telegram: { maxRequests: 1, windowMs: 60_000 },
      },
    });

    limiter.record({ userId: "user-1", channel: "telegram" });
    expect(limiter.check({ userId: "user-1", channel: "telegram" }).allowed).toBe(false);

    // Different user on same channel should be allowed
    expect(limiter.check({ userId: "user-2", channel: "telegram" }).allowed).toBe(true);
  });

  it("cleanup with per-channel config removes expired channel entries", () => {
    const now = 100_000;
    const limiter = new RateLimiter({
      perChannel: {
        telegram: { maxRequests: 1, windowMs: 5_000 },
      },
    });

    limiter.record({ userId: "user-1", channel: "telegram", now });
    expect(limiter.check({ userId: "user-1", channel: "telegram", now: now + 2_000 }).allowed).toBe(false);

    // Cleanup after window
    limiter.cleanup(now + 6_000);

    // Should be allowed again
    expect(limiter.check({ userId: "user-1", channel: "telegram", now: now + 6_000 }).allowed).toBe(true);
  });
});

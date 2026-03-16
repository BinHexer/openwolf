import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  calculateCooldownMs,
  calculateBillingDisableMs,
  selectAuthProfile,
  markProfileFailure,
  markProfileUsed,
  loadAuthProfileStore,
  saveAuthProfileStore,
  classifyError,
  isProfileAvailable,
  resolveProfileApiKey,
  type AuthProfileStoreData,
  type AuthProfileCredential,
  type ProfileUsageStats,
} from "./auth-rotation.js";

async function tmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function makeStore(
  profiles: Record<string, AuthProfileCredential>,
  usageStats: Record<string, ProfileUsageStats> = {},
): AuthProfileStoreData {
  return { version: 1, profiles, usageStats };
}

// ── calculateCooldownMs ────────────────────────────────────────────────────

describe("calculateCooldownMs", () => {
  it("returns 0 for zero or negative error count", () => {
    expect(calculateCooldownMs(0)).toBe(0);
    expect(calculateCooldownMs(-1)).toBe(0);
  });

  it("returns 60000ms for first error", () => {
    expect(calculateCooldownMs(1)).toBe(60_000);
  });

  it("returns 300000ms for second error", () => {
    expect(calculateCooldownMs(2)).toBe(300_000);
  });

  it("returns 1500000ms for third error", () => {
    expect(calculateCooldownMs(3)).toBe(1_500_000);
  });

  it("caps at 3600000ms", () => {
    expect(calculateCooldownMs(4)).toBe(3_600_000);
    expect(calculateCooldownMs(10)).toBe(3_600_000);
  });
});

// ── calculateBillingDisableMs ──────────────────────────────────────────────

describe("calculateBillingDisableMs", () => {
  const baseMs = 5 * 3_600_000; // 5 hours
  const maxMs = 24 * 3_600_000; // 24 hours

  it("returns 0 for zero or negative error count", () => {
    expect(calculateBillingDisableMs(0, baseMs, maxMs)).toBe(0);
    expect(calculateBillingDisableMs(-1, baseMs, maxMs)).toBe(0);
  });

  it("returns base for first error", () => {
    expect(calculateBillingDisableMs(1, baseMs, maxMs)).toBe(baseMs);
  });

  it("doubles for second error", () => {
    expect(calculateBillingDisableMs(2, baseMs, maxMs)).toBe(baseMs * 2);
  });

  it("quadruples for third error", () => {
    expect(calculateBillingDisableMs(3, baseMs, maxMs)).toBe(baseMs * 4);
  });

  it("caps at maxMs", () => {
    expect(calculateBillingDisableMs(10, baseMs, maxMs)).toBe(maxMs);
  });
});

// ── selectAuthProfile ──────────────────────────────────────────────────────

describe("selectAuthProfile", () => {
  it("returns undefined when no profiles match provider", () => {
    const store = makeStore({
      a: { provider: "openai", key: "sk-a" },
    });
    const result = selectAuthProfile({ store, provider: "anthropic" });
    expect(result).toBeUndefined();
  });

  it("picks the least-recently-used available profile (round-robin)", () => {
    const now = Date.now();
    const store = makeStore(
      {
        a: { provider: "openai", key: "sk-a" },
        b: { provider: "openai", key: "sk-b" },
        c: { provider: "openai", key: "sk-c" },
      },
      {
        a: { errorCount: 0, lastUsed: now - 1000 },
        b: { errorCount: 0, lastUsed: now - 5000 },
        c: { errorCount: 0, lastUsed: now - 3000 },
      },
    );
    const result = selectAuthProfile({ store, provider: "openai" });
    expect(result).toBeDefined();
    expect(result!.profileId).toBe("b"); // oldest lastUsed
    expect(result!.apiKey).toBe("sk-b");
  });

  it("skips profiles in cooldown and picks available", () => {
    const now = Date.now();
    const store = makeStore(
      {
        a: { provider: "openai", key: "sk-a" },
        b: { provider: "openai", key: "sk-b" },
      },
      {
        a: { errorCount: 1, cooldownUntil: now + 60_000 },
        b: { errorCount: 0 },
      },
    );
    const result = selectAuthProfile({ store, provider: "openai" });
    expect(result!.profileId).toBe("b");
  });

  it("falls back to soonest-expiring cooldown when all in cooldown", () => {
    const now = Date.now();
    const store = makeStore(
      {
        a: { provider: "openai", key: "sk-a" },
        b: { provider: "openai", key: "sk-b" },
      },
      {
        a: { errorCount: 1, cooldownUntil: now + 300_000 },
        b: { errorCount: 1, cooldownUntil: now + 60_000 },
      },
    );
    const result = selectAuthProfile({ store, provider: "openai" });
    expect(result!.profileId).toBe("b"); // sooner expiry
  });

  it("respects configured order", () => {
    const store = makeStore({
      a: { provider: "openai", key: "sk-a" },
      b: { provider: "openai", key: "sk-b" },
      c: { provider: "openai", key: "sk-c" },
    });
    const result = selectAuthProfile({
      store,
      provider: "openai",
      cfg: { order: { openai: ["c", "a", "b"] } },
    });
    expect(result!.profileId).toBe("c");
  });

  it("skips profiles without resolvable API key", () => {
    const store = makeStore({
      a: { provider: "openai" }, // no key, no envVar
      b: { provider: "openai", key: "sk-b" },
    });
    const result = selectAuthProfile({ store, provider: "openai" });
    expect(result!.profileId).toBe("b");
  });

  it("returns undefined when no profile has a resolvable key", () => {
    const store = makeStore({
      a: { provider: "openai" },
      b: { provider: "openai", envVar: "NONEXISTENT_VAR_12345" },
    });
    const result = selectAuthProfile({ store, provider: "openai" });
    expect(result).toBeUndefined();
  });
});

// ── markProfileFailure + markProfileUsed ───────────────────────────────────

describe("markProfileFailure and markProfileUsed", () => {
  it("increments errorCount on failure", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    markProfileFailure(store, "a", "rate_limit");
    expect(store.usageStats.a.errorCount).toBe(1);
    markProfileFailure(store, "a", "rate_limit");
    expect(store.usageStats.a.errorCount).toBe(2);
  });

  it("sets cooldownUntil for non-billing failures", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    markProfileFailure(store, "a", "rate_limit");
    expect(store.usageStats.a.cooldownUntil).toBeDefined();
    expect(store.usageStats.a.cooldownUntil!).toBeGreaterThan(Date.now());
    expect(store.usageStats.a.disabledUntil).toBeUndefined();
  });

  it("sets disabledUntil for billing failures", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    markProfileFailure(store, "a", "billing");
    expect(store.usageStats.a.disabledUntil).toBeDefined();
    expect(store.usageStats.a.disabledUntil!).toBeGreaterThan(Date.now());
    expect(store.usageStats.a.disabledReason).toBe("billing");
  });

  it("resets error count after 24hr failure window", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    // Simulate a failure 25 hours ago
    store.usageStats.a = {
      errorCount: 3,
      lastFailureAt: Date.now() - 25 * 3_600_000,
    };
    markProfileFailure(store, "a", "rate_limit");
    expect(store.usageStats.a.errorCount).toBe(1); // reset then +1
  });

  it("does not reset error count within failure window", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    store.usageStats.a = {
      errorCount: 3,
      lastFailureAt: Date.now() - 1 * 3_600_000, // 1 hour ago
    };
    markProfileFailure(store, "a", "rate_limit");
    expect(store.usageStats.a.errorCount).toBe(4);
  });

  it("markProfileUsed resets error state", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    markProfileFailure(store, "a", "rate_limit");
    markProfileFailure(store, "a", "rate_limit");
    expect(store.usageStats.a.errorCount).toBe(2);

    markProfileUsed(store, "a");
    expect(store.usageStats.a.errorCount).toBe(0);
    expect(store.usageStats.a.cooldownUntil).toBeUndefined();
    expect(store.usageStats.a.disabledUntil).toBeUndefined();
    expect(store.usageStats.a.disabledReason).toBeUndefined();
    expect(store.usageStats.a.lastUsed).toBeDefined();
  });

  it("respects custom failure window config", () => {
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    store.usageStats.a = {
      errorCount: 3,
      lastFailureAt: Date.now() - 2 * 3_600_000, // 2 hours ago
    };
    // Custom 1hr window means 2-hour-old failure is outside window
    markProfileFailure(store, "a", "rate_limit", {
      cooldowns: { failureWindowHours: 1 },
    });
    expect(store.usageStats.a.errorCount).toBe(1);
  });
});

// ── loadAuthProfileStore / saveAuthProfileStore ────────────────────────────

describe("loadAuthProfileStore / saveAuthProfileStore", () => {
  let dir: string;
  let filePath: string;

  beforeEach(async () => {
    dir = await tmpDir("openwolf-auth-");
    filePath = path.join(dir, "auth-profiles.json");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("returns empty store when file does not exist", async () => {
    const store = await loadAuthProfileStore(filePath);
    expect(store.version).toBe(1);
    expect(store.profiles).toEqual({});
    expect(store.usageStats).toEqual({});
  });

  it("returns empty store on corrupt JSON", async () => {
    await fs.writeFile(filePath, "not json at all", "utf8");
    const store = await loadAuthProfileStore(filePath);
    expect(store.profiles).toEqual({});
  });

  it("returns empty store on empty file", async () => {
    await fs.writeFile(filePath, "", "utf8");
    const store = await loadAuthProfileStore(filePath);
    expect(store.profiles).toEqual({});
  });

  it("returns empty store when JSON lacks profiles field", async () => {
    await fs.writeFile(filePath, JSON.stringify({ version: 1 }), "utf8");
    const store = await loadAuthProfileStore(filePath);
    expect(store.profiles).toEqual({});
  });

  it("round-trips store through save and load", async () => {
    const original = makeStore(
      {
        a: { provider: "openai", key: "sk-a", label: "Primary" },
        b: { provider: "anthropic", envVar: "ANTHROPIC_KEY" },
      },
      {
        a: { errorCount: 2, lastUsed: 1000, cooldownUntil: 2000 },
      },
    );
    original.order = { openai: ["a"] };
    original.lastGood = { openai: "a" };

    await saveAuthProfileStore(original, filePath);
    const loaded = await loadAuthProfileStore(filePath);

    expect(loaded.version).toBe(1);
    expect(loaded.profiles.a.provider).toBe("openai");
    expect(loaded.profiles.a.key).toBe("sk-a");
    expect(loaded.profiles.a.label).toBe("Primary");
    expect(loaded.profiles.b.provider).toBe("anthropic");
    expect(loaded.profiles.b.envVar).toBe("ANTHROPIC_KEY");
    expect(loaded.usageStats.a.errorCount).toBe(2);
    expect(loaded.order).toEqual({ openai: ["a"] });
    expect(loaded.lastGood).toEqual({ openai: "a" });
  });

  it("creates parent directories on save", async () => {
    const nested = path.join(dir, "nested", "deep", "auth.json");
    const store = makeStore({ a: { provider: "openai", key: "sk-a" } });
    await saveAuthProfileStore(store, nested);
    const loaded = await loadAuthProfileStore(nested);
    expect(loaded.profiles.a.key).toBe("sk-a");
  });
});

// ── classifyError ──────────────────────────────────────────────────────────

describe("classifyError", () => {
  it("classifies 429 as rate_limit", () => {
    expect(classifyError(new Error("HTTP 429 Too Many Requests"))).toBe("rate_limit");
  });

  it("classifies rate limit message as rate_limit", () => {
    expect(classifyError(new Error("rate limit exceeded"))).toBe("rate_limit");
  });

  it("classifies 402 as billing", () => {
    expect(classifyError(new Error("HTTP 402 Payment Required"))).toBe("billing");
  });

  it("classifies billing keywords as billing", () => {
    expect(classifyError(new Error("quota exceeded for this account"))).toBe("billing");
    expect(classifyError(new Error("insufficient funds"))).toBe("billing");
  });

  it("classifies 401 as auth", () => {
    expect(classifyError(new Error("HTTP 401 Unauthorized"))).toBe("auth");
  });

  it("classifies 403 as auth", () => {
    expect(classifyError(new Error("HTTP 403 Forbidden"))).toBe("auth");
  });

  it("classifies invalid API key as auth", () => {
    expect(classifyError(new Error("invalid api key"))).toBe("auth");
  });

  it("classifies timeout as timeout", () => {
    expect(classifyError(new Error("request timed out"))).toBe("timeout");
    expect(classifyError(new Error("ETIMEDOUT"))).toBe("timeout");
  });

  it("classifies unknown errors as unknown", () => {
    expect(classifyError(new Error("something went wrong"))).toBe("unknown");
  });

  it("handles string errors", () => {
    expect(classifyError("429 rate limit")).toBe("rate_limit");
  });

  it("handles null/undefined", () => {
    expect(classifyError(null)).toBe("unknown");
    expect(classifyError(undefined)).toBe("unknown");
  });

  it("handles error with cause chain", () => {
    const inner = new Error("HTTP 429");
    const outer = new Error("request failed", { cause: inner });
    expect(classifyError(outer)).toBe("rate_limit");
  });
});

// ── isProfileAvailable ─────────────────────────────────────────────────────

describe("isProfileAvailable", () => {
  it("returns true for undefined stats", () => {
    expect(isProfileAvailable(undefined, Date.now())).toBe(true);
  });

  it("returns true when no cooldown or disable set", () => {
    expect(isProfileAvailable({ errorCount: 0 }, Date.now())).toBe(true);
  });

  it("returns false during cooldown", () => {
    const now = Date.now();
    expect(isProfileAvailable({ errorCount: 1, cooldownUntil: now + 60_000 }, now)).toBe(false);
  });

  it("returns true after cooldown expires", () => {
    const now = Date.now();
    expect(isProfileAvailable({ errorCount: 1, cooldownUntil: now - 1000 }, now)).toBe(true);
  });

  it("returns false during billing disable", () => {
    const now = Date.now();
    expect(
      isProfileAvailable(
        { errorCount: 1, disabledUntil: now + 3_600_000, disabledReason: "billing" },
        now,
      ),
    ).toBe(false);
  });

  it("returns true after billing disable expires", () => {
    const now = Date.now();
    expect(
      isProfileAvailable(
        { errorCount: 1, disabledUntil: now - 1000, disabledReason: "billing" },
        now,
      ),
    ).toBe(true);
  });
});

// ── resolveProfileApiKey ───────────────────────────────────────────────────

describe("resolveProfileApiKey", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns inline key", () => {
    expect(resolveProfileApiKey({ provider: "openai", key: "sk-inline" })).toBe("sk-inline");
  });

  it("returns env var value", () => {
    process.env.TEST_AUTH_KEY = "sk-from-env";
    expect(resolveProfileApiKey({ provider: "openai", envVar: "TEST_AUTH_KEY" })).toBe("sk-from-env");
  });

  it("prefers inline key over env var", () => {
    process.env.TEST_AUTH_KEY = "sk-from-env";
    expect(
      resolveProfileApiKey({ provider: "openai", key: "sk-inline", envVar: "TEST_AUTH_KEY" }),
    ).toBe("sk-inline");
  });

  it("returns undefined when no key source", () => {
    expect(resolveProfileApiKey({ provider: "openai" })).toBeUndefined();
  });

  it("returns undefined when env var is not set", () => {
    expect(resolveProfileApiKey({ provider: "openai", envVar: "MISSING_VAR_99999" })).toBeUndefined();
  });
});

import { describe, expect, it, beforeEach, vi, afterEach } from "vitest";
import { ExecApprovalManager, type ApprovalDecision } from "./exec-approval.js";

describe("ExecApprovalManager", () => {
  let manager: ExecApprovalManager;

  beforeEach(() => {
    vi.useFakeTimers();
    manager = new ExecApprovalManager();
  });

  afterEach(() => {
    manager.cleanup();
    vi.useRealTimers();
  });

  const baseParams = {
    toolName: "bash",
    toolParams: { command: "rm -rf /tmp/cache" },
    displayCommand: "rm -rf /tmp/cache",
    sessionKey: "cli:default",
    channel: "cli",
    userId: "user1",
  };

  it("creates an approval record with UUID and expiry", () => {
    const record = manager.create(baseParams, 120_000);
    expect(record.id).toBeTruthy();
    expect(record.toolName).toBe("bash");
    expect(record.displayCommand).toBe("rm -rf /tmp/cache");
    expect(record.sessionKey).toBe("cli:default");
    expect(record.channel).toBe("cli");
    expect(record.userId).toBe("user1");
    expect(record.expiresAt).toBe(record.createdAt + 120_000);
    expect(record.decision).toBeUndefined();
  });

  it("resolves waitForDecision when resolve() is called", async () => {
    const record = manager.create(baseParams, 120_000);
    const promise = manager.waitForDecision(record);

    manager.resolve(record.id, "allow-once", "admin");
    const decision = await promise;

    expect(decision).toBe("allow-once");
  });

  it("resolves with null on timeout", async () => {
    const record = manager.create(baseParams, 1_000);
    const promise = manager.waitForDecision(record);

    vi.advanceTimersByTime(1_001);
    const decision = await promise;

    expect(decision).toBeNull();
  });

  it("returns false when resolving an unknown ID", () => {
    const result = manager.resolve("nonexistent", "deny");
    expect(result).toBe(false);
  });

  it("returns false on double resolve (second is no-op)", async () => {
    const record = manager.create(baseParams, 120_000);
    const promise = manager.waitForDecision(record);

    const first = manager.resolve(record.id, "allow-once", "admin");
    const second = manager.resolve(record.id, "deny", "admin2");

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(await promise).toBe("allow-once");
  });

  it("listPending returns current pending records", () => {
    const r1 = manager.create(baseParams, 120_000);
    manager.waitForDecision(r1);
    const r2 = manager.create({ ...baseParams, userId: "user2" }, 120_000);
    manager.waitForDecision(r2);

    const pending = manager.listPending();
    expect(pending).toHaveLength(2);
    expect(pending.map((p) => p.userId).sort()).toEqual(["user1", "user2"]);
  });

  it("listPending excludes resolved records", () => {
    const r1 = manager.create(baseParams, 120_000);
    manager.waitForDecision(r1);
    const r2 = manager.create({ ...baseParams, userId: "user2" }, 120_000);
    manager.waitForDecision(r2);

    manager.resolve(r1.id, "allow-once");

    const pending = manager.listPending();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.userId).toBe("user2");
  });

  it("getRecord returns the record for a pending ID", () => {
    const record = manager.create(baseParams, 120_000);
    manager.waitForDecision(record);
    const found = manager.getRecord(record.id);
    expect(found).toBeDefined();
    expect(found!.toolName).toBe("bash");
  });

  it("getRecord returns undefined for unknown ID", () => {
    expect(manager.getRecord("nope")).toBeUndefined();
  });

  it("cleanup resolves all pending with null and clears", async () => {
    const r1 = manager.create(baseParams, 120_000);
    const p1 = manager.waitForDecision(r1);
    const r2 = manager.create({ ...baseParams, userId: "user2" }, 120_000);
    const p2 = manager.waitForDecision(r2);

    manager.cleanup();

    expect(await p1).toBeNull();
    expect(await p2).toBeNull();
    expect(manager.listPending()).toHaveLength(0);
  });

  it("resolve sets decision metadata on the record", async () => {
    const record = manager.create(baseParams, 120_000);
    const promise = manager.waitForDecision(record);
    manager.resolve(record.id, "allow-always", "admin-user");
    await promise;

    // The record object is mutated in place by resolve().
    expect(record.decision).toBe("allow-always");
    expect(record.resolvedAt).toBeGreaterThan(0);
    expect(record.resolvedBy).toBe("admin-user");
  });

  it("supports agentId in params", () => {
    const record = manager.create({ ...baseParams, agentId: "coder" }, 60_000);
    expect(record.agentId).toBe("coder");
  });

  it("handles each decision type", async () => {
    const decisions: ApprovalDecision[] = ["allow-once", "allow-always", "deny"];
    for (const d of decisions) {
      const record = manager.create(baseParams, 120_000);
      const promise = manager.waitForDecision(record);
      manager.resolve(record.id, d);
      expect(await promise).toBe(d);
    }
  });
});

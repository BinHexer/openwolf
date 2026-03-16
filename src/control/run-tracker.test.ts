import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TeamRunTracker } from "./run-tracker.js";
import type { TeamEvent } from "../core/team-orchestrator.js";

describe("TeamRunTracker", () => {
  let tracker: TeamRunTracker;

  beforeEach(() => {
    tracker = new TeamRunTracker();
  });

  it("startRun creates a running record", () => {
    const runId = tracker.startRun("team-a", "build the feature");
    expect(runId).toBeTruthy();
    const run = tracker.getStatus(runId);
    expect(run).toBeDefined();
    expect(run!.teamId).toBe("team-a");
    expect(run!.goal).toBe("build the feature");
    expect(run!.status).toBe("running");
    expect(run!.startedAt).toBeGreaterThan(0);
    expect(run!.events).toEqual([]);
  });

  it("onEvent appends events to the run", () => {
    const runId = tracker.startRun("team-a", "goal");
    const event: TeamEvent = { type: "agent_start", agentId: "coder", step: 1, prompt: "hello" };
    tracker.onEvent(runId, event);
    const run = tracker.getStatus(runId);
    expect(run!.events).toHaveLength(1);
    expect(run!.events[0]).toEqual(event);
  });

  it("onEvent is a no-op for unknown runId", () => {
    tracker.onEvent("nonexistent", { type: "agent_start", agentId: "x", step: 1, prompt: "p" });
    // No error thrown
  });

  it("completeRun marks run as completed", () => {
    const runId = tracker.startRun("team-a", "goal");
    tracker.completeRun(runId, 3, "done!");
    const run = tracker.getStatus(runId);
    expect(run!.status).toBe("completed");
    expect(run!.completedAt).toBeGreaterThan(0);
    expect(run!.totalSteps).toBe(3);
    expect(run!.finalResponse).toBe("done!");
  });

  it("failRun marks run as failed", () => {
    const runId = tracker.startRun("team-a", "goal");
    tracker.failRun(runId, "something broke");
    const run = tracker.getStatus(runId);
    expect(run!.status).toBe("failed");
    expect(run!.error).toBe("something broke");
    expect(run!.completedAt).toBeGreaterThan(0);
  });

  it("listRuns returns all runs", () => {
    tracker.startRun("team-a", "g1");
    tracker.startRun("team-b", "g2");
    expect(tracker.listRuns()).toHaveLength(2);
  });

  it("listRuns filters by status", () => {
    const r1 = tracker.startRun("team-a", "g1");
    tracker.startRun("team-b", "g2");
    tracker.completeRun(r1, 1, "ok");
    expect(tracker.listRuns("completed")).toHaveLength(1);
    expect(tracker.listRuns("running")).toHaveLength(1);
    expect(tracker.listRuns("failed")).toHaveLength(0);
  });

  it("getStatus returns undefined for unknown runId", () => {
    expect(tracker.getStatus("nonexistent")).toBeUndefined();
  });

  it("cleanup removes old runs", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const r1 = tracker.startRun("team-a", "old");
    tracker.completeRun(r1, 1, "ok");

    vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
    tracker.startRun("team-b", "new");

    // Clean runs older than 12 hours
    const removed = tracker.cleanup(12 * 60 * 60 * 1000);
    expect(removed).toBe(1);
    expect(tracker.size).toBe(1);

    vi.useRealTimers();
  });

  it("evicts oldest completed runs when maxRuns exceeded", () => {
    const smallTracker = new TeamRunTracker(3);
    const r1 = smallTracker.startRun("t", "g1");
    smallTracker.completeRun(r1, 1, "ok");
    const r2 = smallTracker.startRun("t", "g2");
    smallTracker.completeRun(r2, 1, "ok");
    smallTracker.startRun("t", "g3");
    // Still within limit
    expect(smallTracker.size).toBe(3);
    // This should trigger eviction of oldest completed
    smallTracker.startRun("t", "g4");
    expect(smallTracker.size).toBeLessThanOrEqual(3);
  });

  it("size returns the number of tracked runs", () => {
    expect(tracker.size).toBe(0);
    tracker.startRun("t", "g");
    expect(tracker.size).toBe(1);
  });

  it("reuses existing run for idempotency key", () => {
    const first = tracker.startRun("team-a", "goal", { idempotencyKey: "key-1" });
    const second = tracker.startRun("team-a", "goal", { idempotencyKey: "key-1" });
    expect(second).toBe(first);
    expect(tracker.size).toBe(1);
  });

  it("cancelRun marks active run as canceled", () => {
    const runId = tracker.startRun("team-a", "goal");
    const canceled = tracker.cancelRun(runId, "operator stop");
    expect(canceled).toBe(true);
    const run = tracker.getStatus(runId);
    expect(run?.status).toBe("canceled");
    expect(run?.cancelReason).toBe("operator stop");
  });

  it("persists and reloads run state when persistPath is configured", () => {
    const tempPath = path.join(os.tmpdir(), `openwolf-run-tracker-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    try {
      const persistent = new TeamRunTracker({ persistPath: tempPath });
      const runId = persistent.startRun("team-a", "persist me", { idempotencyKey: "persist-key" });
      persistent.completeRun(runId, 1, "done");

      const reloaded = new TeamRunTracker({ persistPath: tempPath });
      const run = reloaded.getStatus(runId);
      expect(run).toBeDefined();
      expect(run?.status).toBe("completed");
      expect(reloaded.findByIdempotencyKey("persist-key")?.runId).toBe(runId);
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
  });
});

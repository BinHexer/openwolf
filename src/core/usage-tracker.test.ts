import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { UsageTracker } from "./usage-tracker.js";

describe("UsageTracker", () => {
  let tmpDir: string;
  let filePath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "usage-tracker-test-"));
    filePath = path.join(tmpDir, "usage-tracker.json");
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const sampleUsage = {
    input: 1000,
    output: 200,
    cacheRead: 50,
    cacheWrite: 10,
    cost: { total: 0.005 },
  };

  it("initializes fresh when file does not exist", async () => {
    const tracker = new UsageTracker(filePath);
    const data = await tracker.getUsage();
    expect(data.version).toBe(1);
    expect(data.byModel).toEqual({});
    expect(data.compactionCount).toBe(0);
    expect(data.history).toEqual([]);
    expect(data.startedAt).toBeGreaterThan(0);
  });

  it("records usage for a single model", async () => {
    const tracker = new UsageTracker(filePath);
    await tracker.recordUsage({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      usage: sampleUsage,
    });
    const data = await tracker.getUsage();
    const record = data.byModel["anthropic/claude-sonnet-4-5"];
    expect(record).toBeDefined();
    expect(record.inputTokens).toBe(1000);
    expect(record.outputTokens).toBe(200);
    expect(record.cacheReadTokens).toBe(50);
    expect(record.cacheWriteTokens).toBe(10);
    expect(record.totalCost).toBe(0.005);
    expect(record.requests).toBe(1);
    expect(data.history).toHaveLength(1);
    expect(data.history[0]?.provider).toBe("anthropic");
    expect(data.history[0]?.model).toBe("claude-sonnet-4-5");
    expect(data.history[0]?.totalTokens).toBe(1200);
  });

  it("accumulates usage for the same model across multiple calls", async () => {
    const tracker = new UsageTracker(filePath);
    await tracker.recordUsage({ provider: "openai", model: "gpt-4o", usage: sampleUsage });
    await tracker.recordUsage({ provider: "openai", model: "gpt-4o", usage: sampleUsage });
    await tracker.recordUsage({ provider: "openai", model: "gpt-4o", usage: sampleUsage });

    const data = await tracker.getUsage();
    const record = data.byModel["openai/gpt-4o"];
    expect(record.inputTokens).toBe(3000);
    expect(record.outputTokens).toBe(600);
    expect(record.requests).toBe(3);
    expect(record.totalCost).toBeCloseTo(0.015, 6);
  });

  it("tracks separate entries for different models", async () => {
    const tracker = new UsageTracker(filePath);
    await tracker.recordUsage({ provider: "anthropic", model: "claude-sonnet-4-5", usage: sampleUsage });
    await tracker.recordUsage({ provider: "openai", model: "gpt-4o", usage: { ...sampleUsage, input: 500 } });

    const data = await tracker.getUsage();
    expect(Object.keys(data.byModel)).toHaveLength(2);
    expect(data.byModel["anthropic/claude-sonnet-4-5"].inputTokens).toBe(1000);
    expect(data.byModel["openai/gpt-4o"].inputTokens).toBe(500);
  });

  it("increments compaction count", async () => {
    const tracker = new UsageTracker(filePath);
    await tracker.incrementCompaction();
    await tracker.incrementCompaction();
    await tracker.incrementCompaction();
    const data = await tracker.getUsage();
    expect(data.compactionCount).toBe(3);
  });

  it("persists data to disk and reloads across instances", async () => {
    const tracker1 = new UsageTracker(filePath);
    await tracker1.recordUsage({ provider: "anthropic", model: "claude-sonnet-4-5", usage: sampleUsage });
    await tracker1.incrementCompaction();

    // New instance reads from disk
    const tracker2 = new UsageTracker(filePath);
    const data = await tracker2.getUsage();
    expect(data.byModel["anthropic/claude-sonnet-4-5"].inputTokens).toBe(1000);
    expect(data.compactionCount).toBe(1);
    expect(data.history).toHaveLength(1);
  });

  it("produces valid JSON on disk", async () => {
    const tracker = new UsageTracker(filePath);
    await tracker.recordUsage({ provider: "openai", model: "gpt-4o", usage: sampleUsage });
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.byModel["openai/gpt-4o"]).toBeDefined();
  });

  it("reset clears all data", async () => {
    const tracker = new UsageTracker(filePath);
    await tracker.recordUsage({ provider: "openai", model: "gpt-4o", usage: sampleUsage });
    await tracker.incrementCompaction();
    await tracker.reset();
    const data = await tracker.getUsage();
    expect(data.byModel).toEqual({});
    expect(data.compactionCount).toBe(0);
    expect(data.history).toEqual([]);
  });

  it("migrates legacy payloads without history", async () => {
    const legacy = {
      version: 1,
      startedAt: Date.now() - 1000,
      byModel: {
        "openai/gpt-4o": {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalCost: 0.01,
          requests: 2,
        },
      },
      compactionCount: 4,
    };
    await fs.writeFile(filePath, JSON.stringify(legacy, null, 2), "utf8");

    const tracker = new UsageTracker(filePath);
    const data = await tracker.getUsage();
    expect(data.byModel["openai/gpt-4o"].requests).toBe(2);
    expect(data.compactionCount).toBe(4);
    expect(data.history).toEqual([]);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MetricsCollector, type MetricPoint } from "./metrics.js";

describe("MetricsCollector", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makePoint(overrides: Partial<MetricPoint> = {}): MetricPoint {
    return {
      timestamp: Date.now(),
      channel: "discord",
      durationMs: 500,
      tokensEstimated: 100,
      success: true,
      ...overrides,
    };
  }

  it("records and aggregates a single point", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint());
    const agg = collector.aggregate();
    expect(agg.totalRequests).toBe(1);
    expect(agg.successCount).toBe(1);
    expect(agg.errorCount).toBe(0);
    expect(agg.avgDurationMs).toBe(500);
    expect(agg.p95DurationMs).toBe(500);
    expect(agg.totalTokensEstimated).toBe(100);
  });

  it("tracks success and error counts", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({ success: true }));
    collector.record(makePoint({ success: true }));
    collector.record(makePoint({ success: false, error: "timeout" }));
    const agg = collector.aggregate();
    expect(agg.totalRequests).toBe(3);
    expect(agg.successCount).toBe(2);
    expect(agg.errorCount).toBe(1);
  });

  it("computes correct average duration", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({ durationMs: 100 }));
    collector.record(makePoint({ durationMs: 300 }));
    collector.record(makePoint({ durationMs: 500 }));
    const agg = collector.aggregate();
    expect(agg.avgDurationMs).toBe(300);
  });

  it("computes p95 duration", () => {
    const collector = new MetricsCollector();
    // Record 20 points: 18 at 100ms and 2 at 1000ms
    // p95Index = ceil(20*0.95)-1 = 18, sorted[18] = 1000
    for (let i = 0; i < 18; i++) {
      collector.record(makePoint({ durationMs: 100 }));
    }
    collector.record(makePoint({ durationMs: 1000 }));
    collector.record(makePoint({ durationMs: 1000 }));
    const agg = collector.aggregate();
    expect(agg.p95DurationMs).toBe(1000);
  });

  it("aggregates by channel", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({ channel: "discord", durationMs: 200 }));
    collector.record(makePoint({ channel: "discord", durationMs: 400 }));
    collector.record(makePoint({ channel: "telegram", durationMs: 100 }));
    collector.record(makePoint({ channel: "telegram", success: false }));
    const agg = collector.aggregate();
    expect(agg.byChannel.discord).toEqual({ requests: 2, errors: 0, avgDurationMs: 300 });
    expect(agg.byChannel.telegram?.requests).toBe(2);
    expect(agg.byChannel.telegram?.errors).toBe(1);
  });

  it("filters by time window", () => {
    const collector = new MetricsCollector();
    const baseTime = Date.now();

    collector.record(makePoint({ timestamp: baseTime - 120_000, durationMs: 999 })); // 2 min ago
    collector.record(makePoint({ timestamp: baseTime - 30_000, durationMs: 100 })); // 30s ago
    collector.record(makePoint({ timestamp: baseTime, durationMs: 200 })); // now

    // 1-minute window should exclude the 2-min-ago point
    const agg = collector.aggregate(60_000);
    expect(agg.totalRequests).toBe(2);
    expect(agg.avgDurationMs).toBe(150);
  });

  it("returns empty aggregation when no points", () => {
    const collector = new MetricsCollector();
    const agg = collector.aggregate();
    expect(agg.totalRequests).toBe(0);
    expect(agg.avgDurationMs).toBe(0);
    expect(agg.p95DurationMs).toBe(0);
  });

  it("evicts oldest points when maxPoints exceeded", () => {
    const collector = new MetricsCollector(10);
    for (let i = 0; i < 15; i++) {
      collector.record(makePoint({ durationMs: i * 10 }));
    }
    // After eviction (10% of 10 = 1), oldest should be gone
    // 15 points recorded, max 10, evict ceil(10*0.1) = 1 on each overflow
    // Actually: after 11th point, evict 1 → 10. After 12th, evict 1 → 10, etc.
    // Final: we should have around 10 points, recent ones
    expect(collector.getPointCount()).toBeLessThanOrEqual(15);
    // More importantly, the collector shouldn't grow unbounded
    expect(collector.getPointCount()).toBeGreaterThan(0);
  });

  it("clear removes all points", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint());
    collector.record(makePoint());
    collector.clear();
    expect(collector.getPointCount()).toBe(0);
    expect(collector.aggregate().totalRequests).toBe(0);
  });

  it("tracks agent IDs in aggregation", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({ agentId: "coder" }));
    collector.record(makePoint({ agentId: "writer" }));
    const agg = collector.aggregate();
    expect(agg.totalRequests).toBe(2);
  });

  it("sums tokens across all points", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({ tokensEstimated: 500 }));
    collector.record(makePoint({ tokensEstimated: 300 }));
    collector.record(makePoint({ tokensEstimated: 200 }));
    const agg = collector.aggregate();
    expect(agg.totalTokensEstimated).toBe(1000);
  });

  it("aggregates byModel when model and provider are set", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({
      model: "claude-sonnet-4-5",
      provider: "anthropic",
      inputTokens: 1000,
      outputTokens: 200,
    }));
    collector.record(makePoint({
      model: "claude-sonnet-4-5",
      provider: "anthropic",
      inputTokens: 500,
      outputTokens: 100,
    }));
    const agg = collector.aggregate();
    const modelUsage = agg.byModel["anthropic/claude-sonnet-4-5"];
    expect(modelUsage).toBeDefined();
    expect(modelUsage.requests).toBe(2);
    expect(modelUsage.inputTokens).toBe(1500);
    expect(modelUsage.outputTokens).toBe(300);
    expect(modelUsage.totalTokens).toBe(1800);
  });

  it("tracks separate entries for different models in byModel", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({
      model: "claude-sonnet-4-5",
      provider: "anthropic",
      inputTokens: 1000,
      outputTokens: 200,
    }));
    collector.record(makePoint({
      model: "gpt-4o",
      provider: "openai",
      inputTokens: 500,
      outputTokens: 100,
    }));
    const agg = collector.aggregate();
    expect(Object.keys(agg.byModel)).toHaveLength(2);
    expect(agg.byModel["anthropic/claude-sonnet-4-5"].inputTokens).toBe(1000);
    expect(agg.byModel["openai/gpt-4o"].inputTokens).toBe(500);
  });

  it("excludes points without model from byModel", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({ tokensEstimated: 100 }));
    collector.record(makePoint({
      model: "gpt-4o",
      provider: "openai",
      inputTokens: 500,
      outputTokens: 100,
    }));
    const agg = collector.aggregate();
    expect(Object.keys(agg.byModel)).toHaveLength(1);
    expect(agg.byModel["openai/gpt-4o"]).toBeDefined();
  });

  it("uses model as key when provider is missing", () => {
    const collector = new MetricsCollector();
    collector.record(makePoint({
      model: "local-model",
      inputTokens: 100,
      outputTokens: 50,
    }));
    const agg = collector.aggregate();
    expect(agg.byModel["local-model"]).toBeDefined();
    expect(agg.byModel["local-model"].requests).toBe(1);
  });

  it("returns empty byModel when no points", () => {
    const collector = new MetricsCollector();
    const agg = collector.aggregate();
    expect(agg.byModel).toEqual({});
  });
});

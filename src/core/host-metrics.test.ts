import { describe, expect, it } from "vitest";
import os from "node:os";
import type { OpenWolfConfig } from "./config.js";
import { collectHostMetrics } from "./host-metrics.js";

function makeCfg(): OpenWolfConfig {
  return {
    workspaceRoot: process.cwd(),
    llm: { provider: "openai", model: "gpt-4o-mini", thinkingLevel: "off" },
    sessions: {
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
    },
    profiles: {
      default: "assistant",
      items: {
        assistant: {
          systemPrompt: "Test profile",
          tools: {
            read: true,
            write: false,
            edit: false,
            bash: false,
            grep: true,
            ls: true,
            email: false,
            web_search: false,
            web_fetch: false,
            memory: false,
            tts: false,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
  };
}

describe("collectHostMetrics", () => {
  it("returns sane RAM/CPU/process values", async () => {
    const cfg = makeCfg();
    const metrics = await collectHostMetrics({
      workspaceRoot: cfg.workspaceRoot,
      cfg,
      includeStorage: true,
      includeProcessCpu: false,
    });

    expect(metrics.platform).toBe(process.platform);
    expect(metrics.arch).toBe(process.arch);
    expect(metrics.ram.totalBytes).toBeGreaterThan(0);
    expect(metrics.ram.usedBytes).toBeGreaterThanOrEqual(0);
    expect(metrics.ram.freeBytes).toBeGreaterThanOrEqual(0);
    expect(metrics.cpu.cores).toBeGreaterThan(0);
    expect(metrics.process.pid).toBe(process.pid);
    expect(metrics.process.nodeVersion).toBe(process.version);
    if (metrics.storage) {
      expect(metrics.storage.totalBytes).toBeGreaterThan(0);
      expect(metrics.storage.usedBytes).toBeGreaterThanOrEqual(0);
      expect(metrics.storage.usedPct).toBeGreaterThanOrEqual(0);
    }
  });

  it("honors runtimeInsights redaction settings", async () => {
    const cfg = makeCfg();
    cfg.runtimeInsights = {
      enabled: true,
      expose: {
        hostname: false,
        ip: "none",
        disk: "none",
      },
    };

    const metrics = await collectHostMetrics({
      workspaceRoot: cfg.workspaceRoot,
      cfg,
      includeStorage: true,
      includeProcessCpu: false,
    });

    expect(metrics.hostname).toBeUndefined();
    expect(metrics.ip).toBeUndefined();
    expect(metrics.storage).toBeUndefined();
  });

  it("can expose hostname and private IP when configured", async () => {
    const cfg = makeCfg();
    cfg.runtimeInsights = {
      enabled: true,
      expose: {
        hostname: true,
        ip: "private_only",
        disk: "summary",
      },
    };

    const metrics = await collectHostMetrics({
      workspaceRoot: cfg.workspaceRoot,
      cfg,
      includeStorage: false,
      includeProcessCpu: false,
    });

    expect(metrics.hostname).toBe(os.hostname());
    if (metrics.ip) {
      expect(
        metrics.ip.startsWith("10.")
        || metrics.ip.startsWith("192.168.")
        || metrics.ip.startsWith("172.")
        || metrics.ip.startsWith("127."),
      ).toBe(true);
    }
  });
});

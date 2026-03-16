import { describe, it, expect } from "vitest";
import {
  formatTokenCount,
  formatStatusCli,
  formatStatusTelegram,
  formatStatusDiscord,
  formatServerCli,
  formatServerTelegram,
  formatServerDiscord,
  type StatusInfo,
} from "./status.js";

function makeStatusInfo(overrides: Partial<StatusInfo> = {}): StatusInfo {
  return {
    version: "0.1.0",
    commitHash: "abc1234",
    uptime: { minutes: 5, seconds: 23 },
    memoryMb: { heap: 42.3, rss: 98.7 },
    sessionCount: 3,
    activeAgent: undefined,
    sessionKey: "cli:default",
    profile: "coder",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    thinkingLevel: "off",
    contextWindow: undefined,
    hasSummary: false,
    compactionCount: 0,
    byModel: {},
    host: {
      hostname: "tinywolf-vps",
      ip: "192.168.1.23",
      platform: "linux",
      release: "6.8.0",
      arch: "x64",
      ram: {
        totalBytes: 8 * 1024 * 1024 * 1024,
        usedBytes: 3 * 1024 * 1024 * 1024,
        freeBytes: 5 * 1024 * 1024 * 1024,
        usedPct: 37.5,
      },
      cpu: {
        cores: 4,
        arch: "x64",
        loadAvg: { one: 0.24, five: 0.31, fifteen: 0.45 },
        processCpuPct: 3.14,
      },
      storage: {
        mount: "/",
        path: "/workspace",
        totalBytes: 120 * 1024 * 1024 * 1024,
        usedBytes: 45 * 1024 * 1024 * 1024,
        availableBytes: 75 * 1024 * 1024 * 1024,
        usedPct: 37.5,
      },
      process: {
        pid: 12345,
        nodeVersion: "v22.16.0",
        uptimeSeconds: 323,
        rssBytes: 98_700_000,
        heapUsedBytes: 42_300_000,
        heapTotalBytes: 76_000_000,
        externalBytes: 10_000_000,
        arrayBuffersBytes: 2_000_000,
      },
    },
    memory: {
      configuredBackend: "builtin",
      activeBackend: "builtin",
      fallbackActive: false,
    },
    ...overrides,
  };
}

describe("formatTokenCount", () => {
  it("formats small numbers as-is", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(42)).toBe("42");
    expect(formatTokenCount(999)).toBe("999");
  });

  it("formats thousands as k", () => {
    expect(formatTokenCount(1000)).toBe("1.0k");
    expect(formatTokenCount(1500)).toBe("1.5k");
    expect(formatTokenCount(11000)).toBe("11.0k");
    expect(formatTokenCount(398000)).toBe("398.0k");
  });

  it("formats millions as M", () => {
    expect(formatTokenCount(1_000_000)).toBe("1.0M");
    expect(formatTokenCount(1_500_000)).toBe("1.5M");
    expect(formatTokenCount(200_000_000)).toBe("200.0M");
  });
});

describe("formatStatusCli", () => {
  it("includes version and commit hash", () => {
    const info = makeStatusInfo();
    const output = formatStatusCli(info);
    expect(output).toContain("OpenWolf v0.1.0 (abc1234)");
  });

  it("includes model and provider", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).toContain("Model: anthropic/claude-sonnet-4-5");
  });

  it("includes thinking level", () => {
    const output = formatStatusCli(makeStatusInfo({ thinkingLevel: "high" }));
    expect(output).toContain("Thinking: high");
  });

  it("includes profile", () => {
    const output = formatStatusCli(makeStatusInfo({ profile: "writer" }));
    expect(output).toContain("Profile: writer");
  });

  it("includes uptime", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).toContain("Uptime: 5m 23s");
  });

  it("includes memory", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).toContain("Memory: 42.3 MB heap / 98.7 MB RSS");
  });

  it("includes session info", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).toContain("Sessions: 3");
    expect(output).toContain("Session: cli:default");
  });

  it("shows active agent", () => {
    const output = formatStatusCli(makeStatusInfo({ activeAgent: "coder" }));
    expect(output).toContain("Active agent: coder");
  });

  it("shows (none) when no active agent", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).toContain("Active agent: (none)");
  });

  it("includes context window when provided", () => {
    const output = formatStatusCli(makeStatusInfo({ contextWindow: 200000 }));
    expect(output).toContain("Context window: 200.0k");
  });

  it("omits context window when undefined", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).not.toContain("Context window:");
  });

  it("shows compaction count", () => {
    const output = formatStatusCli(makeStatusInfo({ compactionCount: 7 }));
    expect(output).toContain("Compactions: 7");
  });

  it("shows (no usage recorded) when byModel is empty", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).toContain("(no usage recorded)");
  });

  it("shows per-model usage", () => {
    const output = formatStatusCli(makeStatusInfo({
      byModel: {
        "anthropic/claude-sonnet-4-5": {
          inputTokens: 50200,
          outputTokens: 8300,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalCost: 0.45,
          requests: 12,
        },
      },
    }));
    expect(output).toContain("claude-sonnet-4-5: 50.2k in / 8.3k out (12 reqs");
    expect(output).toContain("$0.4500");
  });

  it("does not use bold formatting", () => {
    const output = formatStatusCli(makeStatusInfo());
    expect(output).not.toContain("<b>");
    expect(output).not.toContain("**");
  });
});

describe("formatStatusTelegram", () => {
  it("uses HTML bold tags", () => {
    const output = formatStatusTelegram(makeStatusInfo());
    expect(output).toContain("<b>OpenWolf</b>");
    expect(output).toContain("<b>Model:</b>");
    expect(output).toContain("<b>Uptime:</b>");
  });

  it("includes model info", () => {
    const output = formatStatusTelegram(makeStatusInfo());
    expect(output).toContain("anthropic/claude-sonnet-4-5");
  });

  it("includes rolling usage windows when present", () => {
    const output = formatStatusTelegram(makeStatusInfo({
      usageStartedAt: Date.now() - 60_000,
      usageLifetime: {
        windowMs: 0,
        totalTokens: 10000,
        inputTokens: 7000,
        outputTokens: 3000,
        requests: 11,
        totalCost: 0.2,
        resetAt: Date.now(),
        resetInMs: 0,
      },
      usage5h: {
        windowMs: 5 * 60 * 60 * 1000,
        totalTokens: 2500,
        inputTokens: 1800,
        outputTokens: 700,
        requests: 3,
        totalCost: 0.04,
        resetAt: Date.now() + 60_000,
        resetInMs: 60_000,
        shareOfWeeklyPct: 50,
      },
      usage7d: {
        windowMs: 7 * 24 * 60 * 60 * 1000,
        totalTokens: 5000,
        inputTokens: 3500,
        outputTokens: 1500,
        requests: 6,
        totalCost: 0.08,
        resetAt: Date.now() + 60_000,
        resetInMs: 60_000,
        shareOfLifetimePct: 50,
      },
    }));
    expect(output).toContain("<b>Usage (5h):</b>");
    expect(output).toContain("<b>Usage (7d):</b>");
    expect(output).toContain("resets in");
  });

  it("shows MiniMax API key hint when provider is minimax", () => {
    const prevApi = process.env.MINIMAX_API_KEY;
    const prevPlan = process.env.MINIMAX_CODE_PLAN_KEY;
    process.env.MINIMAX_API_KEY = "sk-minimax-abcdef1234567890";
    delete process.env.MINIMAX_CODE_PLAN_KEY;
    try {
      const output = formatStatusTelegram(makeStatusInfo({
        provider: "minimax",
        model: "MiniMax-M2.5",
      }));
      expect(output).toContain("<b>API key:</b>");
      expect(output).toContain("sk-minim");
      expect(output).not.toContain("missing MINIMAX_CODE_PLAN_KEY");
    } finally {
      if (prevApi === undefined) {
        delete process.env.MINIMAX_API_KEY;
      } else {
        process.env.MINIMAX_API_KEY = prevApi;
      }
      if (prevPlan === undefined) {
        delete process.env.MINIMAX_CODE_PLAN_KEY;
      } else {
        process.env.MINIMAX_CODE_PLAN_KEY = prevPlan;
      }
    }
  });
});

describe("formatStatusDiscord", () => {
  it("uses markdown bold", () => {
    const output = formatStatusDiscord(makeStatusInfo());
    expect(output).toContain("**OpenWolf**");
    expect(output).toContain("**Model:**");
    expect(output).toContain("**Uptime:**");
  });

  it("includes model info", () => {
    const output = formatStatusDiscord(makeStatusInfo());
    expect(output).toContain("anthropic/claude-sonnet-4-5");
  });
});

describe("formatServer*", () => {
  it("renders server card for CLI", () => {
    const output = formatServerCli(makeStatusInfo());
    expect(output).toContain("Server host:");
    expect(output).toContain("RAM:");
    expect(output).toContain("CPU:");
    expect(output).toContain("Storage:");
  });

  it("renders server card for Telegram", () => {
    const output = formatServerTelegram(makeStatusInfo());
    expect(output).toContain("<b>Server</b>");
    expect(output).toContain("<b>Server host:</b>");
  });

  it("renders server card for Discord", () => {
    const output = formatServerDiscord(makeStatusInfo());
    expect(output).toContain("**Server**");
    expect(output).toContain("**Server host:**");
  });
});

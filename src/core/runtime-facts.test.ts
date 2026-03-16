import { describe, expect, it } from "vitest";
import type { OpenWolfConfig } from "./config.js";
import type { SessionEntry } from "./session-store.js";
import type { MemoryManagerStatus } from "./memory/manager.js";
import type { HostMetrics } from "./host-metrics.js";
import {
  buildRuntimeFacts,
  buildRuntimeFactsPromptBlock,
  resolveSessionLlm,
} from "./runtime-facts.js";

function makeCfg(): OpenWolfConfig {
  return {
    workspaceRoot: "/workspace/openwolf",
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
          systemPrompt: "You are OpenWolf.",
          llm: { provider: "openrouter", model: "z-ai/glm-4.7", thinkingLevel: "low" },
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: false,
            grep: true,
            ls: true,
            email: false,
            web_search: true,
            web_fetch: true,
            memory: true,
            tts: false,
          },
          bashPolicy: { allowDangerous: false },
        },
        plain: {
          systemPrompt: "Plain profile.",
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
    memory: { backend: "qmd" },
    controlServer: {
      enabled: true,
      port: 9101,
      instanceId: "tinywolf-production",
      cors: false,
    },
  };
}

function makeHost(): HostMetrics {
  return {
    hostname: "tinywolf-vps",
    ip: "10.10.10.5",
    platform: "linux",
    release: "6.8.0",
    arch: "x64",
    uptimeSeconds: 600,
    ram: {
      totalBytes: 8 * 1024 * 1024 * 1024,
      usedBytes: 3 * 1024 * 1024 * 1024,
      freeBytes: 5 * 1024 * 1024 * 1024,
      usedPct: 37.5,
    },
    cpu: {
      cores: 4,
      arch: "x64",
      model: "Test CPU",
      loadAvg: { one: 0.1, five: 0.2, fifteen: 0.3 },
      processCpuPct: 1.25,
    },
    process: {
      pid: 1234,
      nodeVersion: process.version,
      uptimeSeconds: 120,
      rssBytes: 100_000_000,
      heapUsedBytes: 40_000_000,
      heapTotalBytes: 60_000_000,
      externalBytes: 10_000_000,
      arrayBuffersBytes: 1_000_000,
    },
  };
}

describe("resolveSessionLlm", () => {
  it("applies precedence: session override > profile override > base config", () => {
    const cfg = makeCfg();
    const baseEntry: SessionEntry = {
      sessionId: "s-1",
      profile: "assistant",
      updatedAt: Date.now(),
    };
    const profileResolved = resolveSessionLlm(cfg, baseEntry);
    expect(profileResolved.provider).toBe("openrouter");
    expect(profileResolved.model).toBe("z-ai/glm-4.7");
    expect(profileResolved.thinkingLevel).toBe("low");

    const sessionOverride: SessionEntry = {
      ...baseEntry,
      llmOverride: {
        provider: "minimax",
        model: "MiniMax-M2.5",
        thinkingLevel: "high",
      },
    };
    const overrideResolved = resolveSessionLlm(cfg, sessionOverride);
    expect(overrideResolved.provider).toBe("minimax");
    expect(overrideResolved.model).toBe("MiniMax-M2.5");
    expect(overrideResolved.thinkingLevel).toBe("high");

    const plainEntry: SessionEntry = {
      sessionId: "s-2",
      profile: "plain",
      updatedAt: Date.now(),
    };
    const baseResolved = resolveSessionLlm(cfg, plainEntry);
    expect(baseResolved.provider).toBe("openai");
    expect(baseResolved.model).toBe("gpt-4o-mini");
    expect(baseResolved.thinkingLevel).toBe("off");
  });
});

describe("buildRuntimeFacts", () => {
  it("builds model/session/server/soul/memory runtime contract", async () => {
    const cfg = makeCfg();
    const entry: SessionEntry = {
      sessionId: "session-123",
      profile: "assistant",
      updatedAt: Date.now(),
      agentId: "main",
      teamId: "ops",
      llmOverride: {
        provider: "minimax",
        model: "MiniMax-M2.5",
        thinkingLevel: "medium",
      },
    };
    const memoryStatus: MemoryManagerStatus = {
      configuredBackend: "qmd",
      activeBackend: "builtin",
      fallbackActive: true,
      fallbackReason: "qmd command unavailable",
      readAllowed: true,
      channel: "telegram",
      chatType: "direct",
      memoryRootDir: "/workspace/agents/main",
      memoryPath: "/workspace/agents/main/MEMORY.md",
      qmdCommand: "qmd",
      qmdCommandAvailable: false,
      remediationHint: "Install qmd and run openwolf memory reindex",
    };

    const facts = await buildRuntimeFacts({
      cfg,
      sessionKey: "telegram:729671534:agent:main",
      entry,
      runtimeMode: "direct",
      soul: "# Soul",
      soulPath: "/workspace/agents/main/.openwolf/SOUL.md",
      memoryStatus,
      host: makeHost(),
    });

    expect(facts.llm.provider).toBe("minimax");
    expect(facts.llm.model).toBe("MiniMax-M2.5");
    expect(facts.llm.thinkingLevel).toBe("medium");
    expect(typeof facts.openwolf.version).toBe("string");
    expect(facts.openwolf.version.length).toBeGreaterThan(0);
    expect(typeof facts.openwolf.commitHash).toBe("string");
    expect(facts.openwolf.commitHash.length).toBeGreaterThan(0);
    expect(facts.session.key).toContain("telegram:729671534");
    expect(facts.session.agentId).toBe("main");
    expect(facts.session.teamId).toBe("ops");
    expect(facts.server.hostname).toBe("tinywolf-vps");
    expect(facts.server.controlServer.enabled).toBe(true);
    expect(facts.soul.loaded).toBe(true);
    expect(facts.soul.path).toContain(".openwolf/SOUL.md");
    expect(facts.memory.configuredBackend).toBe("qmd");
    expect(facts.memory.activeBackend).toBe("builtin");
    expect(facts.memory.fallbackActive).toBe(true);
    expect(facts.memory.fallbackReason).toContain("qmd");
    expect(facts.memory.memoryPath).toContain("MEMORY.md");
  });

  it("renders prompt block with authoritative runtime truth rule", async () => {
    const cfg = makeCfg();
    const entry: SessionEntry = {
      sessionId: "session-1",
      profile: "assistant",
      updatedAt: Date.now(),
    };
    const facts = await buildRuntimeFacts({
      cfg,
      sessionKey: "cli:default",
      entry,
      runtimeMode: "direct",
      soulPath: "/workspace/agents/main/.openwolf/SOUL.md",
      host: makeHost(),
    });

    const block = buildRuntimeFactsPromptBlock(facts);
    expect(block).toContain("RUNTIME FACTS (authoritative):");
    expect(block).toContain("OpenWolf:");
    expect(block).toContain("LLM:");
    expect(block).toContain("Session:");
    expect(block).toContain("Server:");
    expect(block).toContain("SOUL:");
    expect(block).toContain("Memory:");
    expect(block).toContain("override conflicting defaults");
    expect(block).toContain("do not answer \"unknown\"");
  });
});

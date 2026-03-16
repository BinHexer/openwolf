import { describe, it, expect, vi, beforeEach } from "vitest";
import { dispatchRpc, resolveInstanceId, listRpcMethods, RpcError, type RpcContext } from "./rpc-methods.js";
import type { OpenWolfConfig } from "../core/config.js";
import { TeamRunTracker } from "./run-tracker.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockCore() {
  return {
    listSessions: vi.fn().mockResolvedValue([
      { sessionKey: "cli:default", entry: { sessionId: "s1", profile: "coder", updatedAt: Date.now() } },
    ]),
    getMetricsCollector: vi.fn().mockReturnValue({
      aggregate: vi.fn().mockReturnValue({
        windowStart: 0,
        windowEnd: Date.now(),
        totalRequests: 42,
        successCount: 40,
        errorCount: 2,
        avgDurationMs: 500,
        p95DurationMs: 1200,
        totalTokensEstimated: 100000,
        byChannel: {},
        byModel: {},
      }),
    }),
    getUsageTracker: vi.fn().mockReturnValue({
      getUsage: vi.fn().mockResolvedValue({ compactionCount: 0, byModel: {} }),
    }),
  } as unknown as RpcContext["core"];
}

function createMockServer() {
  return {
    getHealth: vi.fn().mockReturnValue([
      { channelId: "telegram", name: "Telegram", status: "running", startedAt: Date.now(), errorCount: 0 },
    ]),
  } as unknown as RpcContext["server"];
}

function createMockCfg(overrides?: Partial<OpenWolfConfig>): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/test",
    llm: { provider: "openai", model: "gpt-4o" },
    sessions: { pruning: { reserveTokens: 8192, keepLastTurns: 10, maxSummaryChars: 12000, summaryChunkChars: 20000 } },
    profiles: { default: "coder", items: { coder: { systemPrompt: "test", tools: { read: true, write: true, edit: true, bash: true, grep: true, ls: true, email: false, web_search: true, web_fetch: true, memory: true, tts: false }, bashPolicy: { allowDangerous: false } } } },
    teams: {
      items: {
        "dev-team": { name: "Dev Team", agents: ["coder", "reviewer"], leader: "coder", mode: "chain" },
      },
    },
    agents: {
      items: {
        coder: { name: "Coder", profile: "coder" },
        reviewer: { name: "Reviewer", profile: "coder" },
      },
    },
    configHash: "abc123",
    ...overrides,
  } as OpenWolfConfig;
}

function createCtx(overrides?: Partial<RpcContext>): RpcContext {
  return {
    cfg: createMockCfg(),
    core: createMockCore(),
    server: createMockServer(),
    instanceId: "test-instance",
    runTracker: new TeamRunTracker(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("resolveInstanceId", () => {
  it("uses configured instanceId when present", () => {
    const cfg = createMockCfg({ controlServer: { instanceId: "my-bot-1" } });
    expect(resolveInstanceId(cfg)).toBe("my-bot-1");
  });

  it("derives instanceId from hostname and configHash", () => {
    const cfg = createMockCfg({ configHash: "deadbeef" });
    const id = resolveInstanceId(cfg);
    expect(id).toHaveLength(12);
    expect(/^[0-9a-f]+$/.test(id)).toBe(true);
  });
});

describe("listRpcMethods", () => {
  it("returns all registered methods", () => {
    const methods = listRpcMethods();
    expect(methods).toContain("control.instance");
    expect(methods).toContain("control.capabilities");
    expect(methods).toContain("control.status");
    expect(methods).toContain("channels.status");
    expect(methods).toContain("agents.status");
    expect(methods).toContain("nodes.list");
    expect(methods).toContain("nodes.status");
    expect(methods).toContain("node.info");
    expect(methods).toContain("node.health");
    expect(methods).toContain("team.list");
    expect(methods).toContain("team.dispatch");
    expect(methods).toContain("team.status");
    expect(methods).toContain("team.cancel");
    expect(methods).toContain("team.runs");
    expect(methods).toContain("session.list");
    expect(methods).toContain("metrics.aggregate");
  });
});

describe("dispatchRpc", () => {
  it("returns METHOD_NOT_FOUND for unknown methods", async () => {
    const ctx = createCtx();
    const res = await dispatchRpc("nonexistent.method", {}, ctx);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("METHOD_NOT_FOUND");
  });

  it("passes request ID through", async () => {
    const ctx = createCtx();
    const res = await dispatchRpc("node.info", {}, ctx, "req-42");
    expect(res.id).toBe("req-42");
  });

  describe("node.info", () => {
    it("returns instance info", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("node.info", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as Record<string, unknown>;
      expect(result.instanceId).toBe("test-instance");
      expect(result.provider).toBe("openai");
      expect(result.model).toBe("gpt-4o");
      expect(result.sessionCount).toBe(1);
    });
  });

  describe("control.*", () => {
    it("returns instance metadata", async () => {
      const ctx = createCtx({
        cfg: createMockCfg({
          controlServer: {
            name: "tinywolf",
            environment: "production",
            readToken: "r-token",
            writeToken: "w-token",
            allowCidrs: ["127.0.0.1/32"],
          },
        }),
      });
      const res = await dispatchRpc("control.instance", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as Record<string, unknown>;
      expect(result.instanceId).toBe("test-instance");
      expect(result.name).toBe("tinywolf");
      expect(result.environment).toBe("production");
    });

    it("returns capabilities metadata", async () => {
      const ctx = createCtx({
        cfg: createMockCfg({
          controlServer: {
            readToken: "r-token",
            writeToken: "w-token",
            allowCidrs: ["127.0.0.1/32"],
          },
        }),
      });
      const res = await dispatchRpc("control.capabilities", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as {
        auth: { read: boolean; write: boolean; cidrAllowlist: boolean };
        features: { teamDispatch: boolean; teamCancel: boolean };
      };
      expect(result.auth.read).toBe(true);
      expect(result.auth.write).toBe(true);
      expect(result.auth.cidrAllowlist).toBe(true);
      expect(result.features.teamCancel).toBe(true);
    });

    it("returns control status metadata", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("control.status", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as {
        status: string;
        riskScore: number;
        channels: { total: number };
        sessions: { total: number };
        update: {
          currentVersion: string;
          channel: string;
        };
        securityPosture: {
          host: string;
          securityHeadersEnabled: boolean;
          legacyDashboardQueryTokenEnabled: boolean;
        };
      };
      expect(["ok", "degraded", "error"]).toContain(result.status);
      expect(typeof result.riskScore).toBe("number");
      expect(result.channels.total).toBe(1);
      expect(result.sessions.total).toBe(1);
      expect(result.update.currentVersion).toBeTruthy();
      expect(["stable", "beta", "dev"]).toContain(result.update.channel);
      expect(typeof result.securityPosture.host).toBe("string");
      expect(typeof result.securityPosture.securityHeadersEnabled).toBe("boolean");
      expect(typeof result.securityPosture.legacyDashboardQueryTokenEnabled).toBe("boolean");
    });
  });

  describe("channels.status", () => {
    it("returns channel capability matrix", async () => {
      const ctx = createCtx({
        cfg: createMockCfg({
          telegram: { token: "tg", allowUserIds: [1] },
          discord: { enabled: true, token: "dc", applicationId: "app", mediaInbound: true },
          channels: {
            teams: {
              enabled: true,
              botToken: "bot",
              appId: "app",
              tenantId: "tenant",
              secret: "secret",
              mediaInbound: true,
            },
          },
        }),
      });
      const res = await dispatchRpc("channels.status", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as {
        channels: Array<{
          id: string;
          enabled: boolean;
          accountCount: number;
          capabilities: { inbound: boolean };
        }>;
      };
      const discord = result.channels.find((entry) => entry.id === "discord");
      const teams = result.channels.find((entry) => entry.id === "teams");
      expect(discord).toBeDefined();
      expect(discord!.capabilities.inbound).toBe(true);
      expect(teams).toBeDefined();
      expect(teams!.capabilities.inbound).toBe(true);
      expect(teams!.enabled).toBe(true);
      expect(teams!.accountCount).toBe(1);
    });

    it("marks Teams channel disabled when credentials are incomplete", async () => {
      const ctx = createCtx({
        cfg: createMockCfg({
          channels: {
            teams: {
              enabled: true,
              botToken: "bot",
              appId: "app",
              tenantId: "tenant",
              secret: "",
            },
          },
        }),
      });
      const res = await dispatchRpc("channels.status", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { channels: Array<{ id: string; enabled: boolean }> };
      const teams = result.channels.find((entry) => entry.id === "teams");
      expect(teams).toBeDefined();
      expect(teams!.enabled).toBe(false);
    });
  });

  describe("nodes.*", () => {
    it("returns empty list when no nodes are registered", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("nodes.list", {}, ctx);
      expect(res.ok).toBe(true);
      expect((res.result as { nodes: unknown[] }).nodes).toEqual([]);
    });

    it("returns undefined node status when node does not exist", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("nodes.status", { nodeId: "missing" }, ctx);
      expect(res.ok).toBe(true);
      expect((res.result as { node?: unknown }).node).toBeUndefined();
    });
  });

  describe("agents.status", () => {
    it("returns workspace/session status for configured agents", async () => {
      const ctx = createCtx({
        core: {
          ...createMockCore(),
          listSessions: vi.fn().mockResolvedValue([
            {
              sessionKey: "discord:default:ch-1:agent:coder",
              entry: { sessionId: "s2", profile: "coder", updatedAt: Date.now(), agentId: "coder" },
            },
          ]),
        } as unknown as RpcContext["core"],
      });
      const res = await dispatchRpc("agents.status", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { agents: Array<{ id: string; activeSessions: number }> };
      const coder = result.agents.find((entry) => entry.id === "coder");
      expect(coder).toBeDefined();
      expect(coder!.activeSessions).toBeGreaterThanOrEqual(1);
    });
  });

  describe("node.health", () => {
    it("returns channel health and metrics", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("node.health", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as Record<string, unknown>;
      expect(result.instanceId).toBe("test-instance");
      expect(Array.isArray(result.channels)).toBe(true);
      expect((result.channels as unknown[]).length).toBe(1);
      expect(result.metrics).toBeDefined();
    });
  });

  describe("team.list", () => {
    it("returns configured teams", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("team.list", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { teams: unknown[] };
      expect(result.teams).toHaveLength(1);
      expect((result.teams[0] as { id: string }).id).toBe("dev-team");
    });

    it("returns empty list when no teams configured", async () => {
      const ctx = createCtx({ cfg: createMockCfg({ teams: undefined }) });
      const res = await dispatchRpc("team.list", {}, ctx);
      expect(res.ok).toBe(true);
      expect((res.result as { teams: unknown[] }).teams).toHaveLength(0);
    });
  });

  describe("team.dispatch", () => {
    it("rejects missing teamId", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("team.dispatch", { goal: "test" }, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("INVALID_PARAMS");
    });

    it("rejects missing goal", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("team.dispatch", { teamId: "dev-team" }, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("INVALID_PARAMS");
    });

    it("rejects unknown team", async () => {
      const ctx = createCtx({
        orchestrator: {} as RpcContext["orchestrator"],
      });
      const res = await dispatchRpc("team.dispatch", { teamId: "nonexistent", goal: "test" }, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("NOT_FOUND");
    });

    it("rejects when no orchestrator is available", async () => {
      const ctx = createCtx({ orchestrator: undefined });
      const res = await dispatchRpc("team.dispatch", { teamId: "dev-team", goal: "test" }, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("NOT_AVAILABLE");
    });

    it("reuses run for matching idempotency key", async () => {
      const orchestrator = {
        runTeam: vi.fn().mockResolvedValue({
          teamId: "dev-team",
          steps: [],
          totalSteps: 1,
          finalResponse: "done",
        }),
      } as unknown as RpcContext["orchestrator"];
      const ctx = createCtx({ orchestrator });
      const first = await dispatchRpc("team.dispatch", { teamId: "dev-team", goal: "test", idempotencyKey: "k1" }, ctx);
      const second = await dispatchRpc("team.dispatch", { teamId: "dev-team", goal: "test", idempotencyKey: "k1" }, ctx);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      const firstRunId = (first.result as { runId: string }).runId;
      const secondResult = second.result as { runId: string; reused?: boolean };
      expect(secondResult.runId).toBe(firstRunId);
      expect(secondResult.reused).toBe(true);
    });
  });

  describe("team.status", () => {
    it("rejects missing runId", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("team.status", {}, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("INVALID_PARAMS");
    });

    it("rejects unknown runId", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("team.status", { runId: "nonexistent" }, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("NOT_FOUND");
    });

    it("returns run status for known run", async () => {
      const ctx = createCtx();
      const runId = ctx.runTracker!.startRun("dev-team", "build it");
      const res = await dispatchRpc("team.status", { runId }, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { run: { runId: string; status: string } };
      expect(result.run.runId).toBe(runId);
      expect(result.run.status).toBe("running");
    });
  });

  describe("team.cancel", () => {
    it("rejects missing runId", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("team.cancel", {}, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("INVALID_PARAMS");
    });

    it("cancels a running run", async () => {
      const ctx = createCtx();
      const runId = ctx.runTracker!.startRun("dev-team", "build it", { sessionKey: "s1" });
      const res = await dispatchRpc("team.cancel", { runId, reason: "stop" }, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { status: string; canceled: boolean };
      expect(result.canceled).toBe(true);
      expect(result.status).toBe("canceled");
    });
  });

  describe("session.list", () => {
    it("returns sessions", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("session.list", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { sessions: unknown[] };
      expect(result.sessions).toHaveLength(1);
    });
  });

  describe("metrics.aggregate", () => {
    it("returns aggregated metrics", async () => {
      const ctx = createCtx();
      const res = await dispatchRpc("metrics.aggregate", {}, ctx);
      expect(res.ok).toBe(true);
      const result = res.result as { totalRequests: number };
      expect(result.totalRequests).toBe(42);
    });

    it("passes windowMs parameter", async () => {
      const ctx = createCtx();
      await dispatchRpc("metrics.aggregate", { windowMs: 3600000 }, ctx);
      const collector = ctx.core.getMetricsCollector!();
      expect(collector.aggregate).toHaveBeenCalledWith(3600000);
    });

    it("rejects when metrics not enabled", async () => {
      const ctx = createCtx({
        core: { ...createMockCore(), getMetricsCollector: vi.fn().mockReturnValue(null) } as unknown as RpcContext["core"],
      });
      const res = await dispatchRpc("metrics.aggregate", {}, ctx);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("NOT_AVAILABLE");
    });
  });
});

describe("RpcError", () => {
  it("carries message and code", () => {
    const err = new RpcError("not found", "NOT_FOUND");
    expect(err.message).toBe("not found");
    expect(err.code).toBe("NOT_FOUND");
    expect(err instanceof Error).toBe(true);
  });
});

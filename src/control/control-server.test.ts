import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ControlServer } from "./control-server.js";
import type { OpenWolfConfig } from "../core/config.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TEST_WRITE_TOKEN = "test-write-token-12345";
const TEST_READ_TOKEN = "test-read-token-12345";
const TEAM_ACTIVITY_SUMMARY_TEST_MAX = 240;

function getSetCookieHeader(res: Response): string | null {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies = headers.getSetCookie?.();
  if (Array.isArray(setCookies) && setCookies.length > 0) {
    return setCookies[0] ?? null;
  }
  return res.headers.get("set-cookie");
}

function createMockCore() {
  return {
    listSessions: vi.fn().mockResolvedValue([]),
    getMetricsCollector: vi.fn().mockReturnValue({
      aggregate: vi.fn().mockReturnValue({
        windowStart: 0, windowEnd: Date.now(),
        totalRequests: 0, successCount: 0, errorCount: 0,
        avgDurationMs: 0, p95DurationMs: 0, totalTokensEstimated: 0,
        byChannel: {}, byModel: {},
      }),
    }),
    getUsageTracker: vi.fn().mockReturnValue({
      getUsage: vi.fn().mockResolvedValue({ compactionCount: 0, byModel: {} }),
    }),
  } as unknown as Parameters<typeof ControlServer.prototype.start extends () => infer R ? never : never>;
}

function createMockServer() {
  return {
    getHealth: vi.fn().mockReturnValue([]),
  };
}

function createMockCfg(overrides?: Partial<OpenWolfConfig>): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/test",
    llm: { provider: "openai", model: "gpt-4o" },
    sessions: { pruning: { reserveTokens: 8192, keepLastTurns: 10, maxSummaryChars: 12000, summaryChunkChars: 20000 } },
    profiles: { default: "coder", items: { coder: { systemPrompt: "test", tools: { read: true, write: true, edit: true, bash: true, grep: true, ls: true, email: false, web_search: true, web_fetch: true, memory: true, tts: false }, bashPolicy: { allowDangerous: false } } } },
    configHash: "test-hash",
    controlServer: { enabled: true, writeToken: TEST_WRITE_TOKEN, readToken: TEST_READ_TOKEN, port: 0 },
    ...overrides,
  } as OpenWolfConfig;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ControlServer", () => {
  let server: ControlServer;

  beforeEach(async () => {
    server = new ControlServer({
      cfg: createMockCfg(),
      core: createMockCore() as any,
      server: createMockServer() as any,
      port: 0, // random available port
      writeToken: TEST_WRITE_TOKEN,
      readToken: TEST_READ_TOKEN,
      instanceId: "test-inst",
    });
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
  });

  function url(path: string): string {
    return `http://localhost:${server.getPort()}${path}`;
  }

  describe("GET /health", () => {
    it("returns 200 without authentication", async () => {
      const res = await fetch(url("/health"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.instanceId).toBe("test-inst");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.headers.get("strict-transport-security")).toBeNull();
    });

    it("emits Strict-Transport-Security when configured", async () => {
      const strictValue = "max-age=63072000; includeSubDomains; preload";
      const local = new ControlServer({
        cfg: createMockCfg({
          controlServer: {
            enabled: true,
            writeToken: TEST_WRITE_TOKEN,
            readToken: TEST_READ_TOKEN,
            port: 0,
            strictTransportSecurity: strictValue,
          },
        }),
        core: createMockCore() as any,
        server: createMockServer() as any,
        port: 0,
        writeToken: TEST_WRITE_TOKEN,
        readToken: TEST_READ_TOKEN,
        instanceId: "test-inst-hsts",
      });
      await local.start();
      try {
        const res = await fetch(`http://localhost:${local.getPort()}/health`);
        expect(res.status).toBe(200);
        expect(res.headers.get("strict-transport-security")).toBe(strictValue);
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      } finally {
        await local.stop();
      }
    });
  });

  describe("GET /methods", () => {
    it("returns method list without authentication", async () => {
      const res = await fetch(url("/methods"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.methods)).toBe(true);
      expect(body.methods).toContain("node.info");
    });
  });

  describe("GET /events", () => {
    it("requires authentication", async () => {
      const res = await fetch(url("/events"));
      expect(res.status).toBe(401);
    });

    it("opens SSE stream with read token", async () => {
      const ac = new AbortController();
      const res = await fetch(url("/events"), {
        signal: ac.signal,
        headers: {
          Authorization: `Bearer ${TEST_READ_TOKEN}`,
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body?.getReader();
      expect(reader).toBeDefined();
      const first = await reader!.read();
      expect(first.done).toBe(false);
      ac.abort();
    });

    it("emits team_activity for newly observed team events", async () => {
      const runTracker = server.getRunTracker();
      const runId = runTracker.startRun("dev-team", "ship release", { sessionKey: "control:test" });
      runTracker.onEvent(runId, {
        type: "agent_start",
        agentId: "coder",
        step: 1,
        prompt: "P".repeat(1200),
      });

      const ac = new AbortController();
      const res = await fetch(url("/events"), {
        signal: ac.signal,
        headers: {
          Authorization: `Bearer ${TEST_READ_TOKEN}`,
        },
      });
      expect(res.status).toBe(200);
      const reader = res.body?.getReader();
      expect(reader).toBeDefined();

      const decoder = new TextDecoder();
      let streamText = "";
      const deadline = Date.now() + 7000;

      while (Date.now() < deadline && !streamText.includes("event: team_activity")) {
        const next = await reader!.read();
        if (next.done) break;
        streamText += decoder.decode(next.value, { stream: true });
      }

      const block = streamText
        .split("\n\n")
        .find((candidate) => candidate.includes("event: team_activity"));
      expect(block).toBeTruthy();
      const dataLine = block
        ?.split("\n")
        .find((line) => line.startsWith("data: "));
      expect(dataLine).toBeTruthy();

      const payload = JSON.parse((dataLine ?? "").slice(6)) as {
        data?: {
          runId?: string;
          eventType?: string;
          summary?: string;
        };
      };
      expect(payload.data?.runId).toBe(runId);
      expect(payload.data?.eventType).toBe("agent_start");
      expect(typeof payload.data?.summary).toBe("string");
      expect((payload.data?.summary ?? "").length).toBeLessThanOrEqual(TEAM_ACTIVITY_SUMMARY_TEST_MAX);
      expect(streamText).not.toContain("P".repeat(500));

      ac.abort();
    });

    it("rejects legacy query-token auth by default", async () => {
      const res = await fetch(url(`/events?token=${TEST_READ_TOKEN}`));
      expect(res.status).toBe(401);
    });
  });

  describe("POST /rpc", () => {
    it("rejects unauthenticated requests", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "node.info" }),
      });
      expect(res.status).toBe(401);
    });

    it("rejects invalid token", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ method: "node.info" }),
      });
      expect(res.status).toBe(401);
    });

    it("accepts valid Bearer token", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({ method: "node.info" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
    });

    it("accepts raw token in Authorization header", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: TEST_WRITE_TOKEN,
        },
        body: JSON.stringify({ method: "node.info" }),
      });
      expect(res.status).toBe(200);
    });

    it("returns METHOD_NOT_FOUND for unknown methods", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({ method: "nonexistent.method" }),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.code).toBe("METHOD_NOT_FOUND");
    });

    it("rejects invalid JSON", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: "not json",
      });
      expect(res.status).toBe(400);
    });

    it("rejects missing method field", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({ params: {} }),
      });
      expect(res.status).toBe(400);
    });

    it("passes request ID through", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({ method: "node.info", id: "req-42" }),
      });
      const body = await res.json();
      expect(body.id).toBe("req-42");
    });

    it("node.health returns health data", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({ method: "node.health" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.result.instanceId).toBe("test-inst");
    });

    it("session.list returns sessions", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({ method: "session.list" }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.result.sessions).toBeDefined();
    });

    it("allows read token for read-only methods", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_READ_TOKEN}`,
        },
        body: JSON.stringify({ method: "node.info" }),
      });
      expect(res.status).toBe(200);
    });

    it("blocks read token for mutating methods", async () => {
      const res = await fetch(url("/rpc"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_READ_TOKEN}`,
        },
        body: JSON.stringify({ method: "team.dispatch", params: { teamId: "dev-team", goal: "test" } }),
      });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.code).toBe("FORBIDDEN");
    });
  });

  describe("POST /nodes/register and /nodes/heartbeat", () => {
    it("registers a node with write token", async () => {
      const registerRes = await fetch(url("/nodes/register"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({
          nodeId: "vps-1",
          capabilities: ["exec", "git"],
          tags: ["prod", "eu"],
        }),
      });
      expect(registerRes.status).toBe(200);
      const registerBody = await registerRes.json();
      expect(registerBody.ok).toBe(true);
      expect(registerBody.node.nodeId).toBe("vps-1");

      const heartbeatRes = await fetch(url("/nodes/heartbeat"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_WRITE_TOKEN}`,
        },
        body: JSON.stringify({
          nodeId: "vps-1",
          metadata: { load: 0.2 },
        }),
      });
      expect(heartbeatRes.status).toBe(200);
      const heartbeatBody = await heartbeatRes.json();
      expect(heartbeatBody.ok).toBe(true);
      expect(heartbeatBody.node.status).toBe("online");
    });

    it("rejects node registration with read token", async () => {
      const res = await fetch(url("/nodes/register"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_READ_TOKEN}`,
        },
        body: JSON.stringify({ nodeId: "vps-2" }),
      });
      expect(res.status).toBe(403);
    });
  });

  describe("404 for unknown paths", () => {
    it("returns 404 for unmatched routes", async () => {
      const res = await fetch(url("/unknown"));
      expect(res.status).toBe(404);
    });
  });

  describe("getInstanceId", () => {
    it("returns the configured instance ID", () => {
      expect(server.getInstanceId()).toBe("test-inst");
    });
  });

  describe("getRunTracker", () => {
    it("returns a run tracker instance", () => {
      expect(server.getRunTracker()).toBeDefined();
      expect(server.getRunTracker().size).toBe(0);
    });
  });

  describe("getHost", () => {
    it("binds to loopback by default", () => {
      expect(server.getHost()).toBe("127.0.0.1");
    });
  });
});

describe("ControlServer with CORS", () => {
  let server: ControlServer;

  beforeEach(async () => {
    server = new ControlServer({
      cfg: createMockCfg(),
      core: createMockCore() as any,
      server: createMockServer() as any,
      port: 0,
      writeToken: TEST_WRITE_TOKEN,
      readToken: TEST_READ_TOKEN,
      instanceId: "cors-test",
      cors: true,
    });
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("handles OPTIONS preflight", async () => {
    const res = await fetch(`http://localhost:${server.getPort()}/rpc`, {
      method: "OPTIONS",
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("includes CORS headers on regular responses", async () => {
    const res = await fetch(`http://localhost:${server.getPort()}/health`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("ControlServer dashboard routes", () => {
  let server: ControlServer;

  beforeEach(async () => {
    const cfg = createMockCfg();
    cfg.controlServer = {
      ...(cfg.controlServer ?? {}),
      enabled: true,
      readToken: TEST_READ_TOKEN,
      writeToken: TEST_WRITE_TOKEN,
      allowLegacyDashboardQueryToken: false,
      dashboard: {
        enabled: true,
        basePath: "/dashboard",
      },
    };

    server = new ControlServer({
      cfg,
      core: createMockCore() as any,
      server: createMockServer() as any,
      port: 0,
      writeToken: TEST_WRITE_TOKEN,
      readToken: TEST_READ_TOKEN,
      instanceId: "dash-test",
    });
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("issues signed session cookie from /dashboard/login", async () => {
    const res = await fetch(`http://localhost:${server.getPort()}/dashboard/login?json=1&token=${TEST_READ_TOKEN}`);
    expect(res.status).toBe(200);
    const setCookie = getSetCookieHeader(res);
    expect(setCookie).toContain("__openwolf_dashboard=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
  });

  it("serves dashboard HTML with session cookie", async () => {
    const login = await fetch(`http://localhost:${server.getPort()}/dashboard/login?json=1&token=${TEST_READ_TOKEN}`);
    const cookie = getSetCookieHeader(login);
    expect(cookie).toBeTruthy();

    const res = await fetch(`http://localhost:${server.getPort()}/dashboard`, {
      headers: {
        Cookie: cookie!,
      },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("OpenWolf Dashboard");
  });

  it("serves dashboard app javascript with session cookie", async () => {
    const login = await fetch(`http://localhost:${server.getPort()}/dashboard/login?json=1&token=${TEST_READ_TOKEN}`);
    const cookie = getSetCookieHeader(login);
    expect(cookie).toBeTruthy();

    const res = await fetch(`http://localhost:${server.getPort()}/dashboard/app.js`, {
      headers: {
        Cookie: cookie!,
      },
    });
    expect(res.status).toBe(200);
    const js = await res.text();
    expect(js).toContain("EventSource");
    expect(js).toContain('state.basePath + "/events"');
  });

  it("rejects dashboard route without auth", async () => {
    const res = await fetch(`http://localhost:${server.getPort()}/dashboard`);
    expect(res.status).toBe(401);
  });

  it("rejects legacy query-token auth on dashboard by default", async () => {
    const res = await fetch(`http://localhost:${server.getPort()}/dashboard?token=${TEST_READ_TOKEN}`);
    expect(res.status).toBe(401);
  });

  it("accepts legacy query-token auth when explicitly enabled", async () => {
    await server.stop();

    const cfg = createMockCfg();
    cfg.controlServer = {
      ...(cfg.controlServer ?? {}),
      enabled: true,
      readToken: TEST_READ_TOKEN,
      writeToken: TEST_WRITE_TOKEN,
      allowLegacyDashboardQueryToken: true,
      dashboard: {
        enabled: true,
        basePath: "/dashboard",
      },
    };

    server = new ControlServer({
      cfg,
      core: createMockCore() as any,
      server: createMockServer() as any,
      port: 0,
      writeToken: TEST_WRITE_TOKEN,
      readToken: TEST_READ_TOKEN,
      instanceId: "dash-test-legacy",
    });
    await server.start();

    const res = await fetch(`http://localhost:${server.getPort()}/dashboard?token=${TEST_READ_TOKEN}`);
    expect(res.status).toBe(200);
  });
});

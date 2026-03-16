import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenWolfConfig } from "../config.js";
import { createTelephonyTools } from "./telephony.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeCfg(): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/openwolf-test",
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
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a coding assistant.",
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: true,
            grep: true,
            ls: true,
            email: false,
            web_search: false,
            web_fetch: false,
            memory: false,
            telephony: true,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    security: {
      outbound: {
        allowedHostnames: ["voice.example.com"],
      },
    },
    telephony: {
      enabled: true,
      requireVerifiedNumbers: true,
      adminNumbers: ["+15550001111"],
      defaultProviderId: "voice-api",
      providers: [
        {
          id: "voice-api",
          type: "custom_http",
          baseUrl: "https://voice.example.com",
          endpoints: {
            outbound: "/calls/outbound",
            monitoringLive: "/monitoring/live",
            monitoringActive: "/monitoring/active-calls",
            requestEnd: "/calls/{conversationId}/request-end",
            requestEndAll: "/calls/request-end-all",
            transcriptToken: "/monitoring/transcript-token",
          },
        },
      ],
    },
  } as OpenWolfConfig;
}

function resolveTools() {
  const tools = createTelephonyTools({
    cfg: makeCfg(),
    sessionKey: "cli:voice",
    activeAgentId: "agent-voice",
    sessionSummary: "User wants confirmation call for appointment updates.",
  });
  return new Map(tools.map((tool) => [tool.name, tool]));
}

describe("telephony tools", () => {
  it("exports all six phone tools", () => {
    const tools = resolveTools();
    expect(Array.from(tools.keys()).sort()).toEqual([
      "phone_call_active",
      "phone_call_live",
      "phone_call_outbound",
      "phone_call_request_end",
      "phone_call_request_end_all",
      "phone_call_transcript_token",
    ]);
  });

  it("phone_call_outbound injects compact context and merges explicit dynamic overrides", async () => {
    globalThis.fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      expect(body.dynamic_variables.priority).toBe("p1");
      expect(body.dynamic_variables.openwolf_context.sessionKey).toBe("cli:voice");
      expect(body.dynamic_variables.openwolf_context.agentId).toBe("agent-voice");
      expect(body.dynamic_variables.openwolf_context.sessionSummary).toContain("confirmation call");
      expect(body.contextual_opening).toBe(true);
      return new Response(JSON.stringify({ callId: "call-1", status: "queued" }), { status: 200 });
    }) as any;

    const outboundTool = resolveTools().get("phone_call_outbound");
    expect(outboundTool).toBeTruthy();

    const result = await outboundTool!.execute("tool-1", {
      to: "+15550001111",
      goal: "Check schedule",
      dynamic_json: "{\"priority\":\"p1\"}",
      context: "Keep it brief and mention the schedule update.",
    }, new AbortController().signal);

    expect((result.details as any).callId).toBe("call-1");
  });

  it("control tools call their corresponding telephony methods", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/monitoring/transcript-token")) {
        return new Response(JSON.stringify({ token: "tok-1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }) as any;

    const tools = resolveTools();
    await tools.get("phone_call_live")!.execute("tool-live", {}, new AbortController().signal);
    await tools.get("phone_call_active")!.execute("tool-active", {}, new AbortController().signal);
    await tools.get("phone_call_request_end")!.execute(
      "tool-end",
      { conversation_id: "conv-1", reason: "done" },
      new AbortController().signal,
    );
    await tools.get("phone_call_request_end_all")!.execute(
      "tool-end-all",
      { reason: "drain" },
      new AbortController().signal,
    );
    await tools.get("phone_call_transcript_token")!.execute(
      "tool-token",
      { conversation_id: "conv-1", ttl: 90 },
      new AbortController().signal,
    );

    const urls = (globalThis.fetch as any).mock.calls.map((call: any[]) => {
      const input = call[0];
      return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    });
    expect(urls).toContain("https://voice.example.com/monitoring/live");
    expect(urls).toContain("https://voice.example.com/monitoring/active-calls");
    expect(urls).toContain("https://voice.example.com/calls/conv-1/request-end");
    expect(urls).toContain("https://voice.example.com/calls/request-end-all");
    expect(urls).toContain("https://voice.example.com/monitoring/transcript-token");
  });
});

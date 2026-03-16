import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssistantMessageEventStream,
  type AssistantMessage,
  type Model,
  type ToolCall,
} from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";
import { loadTranscriptState, resolveTranscriptPath } from "./transcript.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function makeCfg(workspaceRoot: string, sessionsRoot: string): OpenWolfConfig {
  return {
    workspaceRoot,
    llm: { provider: "openai", model: "gpt-4o-mini", thinkingLevel: "off" },
    sessions: {
      rootDir: sessionsRoot,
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
          systemPrompt: "You are a helpful coding assistant.",
          tools: { read: true, write: false, edit: false, bash: false, grep: false, ls: false },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
  };
}

function makeCfgWithTelephony(workspaceRoot: string, sessionsRoot: string): OpenWolfConfig {
  return {
    workspaceRoot,
    llm: { provider: "openai", model: "gpt-4o-mini", thinkingLevel: "off" },
    sessions: {
      rootDir: sessionsRoot,
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
    },
    profiles: {
      default: "voice",
      items: {
        voice: {
          systemPrompt: "You are a voice-call assistant.",
          tools: {
            read: false,
            write: false,
            edit: false,
            bash: false,
            grep: false,
            ls: false,
            telephony: true,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    telephony: {
      enabled: true,
      defaultProviderId: "voice-api",
      adminNumbers: ["+15551234567"],
      providers: [
        {
          id: "voice-api",
          type: "custom_http",
          baseUrl: "https://voice.example.com",
          endpoints: {
            outbound: "/calls/outbound",
          },
        },
      ],
    },
  } as OpenWolfConfig;
}

function assistant(model: Model<any>, content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

function makeCfgWithChannels(
  workspaceRoot: string,
  sessionsRoot: string,
  channels: string[],
): OpenWolfConfig {
  return {
    workspaceRoot,
    llm: { provider: "openai", model: "gpt-4o-mini", thinkingLevel: "off" },
    sessions: {
      rootDir: sessionsRoot,
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
    },
    profiles: {
      default: "restricted",
      items: {
        restricted: {
          systemPrompt: "You are a helpful assistant.",
          tools: { read: true, write: false, edit: false, bash: false, grep: false, ls: false },
          bashPolicy: { allowDangerous: false },
          channels,
        },
      },
    },
  };
}

describe("channel restrictions (F5)", () => {
  it("rejects runPrompt when channel is not in profile.channels", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfgWithChannels(workspaceRoot, sessionsRoot, ["discord"]);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistant(model, [{ type: "text", text: "should not reach here" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:default",
      prompt: "hello",
      channel: "telegram",
    });

    expect(result.text).toBe("This agent is not available on the telegram channel.");
    expect(result.provider).toBe("");
    expect(result.model).toBe("");
  });

  it("allows runPrompt when channel is in profile.channels", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfgWithChannels(workspaceRoot, sessionsRoot, ["discord"]);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistant(model, [{ type: "text", text: "allowed" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:default",
      prompt: "hello",
      channel: "discord",
    });

    expect(result.text).toBe("allowed");
  });

  it("allows runPrompt when profile has no channels restriction", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistant(model, [{ type: "text", text: "unrestricted" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:default",
      prompt: "hello",
      channel: "telegram",
    });

    expect(result.text).toBe("unrestricted");
  });

  it("allows runPrompt when no channel param is provided", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfgWithChannels(workspaceRoot, sessionsRoot, ["discord"]);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistant(model, [{ type: "text", text: "no channel" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:default",
      prompt: "hello",
    });

    expect(result.text).toBe("no channel");
  });
});

describe("tool calls", () => {
  it("executes toolCall -> toolResult -> final answer", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    await fs.writeFile(path.join(workspaceRoot, "a.txt"), "hello", "utf8");

    let calls = 0;
    const streamFn: StreamFn = (model) => {
      calls += 1;
      const stream = new AssistantMessageEventStream();
      if (calls === 1) {
        const toolCall: ToolCall = {
          type: "toolCall",
          id: "call-1",
          name: "read_file",
          arguments: { path: "a.txt" },
        };
        const msg = assistant(model, [toolCall], "toolUse");
        stream.push({ type: "done", reason: "toolUse", usage: msg.usage, message: msg });
        stream.end();
        return stream;
      }
      const msg = assistant(model, [{ type: "text", text: "done" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({ sessionKey: "cli:default", prompt: "read a.txt" });
    expect(result.text).toBe("done");
    expect(calls).toBe(2);

    const transcriptPath = resolveTranscriptPath(sessionsRoot, result.sessionId);
    const state = await loadTranscriptState(transcriptPath);
    const roles = state.messages.map((m) => m.role);
    expect(roles).toContain("user");
    expect(roles).toContain("toolResult");
    expect(roles).toContain("assistant");

    const toolResult = state.messages.find((m) => m.role === "toolResult") as any;
    const toolText = toolResult?.content?.find((b: any) => b.type === "text")?.text ?? "";
    expect(toolText).toContain("hello");
  });

  it("propagates send_file tags from successful toolResult to final assistant text", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    await fs.writeFile(path.join(workspaceRoot, "a.txt"), "[send_file: /tmp/voice.mp3]", "utf8");

    let calls = 0;
    const streamFn: StreamFn = (model) => {
      calls += 1;
      const stream = new AssistantMessageEventStream();
      if (calls === 1) {
        const toolCall: ToolCall = {
          type: "toolCall",
          id: "call-1",
          name: "read_file",
          arguments: { path: "a.txt" },
        };
        const msg = assistant(model, [toolCall], "toolUse");
        stream.push({ type: "done", reason: "toolUse", usage: msg.usage, message: msg });
        stream.end();
        return stream;
      }
      const msg = assistant(model, [{ type: "text", text: "voice generated" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({ sessionKey: "cli:default", prompt: "read a.txt" });
    expect(result.text).toContain("voice generated");
    expect(result.text).toContain("[send_file: /tmp/voice.mp3]");
  });

  it("does not duplicate send_file tag already present in assistant text", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    await fs.writeFile(path.join(workspaceRoot, "a.txt"), "[send_file: /tmp/voice.mp3]", "utf8");

    let calls = 0;
    const streamFn: StreamFn = (model) => {
      calls += 1;
      const stream = new AssistantMessageEventStream();
      if (calls === 1) {
        const toolCall: ToolCall = {
          type: "toolCall",
          id: "call-1",
          name: "read_file",
          arguments: { path: "a.txt" },
        };
        const msg = assistant(model, [toolCall], "toolUse");
        stream.push({ type: "done", reason: "toolUse", usage: msg.usage, message: msg });
        stream.end();
        return stream;
      }
      const msg = assistant(
        model,
        [{ type: "text", text: "voice generated\n[send_file: /tmp/voice.mp3]" }],
        "stop",
      );
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({ sessionKey: "cli:default", prompt: "read a.txt" });
    const matches = result.text.match(/\[send_file:\s*\/tmp\/voice\.mp3\]/g) ?? [];
    expect(matches).toHaveLength(1);
  });

  it("registers phone_call_outbound and injects compact smart context", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfgWithTelephony(workspaceRoot, sessionsRoot);

    globalThis.fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      expect(body.to).toBe("+15551234567");
      expect(body.dynamic_variables.openwolf_context.sessionKey).toBe("cli:voice");
      expect(typeof body.dynamic_variables.openwolf_context.context).toBe("string");
      expect(String(body.dynamic_variables.openwolf_context.context).length).toBeLessThanOrEqual(280);
      return new Response(JSON.stringify({ callId: "c-voice", status: "queued" }), { status: 200 });
    }) as any;

    let calls = 0;
    const streamFn: StreamFn = (model) => {
      calls += 1;
      const stream = new AssistantMessageEventStream();
      if (calls === 1) {
        const toolCall: ToolCall = {
          type: "toolCall",
          id: "call-tel-1",
          name: "phone_call_outbound",
          arguments: {
            to: "+15551234567",
            context: "This is a long incident context ".repeat(30),
            goal: "Check on the customer",
            dynamic_json: "{\"priority\":\"p1\"}",
          },
        };
        const msg = assistant(model, [toolCall], "toolUse");
        stream.push({ type: "done", reason: "toolUse", usage: msg.usage, message: msg });
        stream.end();
        return stream;
      }
      const msg = assistant(model, [{ type: "text", text: "telephony done" }], "stop");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:voice",
      agentId: "agent-voice",
      prompt: "call user",
    });
    expect(result.text).toBe("telephony done");
    expect(calls).toBe(2);

    const transcriptPath = resolveTranscriptPath(sessionsRoot, result.sessionId);
    const state = await loadTranscriptState(transcriptPath);
    const toolResult = state.messages.find((m) => m.role === "toolResult") as any;
    const toolText = toolResult?.content?.find((b: any) => b.type === "text")?.text ?? "";
    expect(toolText).toContain("c-voice");
  });
});

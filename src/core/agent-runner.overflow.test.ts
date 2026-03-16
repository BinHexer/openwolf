import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AssistantMessageEventStream, type AssistantMessage, type Model } from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";
import { loadTranscriptState, resolveTranscriptPath } from "./transcript.js";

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
          systemPrompt: "You are a helpful assistant.",
          tools: { read: false, write: false, edit: false, bash: false, grep: false, ls: false },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
  };
}

function assistantMessage(model: Model<any>, opts: { stopReason: AssistantMessage["stopReason"]; text?: string; errorMessage?: string }): AssistantMessage {
  return {
    role: "assistant",
    content: opts.text ? [{ type: "text", text: opts.text }] : [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: opts.stopReason,
    errorMessage: opts.errorMessage,
    timestamp: Date.now(),
  };
}

describe("overflow recovery", () => {
  it("retries once on overflow and does not persist overflow assistant error", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    let calls = 0;
    const streamFn: StreamFn = (model) => {
      calls += 1;
      const stream = new AssistantMessageEventStream();
      if (calls === 1) {
        const msg = assistantMessage(model, {
          stopReason: "error",
          errorMessage: "This request exceeds the context window",
        });
        stream.push({ type: "error", reason: "error", error: msg, usage: msg.usage });
        stream.end();
        return stream;
      }
      const ok = assistantMessage(model, { stopReason: "stop", text: "ok" });
      stream.push({ type: "done", reason: "stop", usage: ok.usage, message: ok });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({ sessionKey: "cli:default", prompt: "hi" });
    expect(result.text).toBe("ok");
    expect(calls).toBe(2);

    // Transcript should contain user + final assistant, but not the overflow assistant error.
    const transcriptPath = resolveTranscriptPath(sessionsRoot, result.sessionId);
    const state = await loadTranscriptState(transcriptPath);
    const roles = state.messages.map((m) => m.role);
    expect(roles).toContain("user");
    expect(roles).toContain("assistant");
    const overflow = state.messages
      .filter((m) => m.role === "assistant")
      .some((m) => (m as AssistantMessage).errorMessage?.includes("context window"));
    expect(overflow).toBe(false);
  });
});


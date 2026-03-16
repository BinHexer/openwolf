import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AssistantMessageEventStream, type AssistantMessage, type Model } from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";
import { saveSessionStore } from "./session-store.js";
import { appendTranscriptLine, ensureTranscriptHeader } from "./transcript.js";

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
        reserveTokens: 1_000_000, // forces minimal budget
        keepLastTurns: 1,
        maxSummaryChars: 100,
        summaryChunkChars: 200,
      },
    },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a helpful coding assistant.",
          tools: { read: true, write: true, edit: true, bash: false, grep: false, ls: false },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
  };
}

function assistantTextMessage(model: Model<any>, text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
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

describe("memory summary", () => {
  it("chunks + caps summary when context is too large", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    // Seed a session and a large transcript.
    await saveSessionStore(sessionsRoot, {
      "cli:default": { sessionId: "s1", profile: "coder", updatedAt: Date.now() },
    });
    const transcriptPath = await ensureTranscriptHeader({
      rootDir: sessionsRoot,
      sessionId: "s1",
      sessionKey: "cli:default",
      workspaceRoot,
      now: 1,
    });
    for (let i = 0; i < 10; i += 1) {
      await appendTranscriptLine(transcriptPath, {
        type: "message",
        message: { role: "user", content: "x".repeat(2000) + ` ${i}`, timestamp: 10 + i },
      });
      await appendTranscriptLine(transcriptPath, {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "y".repeat(2000) + ` ${i}` }],
          api: "openai-responses",
          provider: "openai",
          model: "gpt-4o-mini",
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 20 + i,
        },
      });
    }

    let summarizeCalls = 0;
    const fakeComplete = async (model: Model<any>) => {
      summarizeCalls += 1;
      return assistantTextMessage(model, "S".repeat(500));
    };

    const streamFn: StreamFn = (model, _context) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistantTextMessage(model, "ok");
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn, completeSimple: fakeComplete as any });
    await core.runPrompt({ sessionKey: "cli:default", prompt: "hi" });

    // Ensure we summarized in multiple chunks and capped the summary length.
    expect(summarizeCalls).toBeGreaterThan(1);
    const sessions = await core.listSessions();
    const entry = sessions.find((s) => s.sessionKey === "cli:default")?.entry;
    expect(entry?.summary?.length ?? 0).toBeLessThanOrEqual(100);
  });
});


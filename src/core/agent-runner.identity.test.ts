import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AssistantMessageEventStream, type AssistantMessage, type Model } from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";
import { resolveTranscriptPath } from "./transcript.js";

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
          systemPrompt: "You are a coder.",
          tools: { read: false, write: false, edit: false, bash: false, grep: false, ls: false },
          bashPolicy: { allowDangerous: false },
        },
        writer: {
          systemPrompt: "You are a writer.",
          tools: { read: false, write: false, edit: false, bash: false, grep: false, ls: false },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    agents: {
      items: {
        alice: { name: "Alice", profile: "writer" },
        bob: { name: "Bob", profile: "coder" },
      },
    },
  };
}

function assistantMessage(
  model: Model<any>,
  opts: {
    stopReason: AssistantMessage["stopReason"];
    text?: string;
    errorMessage?: string;
  },
): AssistantMessage {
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

describe("agent identity enforcement", () => {
  it("forces agent profile and persists agent/team bindings", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistantMessage(model, { stopReason: "stop", text: "ok" });
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:identity",
      prompt: "hello",
      agentId: "alice",
      teamId: "team-alpha",
      chatType: "direct",
    });

    expect(result.profileId).toBe("writer");

    const sessions = await core.listSessions();
    const entry = sessions.find((s) => s.sessionKey === "cli:identity")?.entry;
    expect(entry?.profile).toBe("writer");
    expect(entry?.agentId).toBe("alice");
    expect(entry?.teamId).toBe("team-alpha");

    const transcriptPath = resolveTranscriptPath(sessionsRoot, result.sessionId);
    const raw = await fs.readFile(transcriptPath, "utf8");
    expect(raw).toContain('"event":"agent_bound"');
    expect(raw).toContain('"event":"team_bound"');
    expect(raw).toContain('"event":"profile_forced"');
  });

  it("rejects setProfile for agent-bound sessions", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistantMessage(model, { stopReason: "stop", text: "ok" });
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    await core.runPrompt({
      sessionKey: "cli:identity",
      prompt: "hello",
      agentId: "alice",
      chatType: "direct",
    });

    await expect(core.setProfile("cli:identity", "coder")).rejects.toThrow("Profile locked by agent alice");
  });

  it("supports :agent:<id> session suffix fallback", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    const streamFn: StreamFn = (model) => {
      const stream = new AssistantMessageEventStream();
      const msg = assistantMessage(model, { stopReason: "stop", text: "ok" });
      stream.push({ type: "done", reason: "stop", usage: msg.usage, message: msg });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    await core.runPrompt({
      sessionKey: "cli:compat:agent:alice",
      prompt: "hello",
      chatType: "direct",
    });

    const sessions = await core.listSessions();
    const entry = sessions.find((s) => s.sessionKey === "cli:compat:agent:alice")?.entry;
    expect(entry?.agentId).toBe("alice");
    expect(entry?.profile).toBe("writer");
  });

  it("explicit agentId overrides :agent:<id> suffix and injects SOUL on initial/retry prompts", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    const soulDir = path.join(workspaceRoot, "agents", "bob", ".openwolf");
    await fs.mkdir(soulDir, { recursive: true });
    await fs.writeFile(path.join(soulDir, "SOUL.md"), "# Bob Soul\n\nStay precise.", "utf8");

    let calls = 0;
    const seenSystemPrompts: string[] = [];
    const streamFn: StreamFn = (model, context) => {
      calls += 1;
      seenSystemPrompts.push(context.systemPrompt);

      const stream = new AssistantMessageEventStream();
      if (calls === 1) {
        const overflow = assistantMessage(model, {
          stopReason: "error",
          errorMessage: "This request exceeds the context window",
        });
        stream.push({ type: "error", reason: "error", error: overflow, usage: overflow.usage });
        stream.end();
        return stream;
      }

      const ok = assistantMessage(model, { stopReason: "stop", text: "ok" });
      stream.push({ type: "done", reason: "stop", usage: ok.usage, message: ok });
      stream.end();
      return stream;
    };

    const core = new OpenWolfCore(cfg, { streamFn });
    const result = await core.runPrompt({
      sessionKey: "cli:override:agent:alice",
      prompt: "hello",
      agentId: "bob",
      chatType: "direct",
    });

    expect(result.text).toBe("ok");
    expect(calls).toBe(2);
    expect(seenSystemPrompts.length).toBe(2);
    expect(seenSystemPrompts[0]).toContain("YOUR IDENTITY:");
    expect(seenSystemPrompts[0]).toContain("Bob Soul");
    expect(seenSystemPrompts[0]).toContain("RUNTIME FACTS (authoritative):");
    expect(seenSystemPrompts[0]).toContain("SOUL: loaded=yes");
    expect(seenSystemPrompts[0]).toContain("Session: key=cli:override:agent:alice");
    expect(seenSystemPrompts[1]).toContain("Bob Soul");
    expect(seenSystemPrompts[1]).toContain("RUNTIME FACTS (authoritative):");

    const sessions = await core.listSessions();
    const entry = sessions.find((s) => s.sessionKey === "cli:override:agent:alice")?.entry;
    expect(entry?.agentId).toBe("bob");
    expect(entry?.profile).toBe("coder");
  });
});

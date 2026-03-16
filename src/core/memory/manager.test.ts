import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { OpenWolfConfig } from "../config.js";
import { MemoryManager, appendCitationIfNeeded } from "./manager.js";
import { appendTranscriptLine, ensureTranscriptHeader } from "../transcript.js";
import { saveSessionStore } from "../session-store.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function makeCfg(params: {
  workspaceRoot: string;
  sessionsRoot: string;
  memory?: OpenWolfConfig["memory"];
}): OpenWolfConfig {
  return {
    workspaceRoot: params.workspaceRoot,
    llm: { provider: "openai", model: "gpt-4o-mini", thinkingLevel: "off" },
    sessions: {
      rootDir: params.sessionsRoot,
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
    agents: {
      items: {
        alice: { name: "Alice", profile: "coder" },
      },
    },
    memory: params.memory,
  };
}

async function writeFakeQmd(binPath: string, mode: "ok" | "invalid-json"): Promise<void> {
  const script = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("qmd test\\n");
  process.exit(0);
}
if (args[0] === "collection" && args[1] === "add") {
  process.exit(0);
}
if (args[0] === "query") {
  if (${mode === "invalid-json" ? "true" : "false"}) {
    process.stdout.write("not-json");
    process.exit(0);
  }
  process.stdout.write(JSON.stringify([{ path: "MEMORY.md", snippet: "from qmd", line: 1, score: 0.9 }]));
  process.exit(0);
}
if (args[0] === "update" || args[0] === "embed") {
  process.exit(0);
}
process.exit(0);
`;
  await fs.writeFile(binPath, script, "utf8");
  await fs.chmod(binPath, 0o755);
}

describe("MemoryManager", () => {
  it("enforces DM-only read scope by default", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg({ workspaceRoot, sessionsRoot });

    const dmManager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "telegram",
      chatType: "direct",
    });
    const groupManager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "telegram",
      chatType: "group",
    });

    expect(dmManager.isReadAllowed()).toBe(true);
    expect(groupManager.isReadAllowed()).toBe(false);
    expect(groupManager.getReadDeniedReason()).toContain("chatType=group");
  });

  it("supports channel/chatType scope overrides", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg({
      workspaceRoot,
      sessionsRoot,
      memory: {
        scope: {
          default: "deny",
          rules: [
            { action: "allow", chatType: "direct" },
            { action: "allow", channel: "telegram", chatType: "group" },
          ],
        },
      },
    });

    const manager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "telegram",
      chatType: "group",
    });

    expect(manager.isReadAllowed()).toBe(true);
  });

  it("searches builtin markdown memory and resolves sources", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg({
      workspaceRoot,
      sessionsRoot,
      memory: { backend: "builtin" },
    });

    const agentRoot = path.join(workspaceRoot, "agents", "alice");
    await fs.mkdir(path.join(agentRoot, "memory"), { recursive: true });
    await fs.writeFile(path.join(agentRoot, "MEMORY.md"), "# Memory\n\nPipeline decision: keep retries minimal\n", "utf8");
    await fs.writeFile(path.join(agentRoot, "memory", "notes.md"), "Pipeline notes\n", "utf8");

    const manager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "cli",
      chatType: "direct",
    });

    const hits = await manager.search({ query: "pipeline decision", limit: 3 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.backend).toBe("builtin");
    expect(hits[0]?.source).toContain(".md#L");

    const doc = await manager.get({ source: hits[0]!.source });
    expect(doc?.backend).toBe("builtin");
    expect(doc?.content.length).toBeGreaterThan(0);
  });

  it("falls back to builtin retrieval when QMD binary is missing", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const cfg = makeCfg({
      workspaceRoot,
      sessionsRoot,
      memory: {
        backend: "qmd",
        qmd: {
          command: path.join(workspaceRoot, "missing-qmd"),
          includeDefaultMemory: true,
        },
      },
    });

    const agentRoot = path.join(workspaceRoot, "agents", "alice");
    await fs.mkdir(agentRoot, { recursive: true });
    await fs.writeFile(path.join(agentRoot, "MEMORY.md"), "Fallback marker content\n", "utf8");

    const manager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "cli",
      chatType: "direct",
    });

    const hits = await manager.search({ query: "fallback marker", limit: 1 });
    expect(hits.length).toBe(1);
    expect(hits[0]?.backend).toBe("builtin");

    const status = await manager.status();
    expect(status.configuredBackend).toBe("qmd");
    expect(status.activeBackend).toBe("builtin");
    expect(status.fallbackActive).toBe(true);
    expect(status.qmdCommandAvailable).toBe(false);
  });

  it("falls back to builtin when QMD returns invalid JSON", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const fakeQmd = path.join(workspaceRoot, "fake-qmd");
    await writeFakeQmd(fakeQmd, "invalid-json");

    const cfg = makeCfg({
      workspaceRoot,
      sessionsRoot,
      memory: {
        backend: "qmd",
        qmd: {
          command: fakeQmd,
          includeDefaultMemory: true,
        },
      },
    });

    const agentRoot = path.join(workspaceRoot, "agents", "alice");
    await fs.mkdir(agentRoot, { recursive: true });
    await fs.writeFile(path.join(agentRoot, "MEMORY.md"), "Invalid json fallback marker\n", "utf8");

    const manager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "cli",
      chatType: "direct",
    });

    const hits = await manager.search({ query: "fallback marker", limit: 1 });
    expect(hits.length).toBe(1);
    expect(hits[0]?.backend).toBe("builtin");

    const status = await manager.status();
    expect(status.fallbackActive).toBe(true);
    expect(status.fallbackReason?.toLowerCase()).toContain("invalid json");
    expect(status.qmdCommandAvailable).toBe(true);
  });

  it("exports session transcripts for QMD when session indexing is enabled", async () => {
    const workspaceRoot = await tmpDir("openwolf-workspace-");
    const sessionsRoot = await tmpDir("openwolf-sessions-");
    const qmdState = await tmpDir("openwolf-qmd-state-");
    const fakeQmd = path.join(workspaceRoot, "fake-qmd");
    await writeFakeQmd(fakeQmd, "ok");

    const cfg = makeCfg({
      workspaceRoot,
      sessionsRoot,
      memory: {
        backend: "qmd",
        qmd: {
          command: fakeQmd,
          includeDefaultMemory: true,
          sessions: {
            enabled: true,
            exportDir: qmdState,
          },
        },
      },
    });

    await saveSessionStore(sessionsRoot, {
      "cli:agent:alice": {
        sessionId: "session-1",
        profile: "coder",
        updatedAt: Date.now(),
        agentId: "alice",
      },
    });

    const transcriptPath = await ensureTranscriptHeader({
      rootDir: sessionsRoot,
      sessionId: "session-1",
      sessionKey: "cli:agent:alice",
      workspaceRoot,
      now: Date.now(),
    });
    await appendTranscriptLine(transcriptPath, {
      type: "message",
      message: { role: "user", content: "Remember this", timestamp: Date.now() } as any,
    });
    await appendTranscriptLine(transcriptPath, {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Captured." }],
        timestamp: Date.now(),
      } as any,
    });
    await fs.mkdir(path.join(workspaceRoot, "agents", "alice"), { recursive: true });

    const manager = new MemoryManager(cfg, {
      agentId: "alice",
      channel: "cli",
      chatType: "direct",
    });
    const result = await manager.reindex();
    expect(result.ok).toBe(true);

    const exported = await fs.readFile(path.join(qmdState, "session-1.md"), "utf8");
    expect(exported).toContain("# Session cli:agent:alice");
    expect(exported).toContain("## User");
    expect(exported).toContain("## Assistant");
  });

  it("formats citations according to mode", () => {
    expect(appendCitationIfNeeded("snippet", "MEMORY.md#L1", "off")).toBe("snippet");
    expect(appendCitationIfNeeded("snippet", "MEMORY.md#L1", "on")).toContain("Source: MEMORY.md#L1");
    expect(appendCitationIfNeeded("snippet", "MEMORY.md#L1", "auto")).toContain("Source: MEMORY.md#L1");
  });
});

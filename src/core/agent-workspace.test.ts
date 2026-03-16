import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { OpenWolfConfig } from "./config.js";
import { getAgentWorkspacePath, ensureAgentWorkspace, listAgentWorkspaces } from "./agent-workspace.js";

function makeConfig(overrides: Partial<OpenWolfConfig> = {}): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/test-workspace",
    llm: { provider: "openai", model: "gpt-4o-mini" },
    sessions: {
      pruning: { reserveTokens: 8192, keepLastTurns: 10, maxSummaryChars: 12000, summaryChunkChars: 20000 },
    },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a coder.",
          tools: { read: true, write: true, edit: true, bash: true, grep: true, ls: true },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    agents: {
      items: {
        alice: { name: "Alice", profile: "coder" },
        bob: { name: "Bob", profile: "coder", workspaceRoot: "/tmp/custom-bob" },
      },
    },
    ...overrides,
  };
}

describe("getAgentWorkspacePath", () => {
  it("returns default path when no explicit workspaceRoot", () => {
    const cfg = makeConfig({ workspaceRoot: "/home/user/workspace" });
    const result = getAgentWorkspacePath("alice", cfg);
    expect(result).toBe(path.join("/home/user/workspace", "agents", "alice"));
  });

  it("returns explicit workspaceRoot when configured", () => {
    const cfg = makeConfig();
    const result = getAgentWorkspacePath("bob", cfg);
    expect(result).toBe("/tmp/custom-bob");
  });

  it("throws for unknown agent", () => {
    const cfg = makeConfig();
    expect(() => getAgentWorkspacePath("unknown", cfg)).toThrow("Unknown agent: unknown");
  });
});

describe("ensureAgentWorkspace", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-ws-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("creates workspace directory with SOUL.md", async () => {
    const cfg = makeConfig({ workspaceRoot: tmpDir });
    const result = await ensureAgentWorkspace("alice", cfg);

    expect(result).toBe(path.join(tmpDir, "agents", "alice"));

    const stat = await fs.stat(result);
    expect(stat.isDirectory()).toBe(true);

    const soulPath = path.join(result, ".openwolf", "SOUL.md");
    const soul = await fs.readFile(soulPath, "utf8");
    expect(soul).toContain("# Alice");
    expect(soul).toContain("## Vibe");
    expect(soul).toContain("## Role");
  });

  it("does not overwrite existing SOUL.md", async () => {
    const cfg = makeConfig({ workspaceRoot: tmpDir });
    const workspacePath = path.join(tmpDir, "agents", "alice", ".openwolf");
    await fs.mkdir(workspacePath, { recursive: true });
    await fs.writeFile(path.join(workspacePath, "SOUL.md"), "custom soul content");

    await ensureAgentWorkspace("alice", cfg);

    const soul = await fs.readFile(path.join(workspacePath, "SOUL.md"), "utf8");
    expect(soul).toBe("custom soul content");
  });
});

describe("listAgentWorkspaces", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-list-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("lists agents with existence status", async () => {
    const cfg = makeConfig({ workspaceRoot: tmpDir });

    // Create alice's workspace but not bob's
    await ensureAgentWorkspace("alice", cfg);

    const list = await listAgentWorkspaces(cfg);
    expect(list).toHaveLength(2);

    const alice = list.find((a) => a.agentId === "alice");
    expect(alice?.exists).toBe(true);
    expect(alice?.name).toBe("Alice");

    const bob = list.find((a) => a.agentId === "bob");
    expect(bob?.exists).toBe(false);
    expect(bob?.name).toBe("Bob");
  });

  it("returns empty for config without agents", async () => {
    const cfg = makeConfig({ agents: undefined });
    const list = await listAgentWorkspaces(cfg);
    expect(list).toHaveLength(0);
  });
});

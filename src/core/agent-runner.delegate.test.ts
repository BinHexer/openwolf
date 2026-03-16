import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { OpenWolfConfig } from "./config.js";

const { runDelegateMock } = vi.hoisted(() => ({
  runDelegateMock: vi.fn(),
}));

vi.mock("./cli-delegate.js", async () => {
  const actual = await vi.importActual<typeof import("./cli-delegate.js")>("./cli-delegate.js");
  return {
    ...actual,
    runDelegate: runDelegateMock,
  };
});

import { OpenWolfCore } from "./agent-runner.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function makeCfg(workspaceRoot: string, sessionsRoot: string): OpenWolfConfig {
  return {
    workspaceRoot,
    llm: { provider: "codex-cli", model: "gpt-5-codex-mini", thinkingLevel: "off" },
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
      default: "assistant",
      items: {
        assistant: {
          systemPrompt: "You are OpenWolf delegate mode.",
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
    delegate: {
      allowedTools: ["Read", "Grep"],
      streaming: false,
    },
  };
}

describe("delegate runtime prompt composition", () => {
  beforeEach(() => {
    runDelegateMock.mockReset();
    runDelegateMock.mockImplementation(async ({ config }: { config: { systemPrompt?: string } }) => {
      return {
        text: config.systemPrompt?.includes("RUNTIME FACTS (authoritative):")
          ? "delegate-ok"
          : "missing-runtime-facts",
        stopReason: "stop",
      };
    });
  });

  it("injects runtime facts into delegate system prompt", async () => {
    const workspaceRoot = await tmpDir("openwolf-delegate-workspace-");
    const sessionsRoot = await tmpDir("openwolf-delegate-sessions-");
    const cfg = makeCfg(workspaceRoot, sessionsRoot);

    const core = new OpenWolfCore(cfg);
    const result = await core.runPrompt({
      sessionKey: "cli:delegate",
      prompt: "show runtime",
      chatType: "direct",
      channel: "cli",
    });

    expect(result.text).toBe("delegate-ok");
    expect(runDelegateMock).toHaveBeenCalledTimes(1);

    const call = runDelegateMock.mock.calls[0]?.[0] as { config?: { systemPrompt?: string } } | undefined;
    const prompt = call?.config?.systemPrompt ?? "";
    expect(prompt).toContain("RUNTIME FACTS (authoritative):");
    expect(prompt).toContain("LLM: codex-cli/gpt-5-codex-mini");
    expect(prompt).toContain("Session: key=cli:delegate");
    expect(prompt).toContain("Server:");
    expect(prompt).toContain("Rule: these runtime facts are authoritative");
  });
});

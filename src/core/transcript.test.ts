import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appendTranscriptLine, ensureTranscriptHeader, loadTranscriptState } from "./transcript.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("transcript", () => {
  it("appends messages and loads them", async () => {
    const root = await tmpDir("openwolf-transcript-");
    const transcriptPath = await ensureTranscriptHeader({
      rootDir: root,
      sessionId: "s1",
      sessionKey: "cli:default",
      workspaceRoot: "/tmp/workspace",
      now: 1,
    });
    await appendTranscriptLine(transcriptPath, {
      type: "message",
      message: { role: "user", content: "hi", timestamp: 2 },
    });
    await appendTranscriptLine(transcriptPath, {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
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
        timestamp: 3,
      },
    });

    const state = await loadTranscriptState(transcriptPath);
    expect(state.messages.length).toBe(2);
    expect(state.messages[0]?.role).toBe("user");
    expect(state.messages[1]?.role).toBe("assistant");
  });
});


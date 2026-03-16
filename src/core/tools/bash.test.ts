import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createBashTool } from "./bash.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("bash tool", () => {
  it("blocks dangerous commands when allowDangerous=false", async () => {
    const root = await tmpDir("openwolf-bash-");
    const tool = createBashTool({
      workspaceRoot: root,
      timeoutMs: 10_000,
      maxOutputBytes: 10_000,
      allowDangerous: false,
    });
    await expect(tool.execute("t1", { command: "rm -rf /" } as unknown)).rejects.toThrow(/dangerous/i);
  });

  it("times out", async () => {
    const root = await tmpDir("openwolf-bash-");
    const tool = createBashTool({
      workspaceRoot: root,
      timeoutMs: 50,
      maxOutputBytes: 10_000,
      allowDangerous: true,
    });
    await expect(tool.execute("t1", { command: "sleep 2" } as unknown)).rejects.toThrow(/timed out/i);
  });

  it("truncates output and still succeeds", async () => {
    const root = await tmpDir("openwolf-bash-");
    const tool = createBashTool({
      workspaceRoot: root,
      timeoutMs: 10_000,
      maxOutputBytes: 500,
      allowDangerous: true,
    });
    const result = await tool.execute("t1", { command: "node -e \"process.stdout.write('a'.repeat(5000))\"" } as unknown);
    expect(result.details.truncated).toBe(true);
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(500);
  });
});


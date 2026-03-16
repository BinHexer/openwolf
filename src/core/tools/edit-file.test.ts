import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createEditFileTool } from "./edit-file.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("edit_file", () => {
  it("errors when oldText not found", async () => {
    const root = await tmpDir("openwolf-edit-");
    await fs.writeFile(path.join(root, "a.txt"), "hello", "utf8");
    const tool = createEditFileTool({ workspaceRoot: root, maxBytes: 100_000 });
    await expect(
      tool.execute("t1", { path: "a.txt", oldText: "missing", newText: "x" } as unknown),
    ).rejects.toThrow(/not found/i);
  });

  it("edits when exactly one match exists", async () => {
    const root = await tmpDir("openwolf-edit-");
    const file = path.join(root, "a.txt");
    await fs.writeFile(file, "hello world", "utf8");
    const tool = createEditFileTool({ workspaceRoot: root, maxBytes: 100_000 });
    const result = await tool.execute("t1", { path: "a.txt", oldText: "world", newText: "there" } as unknown);
    expect(result.content[0]?.type).toBe("text");
    expect(await fs.readFile(file, "utf8")).toBe("hello there");
  });

  it("errors when multiple matches exist", async () => {
    const root = await tmpDir("openwolf-edit-");
    const file = path.join(root, "a.txt");
    await fs.writeFile(file, "aaa", "utf8");
    const tool = createEditFileTool({ workspaceRoot: root, maxBytes: 100_000 });
    await expect(
      tool.execute("t1", { path: "a.txt", oldText: "a", newText: "b" } as unknown),
    ).rejects.toThrow(/multiple/i);
  });
});


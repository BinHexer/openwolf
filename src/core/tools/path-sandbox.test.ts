import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePathInsideRoot } from "./path-sandbox.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("resolvePathInsideRoot", () => {
  it("rejects path traversal outside workspaceRoot", async () => {
    const root = await tmpDir("openwolf-sandbox-");
    await expect(
      resolvePathInsideRoot({ workspaceRoot: root, inputPath: "../outside.txt", forWrite: false }),
    ).rejects.toThrow(/escapes workspaceRoot/i);
  });

  it("rejects absolute path outside workspaceRoot", async () => {
    const root = await tmpDir("openwolf-sandbox-");
    await expect(
      resolvePathInsideRoot({ workspaceRoot: root, inputPath: "/etc/passwd", forWrite: false }),
    ).rejects.toThrow(/escapes workspaceRoot/i);
  });

  it("rejects symlink escape on read", async () => {
    const root = await tmpDir("openwolf-sandbox-");
    const outside = await tmpDir("openwolf-outside-");
    const outsideFile = path.join(outside, "secret.txt");
    await fs.writeFile(outsideFile, "nope", "utf8");
    const linkPath = path.join(root, "link.txt");
    await fs.symlink(outsideFile, linkPath);

    await expect(
      resolvePathInsideRoot({ workspaceRoot: root, inputPath: "link.txt", forWrite: false }),
    ).rejects.toThrow(/symlink/i);
  });

  it("rejects symlink escape on write via parent symlink", async () => {
    const root = await tmpDir("openwolf-sandbox-");
    const outside = await tmpDir("openwolf-outside-");
    const linkDir = path.join(root, "linkdir");
    await fs.symlink(outside, linkDir);

    await expect(
      resolvePathInsideRoot({ workspaceRoot: root, inputPath: "linkdir/file.txt", forWrite: true }),
    ).rejects.toThrow(/symlink/i);
  });

  it("accepts @/ prefix as workspace-root relative path", async () => {
    const root = await tmpDir("openwolf-sandbox-");
    const nested = path.join(root, "nested");
    await fs.mkdir(nested, { recursive: true });
    const filePath = path.join(nested, "note.txt");
    await fs.writeFile(filePath, "ok", "utf8");

    const resolved = await resolvePathInsideRoot({
      workspaceRoot: root,
      inputPath: "@/nested/note.txt",
      forWrite: false,
    });
    expect(resolved.absPath).toBe(filePath);
  });

  it("rejects write paths when nearest existing ancestor is an out-of-root symlink", async () => {
    const root = await tmpDir("openwolf-sandbox-");
    const outside = await tmpDir("openwolf-outside-");
    const linkDir = path.join(root, "linkdir");
    await fs.symlink(outside, linkDir);

    await expect(
      resolvePathInsideRoot({
        workspaceRoot: root,
        inputPath: "linkdir/missing/sub/file.txt",
        forWrite: true,
      }),
    ).rejects.toThrow(/symlink/i);
  });
});

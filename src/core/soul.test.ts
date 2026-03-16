import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { loadSoul, initSoul, resolveSoulPath } from "./soul.js";

describe("resolveSoulPath", () => {
  it("returns default path when no explicit path", () => {
    const result = resolveSoulPath("/workspace/agent1");
    expect(result).toBe(path.join("/workspace/agent1", ".openwolf", "SOUL.md"));
  });

  it("returns explicit path when provided", () => {
    const result = resolveSoulPath("/workspace/agent1", "/custom/soul.md");
    expect(result).toBe("/custom/soul.md");
  });
});

describe("initSoul", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-soul-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("creates SOUL.md with agent name", async () => {
    const soulPath = path.join(tmpDir, ".openwolf", "SOUL.md");
    await initSoul(soulPath, "CodeReviewer");

    const content = await fs.readFile(soulPath, "utf8");
    expect(content).toContain("# CodeReviewer");
    expect(content).toContain("## Vibe");
    expect(content).toContain("## Role");
    expect(content).toContain("## Runtime Truth Rules");
    expect(content).toContain("## Worldview");
    expect(content).toContain("## Opinions");
    expect(content).toContain("## Current Focus");
    expect(content).toContain("## Pet Peeves");
    expect(content).toContain("Reply in the same language as the user");
    expect(content).toContain("do not claim \"unknown\"");
  });

  it("creates parent directories if needed", async () => {
    const soulPath = path.join(tmpDir, "deep", "nested", "SOUL.md");
    await initSoul(soulPath, "TestAgent");

    const content = await fs.readFile(soulPath, "utf8");
    expect(content).toContain("# TestAgent");
  });
});

describe("loadSoul", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-soul-load-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("returns content from existing SOUL.md", async () => {
    const soulPath = path.join(tmpDir, "SOUL.md");
    await fs.writeFile(soulPath, "# Agent\n\nI am a test agent.");

    const result = await loadSoul(soulPath);
    expect(result).toBe("# Agent\n\nI am a test agent.");
  });

  it("returns undefined for non-existent file", async () => {
    const result = await loadSoul(path.join(tmpDir, "nonexistent.md"));
    expect(result).toBeUndefined();
  });

  it("returns undefined for empty file", async () => {
    const soulPath = path.join(tmpDir, "SOUL.md");
    await fs.writeFile(soulPath, "   \n  ");

    const result = await loadSoul(soulPath);
    expect(result).toBeUndefined();
  });
});

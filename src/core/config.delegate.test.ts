import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const tempDirs: string[] = [];

async function loadWithConfig(config: unknown) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-config-delegate-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  await fs.writeFile(configPath, JSON.stringify(config), "utf8");
  return loadConfig(configPath);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("delegate config validation", () => {
  it("accepts valid delegate config", async () => {
    const cfg = await loadWithConfig({
      delegate: {
        continueSession: true,
        claude: {
          mode: "plan",
          args: ["--permission-mode", "default"],
          resumeArgs: ["--permission-mode", "plan"],
          extraArgs: ["--debug"],
        },
        codex: {
          mode: "always-ask",
          args: ["exec", "--sandbox", "workspace-write"],
          resumeArgs: ["exec", "--sandbox", "read-only"],
          extraArgs: ["--color", "never"],
        },
      },
    });
    expect(cfg.delegate?.continueSession).toBe(true);
    expect(cfg.delegate?.claude?.mode).toBe("plan");
    expect(cfg.delegate?.codex?.mode).toBe("always-ask");
  });

  it("rejects invalid claude mode", async () => {
    await expect(loadWithConfig({
      delegate: {
        claude: { mode: "invalid-mode" },
      },
    })).rejects.toThrow("Config validation failed: delegate.claude.mode must be one of");
  });

  it("rejects invalid codex mode", async () => {
    await expect(loadWithConfig({
      delegate: {
        codex: { mode: "invalid-mode" },
      },
    })).rejects.toThrow("Config validation failed: delegate.codex.mode must be one of");
  });

  it("rejects non-array args", async () => {
    await expect(loadWithConfig({
      delegate: {
        claude: { args: "--permission-mode default" },
      },
    })).rejects.toThrow("Config validation failed: delegate.claude.args must be an array of strings");
  });

  it("rejects non-string extraArgs entries", async () => {
    await expect(loadWithConfig({
      delegate: {
        codex: { extraArgs: ["--color", 123] },
      },
    })).rejects.toThrow("Config validation failed: delegate.codex.extraArgs[1] must be a string");
  });

  it("rejects non-boolean continueSession", async () => {
    await expect(loadWithConfig({
      delegate: {
        continueSession: "yes",
      },
    })).rejects.toThrow("Config validation failed: delegate.continueSession must be true/false");
  });
});

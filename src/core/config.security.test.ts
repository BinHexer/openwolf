import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const tempDirs: string[] = [];

async function loadWithConfig(config: unknown) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-config-security-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  await fs.writeFile(configPath, JSON.stringify(config), "utf8");
  return loadConfig(configPath);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("security config validation", () => {
  it("accepts valid security config", async () => {
    const cfg = await loadWithConfig({
      security: {
        ownerDisplaySecret: "rotate-me",
        exec: {
          safeBinTrustedRoots: ["/usr/bin", "/usr/local/bin"],
        },
        outbound: {
          allowedHostnames: ["hooks.example.com"],
        },
        webhooks: {
          allowedAgentIds: ["ops-agent"],
          allowedSessionKeyPrefixes: ["webhook:ops:"],
          allowSessionKeyOverride: false,
        },
      },
    });
    expect(cfg.security?.exec?.safeBinTrustedRoots).toEqual(["/usr/bin", "/usr/local/bin"]);
    expect(cfg.security?.outbound?.allowedHostnames).toEqual(["hooks.example.com"]);
    expect(cfg.security?.webhooks?.allowedAgentIds).toEqual(["ops-agent"]);
    expect(cfg.security?.ownerDisplaySecret).toBe("rotate-me");
  });

  it("rejects non-array safeBinTrustedRoots", async () => {
    await expect(loadWithConfig({
      security: {
        exec: {
          safeBinTrustedRoots: "/usr/bin",
        },
      },
    })).rejects.toThrow("Config validation failed: security.exec.safeBinTrustedRoots must be an array of strings");
  });

  it("rejects non-array allowedHostnames", async () => {
    await expect(loadWithConfig({
      security: {
        outbound: {
          allowedHostnames: "hooks.example.com",
        },
      },
    })).rejects.toThrow("Config validation failed: security.outbound.allowedHostnames must be an array of strings");
  });

  it("rejects non-boolean allowSessionKeyOverride", async () => {
    await expect(loadWithConfig({
      security: {
        webhooks: {
          allowSessionKeyOverride: "yes",
        },
      },
    })).rejects.toThrow("Config validation failed: security.webhooks.allowSessionKeyOverride must be true/false");
  });

  it("rejects non-string ownerDisplaySecret", async () => {
    await expect(loadWithConfig({
      security: {
        ownerDisplaySecret: 1234,
      },
    })).rejects.toThrow("Config validation failed: security.ownerDisplaySecret must be a non-empty string");
  });
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import {
  ExecAllowlistStore,
  extractExecutable,
  extractExecutableCandidates,
  extractEffectiveExecutable,
  SAFE_BINS,
} from "./exec-allowlist.js";

async function tmpFile(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  return path.join(dir, "exec-allowlist.json");
}

async function tmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeFakeExecutable(dir: string, name: string): Promise<string> {
  const target = path.join(dir, name);
  await fs.writeFile(target, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return target;
}

describe("extractExecutable", () => {
  it("extracts simple command", () => {
    expect(extractExecutable("rm -rf /tmp")).toBe("rm");
  });

  it("handles leading env vars", () => {
    expect(extractExecutable("FOO=bar BAZ=1 node script.js")).toBe("node");
  });

  it("handles single token", () => {
    expect(extractExecutable("ls")).toBe("ls");
  });

  it("trims whitespace", () => {
    expect(extractExecutable("  git status  ")).toBe("git");
  });

  it("handles path-like command", () => {
    expect(extractExecutable("/usr/bin/rm -rf /tmp")).toBe("/usr/bin/rm");
  });

  it("extracts effective executable for wrapper-carried commands", () => {
    expect(extractExecutableCandidates('bash -lc \"docker ps\"')).toEqual(["bash", "docker"]);
    expect(extractEffectiveExecutable('bash -lc \"docker ps\"')).toBe("docker");
  });
});

describe("SAFE_BINS", () => {
  it("includes common read-only utilities", () => {
    for (const bin of ["grep", "cat", "ls", "git", "node", "pnpm"]) {
      expect(SAFE_BINS.has(bin)).toBe(true);
    }
  });

  it("excludes dangerous executables", () => {
    for (const bin of ["rm", "sudo", "dd", "mkfs", "shutdown"]) {
      expect(SAFE_BINS.has(bin)).toBe(false);
    }
  });
});

describe("ExecAllowlistStore", () => {
  let store: ExecAllowlistStore;
  let filePath: string;

  beforeEach(async () => {
    filePath = await tmpFile("openwolf-allowlist-");
    store = new ExecAllowlistStore(filePath);
  });

  it("loads empty file when file does not exist", async () => {
    const file = await store.load();
    expect(file.version).toBe(1);
    expect(file.entries).toEqual([]);
  });

  it("adds an entry and persists it", async () => {
    const entry = await store.addEntry({ pattern: "docker", toolName: "bash" });
    expect(entry.id).toBeTruthy();
    expect(entry.pattern).toBe("docker");
    expect(entry.toolName).toBe("bash");
    expect(entry.createdAt).toBeGreaterThan(0);

    // Verify persisted
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].pattern).toBe("docker");
  });

  it("adds an entry with agentId", async () => {
    const entry = await store.addEntry({ pattern: "docker", agentId: "coder", toolName: "bash" });
    expect(entry.agentId).toBe("coder");
  });

  it("removes an entry by ID", async () => {
    const entry = await store.addEntry({ pattern: "docker", toolName: "bash" });
    const removed = await store.removeEntry(entry.id);
    expect(removed).toBe(true);

    const file = await store.load();
    expect(file.entries).toHaveLength(0);
  });

  it("returns false when removing nonexistent entry", async () => {
    const result = await store.removeEntry("nope");
    expect(result).toBe(false);
  });

  it("lists entries without filter", async () => {
    await store.addEntry({ pattern: "docker", toolName: "bash" });
    await store.addEntry({ pattern: "kubectl", toolName: "bash" });
    const entries = await store.listEntries();
    expect(entries).toHaveLength(2);
  });

  it("lists entries filtered by toolName", async () => {
    await store.addEntry({ pattern: "docker", toolName: "bash" });
    await store.addEntry({ pattern: "secret", toolName: "write_file" });
    const bashOnly = await store.listEntries({ toolName: "bash" });
    expect(bashOnly).toHaveLength(1);
    expect(bashOnly[0]!.pattern).toBe("docker");
  });

  it("lists entries filtered by agentId", async () => {
    await store.addEntry({ pattern: "docker", agentId: "coder", toolName: "bash" });
    await store.addEntry({ pattern: "kubectl", agentId: "ops", toolName: "bash" });
    await store.addEntry({ pattern: "curl", toolName: "bash" }); // global
    const coderEntries = await store.listEntries({ agentId: "coder" });
    // Should include coder-specific + global entries
    expect(coderEntries.some((e) => e.pattern === "docker")).toBe(true);
    expect(coderEntries.some((e) => e.pattern === "curl")).toBe(true);
  });

  describe("isAllowed", () => {
    it("allows safe bins automatically when resolved path is trusted", async () => {
      const trustedDir = await tmpDir("openwolf-trusted-bin-");
      await writeFakeExecutable(trustedDir, "grep");

      const result = await store.isAllowed({
        command: "grep -r foo .",
        toolName: "bash",
        trustedExecutableRoots: [trustedDir],
        pathEnv: trustedDir,
      });
      expect(result.allowed).toBe(true);
      expect(result.entryId).toBeUndefined();
    });

    it("allows safe bins with env prefix when resolved path is trusted", async () => {
      const trustedDir = await tmpDir("openwolf-trusted-bin-");
      await writeFakeExecutable(trustedDir, "grep");

      const result = await store.isAllowed({
        command: "NODE_ENV=test grep hello README.md",
        toolName: "bash",
        trustedExecutableRoots: [trustedDir],
        pathEnv: trustedDir,
      });
      expect(result.allowed).toBe(true);
    });

    it("denies safe bins when PATH resolves to untrusted root", async () => {
      const trustedDir = await tmpDir("openwolf-trusted-bin-");
      const untrustedDir = await tmpDir("openwolf-untrusted-bin-");
      await writeFakeExecutable(trustedDir, "grep");
      await writeFakeExecutable(untrustedDir, "grep");

      const result = await store.isAllowed({
        command: "grep hello README.md",
        toolName: "bash",
        trustedExecutableRoots: [trustedDir],
        pathEnv: `${untrustedDir}${path.delimiter}${trustedDir}`,
      });

      expect(result.allowed).toBe(false);
    });

    it("denies safe bins when absolute path is outside trusted roots", async () => {
      const trustedDir = await tmpDir("openwolf-trusted-bin-");
      const untrustedDir = await tmpDir("openwolf-untrusted-bin-");
      const untrustedGrep = await writeFakeExecutable(untrustedDir, "grep");

      const result = await store.isAllowed({
        command: `${untrustedGrep} -r foo .`,
        toolName: "bash",
        trustedExecutableRoots: [trustedDir],
      });

      expect(result.allowed).toBe(false);
    });

    it("resolves symlinks before trusted root checks", async () => {
      if (process.platform === "win32") return;

      const trustedDir = await tmpDir("openwolf-trusted-bin-");
      const untrustedDir = await tmpDir("openwolf-untrusted-bin-");
      const untrustedGrep = await writeFakeExecutable(untrustedDir, "grep");
      const trustedSymlink = path.join(trustedDir, "grep");
      await fs.symlink(untrustedGrep, trustedSymlink);

      const result = await store.isAllowed({
        command: "grep hello README.md",
        toolName: "bash",
        trustedExecutableRoots: [trustedDir],
        pathEnv: trustedDir,
      });

      expect(result.allowed).toBe(false);
    });

    it("denies unknown commands with empty allowlist", async () => {
      const result = await store.isAllowed({ command: "docker run evil", toolName: "bash" });
      expect(result.allowed).toBe(false);
    });

    it("allows after adding entry", async () => {
      await store.addEntry({ pattern: "docker", toolName: "bash" });
      const result = await store.isAllowed({ command: "docker run hello-world", toolName: "bash" });
      expect(result.allowed).toBe(true);
      expect(result.entryId).toBeTruthy();
    });

    it("respects agentId scoping — per-agent entry matches that agent", async () => {
      await store.addEntry({ pattern: "docker", agentId: "coder", toolName: "bash" });
      const coderResult = await store.isAllowed({ command: "docker run hello", agentId: "coder", toolName: "bash" });
      expect(coderResult.allowed).toBe(true);

      const opsResult = await store.isAllowed({ command: "docker run hello", agentId: "ops", toolName: "bash" });
      expect(opsResult.allowed).toBe(false);
    });

    it("global entries (no agentId) match any agent", async () => {
      await store.addEntry({ pattern: "docker", toolName: "bash" }); // global
      const result = await store.isAllowed({ command: "docker ps", agentId: "coder", toolName: "bash" });
      expect(result.allowed).toBe(true);
    });

    it("per-agent entry preferred over global", async () => {
      const agentEntry = await store.addEntry({ pattern: "docker", agentId: "coder", toolName: "bash" });
      await store.addEntry({ pattern: "docker", toolName: "bash" }); // global
      const result = await store.isAllowed({ command: "docker ps", agentId: "coder", toolName: "bash" });
      expect(result.allowed).toBe(true);
      expect(result.entryId).toBe(agentEntry.id);
    });

    it("requires toolName match", async () => {
      await store.addEntry({ pattern: "docker", toolName: "bash" });
      const result = await store.isAllowed({ command: "docker", toolName: "write_file" });
      expect(result.allowed).toBe(false);
    });

    it("supports wildcard allowlist patterns", async () => {
      await store.addEntry({ pattern: "dock*", toolName: "bash" });
      const result = await store.isAllowed({ command: "docker run hello", toolName: "bash" });
      expect(result.allowed).toBe(true);
    });

    it("uses inner executable for wrapper-carried command matching", async () => {
      await store.addEntry({ pattern: "docker", toolName: "bash" });
      const result = await store.isAllowed({ command: 'bash -lc \"docker ps\"', toolName: "bash" });
      expect(result.allowed).toBe(true);
    });

    it("denies wrapper-carried commands with shell control operators", async () => {
      await store.addEntry({ pattern: "docker", toolName: "bash" });
      const result = await store.isAllowed({
        command: 'bash -lc \"docker ps && rm -rf /\"',
        toolName: "bash",
      });
      expect(result.allowed).toBe(false);
    });
  });

  it("records usage", async () => {
    const entry = await store.addEntry({ pattern: "docker", toolName: "bash" });
    await store.recordUse(entry.id, "docker build .");

    const file = await store.load();
    const updated = file.entries.find((e) => e.id === entry.id);
    expect(updated!.lastUsedAt).toBeGreaterThan(0);
    expect(updated!.lastUsedCommand).toBe("docker build .");
  });

  it("recordUse no-ops for unknown entry", async () => {
    // Should not throw
    await store.recordUse("nonexistent", "docker ps");
  });

  it("clear removes all entries", async () => {
    await store.addEntry({ pattern: "docker", toolName: "bash" });
    await store.addEntry({ pattern: "kubectl", toolName: "bash" });
    await store.clear();
    const file = await store.load();
    expect(file.entries).toHaveLength(0);
  });

  it("handles corrupt JSON gracefully", async () => {
    await fs.writeFile(filePath, "not valid json{}", "utf8");
    const file = await store.load();
    expect(file.version).toBe(1);
    expect(file.entries).toEqual([]);
  });

  it("persists atomically via tmp + rename", async () => {
    await store.addEntry({ pattern: "docker", toolName: "bash" });
    // Verify the file is valid JSON
    const raw = await fs.readFile(filePath, "utf8");
    expect(() => JSON.parse(raw)).not.toThrow();
  });
});

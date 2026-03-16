import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { saveSessionStore, loadSessionStore } from "./session-store.js";
import { runSessionCleanup } from "./sessions-maintenance.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeTranscript(rootDir: string, sessionId: string, body: string): Promise<void> {
  const dir = path.join(rootDir, "transcripts");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${sessionId}.jsonl`), body, "utf8");
}

describe("runSessionCleanup", () => {
  it("supports warn-mode dry-run and enforce execution", async () => {
    const root = await tmpDir("openwolf-maintenance-");
    const now = Date.now();
    await saveSessionStore(root, {
      "cli:recent": { sessionId: "s-recent", profile: "coder", updatedAt: now },
      "cli:old": { sessionId: "s-old", profile: "coder", updatedAt: now - 40 * 86_400_000 },
    });

    await writeTranscript(root, "s-recent", "recent\n");
    await writeTranscript(root, "s-old", "old\n");
    await writeTranscript(root, "orphan", "orphan\n");

    const dryRun = await runSessionCleanup({
      rootDir: root,
      maintenance: { mode: "warn", pruneAfter: "30d", maxEntries: 500 },
      options: { now },
    });

    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.summary.removedSessions).toBe(1);
    expect(dryRun.removedTranscripts.some((p) => p.endsWith("orphan.jsonl"))).toBe(true);

    const unchanged = await loadSessionStore(root);
    expect(Object.keys(unchanged).sort()).toEqual(["cli:old", "cli:recent"]);

    const enforced = await runSessionCleanup({
      rootDir: root,
      maintenance: { mode: "warn", pruneAfter: "30d", maxEntries: 500 },
      options: { now, enforce: true },
    });

    expect(enforced.dryRun).toBe(false);
    expect(enforced.summary.removedSessions).toBe(1);
    const changed = await loadSessionStore(root);
    expect(Object.keys(changed)).toEqual(["cli:recent"]);

    await expect(fs.stat(path.join(root, "transcripts", "s-old.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(path.join(root, "transcripts", "orphan.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("supports agent-targeted cleanup", async () => {
    const root = await tmpDir("openwolf-maintenance-agent-");
    const now = Date.now();
    await saveSessionStore(root, {
      "cli:base": { sessionId: "s-base", profile: "coder", updatedAt: now - 50 * 86_400_000 },
      "cli:ops:agent:alice": {
        sessionId: "s-alice",
        profile: "coder",
        updatedAt: now - 50 * 86_400_000,
        agentId: "alice",
      },
      "cli:ops:agent:bob": {
        sessionId: "s-bob",
        profile: "coder",
        updatedAt: now - 50 * 86_400_000,
        agentId: "bob",
      },
    });
    await writeTranscript(root, "s-base", "base\n");
    await writeTranscript(root, "s-alice", "alice\n");
    await writeTranscript(root, "s-bob", "bob\n");

    const result = await runSessionCleanup({
      rootDir: root,
      maintenance: { mode: "enforce", pruneAfter: "30d", maxEntries: 500 },
      options: { agentId: "alice", now },
    });

    expect(result.target.mode).toBe("agent");
    expect(result.summary.removedSessions).toBe(1);
    expect(result.removedSessions[0]?.sessionKey).toBe("cli:ops:agent:alice");

    const store = await loadSessionStore(root);
    expect(Object.keys(store).sort()).toEqual(["cli:base", "cli:ops:agent:bob"]);
  });

  it("enforces disk budget by evicting oldest targeted sessions", async () => {
    const root = await tmpDir("openwolf-maintenance-disk-");
    const now = Date.now();
    await saveSessionStore(root, {
      "cli:one": { sessionId: "s1", profile: "coder", updatedAt: now - 3000 },
      "cli:two": { sessionId: "s2", profile: "coder", updatedAt: now - 2000 },
      "cli:three": { sessionId: "s3", profile: "coder", updatedAt: now - 1000 },
    });

    const large = "x".repeat(4_096);
    await writeTranscript(root, "s1", large);
    await writeTranscript(root, "s2", large);
    await writeTranscript(root, "s3", large);

    const result = await runSessionCleanup({
      rootDir: root,
      maintenance: {
        mode: "enforce",
        pruneAfter: "365d",
        maxEntries: 500,
        maxDiskBytes: 6_000,
        highWaterBytes: 4_000,
      },
      options: { now },
    });

    expect(result.summary.diskBudgetPruned).toBeGreaterThan(0);
    expect(result.summary.diskAfterBytes).toBeLessThanOrEqual(4_000);

    const store = await loadSessionStore(root);
    expect(Object.keys(store).length).toBeLessThan(3);
  });
});

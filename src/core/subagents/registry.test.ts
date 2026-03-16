import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SubagentRunRegistry, resolveSubagentRegistryPath } from "./registry.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("SubagentRunRegistry", () => {
  it("registers, updates, counts, and persists runs", async () => {
    const root = await tmpDir("openwolf-subagent-reg-");
    let now = 1_700_000_000_000;
    const registry = new SubagentRunRegistry(root, () => now);

    await registry.registerRun({
      runId: "r1",
      requesterSessionKey: "tg:1",
      childSessionKey: "tg:1:sub:r1",
      label: "child 1",
    });
    await registry.registerRun({
      runId: "r2",
      requesterSessionKey: "tg:1",
      childSessionKey: "tg:1:sub:r2",
      status: "running",
    });
    await registry.registerRun({
      runId: "r3",
      requesterSessionKey: "tg:2",
      childSessionKey: "tg:2:sub:r3",
    });

    expect(await registry.countActiveChildren("tg:1")).toBe(2);
    expect(await registry.countActiveChildren("tg:2")).toBe(1);

    now += 1_000;
    await registry.updateRun("r1", { status: "completed", endedAt: now });
    expect(await registry.countActiveChildren("tg:1")).toBe(1);

    const firstAnnounce = await registry.markAnnounced("r1", "announce-1");
    const secondAnnounce = await registry.markAnnounced("r1", "announce-1");
    expect(firstAnnounce).toBe(true);
    expect(secondAnnounce).toBe(false);

    const reloaded = new SubagentRunRegistry(root, () => now);
    const run = await reloaded.getRun("r1");
    expect(run?.status).toBe("completed");
    expect(run?.announceId).toBe("announce-1");
    expect(run?.announcedAt).toBe(now);

    const filePath = resolveSubagentRegistryPath(root);
    const raw = await fs.readFile(filePath, "utf8");
    expect(raw).toContain("\"r1\"");
  });
});

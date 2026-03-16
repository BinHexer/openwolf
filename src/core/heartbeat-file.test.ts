import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { parseIntervalDescription, parseHeartbeatMd, loadHeartbeatFile } from "./heartbeat-file.js";

describe("parseIntervalDescription", () => {
  it("parses 'Every 30 minutes'", () => {
    expect(parseIntervalDescription("Every 30 minutes")).toBe(1_800_000);
  });

  it("parses 'Every hour'", () => {
    expect(parseIntervalDescription("Every hour")).toBe(3_600_000);
  });

  it("parses 'Every 2 hours'", () => {
    expect(parseIntervalDescription("Every 2 hours")).toBe(7_200_000);
  });

  it("parses 'Every 4 hours'", () => {
    expect(parseIntervalDescription("Every 4 hours")).toBe(14_400_000);
  });

  it("parses 'Every day'", () => {
    expect(parseIntervalDescription("Every day")).toBe(86_400_000);
  });

  it("parses 'Every 12 hours'", () => {
    expect(parseIntervalDescription("Every 12 hours")).toBe(43_200_000);
  });

  it("parses singular unit 'Every 1 minute'", () => {
    expect(parseIntervalDescription("Every 1 minute")).toBe(60_000);
  });

  it("throws on invalid description", () => {
    expect(() => parseIntervalDescription("whenever")).toThrow("Cannot parse interval");
  });
});

describe("parseHeartbeatMd", () => {
  it("parses valid markdown with multiple headings and entries", () => {
    const content = `# HEARTBEAT

## Every 30 minutes
- monitor: Check system health and report errors
- reporter: Summarize recent activity

## Every 4 hours
- planner: Review goals and update task list
`;
    const entries = parseHeartbeatMd(content);
    expect(entries).toHaveLength(3);

    expect(entries[0]).toEqual({
      agentId: "monitor",
      prompt: "Check system health and report errors",
      intervalDescription: "Every 30 minutes",
      intervalMs: 1_800_000,
    });
    expect(entries[1]).toEqual({
      agentId: "reporter",
      prompt: "Summarize recent activity",
      intervalDescription: "Every 30 minutes",
      intervalMs: 1_800_000,
    });
    expect(entries[2]).toEqual({
      agentId: "planner",
      prompt: "Review goals and update task list",
      intervalDescription: "Every 4 hours",
      intervalMs: 14_400_000,
    });
  });

  it("returns empty array for empty content", () => {
    expect(parseHeartbeatMd("")).toEqual([]);
  });

  it("skips entries without a valid heading", () => {
    const content = `- orphan: This has no heading above it

## Every hour
- valid: This is under a heading
`;
    const entries = parseHeartbeatMd(content);
    expect(entries).toHaveLength(1);
    expect(entries[0].agentId).toBe("valid");
  });

  it("skips entries under unparseable headings", () => {
    const content = `## Whenever it feels like
- agent: Do stuff

## Every 2 hours
- real: Actual task
`;
    const entries = parseHeartbeatMd(content);
    expect(entries).toHaveLength(1);
    expect(entries[0].agentId).toBe("real");
  });
});

describe("loadHeartbeatFile", () => {
  it("returns undefined for missing file", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hb-test-"));
    try {
      const result = await loadHeartbeatFile(path.join(tmpDir, "HEARTBEAT.md"));
      expect(result).toBeUndefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true });
    }
  });

  it("reads and parses an existing file", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hb-test-"));
    const filePath = path.join(tmpDir, "HEARTBEAT.md");
    try {
      await fs.writeFile(filePath, "## Every hour\n- checker: Run checks\n");
      const result = await loadHeartbeatFile(filePath);
      expect(result).toHaveLength(1);
      expect(result![0].agentId).toBe("checker");
      expect(result![0].intervalMs).toBe(3_600_000);
    } finally {
      await fs.rm(tmpDir, { recursive: true });
    }
  });
});

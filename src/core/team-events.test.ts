import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { TeamActivityEventEmitter, TeamActivityEventReader, type TeamActivityEvent } from "./team-events.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

async function makeTmpDir(): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-events-test-"));
}

function makeEvent(overrides: Partial<TeamActivityEvent> = {}): TeamActivityEvent {
  return {
    type: "agent_start",
    teamId: "test-team",
    agentId: "agent-1",
    timestamp: Date.now(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(async () => {
  tmpDir = await makeTmpDir();
});

afterEach(async () => {
  try {
    await fs.rm(tmpDir, { recursive: true, force: true });
  } catch { /* ignore */ }
});

// ---------------------------------------------------------------------------
// TeamActivityEventEmitter
// ---------------------------------------------------------------------------

describe("TeamActivityEventEmitter", () => {
  it("emit writes a JSON file", async () => {
    const emitter = new TeamActivityEventEmitter(tmpDir);
    const event = makeEvent();
    await emitter.emit(event);

    const files = await fs.readdir(tmpDir);
    const jsonFiles = files.filter((f) => f.endsWith(".json"));
    expect(jsonFiles).toHaveLength(1);

    const content = await fs.readFile(path.join(tmpDir, jsonFiles[0]), "utf8");
    const parsed = JSON.parse(content);
    expect(parsed.type).toBe("agent_start");
    expect(parsed.teamId).toBe("test-team");
    expect(parsed.agentId).toBe("agent-1");
  });

  it("atomic write: file exists after emit (no .tmp leftover)", async () => {
    const emitter = new TeamActivityEventEmitter(tmpDir);
    await emitter.emit(makeEvent());

    const files = await fs.readdir(tmpDir);
    const tmpFiles = files.filter((f) => f.endsWith(".tmp"));
    const jsonFiles = files.filter((f) => f.endsWith(".json"));

    expect(tmpFiles).toHaveLength(0);
    expect(jsonFiles).toHaveLength(1);
  });

  it("emit creates the events directory if it does not exist", async () => {
    const nestedDir = path.join(tmpDir, "nested", "events");
    const emitter = new TeamActivityEventEmitter(nestedDir);
    await emitter.emit(makeEvent());

    const files = await fs.readdir(nestedDir);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(1);
  });

  it("clear removes all JSON files", async () => {
    const emitter = new TeamActivityEventEmitter(tmpDir);
    await emitter.emit(makeEvent({ agentId: "a" }));
    await emitter.emit(makeEvent({ agentId: "b" }));
    await emitter.emit(makeEvent({ agentId: "c" }));

    let files = await fs.readdir(tmpDir);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(3);

    await emitter.clear();

    files = await fs.readdir(tmpDir);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(0);
  });

  it("clear does not throw when events dir does not exist", async () => {
    const emitter = new TeamActivityEventEmitter(path.join(tmpDir, "nonexistent"));
    await expect(emitter.clear()).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// TeamActivityEventReader
// ---------------------------------------------------------------------------

describe("TeamActivityEventReader", () => {
  it("readAll reads all events in chronological order", async () => {
    const emitter = new TeamActivityEventEmitter(tmpDir);
    const reader = new TeamActivityEventReader(tmpDir);

    await emitter.emit(makeEvent({ type: "agent_start", step: 1 }));
    await emitter.emit(makeEvent({ type: "agent_done", step: 2 }));
    await emitter.emit(makeEvent({ type: "message_sent", step: 3 }));

    const events = await reader.readAll();
    expect(events).toHaveLength(3);
    // Files are sorted by name which includes timestamp → chronological order
    expect(events[0].type).toBe("agent_start");
    expect(events[1].type).toBe("agent_done");
    expect(events[2].type).toBe("message_sent");
  });

  it("readAll returns empty array when events dir does not exist", async () => {
    const reader = new TeamActivityEventReader(path.join(tmpDir, "nonexistent"));
    const events = await reader.readAll();
    expect(events).toEqual([]);
  });

  it("readNew returns only unseen events", async () => {
    const emitter = new TeamActivityEventEmitter(tmpDir);
    const reader = new TeamActivityEventReader(tmpDir);

    await emitter.emit(makeEvent({ type: "agent_start", step: 1 }));
    await emitter.emit(makeEvent({ type: "agent_done", step: 2 }));

    // First call: both events are new
    const first = await reader.readNew();
    expect(first).toHaveLength(2);

    // Second call: nothing new
    const second = await reader.readNew();
    expect(second).toHaveLength(0);

    // Emit a third event
    await emitter.emit(makeEvent({ type: "message_sent", step: 3 }));

    // Third call: only the new event
    const third = await reader.readNew();
    expect(third).toHaveLength(1);
    expect(third[0].type).toBe("message_sent");
  });

  it("readNew returns empty array when dir does not exist", async () => {
    const reader = new TeamActivityEventReader(path.join(tmpDir, "nonexistent"));
    const events = await reader.readNew();
    expect(events).toEqual([]);
  });

  it("watch polls and invokes callback for new events", async () => {
    const emitter = new TeamActivityEventEmitter(tmpDir);
    const reader = new TeamActivityEventReader(tmpDir);

    const received: TeamActivityEvent[] = [];
    const { stop } = await reader.watch((event) => received.push(event), 50);

    try {
      // Emit an event after a short delay
      await new Promise((r) => setTimeout(r, 20));
      await emitter.emit(makeEvent({ type: "agent_start", step: 1 }));

      // Wait for poll cycle
      await new Promise((r) => setTimeout(r, 120));

      expect(received.length).toBeGreaterThanOrEqual(1);
      expect(received[0].type).toBe("agent_start");
    } finally {
      stop();
    }
  });
});

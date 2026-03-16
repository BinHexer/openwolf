import { describe, expect, it, vi } from "vitest";
import { createSessionsSpawnTool } from "./sessions-spawn.js";

describe("sessions_spawn tool", () => {
  it("returns accepted payload immediately", async () => {
    const trySpawn = vi.fn(async () => ({
      ok: true as const,
      runId: "run-1",
      childSessionKey: "cli:default:subagent:run-1",
      modelWarning: "fallback",
    }));

    const tool = createSessionsSpawnTool({ trySpawn });
    const result = await tool.execute("t1", {
      task: "summarize logs",
      label: "logs",
      model: "openai/gpt-4o-mini",
      runTimeoutSeconds: 15,
    });

    expect(trySpawn).toHaveBeenCalledWith({
      task: "summarize logs",
      label: "logs",
      model: "openai/gpt-4o-mini",
      runTimeoutSeconds: 15,
    });

    const text = (result.content[0] as { text: string }).text;
    const payload = JSON.parse(text) as Record<string, string>;
    expect(payload.status).toBe("accepted");
    expect(payload.runId).toBe("run-1");
    expect(payload.childSessionKey).toBe("cli:default:subagent:run-1");
  });

  it("rejects empty task", async () => {
    const tool = createSessionsSpawnTool({
      trySpawn: async () => ({ ok: true, runId: "x", childSessionKey: "y" }),
    });

    const result = await tool.execute("t1", { task: "   " });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/task is required/);
  });

  it("propagates spawn rejection reason", async () => {
    const tool = createSessionsSpawnTool({
      trySpawn: async () => ({ ok: false, error: "sessions_spawn depth limit reached (2/2)" }),
    });

    const result = await tool.execute("t1", { task: "do thing", runTimeoutSeconds: 0.9 });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/depth limit/i);
  });
});

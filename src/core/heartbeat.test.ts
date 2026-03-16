import { describe, expect, it, vi } from "vitest";
import { HeartbeatRunner, type HeartbeatEvent, type RunAgentPromptFn } from "./heartbeat.js";

function mockRunPrompt(response = "All good."): RunAgentPromptFn {
  return vi.fn(async () => ({ text: response }));
}

describe("HeartbeatRunner", () => {
  it("runOnce calls runPrompt for each agent", async () => {
    const runPrompt = mockRunPrompt();
    const runner = new HeartbeatRunner({
      agents: [{ agentId: "a1" }, { agentId: "a2" }],
      defaultPrompt: "status?",
      intervalMs: 60_000,
      runPrompt,
    });

    await runner.runOnce();

    expect(runPrompt).toHaveBeenCalledTimes(2);
    expect(runPrompt).toHaveBeenCalledWith({
      sessionKey: "heartbeat:a1",
      prompt: "status?",
    });
    expect(runPrompt).toHaveBeenCalledWith({
      sessionKey: "heartbeat:a2",
      prompt: "status?",
    });
  });

  it("uses agent-specific heartbeatPrompt when provided", async () => {
    const runPrompt = mockRunPrompt();
    const runner = new HeartbeatRunner({
      agents: [
        { agentId: "a1", heartbeatPrompt: "custom check" },
        { agentId: "a2" },
      ],
      defaultPrompt: "default check",
      intervalMs: 60_000,
      runPrompt,
    });

    await runner.runOnce();

    expect(runPrompt).toHaveBeenCalledWith({
      sessionKey: "heartbeat:a1",
      prompt: "custom check",
    });
    expect(runPrompt).toHaveBeenCalledWith({
      sessionKey: "heartbeat:a2",
      prompt: "default check",
    });
  });

  it("uses built-in default prompt when no defaultPrompt is given", async () => {
    const runPrompt = mockRunPrompt();
    const runner = new HeartbeatRunner({
      agents: [{ agentId: "a1" }],
      intervalMs: 60_000,
      runPrompt,
    });

    await runner.runOnce();

    const call = (runPrompt as ReturnType<typeof vi.fn>).mock.calls[0] as [
      { sessionKey: string; prompt: string },
    ];
    expect(call[0].prompt).toContain("Quick status check");
    expect(call[0].prompt).toContain("Keep response brief");
  });

  it("start and stop set isRunning correctly", () => {
    const runner = new HeartbeatRunner({
      agents: [{ agentId: "a1" }],
      defaultPrompt: "check",
      intervalMs: 60_000,
      runPrompt: mockRunPrompt(),
    });

    expect(runner.isRunning).toBe(false);
    runner.start();
    expect(runner.isRunning).toBe(true);
    runner.stop();
    expect(runner.isRunning).toBe(false);
  });

  it("stop clears interval and prevents further cycles", () => {
    vi.useFakeTimers();
    try {
      const runPrompt = mockRunPrompt();
      const runner = new HeartbeatRunner({
        agents: [{ agentId: "a1" }],
        defaultPrompt: "check",
        intervalMs: 1000,
        runPrompt,
      });

      runner.start();
      runner.stop();

      vi.advanceTimersByTime(5000);
      expect(runPrompt).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("start with an already-aborted signal does not start", () => {
    const ac = new AbortController();
    ac.abort();
    const runner = new HeartbeatRunner({
      agents: [{ agentId: "a1" }],
      defaultPrompt: "check",
      intervalMs: 60_000,
      runPrompt: mockRunPrompt(),
    });

    runner.start(ac.signal);
    expect(runner.isRunning).toBe(false);
  });

  it("aborting signal stops the runner", () => {
    const ac = new AbortController();
    const runner = new HeartbeatRunner({
      agents: [{ agentId: "a1" }],
      defaultPrompt: "check",
      intervalMs: 60_000,
      runPrompt: mockRunPrompt(),
    });

    runner.start(ac.signal);
    expect(runner.isRunning).toBe(true);

    ac.abort();
    expect(runner.isRunning).toBe(false);
  });

  it("handles error in one agent without stopping others", async () => {
    const runPrompt = vi.fn(async (params: { sessionKey: string; prompt: string }) => {
      if (params.sessionKey === "heartbeat:failing") {
        throw new Error("connection lost");
      }
      return { text: "ok" };
    });

    const runner = new HeartbeatRunner({
      agents: [
        { agentId: "failing" },
        { agentId: "healthy" },
      ],
      defaultPrompt: "check",
      intervalMs: 60_000,
      runPrompt,
    });

    await runner.runOnce();

    expect(runPrompt).toHaveBeenCalledTimes(2);
  });

  it("emits events in correct order", async () => {
    const events: HeartbeatEvent[] = [];
    const runPrompt = vi.fn(async (params: { sessionKey: string; prompt: string }) => {
      if (params.sessionKey === "heartbeat:bad") {
        throw new Error("oops");
      }
      return { text: "fine" };
    });

    const runner = new HeartbeatRunner({
      agents: [
        { agentId: "good" },
        { agentId: "bad" },
      ],
      defaultPrompt: "check",
      intervalMs: 60_000,
      runPrompt,
      onEvent: (e) => events.push(e),
    });

    await runner.runOnce();

    expect(events).toHaveLength(5);
    expect(events[0].type).toBe("heartbeat_start");
    expect((events[0] as { agentId: string }).agentId).toBe("good");
    expect(events[1].type).toBe("heartbeat_done");
    expect((events[1] as { agentId: string }).agentId).toBe("good");
    expect((events[1] as { response: string }).response).toBe("fine");
    expect(events[2].type).toBe("heartbeat_start");
    expect((events[2] as { agentId: string }).agentId).toBe("bad");
    expect(events[3].type).toBe("heartbeat_error");
    expect((events[3] as { agentId: string }).agentId).toBe("bad");
    expect((events[3] as { error: string }).error).toBe("oops");
    expect(events[4].type).toBe("heartbeat_cycle_done");
    expect((events[4] as { agentCount: number }).agentCount).toBe(2);
  });

  it("emits heartbeat_cycle_done even with zero agents", async () => {
    const events: HeartbeatEvent[] = [];
    const runner = new HeartbeatRunner({
      agents: [],
      defaultPrompt: "check",
      intervalMs: 60_000,
      runPrompt: mockRunPrompt(),
      onEvent: (e) => events.push(e),
    });

    await runner.runOnce();

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("heartbeat_cycle_done");
    expect((events[0] as { agentCount: number }).agentCount).toBe(0);
  });

  it("start is idempotent — calling twice does not double-start", () => {
    vi.useFakeTimers();
    try {
      const runPrompt = mockRunPrompt();
      const runner = new HeartbeatRunner({
        agents: [{ agentId: "a1" }],
        defaultPrompt: "check",
        intervalMs: 1000,
        runPrompt,
      });

      runner.start();
      runner.start(); // second call should be a no-op

      vi.advanceTimersByTime(1500);
      // Only one interval tick should have fired
      expect(runPrompt).toHaveBeenCalledTimes(1);
      runner.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

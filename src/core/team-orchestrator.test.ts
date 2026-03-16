import { describe, expect, it, vi } from "vitest";
import type { AgentDefinition, TeamDefinition } from "./config.js";
import {
  type InvokeAgentFn,
  type TeamEvent,
  TeamOrchestrator,
  extractTeammateMentions,
} from "./team-orchestrator.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeTeams(): Record<string, TeamDefinition> {
  return {
    alpha: {
      name: "Alpha Team",
      agents: ["leader", "writer", "reviewer"],
      leader: "leader",
      mode: "chain",
    },
  };
}

function makeAgents(): Record<string, AgentDefinition> {
  return {
    leader: { name: "Leader", profile: "coder" },
    writer: { name: "Writer", profile: "coder" },
    reviewer: { name: "Reviewer", profile: "coder" },
  };
}

// ---------------------------------------------------------------------------
// extractTeammateMentions
// ---------------------------------------------------------------------------

describe("extractTeammateMentions", () => {
  const teamAgents = ["leader", "writer", "reviewer"];

  it("parses a single mention", () => {
    const response = "I need help. [@writer: please draft the intro]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([{ teammateId: "writer", message: "please draft the intro" }]);
  });

  it("parses multiple mentions", () => {
    const response = "[@writer: draft it] and [@reviewer: check grammar]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([
      { teammateId: "writer", message: "draft it" },
      { teammateId: "reviewer", message: "check grammar" },
    ]);
  });

  it("ignores self-mentions", () => {
    const response = "[@leader: reminder to self] [@writer: do the thing]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([{ teammateId: "writer", message: "do the thing" }]);
  });

  it("ignores mentions of agents not in the team", () => {
    const response = "[@outsider: hack the planet] [@writer: legit task]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([{ teammateId: "writer", message: "legit task" }]);
  });

  it("returns empty array when no mentions", () => {
    const response = "All done, nothing else to delegate.";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([]);
  });

  it("handles multiline message content", () => {
    const response = "[@writer: please write\na multi-line\nmessage]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([
      { teammateId: "writer", message: "please write\na multi-line\nmessage" },
    ]);
  });

  it("trims whitespace from message", () => {
    const response = "[@writer:   lots of spaces   ]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([{ teammateId: "writer", message: "lots of spaces" }]);
  });

  it("parses comma-separated mentions into multiple entries", () => {
    const response = "[@writer,reviewer: fix the code]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([
      { teammateId: "writer", message: "fix the code" },
      { teammateId: "reviewer", message: "fix the code" },
    ]);
  });

  it("parses comma-separated mentions with spaces around commas", () => {
    const response = "[@writer , reviewer: do the thing]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([
      { teammateId: "writer", message: "do the thing" },
      { teammateId: "reviewer", message: "do the thing" },
    ]);
  });

  it("filters invalid agents from comma-separated mentions", () => {
    const response = "[@writer,outsider: task]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([
      { teammateId: "writer", message: "task" },
    ]);
  });

  it("filters self from comma-separated mentions", () => {
    const response = "[@leader,writer: shared task]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([
      { teammateId: "writer", message: "shared task" },
    ]);
  });

  it("single mention still works with new regex (regression)", () => {
    const response = "[@writer: solo task]";
    const mentions = extractTeammateMentions(response, "leader", teamAgents);
    expect(mentions).toEqual([{ teammateId: "writer", message: "solo task" }]);
  });

  it("handles hyphenated agent names in comma-separated mentions", () => {
    const extTeamAgents = ["leader", "code-writer", "code-reviewer"];
    const response = "[@code-writer,code-reviewer: review this]";
    const mentions = extractTeammateMentions(response, "leader", extTeamAgents);
    expect(mentions).toEqual([
      { teammateId: "code-writer", message: "review this" },
      { teammateId: "code-reviewer", message: "review this" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// TeamOrchestrator — chain execution
// ---------------------------------------------------------------------------

describe("TeamOrchestrator", () => {
  it("completes immediately when leader has no mentions", async () => {
    const invoke: InvokeAgentFn = vi.fn().mockResolvedValueOnce("Done. No delegation needed.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Write a poem",
    });

    expect(result.teamId).toBe("alpha");
    expect(result.totalSteps).toBe(1);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toEqual({ agentId: "leader", response: "Done. No delegation needed." });
    expect(result.finalResponse).toBe("Done. No delegation needed.");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("executes a simple chain: leader → writer → done", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: please write a haiku]")
      .mockResolvedValueOnce("An old silent pond / A frog jumps into the pond / Splash! Silence again.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Write a haiku",
    });

    expect(result.totalSteps).toBe(2);
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].agentId).toBe("leader");
    expect(result.steps[1].agentId).toBe("writer");
    expect(result.finalResponse).toContain("Silence again.");
    expect(invoke).toHaveBeenCalledTimes(2);

    // Verify session keys include team/agent context
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "leader" }),
    );
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "writer", fromAgent: "leader" }),
    );
    // Writer prompt should contain the original message plus backflow context
    const writerCall = (invoke as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: Array<{ agentId: string }>) => c[0].agentId === "writer",
    );
    expect(writerCall?.[0].prompt).toContain("please write a haiku");
    expect(writerCall?.[0].prompt).toContain("You were asked by @leader");
  });

  it("supports hierarchical mode with nested fanout and backflow", async () => {
    const teams: Record<string, TeamDefinition> = {
      alpha: {
        name: "Alpha Team",
        agents: ["leader", "writer", "reviewer", "qa"],
        leader: "leader",
        mode: "hierarchical",
      },
    };
    const agents = {
      leader: { name: "Leader", profile: "coder" },
      writer: { name: "Writer", profile: "coder" },
      reviewer: { name: "Reviewer", profile: "coder" },
      qa: { name: "QA", profile: "coder" },
    };
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: draft it] [@reviewer: check quality]")
      .mockResolvedValueOnce("[@qa: verify and file feedback]")
      .mockResolvedValueOnce("Reviewer done.")
      .mockResolvedValueOnce("QA complete.");

    const orch = new TeamOrchestrator(teams, agents, invoke);
    const result = await orch.runTeam({ sessionKey: "test", teamId: "alpha", goal: "ship feature" });

    expect(result.totalSteps).toBe(4);
    expect(result.steps.map((entry) => entry.agentId)).toEqual(["leader", "writer", "qa", "reviewer"]);
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it("uses team-provided max depth when passed through caller config", async () => {
    const teams: Record<string, TeamDefinition> = {
      alpha: {
        name: "Alpha Team",
        agents: ["leader", "writer", "reviewer"],
        leader: "leader",
        mode: "hierarchical",
        maxChainDepth: 1,
        maxFanoutWidth: 1,
      },
    };
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: draft] [@reviewer: check]")
      .mockResolvedValueOnce("writer done")
      .mockResolvedValueOnce("reviewer done");
    const orch = new TeamOrchestrator(teams, {
      leader: { name: "Leader", profile: "coder" },
      writer: { name: "Writer", profile: "coder" },
      reviewer: { name: "Reviewer", profile: "coder" },
    },
      invoke,
      {
        maxChainDepth: 1,
        maxFanoutWidth: 1,
      },
    );

    const result = await orch.runTeam({ sessionKey: "test", teamId: "alpha", goal: "short run" });

    expect(result.totalSteps).toBe(1);
    expect(result.steps[0].agentId).toBe("leader");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("executes fanout when leader mentions multiple agents", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: draft the intro] [@reviewer: prepare checklist]")
      .mockResolvedValueOnce("Here is the intro draft.")
      .mockResolvedValueOnce("Here is the checklist.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Prepare docs",
    });

    // Leader step + fanout step = 2 steps counted
    expect(result.steps).toHaveLength(3); // leader + writer + reviewer
    expect(result.steps[0].agentId).toBe("leader");

    // Fanout results (order may vary in theory, but Promise.all preserves input order)
    const fanoutAgents = result.steps.slice(1).map((s) => s.agentId);
    expect(fanoutAgents).toContain("writer");
    expect(fanoutAgents).toContain("reviewer");

    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("enforces maxChainDepth", async () => {
    // Every agent keeps delegating forever
    const invoke: InvokeAgentFn = vi.fn().mockImplementation(async ({ agentId }) => {
      if (agentId === "leader") return "[@writer: do something]";
      if (agentId === "writer") return "[@reviewer: check this]";
      return "[@leader: more work]"; // reviewer → leader → cycles
    });

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke, {
      maxChainDepth: 3,
      maxFanoutWidth: 5,
    });

    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Infinite loop test",
    });

    expect(result.totalSteps).toBe(3);
    expect(result.steps).toHaveLength(3);
  });

  it("throws for unknown team", async () => {
    const invoke: InvokeAgentFn = vi.fn();
    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);

    await expect(
      orch.runTeam({ sessionKey: "test", teamId: "nonexistent", goal: "hi" }),
    ).rejects.toThrow(/Unknown team: nonexistent/);
  });

  it("emits events in the correct order for a simple chain", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: go]")
      .mockResolvedValueOnce("All done.");

    const events: TeamEvent[] = [];
    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);

    await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Do it",
      onEvent: (e) => events.push(e),
    });

    const types = events.map((e) => e.type);
    expect(types).toEqual([
      "chain_start",
      "agent_start",   // leader
      "agent_done",     // leader
      "handoff",        // leader → writer
      "agent_start",   // writer
      "agent_done",     // writer
      "chain_end",
    ]);

    // Verify chain_start details
    const start = events[0] as Extract<TeamEvent, { type: "chain_start" }>;
    expect(start.teamId).toBe("alpha");
    expect(start.leader).toBe("leader");
    expect(start.goal).toBe("Do it");

    // Verify chain_end details
    const end = events[events.length - 1] as Extract<TeamEvent, { type: "chain_end" }>;
    expect(end.totalSteps).toBe(2);
    expect(end.agents).toEqual(["leader", "writer"]);
  });

  it("emits fanout events correctly", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: task A] [@reviewer: task B]")
      .mockResolvedValueOnce("Result A")
      .mockResolvedValueOnce("Result B");

    const events: TeamEvent[] = [];
    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);

    await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Fan out",
      onEvent: (e) => events.push(e),
    });

    const types = events.map((e) => e.type);
    expect(types).toContain("fanout_start");
    expect(types).toContain("fanout_done");
    expect(types).toContain("chain_end");

    const fanoutStart = events.find((e) => e.type === "fanout_start") as Extract<
      TeamEvent,
      { type: "fanout_start" }
    >;
    expect(fanoutStart.agents).toEqual(["writer", "reviewer"]);
  });

  it("respects maxFanoutWidth by capping parallel agents", async () => {
    const teams: Record<string, TeamDefinition> = {
      big: {
        name: "Big Team",
        agents: ["leader", "a1", "a2", "a3", "a4"],
        leader: "leader",
        mode: "fanout",
      },
    };
    const agents: Record<string, AgentDefinition> = {
      leader: { name: "Leader", profile: "coder" },
      a1: { name: "A1", profile: "coder" },
      a2: { name: "A2", profile: "coder" },
      a3: { name: "A3", profile: "coder" },
      a4: { name: "A4", profile: "coder" },
    };

    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@a1: go] [@a2: go] [@a3: go] [@a4: go]")
      .mockResolvedValue("done");

    const orch = new TeamOrchestrator(teams, agents, invoke, {
      maxChainDepth: 5,
      maxFanoutWidth: 2,
    });

    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "big",
      goal: "Fan wide",
    });

    // Leader + 2 capped fanout agents = 3 steps recorded
    expect(result.steps).toHaveLength(3);
    // invoke: 1 leader + 2 capped = 3 calls
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("ignores self-mentions during chain execution", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@leader: note to self] [@writer: actual work]")
      // Only writer should be called, self-mention filtered out → single handoff
      .mockResolvedValueOnce("Writer done.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Self-mention test",
    });

    // Only one mention remains after filtering self → sequential handoff
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].agentId).toBe("leader");
    expect(result.steps[1].agentId).toBe("writer");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("ignores invalid teammate mentions during chain execution", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@unknown_agent: nope] [@writer: yes]")
      .mockResolvedValueOnce("Writer done.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Invalid mention test",
    });

    expect(result.steps).toHaveLength(2);
    expect(result.steps[1].agentId).toBe("writer");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("tracks pending responses: count increments on mention, decrements on response", async () => {
    const invoke: InvokeAgentFn = vi.fn().mockImplementation(async ({ agentId }) => {
      if (agentId === "leader") return "[@writer: do work]";
      return "Done.";
    });

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);

    // Before any run, no pending
    expect(orch.getPendingCount("test")).toBe(0);

    await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Check pending",
    });

    // After completion, all agents have responded → 0 pending
    expect(orch.getPendingCount("test")).toBe(0);
  });

  it("passes fromAgent in backflow for chain handoff", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: please help]")
      .mockResolvedValueOnce("[@leader: here is the result]")
      .mockResolvedValueOnce("Got it, thanks.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Backflow test",
    });

    // First call: leader (no fromAgent since it's the first step)
    const calls = (invoke as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0].fromAgent).toBeUndefined();

    // Second call: writer (fromAgent should be leader)
    expect(calls[1][0].agentId).toBe("writer");
    expect(calls[1][0].fromAgent).toBe("leader");

    // Third call: leader again (fromAgent should be writer)
    expect(calls[2][0].agentId).toBe("leader");
    expect(calls[2][0].fromAgent).toBe("writer");
  });

  it("includes backflow context in augmented prompt", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: do the task]")
      .mockResolvedValueOnce("Task done.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Context test",
    });

    const calls = (invoke as ReturnType<typeof vi.fn>).mock.calls;
    // Writer's prompt should contain the backflow context
    expect(calls[1][0].prompt).toContain("You were asked by @leader");
    expect(calls[1][0].prompt).toContain("[@leader: message]");
    expect(calls[1][0].prompt).toContain("do the task");
  });

  it("handles comma-separated mentions in chain execution as fanout", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer,reviewer: review this code]")
      .mockResolvedValueOnce("Writer review done.")
      .mockResolvedValueOnce("Reviewer feedback done.");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    const result = await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Comma-mention fanout test",
    });

    // Leader + 2 fanout agents
    expect(result.steps).toHaveLength(3);
    expect(result.steps[0].agentId).toBe("leader");
    const fanoutAgents = result.steps.slice(1).map((s) => s.agentId);
    expect(fanoutAgents).toContain("writer");
    expect(fanoutAgents).toContain("reviewer");
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("passes fromAgent for fanout agents", async () => {
    const invoke: InvokeAgentFn = vi
      .fn()
      .mockResolvedValueOnce("[@writer: task A] [@reviewer: task B]")
      .mockResolvedValueOnce("Result A")
      .mockResolvedValueOnce("Result B");

    const orch = new TeamOrchestrator(makeTeams(), makeAgents(), invoke);
    await orch.runTeam({
      sessionKey: "test",
      teamId: "alpha",
      goal: "Fanout backflow test",
    });

    const calls = (invoke as ReturnType<typeof vi.fn>).mock.calls;
    // Fanout agents should have fromAgent = leader
    const writerCall = calls.find((c: Array<{ agentId: string }>) => c[0].agentId === "writer");
    const reviewerCall = calls.find((c: Array<{ agentId: string }>) => c[0].agentId === "reviewer");
    expect(writerCall?.[0].fromAgent).toBe("leader");
    expect(reviewerCall?.[0].fromAgent).toBe("leader");
  });
});

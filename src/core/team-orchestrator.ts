import type { AgentDefinition, TeamDefinition } from "./config.js";
import type { MessageQueue } from "./message-queue.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TeamEvent =
  | { type: "chain_start"; teamId: string; leader: string; goal: string }
  | { type: "agent_start"; agentId: string; step: number; prompt: string }
  | { type: "agent_done"; agentId: string; step: number; response: string }
  | { type: "handoff"; from: string; to: string | string[]; step: number }
  | { type: "fanout_start"; agents: string[]; step: number }
  | { type: "fanout_done"; results: Array<{ agentId: string; response: string }>; step: number }
  | { type: "chain_end"; teamId: string; totalSteps: number; agents: string[] };

export type TeamResult = {
  teamId: string;
  steps: Array<{ agentId: string; response: string }>;
  totalSteps: number;
  finalResponse: string;
};

/** Callback type for invoking a single agent. */
export type InvokeAgentFn = (params: {
  agentId: string;
  sessionKey: string;
  prompt: string;
  /** The agent that triggered this invocation (for backflow). */
  fromAgent?: string;
}) => Promise<string>;

export type TeamOrchestratorConfig = {
  /** Maximum sequential chain depth before stopping. Default: 5. */
  maxChainDepth: number;
  /** Maximum number of parallel agents in a fanout step. Default: 5. */
  maxFanoutWidth: number;
  /** OpenClaw-compatible alias for maxFanoutWidth. */
  maxChildrenPerAgent?: number;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MENTION_RE = /\[@([\w,\s-]+?):\s*([\s\S]*?)\]/g;

/**
 * Extract `[@teammate: message]` tags from a response.
 *
 * Supports comma-separated agent names:
 * - `[@coder: fix it]` → `[{ teammateId: "coder", message: "fix it" }]`
 * - `[@coder,reviewer: fix it]` → `[{ teammateId: "coder", message: "fix it" }, { teammateId: "reviewer", message: "fix it" }]`
 *
 * - Only matches agents present in `teamAgents`.
 * - Ignores self-mentions (agent mentioning itself).
 */
export function extractTeammateMentions(
  response: string,
  currentAgentId: string,
  teamAgents: string[],
): Array<{ teammateId: string; message: string }> {
  const results: Array<{ teammateId: string; message: string }> = [];
  let match: RegExpExecArray | null;

  // Reset regex state (global flag → stateful)
  MENTION_RE.lastIndex = 0;

  while ((match = MENTION_RE.exec(response)) !== null) {
    const agentPart = match[1];
    const message = match[2].trim();

    // Split comma-separated agent names
    const agentIds = agentPart.split(",").map((s) => s.trim()).filter(Boolean);

    for (const teammateId of agentIds) {
      // Skip self-mentions
      if (teammateId === currentAgentId) continue;

      // Skip agents not in the team
      if (!teamAgents.includes(teammateId)) continue;

      results.push({ teammateId, message });
    }
  }

  return results;
}

function normalizeMentionsByAgent(
  mentions: Array<{ teammateId: string; message: string }>,
): Array<{ teammateId: string; message: string }> {
  const seen = new Set<string>();
  const deduped: Array<{ teammateId: string; message: string }> = [];
  for (const mention of mentions) {
    if (seen.has(mention.teammateId)) {
      continue;
    }
    seen.add(mention.teammateId);
    deduped.push(mention);
  }
  return deduped;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

const DEFAULT_CONFIG: TeamOrchestratorConfig = {
  maxChainDepth: 5,
  maxFanoutWidth: 5,
};

export class TeamOrchestrator {
  private teams: Record<string, TeamDefinition>;
  private agents: Record<string, AgentDefinition>;
  private invokeAgent: InvokeAgentFn;
  private config: TeamOrchestratorConfig;

  /**
   * Tracks which agents have been mentioned but haven't responded yet.
   * Map key is sessionKey, value is set of agentIds still pending.
   */
  private pendingResponses = new Map<string, Set<string>>();

  /** Optional message queue for async execution. */
  private messageQueue?: MessageQueue;

  constructor(
    teams: Record<string, TeamDefinition>,
    agents: Record<string, AgentDefinition>,
    invokeAgent: InvokeAgentFn,
    config: TeamOrchestratorConfig = DEFAULT_CONFIG,
    messageQueue?: MessageQueue,
  ) {
    this.teams = teams;
    this.agents = agents;
    this.invokeAgent = invokeAgent;
    this.config = {
      maxChainDepth: config.maxChainDepth ?? DEFAULT_CONFIG.maxChainDepth,
      maxFanoutWidth: config.maxFanoutWidth ?? config.maxChildrenPerAgent ?? DEFAULT_CONFIG.maxFanoutWidth,
      maxChildrenPerAgent: config.maxChildrenPerAgent,
    };
    this.messageQueue = messageQueue;
  }

  /** Get the count of pending (unreplied) agent mentions for a session. */
  getPendingCount(sessionKey: string): number {
    return this.pendingResponses.get(sessionKey)?.size ?? 0;
  }

  /** Get the set of pending agent IDs for a session. */
  getPendingAgents(sessionKey: string): ReadonlySet<string> {
    return this.pendingResponses.get(sessionKey) ?? new Set();
  }

  private addPending(sessionKey: string, agentId: string): void {
    let pending = this.pendingResponses.get(sessionKey);
    if (!pending) {
      pending = new Set();
      this.pendingResponses.set(sessionKey, pending);
    }
    pending.add(agentId);
  }

  private removePending(sessionKey: string, agentId: string): void {
    const pending = this.pendingResponses.get(sessionKey);
    if (pending) {
      pending.delete(agentId);
      if (pending.size === 0) {
        this.pendingResponses.delete(sessionKey);
      }
    }
  }

  /** Build backflow context string for an agent invoked by another agent. */
  private buildBackflowContext(fromAgent: string): string {
    return `You were asked by @${fromAgent}. Mention them with [@${fromAgent}: message] to respond back.`;
  }

  /** Build pending response context string. */
  private buildPendingContext(sessionKey: string): string {
    const count = this.getPendingCount(sessionKey);
    if (count === 0) return "";
    return `[${count} other teammate response(s) are still being processed...]`;
  }

  async runTeam(params: {
    sessionKey: string;
    teamId: string;
    goal: string;
    onEvent?: (event: TeamEvent) => void;
  }): Promise<TeamResult> {
    const { sessionKey, teamId, goal, onEvent } = params;

    // --- Validate team ---
    const team = this.teams[teamId];
    if (!team) {
      const known = Object.keys(this.teams).sort().join(", ");
      throw new Error(`Unknown team: ${teamId}. Known teams: ${known || "(none)"}`);
    }

    const emit = onEvent ?? (() => {});

    emit({ type: "chain_start", teamId, leader: team.leader, goal });

    const steps: Array<{ agentId: string; response: string }> = [];
    const agentsUsed: string[] = [];
    const stepRef = { value: 0 };

    const executeNode = async (
      currentAgentId: string,
      prompt: string,
      depth: number,
      fromAgent?: string,
    ): Promise<Array<{ agentId: string; response: string }>> => {
      if (depth > this.config.maxChainDepth) {
        return [];
      }

      const step = ++stepRef.value;
      emit({ type: "agent_start", agentId: currentAgentId, step, prompt });

      let augmentedPrompt = prompt;
      if (fromAgent) {
        augmentedPrompt = `${this.buildBackflowContext(fromAgent)}\n\n${augmentedPrompt}`;
      }
      const pendingCtx = this.buildPendingContext(sessionKey);
      if (pendingCtx) {
        augmentedPrompt = `${augmentedPrompt}\n\n${pendingCtx}`;
      }

      this.addPending(sessionKey, currentAgentId);
      const response = await this.invokeAgent({
        agentId: currentAgentId,
        sessionKey: `${sessionKey}:team:${teamId}:${currentAgentId}`,
        prompt: augmentedPrompt,
        fromAgent,
      });
      this.removePending(sessionKey, currentAgentId);

      emit({ type: "agent_done", agentId: currentAgentId, step, response });

      if (!agentsUsed.includes(currentAgentId)) {
        agentsUsed.push(currentAgentId);
      }

      const currentResult = { agentId: currentAgentId, response };
      const mentions = extractTeammateMentions(response, currentAgentId, team.agents);
      const normalizedMentions = normalizeMentionsByAgent(mentions);
      if (normalizedMentions.length === 0 || depth >= this.config.maxChainDepth) {
        return [currentResult];
      }

      const cappedMentions = normalizedMentions.slice(0, this.config.maxFanoutWidth);
      if (cappedMentions.length === 1 || team.mode !== "hierarchical") {
        const mention = cappedMentions[0]!;
        emit({
          type: "handoff",
          from: currentAgentId,
          to: mention.teammateId,
          step,
        });
        const childResults = await executeNode(mention.teammateId, mention.message, depth + 1, currentAgentId);
        return [currentResult, ...childResults];
      }

      const fanoutAgentIds = cappedMentions.map((m) => m.teammateId);
      emit({ type: "handoff", from: currentAgentId, to: fanoutAgentIds, step });
      emit({ type: "fanout_start", agents: fanoutAgentIds, step });

      for (const mention of cappedMentions) {
        this.addPending(sessionKey, mention.teammateId);
      }

      const fanoutResults = await Promise.all(
        cappedMentions.map((mention) =>
          executeNode(mention.teammateId, mention.message, depth + 1, currentAgentId),
        ),
      );

      emit({
        type: "fanout_done",
        results: fanoutResults.map((r, idx) => ({ agentId: fanoutAgentIds[idx]!, response: r[0]?.response ?? "" })),
        step,
      });
      return [currentResult, ...fanoutResults.flat()];
    };

    const hierarchicalSteps = team.mode === "hierarchical" ? await executeNode(team.leader, goal, 1) : [];
    if (team.mode === "hierarchical") {
      steps.push(...hierarchicalSteps);
    }

    if (team.mode !== "hierarchical") {
      // --- Start with leader ---
      let currentAgentId = team.leader;
      let currentPrompt = goal;
      let fromAgent: string | undefined;
      let step = 0;

      while (step < this.config.maxChainDepth) {
        step++;

        emit({ type: "agent_start", agentId: currentAgentId, step, prompt: currentPrompt });

        // Build prompt with backflow + pending context
        let augmentedPrompt = currentPrompt;
        if (fromAgent) {
          augmentedPrompt = `${this.buildBackflowContext(fromAgent)}\n\n${augmentedPrompt}`;
        }
        const pendingCtx = this.buildPendingContext(sessionKey);
        if (pendingCtx) {
          augmentedPrompt = `${augmentedPrompt}\n\n${pendingCtx}`;
        }

        // Mark this agent as pending (it was mentioned)
        this.addPending(sessionKey, currentAgentId);

        const response = await this.invokeAgent({
          agentId: currentAgentId,
          sessionKey: `${sessionKey}:team:${teamId}:${currentAgentId}`,
          prompt: augmentedPrompt,
          fromAgent,
        });

        // Agent responded → remove from pending
        this.removePending(sessionKey, currentAgentId);

        emit({ type: "agent_done", agentId: currentAgentId, step, response });
        steps.push({ agentId: currentAgentId, response });
        if (!agentsUsed.includes(currentAgentId)) {
          agentsUsed.push(currentAgentId);
        }

        // --- Extract mentions ---
        const mentions = extractTeammateMentions(response, currentAgentId, team.agents);
        const normalizedMentions = normalizeMentionsByAgent(mentions);

        if (normalizedMentions.length === 0) {
          // No mentions → chain ends
          break;
        }

        if (normalizedMentions.length === 1) {
          // --- Sequential handoff ---
          const { teammateId, message } = normalizedMentions[0]!;
          emit({ type: "handoff", from: currentAgentId, to: teammateId, step });
          fromAgent = currentAgentId;
          currentAgentId = teammateId;
          currentPrompt = message;
        } else {
          // --- Parallel fanout ---
          const capped = normalizedMentions.slice(0, this.config.maxFanoutWidth);
          const fanoutAgentIds = capped.map((m) => m.teammateId);

          emit({ type: "handoff", from: currentAgentId, to: fanoutAgentIds, step });
          emit({ type: "fanout_start", agents: fanoutAgentIds, step: step + 1 });

          step++;

          // Track all fanout agents as pending
          for (const fId of fanoutAgentIds) {
            this.addPending(sessionKey, fId);
          }

          const fanoutFromAgent = currentAgentId;
          const fanoutResults = await Promise.all(
            capped.map(async ({ teammateId, message }) => {
              emit({ type: "agent_start", agentId: teammateId, step, prompt: message });

              // Build augmented prompt with backflow context
              let fanoutPrompt = `${this.buildBackflowContext(fanoutFromAgent)}\n\n${message}`;
              const fPendingCtx = this.buildPendingContext(sessionKey);
              if (fPendingCtx) {
                fanoutPrompt = `${fanoutPrompt}\n\n${fPendingCtx}`;
              }

              const res = await this.invokeAgent({
                agentId: teammateId,
                sessionKey: `${sessionKey}:team:${teamId}:${teammateId}`,
                prompt: fanoutPrompt,
                fromAgent: fanoutFromAgent,
              });

              // Agent responded → remove from pending
              this.removePending(sessionKey, teammateId);

              emit({ type: "agent_done", agentId: teammateId, step, response: res });
              return { agentId: teammateId, response: res };
            }),
          );

          emit({ type: "fanout_done", results: fanoutResults, step });

          for (const r of fanoutResults) {
            steps.push(r);
            if (!agentsUsed.includes(r.agentId)) {
              agentsUsed.push(r.agentId);
            }
          }

          // Fanout terminates the chain (no further sequential handoffs).
          break;
        }
      }
    }

    emit({ type: "chain_end", teamId, totalSteps: team.mode === "hierarchical" ? stepRef.value : steps.length, agents: agentsUsed });

    return {
      teamId,
      steps,
      totalSteps: team.mode === "hierarchical" ? stepRef.value : steps.length,
      finalResponse: steps[steps.length - 1]?.response ?? "",
    };
  }

  /**
   * Async team execution: posts the initial goal as a message to the message
   * queue and returns immediately. Events are emitted as messages flow through.
   */
  async runTeamAsync(params: {
    sessionKey: string;
    teamId: string;
    goal: string;
    onEvent?: (event: TeamEvent) => void;
  }): Promise<{ started: boolean }> {
    const { sessionKey, teamId, goal, onEvent } = params;

    // --- Validate team ---
    const team = this.teams[teamId];
    if (!team) {
      const known = Object.keys(this.teams).sort().join(", ");
      throw new Error(`Unknown team: ${teamId}. Known teams: ${known || "(none)"}`);
    }

    if (!this.messageQueue) {
      throw new Error("runTeamAsync requires a MessageQueue to be provided in the constructor.");
    }

    const emit = onEvent ?? (() => {});

    // Post goal as first message to the leader agent via MessageQueue
    await this.messageQueue.enqueue({
      fromAgent: "orchestrator",
      toAgent: team.leader,
      teamId,
      sessionKey,
      content: goal,
      priority: "high",
    });

    emit({ type: "chain_start", teamId, leader: team.leader, goal });

    return { started: true };
  }
}

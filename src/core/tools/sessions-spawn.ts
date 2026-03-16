import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const SessionsSpawnParams = Type.Object({
  task: Type.String({ description: "Task prompt for the spawned child session" }),
  label: Type.Optional(Type.String({ description: "Optional short label for the run" })),
  model: Type.Optional(Type.String({ description: "Optional model ref in provider/model format" })),
  runTimeoutSeconds: Type.Optional(
    Type.Number({
      minimum: 0,
      description: "Child timeout in seconds. Use 0 for no timeout.",
    }),
  ),
});

type SessionsSpawnParams = Static<typeof SessionsSpawnParams>;

type SpawnSuccess = {
  ok: true;
  runId: string;
  childSessionKey: string;
  modelWarning?: string;
};

type SpawnFailure = {
  ok: false;
  error: string;
};

export type SessionsSpawnOutcome = SpawnSuccess | SpawnFailure;

export type SessionsSpawnRequest = {
  task: string;
  label?: string;
  model?: string;
  runTimeoutSeconds: number;
};

export function createSessionsSpawnTool(opts: {
  trySpawn: (request: SessionsSpawnRequest) => Promise<SessionsSpawnOutcome>;
}): AgentTool {
  return {
    name: "sessions_spawn",
    label: "Spawn Subagent Session",
    description:
      "Start a detached child session run. Returns immediately with runId and childSessionKey.",
    parameters: SessionsSpawnParams,
    execute: async (_toolCallId, input) => {
      const params = input as SessionsSpawnParams;
      const task = params.task.trim();
      if (!task) {
        return {
          content: [{ type: "text", text: "sessions_spawn rejected: task is required" }],
          details: { status: "rejected", error: "task_required" },
        };
      }

      const runTimeoutSeconds =
        typeof params.runTimeoutSeconds === "number" && Number.isFinite(params.runTimeoutSeconds)
          ? Math.max(0, Math.floor(params.runTimeoutSeconds))
          : 0;

      const request: SessionsSpawnRequest = {
        task,
        label: params.label?.trim() || undefined,
        model: params.model?.trim() || undefined,
        runTimeoutSeconds,
      };

      const outcome = await opts.trySpawn(request);
      if (!outcome.ok) {
        return {
          content: [{ type: "text", text: `sessions_spawn rejected: ${outcome.error}` }],
          details: { status: "rejected", error: outcome.error },
        };
      }

      const payload = {
        status: "accepted" as const,
        runId: outcome.runId,
        childSessionKey: outcome.childSessionKey,
        warning: outcome.modelWarning,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        details: payload,
      };
    },
  };
}

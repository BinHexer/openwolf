import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { ApprovalAdapter } from "./exec-approval-adapter.js";
import { ExecApprovalManager, type ApprovalDecision } from "./exec-approval.js";
import { ExecAllowlistStore, extractEffectiveExecutable } from "./exec-allowlist.js";

export type ToolApprovalConfig = {
  tools: string[];
  security: "deny" | "allowlist" | "full";
  ask: "off" | "on-miss" | "always";
  timeoutMs: number;
  trustedExecutableRoots?: string[];
};

export type ToolApprovalContext = {
  sessionKey: string;
  channel: string;
  userId: string;
  agentId?: string;
};

/**
 * Extract a human-readable display string for the approval UI.
 * For bash, this is the command string. For other tools, a JSON summary.
 */
function getDisplayCommand(toolName: string, params: unknown): string {
  if (toolName === "bash" && params && typeof params === "object" && "command" in params) {
    return String((params as { command: string }).command);
  }
  try {
    const s = JSON.stringify(params, null, 2);
    return s.length > 500 ? s.slice(0, 497) + "..." : s;
  } catch {
    return String(params);
  }
}

/**
 * Wrap an array of tools with approval gates.
 * Tools listed in `config.tools` will have their `execute` intercepted:
 * the system pauses, sends an approval request via the adapter, and waits
 * for the user's decision before proceeding or rejecting.
 */
export function wrapToolsWithApproval(params: {
  tools: AgentTool[];
  config: ToolApprovalConfig;
  manager: ExecApprovalManager;
  allowlist: ExecAllowlistStore;
  adapter: ApprovalAdapter;
  context: ToolApprovalContext;
}): AgentTool[] {
  const { tools, config, manager, allowlist, adapter, context } = params;

  return tools.map((tool) => {
    // Only wrap tools that are in the approval list.
    if (!config.tools.includes(tool.name)) return tool;

    return {
      ...tool,
      execute: async (toolCallId: string, toolParams: unknown, signal?: AbortSignal, onUpdate?: unknown) => {
        const displayCommand = getDisplayCommand(tool.name, toolParams);

        // Security mode: "full" → always pass through.
        if (config.security === "full") {
          return await (tool.execute as Function)(toolCallId, toolParams, signal, onUpdate);
        }

        // Security mode: "deny" → always reject.
        if (config.security === "deny") {
          return {
            content: [{ type: "text" as const, text: `Tool execution denied: security policy is set to "deny" for ${tool.name}.` }],
          };
        }

        // Security mode: "allowlist" → check allowlist, then prompt if needed.
        const allowlistResult = await allowlist.isAllowed({
          command: displayCommand,
          agentId: context.agentId,
          toolName: tool.name,
          trustedExecutableRoots: config.trustedExecutableRoots,
        });

        if (allowlistResult.allowed && config.ask !== "always") {
          // Allowlist hit and not forced-ask → pass through.
          if (allowlistResult.entryId) {
            // Best-effort usage tracking, don't await.
            allowlist.recordUse(allowlistResult.entryId, displayCommand).catch(() => {});
          }
          return await (tool.execute as Function)(toolCallId, toolParams, signal, onUpdate);
        }

        // Allowlist miss (or ask=always) → check ask mode.
        if (config.ask === "off") {
          // No prompting allowed → fail-closed.
          const executable = extractEffectiveExecutable(displayCommand);
          return {
            content: [{ type: "text" as const, text: `Tool execution denied: "${executable}" is not in the allowlist and interactive approval is disabled.` }],
          };
        }

        // Send approval request and wait for decision.
        const record = manager.create(
          {
            toolName: tool.name,
            toolParams,
            displayCommand,
            sessionKey: context.sessionKey,
            channel: context.channel,
            userId: context.userId,
            agentId: context.agentId,
          },
          config.timeoutMs,
        );

        const waitPromise = manager.waitForDecision(record);

        const sendResult = await adapter.sendApprovalRequest(
          {
            channel: context.channel,
            recipientId: context.userId,
            threadId: undefined,
          },
          {
            approvalId: record.id,
            toolName: tool.name,
            displayCommand,
            agentId: context.agentId,
            expiresInMs: config.timeoutMs,
          },
          (result) => {
            manager.resolve(record.id, result.decision, result.resolvedBy);
          },
        );

        if (!sendResult.ok) {
          // Failed to send the approval UI → fail-closed.
          manager.resolve(record.id, "deny", "system");
          return {
            content: [{ type: "text" as const, text: `Tool execution denied: failed to send approval request (${sendResult.error ?? "unknown error"}).` }],
          };
        }

        const decision: ApprovalDecision | null = await waitPromise;

        if (decision === null || decision === "deny") {
          const reason = decision === null ? "approval timed out" : "denied by user";
          return {
            content: [{ type: "text" as const, text: `Tool execution denied: ${reason}.` }],
          };
        }

        if (decision === "allow-always") {
          // Persist the executable to the allowlist.
          const executable = extractEffectiveExecutable(displayCommand);
          await allowlist.addEntry({
            pattern: executable,
            agentId: context.agentId,
            toolName: tool.name,
          });
        }

        // Execute the original tool.
        return await (tool.execute as Function)(toolCallId, toolParams, signal, onUpdate);
      },
    } as AgentTool;
  });
}

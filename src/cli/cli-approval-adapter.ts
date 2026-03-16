import readline from "node:readline";
import type {
  ApprovalAdapter,
  ApprovalUIRequest,
  ApprovalUIResult,
  ApprovalAdapterSendResult,
} from "../core/exec-approval-adapter.js";
import type { ApprovalDecision } from "../core/exec-approval.js";

export function createCliApprovalAdapter(): ApprovalAdapter {
  return {
    async sendApprovalRequest(
      _target,
      request: ApprovalUIRequest,
      resolveCallback: (result: ApprovalUIResult) => void,
    ): Promise<ApprovalAdapterSendResult> {
      const expirySeconds = Math.ceil(request.expiresInMs / 1000);

      process.stdout.write(
        [
          "",
          "--- Approval Required ---",
          `  Tool:    ${request.toolName}`,
          `  Command: ${request.displayCommand}`,
          ...(request.agentId ? [`  Agent:   ${request.agentId}`] : []),
          `  Expires: ${expirySeconds}s`,
          "",
          "  [1] Allow once  [2] Always allow  [3] Deny",
          "",
        ].join("\n"),
      );

      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });

      rl.question("  Choice: ", (answer) => {
        rl.close();

        const choiceMap: Record<string, ApprovalDecision> = {
          "1": "allow-once",
          "2": "allow-always",
          "3": "deny",
        };

        const decision: ApprovalDecision = choiceMap[answer.trim()] ?? "deny";

        resolveCallback({ decision, resolvedBy: "cli" });
      });

      return { ok: true };
    },
  };
}

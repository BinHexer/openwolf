import type { WhatsAppApi } from "./api.js";
import type {
  ApprovalAdapter,
  ApprovalUIRequest,
  ApprovalUIResult,
  ApprovalAdapterSendResult,
} from "../core/exec-approval-adapter.js";
import type { ApprovalDecision } from "../core/exec-approval.js";

/**
 * Create an approval adapter for WhatsApp using interactive button messages.
 *
 * The adapter sends an interactive button message via the Cloud API and
 * tracks pending callbacks keyed by approvalId. The WhatsApp bot's inbound
 * message handler must call `handleButtonReply()` when it receives an
 * `interactive.button_reply` whose id starts with "approval:".
 */
export function createWhatsAppApprovalAdapter(api: WhatsAppApi): WhatsAppApprovalAdapter {
  const pending = new Map<string, (result: ApprovalUIResult) => void>();

  return {
    handleButtonReply(buttonId: string, senderPhone: string): boolean {
      if (!buttonId.startsWith("approval:")) return false;
      const parts = buttonId.split(":");
      if (parts.length < 3) return false;

      const approvalId = parts[1];
      const decision = parts[2] as ApprovalDecision;
      if (!["allow-once", "allow-always", "deny"].includes(decision)) return false;

      const callback = pending.get(approvalId);
      if (!callback) return false;

      pending.delete(approvalId);
      callback({ decision, resolvedBy: `wa:${senderPhone}` });
      return true;
    },

    async sendApprovalRequest(
      target,
      request: ApprovalUIRequest,
      resolveCallback,
    ): Promise<ApprovalAdapterSendResult> {
      const { approvalId, toolName, displayCommand, expiresInMs } = request;

      pending.set(approvalId, resolveCallback);

      const cleanupTimer = setTimeout(() => {
        pending.delete(approvalId);
      }, expiresInMs + 1000);
      if (typeof cleanupTimer === "object" && "unref" in cleanupTimer) {
        cleanupTimer.unref();
      }

      const truncated =
        displayCommand.length > 300
          ? displayCommand.slice(0, 300) + "..."
          : displayCommand;
      const expirySeconds = Math.ceil(expiresInMs / 1000);

      try {
        // WhatsApp interactive button titles limited to 20 chars.
        await api.sendInteractiveButtons(target.recipientId, {
          header: { type: "text", text: "Approval Required" },
          body: {
            text: `Tool: ${toolName}\nCommand: ${truncated}\nExpires in ${expirySeconds}s`,
          },
          buttons: [
            { id: `approval:${approvalId}:allow-once`, title: "Allow Once" },
            { id: `approval:${approvalId}:allow-always`, title: "Always Allow" },
            { id: `approval:${approvalId}:deny`, title: "Deny" },
          ],
        });
        return { ok: true };
      } catch (err: unknown) {
        pending.delete(approvalId);
        const message = err instanceof Error ? err.message : "Unknown send error";
        return { ok: false, error: message };
      }
    },
  };
}

export type WhatsAppApprovalAdapter = ApprovalAdapter & {
  /** Returns true if the buttonId was an approval button and was handled. */
  handleButtonReply(buttonId: string, senderPhone: string): boolean;
};

import type { ApprovalDecision } from "./exec-approval.js";

export type ApprovalUIRequest = {
  approvalId: string;
  toolName: string;
  displayCommand: string;
  agentId?: string;
  expiresInMs: number;
};

export type ApprovalUIResult = {
  decision: ApprovalDecision;
  resolvedBy?: string;
};

export type ApprovalAdapterSendResult = { ok: boolean; error?: string };

/**
 * Channel-specific UI for presenting exec approval requests.
 * Each channel (CLI, Discord, Telegram, WhatsApp) implements this interface
 * to show native approval UI (buttons, keyboards, readline prompts).
 */
export interface ApprovalAdapter {
  sendApprovalRequest(
    target: { channel: string; recipientId: string; threadId?: string },
    request: ApprovalUIRequest,
    resolveCallback: (result: ApprovalUIResult) => void,
  ): Promise<ApprovalAdapterSendResult>;
}

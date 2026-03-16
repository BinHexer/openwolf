import { InlineKeyboard, type Bot } from "grammy";
import type {
  ApprovalAdapter,
  ApprovalUIRequest,
  ApprovalUIResult,
  ApprovalAdapterSendResult,
} from "../core/exec-approval-adapter.js";
import type { ApprovalDecision } from "../core/exec-approval.js";
import { markdownToTelegramHtml } from "./format.js";

export function createTelegramApprovalAdapter(bot: Bot): ApprovalAdapter {
  const pending = new Map<string, (result: ApprovalUIResult) => void>();

  bot.callbackQuery(
    /^approval:(.+):(allow-once|allow-always|deny)$/,
    async (ctx) => {
      const match = ctx.match as RegExpMatchArray;
      const approvalId = match[1];
      const decision = match[2] as ApprovalDecision;

      const callback = pending.get(approvalId);
      if (callback) {
        callback({ decision, resolvedBy: `tg:${ctx.from.id}` });
        pending.delete(approvalId);
      }

      const labels: Record<ApprovalDecision, string> = {
        "allow-once": "Allowed (once)",
        "allow-always": "Always allowed",
        deny: "Denied",
      };

      await ctx.answerCallbackQuery({ text: labels[decision] });

      try {
        await ctx.editMessageText(`${labels[decision]}.`);
      } catch {
        // Message may have already been edited or deleted
      }
    },
  );

  return {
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

      const keyboard = new InlineKeyboard()
        .text("Allow Once", `approval:${approvalId}:allow-once`)
        .text("Always Allow", `approval:${approvalId}:allow-always`)
        .text("Deny", `approval:${approvalId}:deny`);

      const truncated =
        displayCommand.length > 500
          ? displayCommand.slice(0, 500) + "..."
          : displayCommand;
      const safeTool = toolName.replace(/`/g, "'");
      const safeCommand = truncated.replace(/`/g, "'");
      const expirySeconds = Math.ceil(expiresInMs / 1000);
      const markdown = [
        `*Approval Required*`,
        ``,
        `Tool: \`${safeTool}\``,
        `Command: \`${safeCommand}\``,
        ``,
        `_Expires in ${expirySeconds}s_`,
      ].join("\n");
      const html = markdownToTelegramHtml(markdown);

      try {
        await bot.api.sendMessage(Number(target.recipientId), html, {
          reply_markup: keyboard,
          parse_mode: "HTML",
        });
        return { ok: true };
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Unknown send error";
        return { ok: false, error: message };
      }
    },
  };
}

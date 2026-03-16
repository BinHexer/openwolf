import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  type Client,
  type ButtonInteraction,
  type Collection,
} from "discord.js";
import type {
  ApprovalAdapter,
  ApprovalUIRequest,
  ApprovalUIResult,
  ApprovalAdapterSendResult,
} from "../core/exec-approval-adapter.js";
import type { ApprovalDecision } from "../core/exec-approval.js";

const DECISION_MAP: Record<string, ApprovalDecision> = {
  "allow-once": "allow-once",
  "allow-always": "allow-always",
  deny: "deny",
};

export function createDiscordApprovalAdapter(client: Client): ApprovalAdapter {
  return {
    async sendApprovalRequest(
      target: { channel: string; recipientId: string; threadId?: string },
      request: ApprovalUIRequest,
      resolveCallback: (result: ApprovalUIResult) => void,
    ): Promise<ApprovalAdapterSendResult> {
      try {
        const channel = await client.channels.fetch(target.recipientId);
        if (!channel?.isTextBased()) {
          return { ok: false, error: "Target channel is not text-based." };
        }

        const { approvalId, toolName, displayCommand, agentId, expiresInMs } =
          request;

        const truncatedCommand =
          displayCommand.length > 1000
            ? displayCommand.slice(0, 1000) + "..."
            : displayCommand;

        const expirySeconds = Math.ceil(expiresInMs / 1000);

        const lines = [
          `**Exec Approval Required**`,
          `Tool: \`${toolName}\``,
          `\`\`\`\n${truncatedCommand}\n\`\`\``,
        ];
        if (agentId) {
          lines.push(`Agent: ${agentId}`);
        }
        lines.push(`Expires in ${expirySeconds}s`);

        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`approval:${approvalId}:allow-once`)
            .setLabel("Allow Once")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(`approval:${approvalId}:allow-always`)
            .setLabel("Always Allow")
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(`approval:${approvalId}:deny`)
            .setLabel("Deny")
            .setStyle(ButtonStyle.Danger),
        );

        const sent = await (channel as any).send({
          content: lines.join("\n"),
          components: [row],
        });

        const collector = sent.createMessageComponentCollector({
          componentType: ComponentType.Button,
          time: expiresInMs,
          max: 1,
        });

        collector.on("collect", async (interaction: ButtonInteraction) => {
          const parts = interaction.customId.split(":");
          const decision = DECISION_MAP[parts[2]];
          if (!decision) return;

          try {
            await interaction.update({
              content: `${lines[0]}\nTool: \`${toolName}\`\n\`\`\`\n${truncatedCommand}\n\`\`\`\nDecision: **${decision}** by <@${interaction.user.id}>`,
              components: [],
            });
          } catch {
            // Best-effort UI update; do not block the callback.
          }

          resolveCallback({
            decision,
            resolvedBy: interaction.user.tag ?? interaction.user.id,
          });
        });

        collector.on("end", async (collected: Collection<string, ButtonInteraction>) => {
          if (collected.size === 0) {
            try {
              await sent.edit({
                content: `${lines[0]}\nTool: \`${toolName}\`\n\`\`\`\n${truncatedCommand}\n\`\`\`\n**Approval expired.**`,
                components: [],
              });
            } catch {
              // Message may have been deleted; ignore.
            }
          }
        });

        return { ok: true };
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Unknown error sending approval";
        return { ok: false, error: message };
      }
    },
  };
}

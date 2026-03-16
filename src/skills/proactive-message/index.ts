import type { Skill } from "../../core/skills.js";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import type { ProactiveMessenger } from "../../core/proactive.js";

const SendUserMessageParams = Type.Object({
  channel: Type.String({ description: "Channel to send through (e.g. 'telegram', 'email', 'whatsapp')" }),
  target: Type.Optional(Type.String({
    description: "Recipient identifier (chat ID, email address, phone number). Optional when channels.defaultTo is configured.",
  })),
  accountId: Type.Optional(Type.String({ description: "Optional channel account id for multi-account adapters" })),
  message: Type.String({ description: "Message content to send" }),
});
type SendUserMessageParams = Static<typeof SendUserMessageParams>;

export function createProactiveMessageSkill(messenger: ProactiveMessenger): Skill {
  const tools: AgentTool[] = [
    {
      name: "send_user_message",
      label: "Send User Message",
      description: "Send a proactive message to a user via a channel adapter.",
      parameters: SendUserMessageParams,
      execute: async (_toolCallId, input, _signal) => {
        const { channel, target, accountId, message } = input as SendUserMessageParams;

        const result = await messenger.sendProactive({
          channel,
          target,
          accountId,
          content: message,
        });

        if (!result.ok) {
          throw new Error(`Failed to send message: ${result.error ?? "unknown error"}`);
        }

        return {
          content: [{ type: "text", text: `Message sent via ${channel}` }],
          details: { ok: true, channel, target: target ?? null, accountId: accountId ?? null },
        };
      },
    },
  ];

  return {
    id: "proactive-message",
    name: "Proactive Messaging",
    description: "Send proactive messages to users via channel adapters",
    tools,
    async init() {
      const channels = messenger.listChannels();
      if (channels.length === 0) {
        // Warn but don't fail — adapters may be registered later
      }
    },
    async cleanup() {
      // Nothing to clean up
    },
  };
}

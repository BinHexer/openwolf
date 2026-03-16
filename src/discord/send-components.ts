import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";
import type { DiscordComponentsPayload } from "./components-v2.js";
import { DiscordComponentsRegistry } from "./components-registry.js";

type SendableChannel = {
  send: (payload: {
    content?: string;
    components?: Array<ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>>;
  }) => Promise<{ id?: string }>;
};

function resolveButtonStyle(style: string | undefined): ButtonStyle {
  if (style === "primary") return ButtonStyle.Primary;
  if (style === "success") return ButtonStyle.Success;
  if (style === "danger") return ButtonStyle.Danger;
  return ButtonStyle.Secondary;
}

export async function sendDiscordComponents(params: {
  channel: SendableChannel;
  sessionKey: string;
  payload: DiscordComponentsPayload;
  registry: DiscordComponentsRegistry;
  fallbackText?: string;
}): Promise<{ messageId: string; customIds: string[]; content: string }> {
  const rows: Array<ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>> = [];
  const customIds: string[] = [];
  const textParts: string[] = [];

  if (params.fallbackText?.trim()) {
    textParts.push(params.fallbackText.trim());
  }
  if (params.payload.content?.trim()) {
    textParts.push(params.payload.content.trim());
  }

  for (const block of params.payload.components) {
    if (block.type === "text") {
      textParts.push(block.text);
      continue;
    }

    if (block.type === "buttons") {
      const row = new ActionRowBuilder<ButtonBuilder>();
      for (const button of block.buttons.slice(0, 5)) {
        const reg = params.registry.registerButton({
          sessionKey: params.sessionKey,
          label: button.label,
        });
        customIds.push(reg.customId);
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(reg.customId)
            .setLabel(button.label)
            .setStyle(resolveButtonStyle(button.style)),
        );
      }
      if (row.components.length > 0) rows.push(row as ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>);
      continue;
    }

    if (block.type === "select") {
      const reg = params.registry.registerSelect({
        sessionKey: params.sessionKey,
        label: block.label,
        options: block.options,
      });
      customIds.push(reg.customId);

      const select = new StringSelectMenuBuilder()
        .setCustomId(reg.customId)
        .setPlaceholder(block.placeholder ?? "Choose an option")
        .addOptions(
          block.options.slice(0, 25).map((option) => {
            const built = new StringSelectMenuOptionBuilder()
              .setLabel(option.label)
              .setValue(option.value);
            if (option.description) {
              built.setDescription(option.description);
            }
            return built;
          }),
        );
      rows.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select) as ActionRowBuilder<
          ButtonBuilder | StringSelectMenuBuilder
        >,
      );
      continue;
    }

    if (block.type === "modal") {
      const reg = params.registry.registerModal({
        sessionKey: params.sessionKey,
        label: block.label,
        modalTitle: block.title,
        fields: block.fields,
      });
      customIds.push(reg.trigger.customId, reg.submit.customId);
      rows.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(reg.trigger.customId)
            .setLabel(block.label)
            .setStyle(ButtonStyle.Secondary),
        ) as ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>,
      );
      continue;
    }
  }

  const trimmedParts = textParts.map((entry) => entry.trim()).filter(Boolean);
  const content = trimmedParts.join("\n\n") || "(interactive)";

  const message = await params.channel.send({
    content,
    components: rows.length > 0 ? rows.slice(0, 5) : undefined,
  });

  if (customIds.length > 0 && typeof message.id === "string") {
    params.registry.attachMessage(customIds, message.id);
  }

  return {
    messageId: typeof message.id === "string" ? message.id : "",
    customIds,
    content,
  };
}

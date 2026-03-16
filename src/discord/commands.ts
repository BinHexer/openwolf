import { SlashCommandBuilder } from "discord.js";
import { getCommandDefs } from "../core/commands.js";

/**
 * Commands that need custom SlashCommandBuilder options (subcommands, string args).
 * These are defined manually; everything else is auto-generated from the registry.
 */

const CUSTOM_COMMANDS = new Set(["ask", "agent", "team", "model", "think", "profile", "use", "language", "subagent"]);

export function buildAskCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("ask")
    .setDescription("Send a prompt to the active agent")
    .addStringOption((opt) =>
      opt.setName("prompt").setDescription("Your message to the agent").setRequired(false),
    ) as SlashCommandBuilder;
}

export function buildAgentCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("agent")
    .setDescription("Manage agents")
    .addSubcommand((sub) => sub.setName("list").setDescription("List available agents"))
    .addSubcommand((sub) =>
      sub
        .setName("use")
        .setDescription("Set the active agent for this channel")
        .addStringOption((opt) =>
          opt.setName("id").setDescription("Agent ID (leave empty to clear)").setRequired(false),
        ),
    ) as SlashCommandBuilder;
}

export function buildTeamCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("team")
    .setDescription("Team operations")
    .addSubcommand((sub) => sub.setName("list").setDescription("List available teams"))
    .addSubcommand((sub) =>
      sub
        .setName("run")
        .setDescription("Run a team with a goal")
        .addStringOption((opt) => opt.setName("id").setDescription("Team ID").setRequired(false))
        .addStringOption((opt) =>
          opt.setName("goal").setDescription("Goal prompt").setRequired(false),
        ),
    ) as SlashCommandBuilder;
}

export function buildModelCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("model")
    .setDescription("Set model for this chat")
    .addStringOption((opt) =>
      opt.setName("ref").setDescription("provider/model (leave empty to show current)").setRequired(false),
    ) as SlashCommandBuilder;
}

export function buildThinkCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("think")
    .setDescription("Set thinking level")
    .addStringOption((opt) =>
      opt
        .setName("level")
        .setDescription("Thinking level")
        .setRequired(false)
        .addChoices(
          { name: "off", value: "off" },
          { name: "minimal", value: "minimal" },
          { name: "low", value: "low" },
          { name: "medium", value: "medium" },
          { name: "high", value: "high" },
          { name: "xhigh", value: "xhigh" },
        ),
    ) as SlashCommandBuilder;
}

export function buildProfileCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("profile")
    .setDescription("Set active profile")
    .addStringOption((opt) =>
      opt.setName("name").setDescription("Profile name").setRequired(false),
    ) as SlashCommandBuilder;
}

export function buildUseCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("use")
    .setDescription("Set active agent")
    .addStringOption((opt) =>
      opt.setName("id").setDescription("Agent ID (leave empty to clear)").setRequired(false),
    ) as SlashCommandBuilder;
}

export function buildLanguageCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("language")
    .setDescription("Set language mode (auto or fixed)")
    .addStringOption((opt) =>
      opt.setName("value").setDescription("auto or a language code/name (e.g. de, english)").setRequired(false),
    ) as SlashCommandBuilder;
}

export function buildSubagentCommand(): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName("subagent")
    .setDescription("Thread subagent controls")
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("List subagent runs linked to this thread"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("focus")
        .setDescription("Focus this thread on a subagent run")
        .addStringOption((opt) =>
          opt
            .setName("run_id")
            .setDescription("Run ID from /subagent list (leave empty to clear focus)")
            .setRequired(false),
        ),
    ) as SlashCommandBuilder;
}

/**
 * Build all slash commands: custom commands + auto-generated from registry.
 */
export function buildSlashCommands(): SlashCommandBuilder[] {
  const custom: SlashCommandBuilder[] = [
    buildAskCommand(),
    buildAgentCommand(),
    buildTeamCommand(),
    buildModelCommand(),
    buildThinkCommand(),
    buildProfileCommand(),
    buildUseCommand(),
    buildLanguageCommand(),
    buildSubagentCommand(),
  ];

  // Auto-generate simple commands from registry
  const registryCommands = getCommandDefs("discord")
    .filter((c) => !CUSTOM_COMMANDS.has(c.name))
    .map((c) =>
      new SlashCommandBuilder()
        .setName(c.name)
        .setDescription(`${c.emoji} ${c.description}`) as SlashCommandBuilder,
    );

  return [...custom, ...registryCommands];
}

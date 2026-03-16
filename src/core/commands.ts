/**
 * Centralized command registry for all OpenWolf channels.
 *
 * Inspired by OpenWolf's `commands-registry.data.ts`, this module provides a
 * single source of truth for command definitions, auto-generating Telegram
 * menus, Discord slash commands, and per-channel help text.
 */

export type CommandChannel = "cli" | "telegram" | "discord" | "whatsapp";
export type CommandCategory = "status" | "session" | "tools" | "options";

export type CommandDefinition = {
  name: string;
  emoji: string;
  description: string;
  category: CommandCategory;
  channels: CommandChannel[];
  args?: string; // usage hint shown in help, e.g. "<name>"
};

const ALL_CHANNELS: CommandChannel[] = ["cli", "telegram", "discord", "whatsapp"];

export const COMMAND_DEFS: CommandDefinition[] = [
  // ── Status ──────────────────────────────────────────────
  { name: "help", emoji: "\u{1F9ED}", description: "Show available commands", category: "status", channels: ALL_CHANNELS },
  { name: "status", emoji: "\u{1F4CA}", description: "Show system status", category: "status", channels: ALL_CHANNELS },
  { name: "version", emoji: "\u{1F3F7}\uFE0F", description: "Show OpenWolf version", category: "status", channels: ["telegram"] },
  { name: "server", emoji: "\u{1F5A5}\uFE0F", description: "Show host/server metrics", category: "status", channels: ALL_CHANNELS },
  { name: "health", emoji: "\u{1FA7A}", description: "Quick diagnostics", category: "status", channels: ALL_CHANNELS },
  { name: "quota", emoji: "\u{1F4B3}", description: "Show quota and usage windows", category: "status", channels: ["telegram"] },
  { name: "balance", emoji: "\u{1F3E6}", description: "Show OpenRouter balance", category: "status", channels: ["telegram"] },
  { name: "orbalance", emoji: "\u{1F4B0}", description: "Alias: OpenRouter balance", category: "status", channels: ["telegram"] },
  { name: "audit", emoji: "\u{1F512}", description: "Run security audit (light/deep)", category: "status", channels: ["telegram"] },
  { name: "uptime", emoji: "\u23F1\uFE0F", description: "Show process uptime", category: "status", channels: ALL_CHANNELS },
  { name: "whoami", emoji: "\u{1F194}", description: "Show session identity", category: "status", channels: ALL_CHANNELS },
  { name: "usage", emoji: "\u{1F4C8}", description: "Show token usage summary", category: "status", channels: ALL_CHANNELS },

  // ── Session ─────────────────────────────────────────────
  { name: "new", emoji: "\u{1F9F9}", description: "Reset the current session", category: "session", channels: ALL_CHANNELS },
  { name: "stop", emoji: "\u{1F6D1}", description: "Abort the current run", category: "session", channels: ALL_CHANNELS },
  { name: "profile", emoji: "\u{1F464}", description: "Set active profile", category: "session", channels: ALL_CHANNELS, args: "<name>" },
  { name: "agents", emoji: "\u{1F465}", description: "List configured agents", category: "session", channels: ALL_CHANNELS },
  { name: "use", emoji: "\u{1F3AF}", description: "Set active agent", category: "session", channels: ALL_CHANNELS, args: "<id>" },
  { name: "team", emoji: "\u{1F91D}", description: "Run a team workflow", category: "session", channels: ALL_CHANNELS, args: "<id> <goal>" },
  { name: "sessions", emoji: "\u{1F4D1}", description: "List recent sessions", category: "session", channels: ["cli", "telegram", "discord"] },
  { name: "context", emoji: "\u{1F4CB}", description: "Show session context info", category: "session", channels: ALL_CHANNELS },
  { name: "compact", emoji: "\u{1F4E6}", description: "Force context compaction", category: "session", channels: ALL_CHANNELS },

  // ── Options ─────────────────────────────────────────────
  { name: "model", emoji: "\u{1F9E0}", description: "Set model for this chat", category: "options", channels: ALL_CHANNELS, args: "<provider/model>" },
  { name: "models", emoji: "\u{1F5C2}\uFE0F", description: "List available models", category: "options", channels: ALL_CHANNELS },
  { name: "think", emoji: "\u{1F9E9}", description: "Set thinking level", category: "options", channels: ALL_CHANNELS, args: "<level>" },
  { name: "language", emoji: "\u{1F310}", description: "Set language mode (auto or fixed)", category: "options", channels: ALL_CHANNELS, args: "[auto|<lang>]" },

  // ── Tools ───────────────────────────────────────────────
  { name: "tools", emoji: "\u{1F527}", description: "List tools for current profile", category: "tools", channels: ALL_CHANNELS },
  { name: "skills", emoji: "\u2728", description: "List available skills", category: "tools", channels: ALL_CHANNELS },

  // ── CLI-only ────────────────────────────────────────────
  { name: "soul", emoji: "\u{1F47B}", description: "Show current agent SOUL", category: "tools", channels: ["cli"] },
  { name: "heartbeat", emoji: "\u{1F493}", description: "Start/stop heartbeat", category: "tools", channels: ["cli"], args: "start|stop" },
];

/**
 * Return command definitions, optionally filtered to a specific channel.
 */
export function getCommandDefs(channel?: CommandChannel): CommandDefinition[] {
  if (!channel) return COMMAND_DEFS;
  return COMMAND_DEFS.filter((c) => c.channels.includes(channel));
}

/**
 * Build the Telegram `setMyCommands` menu payload.
 * Each entry: `{ command: "status", description: "📊 Show system status" }`.
 */
export function getTelegramCommandMenu(): Array<{ command: string; description: string }> {
  return getCommandDefs("telegram").map((c) => ({
    command: c.name,
    description: `${c.emoji} ${c.description}`,
  }));
}

/**
 * Build formatted help text for a channel.
 */
export function getHelpText(channel: CommandChannel): string {
  const commands = getCommandDefs(channel);
  if (channel === "telegram") {
    const header = `\u{1F9F0} <b>OpenWolf Commands</b>\n`;
    const lines = commands.map((c) => {
      const argsHint = c.args ? ` ${c.args}` : "";
      return `\u2022 <b>/${c.name}</b>${argsHint} \u2014 ${c.description}`;
    });
    return `${header}\n${lines.join("\n")}`;
  }
  if (channel === "discord") {
    const header = "**OpenWolf Commands**\n";
    const lines = commands.map((c) => {
      const argsHint = c.args ? ` ${c.args}` : "";
      return `${c.emoji} \`/${c.name}${argsHint}\` \u2014 ${c.description}`;
    });
    return `${header}\n${lines.join("\n")}`;
  }
  if (channel === "whatsapp") {
    const header = "*OpenWolf Commands*\n";
    const lines = commands.map((c) => {
      const argsHint = c.args ? ` ${c.args}` : "";
      return `${c.emoji} /${c.name}${argsHint} \u2014 ${c.description}`;
    });
    return `${header}\n${lines.join("\n")}`;
  }
  // CLI
  const lines = commands.map((c) => {
    const argsHint = c.args ? ` ${c.args}` : "";
    return `  /${c.name}${argsHint.padEnd(24 - c.name.length - argsHint.length)}  ${c.description}`;
  });
  return `\nCommands:\n${lines.join("\n")}\n`;
}

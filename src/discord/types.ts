import type { OpenWolfConfig } from "../core/config.js";

export type DiscordConfig = NonNullable<OpenWolfConfig["discord"]>;

export type DiscordDashboardConfig = NonNullable<DiscordConfig["dashboard"]>;

/** Embed colors keyed by TeamActivityEvent type. */
export const EMBED_COLORS = {
  agent_start: 0x3498db,     // blue
  agent_done: 0x2ecc71,      // green
  message_sent: 0xf39c12,    // orange
  message_received: 0x9b59b6, // purple
  chain_complete: 0x1abc9c,   // teal
  error: 0xe74c3c,           // red
} as const;

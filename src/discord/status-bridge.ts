import { EmbedBuilder, ChannelType, type Client, type TextChannel, type VoiceChannel } from "discord.js";
import { TeamActivityEventReader, type TeamActivityEvent } from "../core/team-events.js";
import type { DiscordDashboardConfig } from "./types.js";
import { EMBED_COLORS } from "./types.js";
import { splitDiscord } from "./split.js";

/**
 * Convert a TeamActivityEvent to a Discord embed (pure function).
 */
export function eventToEmbed(event: TeamActivityEvent): EmbedBuilder {
  const color = EMBED_COLORS[event.type] ?? 0x95a5a6;
  const embed = new EmbedBuilder().setColor(color).setTimestamp(event.timestamp);

  switch (event.type) {
    case "agent_start":
      embed.setTitle("Agent Started").addFields(
        { name: "Agent", value: event.agentId ?? "unknown", inline: true },
        { name: "Team", value: event.teamId, inline: true },
        { name: "Step", value: String(event.step ?? "?"), inline: true },
      );
      break;

    case "agent_done":
      embed.setTitle("Agent Completed").addFields(
        { name: "Agent", value: event.agentId ?? "unknown", inline: true },
        { name: "Team", value: event.teamId, inline: true },
        { name: "Step", value: String(event.step ?? "?"), inline: true },
      );
      if (event.response) {
        embed.addFields({
          name: "Response",
          value: event.response.slice(0, 1024),
        });
      }
      break;

    case "message_sent":
      embed.setTitle("Message Sent").addFields(
        { name: "From", value: event.fromAgent ?? "unknown", inline: true },
        { name: "To", value: event.toAgent ?? "unknown", inline: true },
      );
      if (event.message) {
        embed.addFields({
          name: "Message",
          value: event.message.slice(0, 1024),
        });
      }
      break;

    case "message_received":
      embed.setTitle("Message Received").addFields(
        { name: "From", value: event.fromAgent ?? "unknown", inline: true },
        { name: "To", value: event.toAgent ?? "unknown", inline: true },
      );
      if (event.message) {
        embed.addFields({
          name: "Message",
          value: event.message.slice(0, 1024),
        });
      }
      break;

    case "chain_complete":
      embed.setTitle("Chain Complete").addFields(
        { name: "Team", value: event.teamId, inline: true },
        { name: "Steps", value: String(event.step ?? "?"), inline: true },
      );
      break;

    case "error":
      embed.setTitle("Error").addFields(
        { name: "Agent", value: event.agentId ?? "unknown", inline: true },
      );
      if (event.error) {
        embed.addFields({
          name: "Error",
          value: event.error.slice(0, 1024),
        });
      }
      break;
  }

  return embed;
}

/**
 * Bridges TeamActivityEvents to Discord channels.
 * - Streams events as embeds to a status channel
 * - Renames voice channels for sidebar status display
 * - Routes agent responses to per-agent channels
 */
export class StatusBridge {
  private client: Client;
  private config: DiscordDashboardConfig;
  private reader: TeamActivityEventReader;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private voiceTimer: ReturnType<typeof setInterval> | null = null;
  private lastRename = new Map<string, number>();
  private startTime = Date.now();

  // Minimum interval between voice channel renames (Discord rate limit: 2 per 10 min per channel)
  private static readonly MIN_RENAME_INTERVAL = 300_000; // 5 minutes

  constructor(params: {
    client: Client;
    dashboardConfig: DiscordDashboardConfig;
    eventsDir?: string;
  }) {
    this.client = params.client;
    this.config = params.dashboardConfig;
    this.reader = new TeamActivityEventReader(params.eventsDir);
  }

  async start(): Promise<void> {
    // Start polling for events
    this.pollTimer = setInterval(() => {
      void this.pollEvents().catch((err) => {
        process.stderr.write(
          `StatusBridge poll error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      });
    }, 2000);

    // Start voice channel status updates
    if (this.config.voiceStatus?.enabled) {
      const interval = this.config.voiceStatus.updateIntervalMs ?? StatusBridge.MIN_RENAME_INTERVAL;
      this.voiceTimer = setInterval(() => {
        void this.updateVoiceChannels().catch((err) => {
          process.stderr.write(
            `StatusBridge voice error: ${err instanceof Error ? err.message : String(err)}\n`,
          );
        });
      }, interval);

      // Initial update
      void this.updateVoiceChannels().catch(() => undefined);
    }
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.voiceTimer) {
      clearInterval(this.voiceTimer);
      this.voiceTimer = null;
    }
  }

  private async pollEvents(): Promise<void> {
    const events = await this.reader.readNew();
    for (const event of events) {
      await this.handleEvent(event);
    }
  }

  private async handleEvent(event: TeamActivityEvent): Promise<void> {
    // Post embed to status channel
    if (this.config.statusChannelId) {
      try {
        const channel = await this.client.channels.fetch(this.config.statusChannelId);
        if (channel?.isTextBased()) {
          const embed = eventToEmbed(event);
          await (channel as TextChannel).send({ embeds: [embed] });
        }
      } catch (err) {
        process.stderr.write(
          `StatusBridge embed send error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }

    // Route agent_done responses to per-agent channels
    if (event.type === "agent_done" && event.agentId && event.response) {
      const channelId = this.config.agentChannelMap?.[event.agentId];
      if (channelId) {
        try {
          const channel = await this.client.channels.fetch(channelId);
          if (channel?.isTextBased()) {
            const chunks = splitDiscord(event.response);
            for (const chunk of chunks) {
              await (channel as TextChannel).send(chunk);
            }
          }
        } catch (err) {
          process.stderr.write(
            `StatusBridge agent route error: ${err instanceof Error ? err.message : String(err)}\n`,
          );
        }
      }
    }
  }

  private async updateVoiceChannels(): Promise<void> {
    const vs = this.config.voiceStatus;
    if (!vs?.enabled) return;

    const uptimeMs = Date.now() - this.startTime;
    const uptimeMin = Math.floor(uptimeMs / 60_000);

    if (vs.channelIds.status) {
      await this.safeRename(vs.channelIds.status, `Online ${uptimeMin}m`);
    }

    if (vs.channelIds.model) {
      // Model name comes from the client user's activity or a static config
      // For now show the bot's username as a proxy
      const name = this.client.user?.username ?? "OpenWolf";
      await this.safeRename(vs.channelIds.model, name);
    }

    if (vs.channelIds.context) {
      const mem = process.memoryUsage();
      const heapMb = Math.round(mem.heapUsed / 1024 / 1024);
      await this.safeRename(vs.channelIds.context, `Heap: ${heapMb}MB`);
    }
  }

  private async safeRename(channelId: string, name: string): Promise<void> {
    const last = this.lastRename.get(channelId) ?? 0;
    if (Date.now() - last < StatusBridge.MIN_RENAME_INTERVAL) return;

    try {
      const channel = await this.client.channels.fetch(channelId);
      if (channel?.type === ChannelType.GuildVoice) {
        await (channel as VoiceChannel).setName(name);
        this.lastRename.set(channelId, Date.now());
      }
    } catch {
      // Silently ignore rename failures (rate limit, permissions, etc.)
    }
  }
}

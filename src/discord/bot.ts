import {
  Client,
  GatewayIntentBits,
  Events,
  AttachmentBuilder,
  ChannelType,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type ButtonInteraction,
  type Interaction,
  type Message,
  type ChatInputCommandInteraction,
  type TextChannel,
  type StringSelectMenuInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import type { AgentEvent } from "@mariozechner/pi-agent-core";
import process from "node:process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore, OpenWolfEvent, RunChatType } from "../core/agent-runner.js";
import type { DiscordAccountConfig, OpenWolfConfig } from "../core/config.js";
import { getAgent, getProfile, getTeam, resolveTeamSubagentLimits } from "../core/config.js";
import { parseModelRef } from "../core/agent-runner.js";
import { TeamOrchestrator } from "../core/team-orchestrator.js";
import { SenderStore } from "../core/sender-pairing.js";
import { extractFileTags, stripFileTags, guessMimeType } from "../core/file-handler.js";
import { listSkills } from "../core/skills.js";
import { formatTokenCount } from "../core/status.js";
import { getHelpText } from "../core/commands.js";
import { splitDiscord } from "./split.js";
import { buildSlashCommands } from "./commands.js";
import { StatusBridge } from "./status-bridge.js";
import type { DiscordConfig } from "./types.js";
import { createDiscordApprovalAdapter } from "./discord-approval-adapter.js";

function parseAgentFromSessionKey(sessionKey: string): string | undefined {
  const match = sessionKey.match(/:agent:([^:]+)/);
  return match?.[1]?.trim() || undefined;
}
import { extractDiscordComponentsPayload } from "./components-v2.js";
import {
  DiscordComponentsRegistry,
  type RegistryModalSubmitEntry,
  type RegistryModalTriggerEntry,
  type RegistrySelectEntry,
} from "./components-registry.js";
import { sendDiscordComponents } from "./send-components.js";
import { resolveSessionLlm } from "../core/runtime-facts.js";
import { parseLanguageInput, resolveLanguagePolicy } from "../core/language-policy.js";
import { createLifecycleReactionController, resolveLifecycleReactionsConfig } from "../channels/lifecycle-reactions.js";
import type { SubagentRunRecord } from "../core/subagents/registry.js";

const BOT_PREFIX = "openwolf";
const COMP_AGENT_SELECT = `${BOT_PREFIX}:agent-select`;
const COMP_TEAM_SELECT = `${BOT_PREFIX}:team-select`;
const COMP_BUTTON_TEAM_RUN = `${BOT_PREFIX}:team-run`;
const COMP_BUTTON_TEAM_CLEAR = `${BOT_PREFIX}:team-clear`;
const COMP_BUTTON_AGENT_CLEAR = `${BOT_PREFIX}:agent-clear`;
const MODAL_ASK = `${BOT_PREFIX}:modal:ask`;
const MODAL_TEAM_PREFIX = `${BOT_PREFIX}:modal:team-run`;

type DiscordStreamingMode = "partial" | "block" | "off";
type DiscordStreamingReplyToMode = "first" | "always";

type DiscordStreamingConfigResolved = {
  enabled: boolean;
  mode: DiscordStreamingMode;
  chunkChars: number;
  flushMs: number;
  replyToMode: DiscordStreamingReplyToMode;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toBoundedInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function resolveDiscordStreamingConfig(config: DiscordConfig | null): DiscordStreamingConfigResolved {
  const raw = (config as any)?.streaming;
  if (raw === true) {
    return {
      enabled: true,
      mode: "partial",
      chunkChars: 800,
      flushMs: 500,
      replyToMode: "first",
    };
  }
  if (raw === false || raw === undefined) {
    return {
      enabled: false,
      mode: "off",
      chunkChars: 800,
      flushMs: 500,
      replyToMode: "first",
    };
  }
  if (!isRecord(raw)) {
    return {
      enabled: false,
      mode: "off",
      chunkChars: 800,
      flushMs: 500,
      replyToMode: "first",
    };
  }

  const enabled = raw.enabled === true;
  const modeRaw = typeof raw.mode === "string" ? raw.mode : undefined;
  const mode = modeRaw === "partial" || modeRaw === "block" || modeRaw === "off"
    ? modeRaw
    : enabled
      ? "partial"
      : "off";
  const replyToModeRaw = typeof raw.replyToMode === "string" ? raw.replyToMode : undefined;
  const replyToMode: DiscordStreamingReplyToMode = replyToModeRaw === "always" ? "always" : "first";

  return {
    enabled: enabled && mode !== "off",
    mode,
    chunkChars: toBoundedInt(raw.chunkChars, 800, 80, 1800),
    flushMs: toBoundedInt(raw.flushMs, 500, 60, 10_000),
    replyToMode,
  };
}

function splitByChars(input: string, maxChars: number): string[] {
  if (maxChars <= 0) return [input];
  if (input.length <= maxChars) return [input];
  const out: string[] = [];
  for (let i = 0; i < input.length; i += maxChars) {
    out.push(input.slice(i, i + maxChars));
  }
  return out;
}

export class DiscordBot implements ChannelAdapter {
  readonly id = "discord";
  readonly name = "Discord";

  private client: Client | null = null;
  private core: OpenWolfCore | null = null;
  private cfg: OpenWolfConfig | null = null;
  private statusBridge: StatusBridge | null = null;
  private senderStore: SenderStore | undefined;
  private senderPairingEnabled = false;
  private activeAgents = new Map<string, string>(); // channelId -> agentId
  private activeTeams = new Map<string, string>(); // channelId -> teamId
  private focusedSubagentSessionByThread = new Map<string, string>(); // threadId -> childSessionKey
  private discordConfig: DiscordConfig | null = null;
  private componentsRegistry = new DiscordComponentsRegistry();
  private readonly accountId: string;
  private readonly accountOverride?: DiscordAccountConfig;

  constructor(options?: { accountId?: string; account?: DiscordAccountConfig }) {
    this.accountId = options?.accountId?.trim() || "default";
    this.accountOverride = options?.account;
  }

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    this.core = params.core;
    this.cfg = params.cfg;
    const mergedDiscord = {
      ...(params.cfg.discord ?? {}),
      ...(this.accountOverride ?? {}),
    } as DiscordConfig;
    if (mergedDiscord.enabled === undefined) {
      mergedDiscord.enabled = true;
    }
    this.discordConfig = mergedDiscord;
    this.senderPairingEnabled = params.cfg.senderPairing?.enabled ?? false;

    if (!this.discordConfig?.enabled) {
      throw new Error("Discord channel not enabled in config.");
    }
    if (!this.discordConfig.token?.trim()) {
      throw new Error("Missing discord.token in config.");
    }
    if (!this.discordConfig.applicationId?.trim()) {
      throw new Error("Missing discord.applicationId in config.");
    }

    // Set up sender pairing if enabled
    if (this.senderPairingEnabled) {
      this.senderStore = new SenderStore(
        path.join(os.homedir(), ".openwolf", "senders.json"),
      );
    }

    // Set default agent if configured
    if (this.discordConfig.defaultAgentId) {
      // Validate agent exists
      getAgent(params.cfg, this.discordConfig.defaultAgentId);
    }

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    // Register event handlers
    this.client.on(Events.InteractionCreate, (interaction) => {
      void this.handleInteraction(interaction).catch((err) => {
        process.stderr.write(
          `Discord interaction error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      });
    });

    this.client.on(Events.MessageCreate, (message) => {
      void this.handleMessage(message).catch((err) => {
        process.stderr.write(
          `Discord message error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      });
    });

    this.client.on(Events.Error, (err) => {
      process.stderr.write(`Discord client error: ${err.message}\n`);
    });

    // Register approval adapter for exec approval gates.
    params.core.registerApprovalAdapter("discord", createDiscordApprovalAdapter(this.client));

    // Login and register commands
    await this.client.login(this.discordConfig.token);

    await new Promise<void>((resolve) => {
      this.client!.once(Events.ClientReady, async (readyClient) => {
        process.stdout.write(`Discord bot logged in as ${readyClient.user.tag}\n`);

        // Register slash commands
        const commands = buildSlashCommands().map((c) => c.toJSON());
        if (this.discordConfig!.guildId) {
          // Guild-specific commands (instant deploy)
          const guild = await readyClient.guilds.fetch(this.discordConfig!.guildId);
          await guild.commands.set(commands);
        } else {
          // Global commands (up to 1hr propagation)
          await readyClient.application.commands.set(commands);
        }

        // Start status bridge if dashboard is configured
        if (this.discordConfig!.dashboard) {
          this.statusBridge = new StatusBridge({
            client: this.client!,
            dashboardConfig: this.discordConfig!.dashboard,
          });
          await this.statusBridge.start();
        }

        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.statusBridge) {
      this.statusBridge.stop();
      this.statusBridge = null;
    }
    if (this.client) {
      this.client.destroy();
      this.client = null;
    }
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    if (!this.client) throw new Error("Discord bot not started.");

    const channel = await this.resolveChannel(target.recipientId);
    if (!channel?.isTextBased()) {
      throw new Error(`Cannot send to channel: ${target.recipientId}`);
    }

    const chunks = splitDiscord(text);
    for (const chunk of chunks) {
      await (channel as TextChannel).send(chunk);
    }
  }

  async sendFile(target: ChannelTarget, filePath: string, mimeType: string): Promise<void> {
    if (!this.client) throw new Error("Discord bot not started.");

    const channel = await this.resolveChannel(target.recipientId);
    if (!channel?.isTextBased()) {
      throw new Error(`Cannot send file to channel: ${target.recipientId}`);
    }

    const attachment = new AttachmentBuilder(filePath);
    await (channel as TextChannel).send({ files: [attachment] });
  }

  private async resolveChannel(recipientId: string) {
    if (recipientId.startsWith("dm:")) {
      const userId = recipientId.slice(3);
      const user = await this.client!.users.fetch(userId);
      return user.dmChannel ?? (await user.createDM());
    }
    return this.client!.channels.fetch(recipientId);
  }

  // ---- Access Control ----

  private checkAccess(userId: string, roles: string[]): boolean {
    if (!this.discordConfig) return false;

    // No restrictions = allow all
    if (!this.discordConfig.allowUserIds?.length && !this.discordConfig.allowRoleIds?.length) {
      return true;
    }

    // Check user allowlist
    if (this.discordConfig.allowUserIds?.includes(userId)) {
      return true;
    }

    // Check role allowlist
    if (this.discordConfig.allowRoleIds?.length) {
      for (const roleId of roles) {
        if (this.discordConfig.allowRoleIds.includes(roleId)) return true;
      }
    }

    return false;
  }

  private get mediaInboundEnabled(): boolean {
    return this.discordConfig?.mediaInbound !== false;
  }

  private classifyAttachment(attachment: { contentType?: string | null; name?: string | null }): "audio" | "image" | "video" | "document" | null {
    const contentType = attachment.contentType?.toLowerCase() ?? "";
    const name = attachment.name?.toLowerCase() ?? "";

    if (contentType.startsWith("audio/")) return "audio";
    if (contentType.startsWith("image/")) return "image";
    if (contentType.startsWith("video/")) return "video";
    if (contentType.startsWith("application/")) return "document";

    if (/\.(ogg|oga|mp3|wav|m4a|aac|flac)$/i.test(name)) return "audio";
    if (/\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(name)) return "image";
    if (/\.(mp4|mov|webm|mkv)$/i.test(name)) return "video";
    if (name) return "document";
    return null;
  }

  private extensionFromAttachment(attachment: { contentType?: string | null; name?: string | null }): string {
    const fromName = path.extname(attachment.name ?? "").trim();
    if (fromName) return fromName;
    const contentType = attachment.contentType?.toLowerCase() ?? "";
    if (contentType === "audio/ogg") return ".ogg";
    if (contentType === "audio/mpeg") return ".mp3";
    if (contentType === "audio/wav") return ".wav";
    if (contentType === "audio/mp4") return ".m4a";
    if (contentType === "image/jpeg") return ".jpg";
    if (contentType === "image/png") return ".png";
    if (contentType === "video/mp4") return ".mp4";
    return ".bin";
  }

  private async downloadAttachmentToMediaDir(
    attachment: { url: string; contentType?: string | null; name?: string | null; id?: string },
    kind: "audio" | "image" | "video" | "document",
  ): Promise<string> {
    const response = await fetch(attachment.url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while downloading attachment`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const mediaDir = path.join(os.homedir(), ".openwolf", "media");
    await fs.mkdir(mediaDir, { recursive: true });
    const ext = this.extensionFromAttachment(attachment);
    const safeStem = (attachment.name ?? attachment.id ?? "attachment")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .slice(0, 80)
      .replace(/\.[^.]+$/, "");
    const filename = `dc_${kind}_${Date.now()}_${safeStem}${ext}`;
    const filePath = path.join(mediaDir, filename);
    await fs.writeFile(filePath, buffer);
    return filePath;
  }

  private async buildMediaPrompt(message: Message, captionText: string): Promise<string | undefined> {
    if (!this.mediaInboundEnabled) return undefined;
    const attachments = [...(message.attachments?.values?.() ?? [])];
    if (attachments.length === 0) return undefined;

    const picked = attachments.find((attachment) => this.classifyAttachment(attachment as any) !== null);
    if (!picked) return undefined;

    const kind = this.classifyAttachment(picked as any)!;
    try {
      const filePath = await this.downloadAttachmentToMediaDir(
        {
          url: picked.url,
          contentType: picked.contentType,
          name: picked.name,
          id: picked.id,
        },
        kind,
      );
      if (captionText) {
        return `User sent [${kind}]: ${filePath}\nCaption: ${captionText}`;
      }
      return `User sent [${kind}]: ${filePath}`;
    } catch (err) {
      return `User sent [${kind}] (download failed: ${err instanceof Error ? err.message : String(err)})`;
    }
  }

  // ---- Session Keys ----

  private getSessionKey(
    channelId: string,
    isDM: boolean,
    userId: string,
    threadInfo?: { parentId: string; threadId: string },
  ): string {
    if (isDM) return `discord:${this.accountId}:dm:${userId}`;
    if (threadInfo) return `discord:${this.accountId}:${threadInfo.parentId}:thread:${threadInfo.threadId}`;
    return `discord:${this.accountId}:${channelId}`;
  }

  private getEffectiveSessionKey(
    channelId: string,
    isDM: boolean,
    userId: string,
    threadInfo?: { parentId: string; threadId: string },
  ): string {
    if (threadInfo) {
      const focused = this.focusedSubagentSessionByThread.get(threadInfo.threadId);
      if (focused) return focused;
    }
    const base = this.getSessionKey(channelId, isDM, userId, threadInfo);
    const agentId = this.activeAgents.get(channelId) ?? this.discordConfig?.defaultAgentId;
    if (agentId) return `${base}:agent:${agentId}`;
    return base;
  }

  private resolveRunChatType(
    isDM: boolean,
    threadInfo?: { parentId: string; threadId: string },
  ): RunChatType {
    if (threadInfo) return "thread";
    return isDM ? "direct" : "group";
  }

  private resolveActiveAgentId(channelId: string): string | undefined {
    return this.activeAgents.get(channelId) ?? this.discordConfig?.defaultAgentId;
  }

  private async ensureSenderApproved(
    senderId: string,
    displayName: string | undefined,
    onPairingMessage: (message: string) => Promise<void>,
  ): Promise<boolean> {
    if (!this.senderPairingEnabled || !this.senderStore) return true;

    const record = await this.senderStore.getSenderStatus("discord", senderId);
    if (!record) {
      const pending = await this.senderStore.addPendingSender("discord", senderId, displayName);
      await onPairingMessage(
        `Your pairing code is: ${pending.pairingCode}\n\nPlease share this code with the OpenWolf admin to get approved.\nRun: openwolf pairing approve ${pending.pairingCode}`,
      );
      return false;
    }

    if (record.status === "pending") {
      return false;
    }

    return true;
  }

  /** Resolve thread info from a channel, if it is a thread. */
  private getThreadInfo(channel: { isThread(): boolean; id: string; parentId?: string | null }): { parentId: string; threadId: string } | undefined {
    if (channel.isThread() && channel.parentId) {
      return { parentId: channel.parentId, threadId: channel.id };
    }
    return undefined;
  }

  /** Get the effective threading mode, defaulting to "disabled". */
  private get threadingMode(): "auto" | "manual" | "disabled" {
    return this.discordConfig?.threading ?? "disabled";
  }

  private formatSubagentAnnounce(event: Extract<OpenWolfEvent, { type: "subagent_announce" }>): string {
    const label = event.label ?? event.task;
    const status = event.status.toUpperCase();
    const lines = [`[Subagent ${status}] ${label}`, `Session: ${event.childSessionKey}`];
    if (event.modelWarning) {
      lines.push(`Model warning: ${event.modelWarning}`);
    }
    if (event.resultText.trim()) {
      lines.push(event.resultText.trim());
    }
    return lines.join("\n");
  }

  private createSubagentEventHandler(
    send: (text: string) => Promise<void>,
    onEvent?: (event: AgentEvent | OpenWolfEvent) => void,
  ) {
    return (event: AgentEvent | OpenWolfEvent): void => {
      onEvent?.(event);
      if (event.type !== "subagent_announce") return;
      const text = this.formatSubagentAnnounce(event);
      void send(text).catch(() => undefined);
    };
  }

  private buildRegistryModal(entry: RegistryModalTriggerEntry): ModalBuilder {
    const modal = new ModalBuilder().setCustomId(entry.submitCustomId).setTitle(entry.modalTitle);
    for (const field of entry.fields.slice(0, 5)) {
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId(field.id)
            .setLabel(field.label)
            .setStyle(field.style === "paragraph" ? TextInputStyle.Paragraph : TextInputStyle.Short)
            .setRequired(field.required ?? true)
            .setPlaceholder(field.placeholder ?? ""),
        ),
      );
    }
    return modal;
  }

  private async handleRegisteredComponentInteraction(interaction: Interaction): Promise<boolean> {
    if (!this.core) return false;

    if (interaction.isButton()) {
      const entry = this.componentsRegistry.resolve(interaction.customId);
      if (!entry) return false;

      if (entry.kind === "modal_trigger") {
        await interaction.showModal(this.buildRegistryModal(entry));
        return true;
      }

      await interaction.deferReply();
      const prompt = `Clicked \"${entry.label ?? "button"}\"`;
      const result = await this.core.runPrompt({
        sessionKey: entry.sessionKey,
        prompt,
        channel: "discord",
        accountId: this.accountId,
        userId: interaction.user.id,
        agentId: parseAgentFromSessionKey(entry.sessionKey),
        chatType: interaction.channel?.isThread() ? "thread" : interaction.guild ? "group" : "direct",
        onEvent: this.createSubagentEventHandler(async (text) => {
          await interaction.followUp(text);
        }),
      });
      if (result.stopReason === "aborted") {
        await interaction.editReply("(aborted)");
        return true;
      }
      await this.sendInteractionResponse(interaction, result.text, entry.sessionKey);
      return true;
    }

    if (interaction.isStringSelectMenu()) {
      const entry = this.componentsRegistry.resolve(interaction.customId);
      if (!entry || entry.kind !== "select") return false;

      const selected = interaction.values.map((value) => {
        const label = (entry as RegistrySelectEntry).optionLabels[value];
        return label ? `${label} (${value})` : value;
      });
      const selectionLabel = selected.join(", ") || "(none)";
      const prompt = `Selected ${selectionLabel} from \"${entry.label ?? "menu"}\"`;

      await interaction.deferReply();
      const result = await this.core.runPrompt({
        sessionKey: entry.sessionKey,
        prompt,
        channel: "discord",
        accountId: this.accountId,
        userId: interaction.user.id,
        agentId: parseAgentFromSessionKey(entry.sessionKey),
        chatType: interaction.channel?.isThread() ? "thread" : interaction.guild ? "group" : "direct",
        onEvent: this.createSubagentEventHandler(async (text) => {
          await interaction.followUp(text);
        }),
      });
      if (result.stopReason === "aborted") {
        await interaction.editReply("(aborted)");
        return true;
      }
      await this.sendInteractionResponse(interaction, result.text, entry.sessionKey);
      return true;
    }

    if (interaction.isModalSubmit()) {
      const entry = this.componentsRegistry.resolve(interaction.customId);
      if (!entry || entry.kind !== "modal_submit") return false;

      const modalEntry = entry as RegistryModalSubmitEntry;
      const values = modalEntry.fields.map((field) => {
        const value = interaction.fields.getTextInputValue(field.id)?.trim() ?? "";
        return `${field.label}: ${value || "(empty)"}`;
      });
      const prompt = [`Submitted modal \"${modalEntry.modalTitle}\"`, ...values].join("\n");

      await interaction.deferReply();
      const result = await this.core.runPrompt({
        sessionKey: modalEntry.sessionKey,
        prompt,
        channel: "discord",
        accountId: this.accountId,
        userId: interaction.user.id,
        agentId: parseAgentFromSessionKey(modalEntry.sessionKey),
        chatType: interaction.channel?.isThread() ? "thread" : interaction.guild ? "group" : "direct",
        onEvent: this.createSubagentEventHandler(async (text) => {
          await interaction.followUp(text);
        }),
      });
      if (result.stopReason === "aborted") {
        await interaction.editReply("(aborted)");
        return true;
      }
      await this.sendInteractionResponse(interaction, result.text, modalEntry.sessionKey);
      return true;
    }

    return false;
  }

  // ---- Interaction Handling ----

  private async handleInteraction(interaction: Interaction): Promise<void> {
    // BUG-6: Guard against absent channelId in some gateway event payloads.
    if (!interaction.channelId) return;

    const roles = this.getInteractionRoles(interaction);
    const userId = interaction.user.id;

    if (!this.checkAccess(userId, roles)) {
      if (interaction.isRepliable()) {
        await interaction.reply({ content: "You do not have permission to use this bot.", ephemeral: true });
      }
      return;
    }

    const approved = await this.ensureSenderApproved(
      userId,
      interaction.user.username,
      async (message) => {
        if (interaction.isRepliable()) {
          await interaction.reply({ content: message, ephemeral: true });
        }
      },
    );
    if (!approved) return;

    if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
      const handled = await this.handleRegisteredComponentInteraction(interaction);
      if (handled) return;
    }

    if (interaction.isButton()) {
      await this.handleButtonInteraction(interaction);
      return;
    }

    if (interaction.isStringSelectMenu()) {
      await this.handleSelectInteraction(interaction);
      return;
    }

    if (interaction.isModalSubmit()) {
      await this.handleModalSubmit(interaction);
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    const slashInteraction = this.withSlashEphemeralDefaults(interaction);

    switch (slashInteraction.commandName) {
      case "ask":
        await this.handleSlashAsk(slashInteraction);
        break;
      case "agent":
        await this.handleSlashAgent(slashInteraction);
        break;
      case "team":
        await this.handleSlashTeam(slashInteraction);
        break;
      case "status":
        await this.handleSlashStatus(slashInteraction);
        break;
      case "server":
        await this.handleSlashServer(slashInteraction);
        break;
      case "new":
        await this.handleSlashNew(slashInteraction);
        break;
      case "help":
        await slashInteraction.reply(getHelpText("discord"));
        break;
      case "stop":
        await this.handleSlashStop(slashInteraction);
        break;
      case "model":
        await this.handleSlashModel(slashInteraction);
        break;
      case "language":
        await this.handleSlashLanguage(slashInteraction);
        break;
      case "models":
        await this.handleSlashModels(slashInteraction);
        break;
      case "think":
        await this.handleSlashThink(slashInteraction);
        break;
      case "profile":
        await this.handleSlashProfile(slashInteraction);
        break;
      case "use":
        await this.handleSlashUse(slashInteraction);
        break;
      case "health":
        await this.handleSlashHealth(slashInteraction);
        break;
      case "tools":
        await this.handleSlashTools(slashInteraction);
        break;
      case "context":
        await this.handleSlashContext(slashInteraction);
        break;
      case "compact":
        await this.handleSlashCompact(slashInteraction);
        break;
      case "whoami":
        await this.handleSlashWhoami(slashInteraction);
        break;
      case "skills":
        await this.handleSlashSkills(slashInteraction);
        break;
      case "sessions":
        await this.handleSlashSessions(slashInteraction);
        break;
      case "usage":
        await this.handleSlashUsage(slashInteraction);
        break;
      case "uptime":
        await this.handleSlashUptime(slashInteraction);
        break;
      case "agents":
        await this.handleSlashAgents(slashInteraction);
        break;
      case "subagent":
        await this.handleSlashSubagent(slashInteraction);
        break;
    }
  }

  private getInteractionRoles(interaction: Interaction): string[] {
    if (!interaction.member) return [];
    const member = interaction.member;
    if (Array.isArray(member.roles)) {
      return member.roles;
    }
    return [...member.roles.cache.keys()];
  }

  private getSlashEphemeralDefault(): boolean | undefined {
    const preferred = this.discordConfig?.ephemeralDefault;
    if (typeof preferred === "boolean") {
      return preferred;
    }
    const legacy = this.discordConfig?.interactions?.defaultEphemeral;
    return typeof legacy === "boolean" ? legacy : undefined;
  }

  private applySlashEphemeralDefault(payload: unknown, defaultEphemeral: boolean): unknown {
    if (!defaultEphemeral) return payload;
    if (typeof payload === "string") {
      return { content: payload, ephemeral: true };
    }
    if (!payload || typeof payload !== "object") {
      return payload;
    }
    const record = payload as Record<string, unknown>;
    if (record.ephemeral !== undefined) {
      return payload;
    }
    return { ...record, ephemeral: true };
  }

  private withSlashEphemeralDefaults(interaction: ChatInputCommandInteraction): ChatInputCommandInteraction {
    const defaultEphemeral = this.getSlashEphemeralDefault();
    if (defaultEphemeral === undefined) return interaction;

    const apply = (payload: unknown) => this.applySlashEphemeralDefault(payload, defaultEphemeral);
    return new Proxy(interaction, {
      get(target, prop, receiver) {
        if (prop === "reply") {
          return (payload: unknown) => target.reply(apply(payload) as any);
        }
        if (prop === "deferReply") {
          return (payload?: unknown) => {
            const value = payload ?? {};
            return target.deferReply(apply(value) as any);
          };
        }
        if (prop === "followUp") {
          return (payload: unknown) => target.followUp(apply(payload) as any);
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as ChatInputCommandInteraction;
  }

  private resolveInteractionSessionKey(
    interaction: ChatInputCommandInteraction | ModalSubmitInteraction | ButtonInteraction | StringSelectMenuInteraction,
  ): string {
    const channelId = interaction.channelId ?? "unknown";
    const isDM = !interaction.guild;
    const userId = interaction.user.id;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    return this.getEffectiveSessionKey(channelId, isDM, userId, threadInfo);
  }

  private async sessionExists(sessionKey: string): Promise<boolean> {
    if (!this.core) return false;
    const sessions = await this.core.listSessions();
    return sessions.some((session) => session.sessionKey === sessionKey);
  }

  private sanitizeTrustedTopic(topic: string): string {
    const cleaned = topic
      .replaceAll(/\r?\n/g, " ")
      .replaceAll(/[\u0000-\u001F\u007F]/g, " ")
      .replaceAll(/\s+/g, " ")
      .trim();
    if (!cleaned) return "";
    return cleaned.slice(0, 600);
  }

  private async resolveChannelTopic(channel: {
    topic?: string | null;
    parent?: { topic?: string | null } | null;
    parentId?: string | null;
    isThread?: () => boolean;
  }): Promise<string | undefined> {
    if (typeof channel.topic === "string" && channel.topic.trim()) {
      const sanitized = this.sanitizeTrustedTopic(channel.topic);
      return sanitized || undefined;
    }

    if (channel.isThread?.()) {
      if (typeof channel.parent?.topic === "string" && channel.parent.topic.trim()) {
        const sanitized = this.sanitizeTrustedTopic(channel.parent.topic);
        return sanitized || undefined;
      }
      if (channel.parentId && this.client) {
        const parent = await this.client.channels.fetch(channel.parentId).catch(() => null);
        const parentTopic = parent && "topic" in (parent as any) ? (parent as any).topic : undefined;
        if (typeof parentTopic === "string" && parentTopic.trim()) {
          const sanitized = this.sanitizeTrustedTopic(parentTopic);
          return sanitized || undefined;
        }
      }
    }

    return undefined;
  }

  private async maybeInjectTrustedTopicContext(params: {
    prompt: string;
    sessionKey: string;
    channel: {
      topic?: string | null;
      parent?: { topic?: string | null } | null;
      parentId?: string | null;
      isThread?: () => boolean;
    };
  }): Promise<string> {
    const trustedCfg = (this.discordConfig as any)?.trustedMetadata;
    if (trustedCfg?.includeTopicOnNewSession !== true) {
      return params.prompt;
    }
    if (await this.sessionExists(params.sessionKey)) {
      return params.prompt;
    }
    const topic = await this.resolveChannelTopic(params.channel);
    if (!topic) return params.prompt;
    return [
      "[TRUSTED CONTEXT]",
      "Source: Discord channel topic metadata (trusted).",
      `Channel topic: ${topic}`,
      "[/TRUSTED CONTEXT]",
      "",
      params.prompt,
    ].join("\n");
  }

  private async listThreadSubagentRuns(baseSessionKey: string): Promise<SubagentRunRecord[]> {
    if (!this.core) return [];
    const runs = await this.core.getSubagentRegistry().listRuns();
    return runs
      .filter((run) => run.requesterSessionKey.startsWith(baseSessionKey) || run.childSessionKey.startsWith(baseSessionKey))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  private buildAskModal(prompt = ""): ModalBuilder {
    return new ModalBuilder()
      .setCustomId(MODAL_ASK)
      .setTitle("Ask OpenWolf")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("prompt")
            .setLabel("Prompt")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setValue(prompt),
        ),
      );
  }

  private buildTeamRunModal(teamId: string, goal = ""): ModalBuilder {
    return new ModalBuilder()
      .setCustomId(`${MODAL_TEAM_PREFIX}:${teamId}`)
      .setTitle(`Run team ${teamId}`)
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("goal")
            .setLabel("Goal")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setValue(goal),
        ),
      );
  }

  private buildTeamSelectRow(teamEntries: Array<{ id: string; name: string }>): ActionRowBuilder<StringSelectMenuBuilder> {
    const rows = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(COMP_TEAM_SELECT)
        .setPlaceholder("Select active team")
        .addOptions(
          teamEntries.slice(0, 25).map((team) =>
            new StringSelectMenuOptionBuilder().setLabel(team.name).setValue(team.id),
          ),
        ),
    );
    return rows;
  }

  private buildAgentSelectRow(agentEntries: Array<{ id: string; name: string }>): ActionRowBuilder<StringSelectMenuBuilder> {
    const rows = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(COMP_AGENT_SELECT)
        .setPlaceholder("Select active agent")
        .addOptions(
          agentEntries.slice(0, 25).map((agent) =>
            new StringSelectMenuOptionBuilder().setLabel(agent.name).setValue(agent.id),
          ),
        ),
    );
    return rows;
  }

  private async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    const customId = interaction.customId;

    if (customId === COMP_BUTTON_AGENT_CLEAR) {
      const channelId = interaction.channelId;
      this.activeAgents.delete(channelId);
      if (interaction.isRepliable()) {
        await interaction.reply({ content: "Active agent cleared for this channel.", ephemeral: true });
      }
      return;
    }

    if (customId === COMP_BUTTON_TEAM_CLEAR) {
      const channelId = interaction.channelId;
      this.activeTeams.delete(channelId);
      if (interaction.isRepliable()) {
        await interaction.reply({ content: "Active team cleared for this channel.", ephemeral: true });
      }
      return;
    }

    if (customId.startsWith(`${COMP_BUTTON_TEAM_RUN}:`)) {
      const teamId = customId.slice((`${COMP_BUTTON_TEAM_RUN}:`).length);
      if (!teamId) {
        if (interaction.isRepliable()) {
          await interaction.reply({ content: "No team selected for this action.", ephemeral: true });
        }
        return;
      }
      await interaction.showModal(this.buildTeamRunModal(teamId));
      return;
    }

    if (customId === COMP_BUTTON_TEAM_RUN) {
      const channelId = interaction.channelId;
      const activeTeam = this.activeTeams.get(channelId);
      if (!activeTeam) {
        await interaction.reply({ content: "No active team for this channel. Use /team list first.", ephemeral: true });
        return;
      }
      await interaction.showModal(this.buildTeamRunModal(activeTeam));
      return;
    }

    if (customId.startsWith(`${BOT_PREFIX}:`)) {
      // unknown namespaced button
      if (interaction.isRepliable()) {
        await interaction.reply({ content: "Unknown interaction.", ephemeral: true });
      }
      return;
    }
  }

  private async handleSelectInteraction(interaction: StringSelectMenuInteraction): Promise<void> {
    const customId = interaction.customId;
    const channelId = interaction.channelId;
    const selected = interaction.values[0];

    if (!selected) {
      await interaction.reply({ content: "No selection received.", ephemeral: true });
      return;
    }

    if (customId === COMP_AGENT_SELECT) {
      try {
        getAgent(this.cfg!, selected);
      } catch (err) {
        await interaction.reply({ content: err instanceof Error ? err.message : String(err), ephemeral: true });
        return;
      }
      this.activeAgents.set(channelId, selected);
      await interaction.update({
        content: `Active agent set to ${selected}.`,
        components: [],
      });
      return;
    }

    if (customId === COMP_TEAM_SELECT) {
      const team = this.cfg?.teams?.items[selected];
      if (!team) {
        await interaction.reply({ content: `Unknown team: ${selected}`, ephemeral: true });
        return;
      }
      this.activeTeams.set(channelId, selected);
      await interaction.update({
        content: `Active team set to ${selected}.`,
        components: [],
      });
      return;
    }
  }

  private async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    const customId = interaction.customId;
    const customIdParts = customId.split(":");
    const channelId = interaction.channelId ?? "";

    if (customId === MODAL_ASK) {
      const prompt = interaction.fields.getTextInputValue("prompt")?.trim();
      if (!prompt) {
        await interaction.reply({ content: "Prompt is required.", ephemeral: true });
        return;
      }
      const isDM = !interaction.guild;
      const userId = interaction.user.id;
      const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
      const sessionKey = this.getEffectiveSessionKey(channelId, isDM, userId, threadInfo);
      const runPromptText = await this.maybeInjectTrustedTopicContext({
        prompt,
        sessionKey,
        channel: interaction.channel as any,
      });
      await interaction.deferReply();

      try {
        const result = await this.core!.runPrompt({
          sessionKey,
          prompt: runPromptText,
          channel: "discord",
          accountId: this.accountId,
          userId,
          agentId: this.resolveActiveAgentId(channelId),
          chatType: this.resolveRunChatType(isDM, threadInfo),
          onEvent: this.createSubagentEventHandler(async (text) => {
            await interaction.followUp(text);
          }),
        });
        if (result.stopReason === "aborted") {
          await interaction.editReply("(aborted)");
          return;
        }
        await this.sendInteractionResponse(interaction, result.text);
      } catch (err) {
        await interaction.editReply(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    if (customId.startsWith(`${MODAL_TEAM_PREFIX}:`)) {
      const teamId = customIdParts.slice(2).join(":");
      const goal = interaction.fields.getTextInputValue("goal")?.trim();
      if (!goal) {
        await interaction.reply({ content: "Goal is required.", ephemeral: true });
        return;
      }
      if (!teamId) {
        await interaction.reply({ content: "No team context for modal.", ephemeral: true });
        return;
      }
      const isDM = !interaction.guild;
      const userId = interaction.user.id;
      const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
      await interaction.deferReply();
      await this.handleTeamRunById({
        interaction,
        channelId,
        isDM,
        teamId,
        userId,
        threadInfo,
        goal,
      });
      return;
    }

    if (interaction.isRepliable()) {
      await interaction.reply({ content: "Unknown modal submission.", ephemeral: true });
    }
  }

  private async handleTeamRunById(params: {
    interaction: ChatInputCommandInteraction | ModalSubmitInteraction;
    channelId: string;
    isDM: boolean;
    teamId: string;
    userId: string;
    goal: string;
    threadInfo?: { parentId: string; threadId: string };
  }): Promise<void> {
    try {
      const { team } = getTeam(this.cfg!, params.teamId);
      this.activeTeams.set(params.channelId, params.teamId);
      const agentItems = this.cfg!.agents?.items ?? {};
      const orchestrator = new TeamOrchestrator(
        { [params.teamId]: team },
        agentItems,
        async ({ agentId, sessionKey, prompt }) => {
          const result = await this.core!.runPrompt({
            sessionKey,
            prompt,
            channel: "discord",
            accountId: this.accountId,
            userId: params.userId,
            agentId,
            teamId: params.teamId,
            chatType: this.resolveRunChatType(params.isDM, params.threadInfo),
            onEvent: this.createSubagentEventHandler(async (text) => {
              await params.interaction.followUp(text);
            }),
          });
          return result.text;
        },
        resolveTeamSubagentLimits(this.cfg!, team),
      );

      const sk = this.getSessionKey(params.channelId, params.isDM, params.userId, params.threadInfo);
      const result = await orchestrator.runTeam({
        sessionKey: sk,
        teamId: params.teamId,
        goal: params.goal,
      });

      const lines: string[] = [`Team **"${team.name}"** finished in ${result.totalSteps} steps.`];
      for (const r of result.steps) {
        lines.push(`\n--- ${r.agentId} ---\n${r.response}`);
      }

      await this.sendInteractionResponse(params.interaction, lines.join("\n"));
    } catch (err) {
      await this.sendInteractionResponse(
        params.interaction,
        `Error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async handleSlashAsk(interaction: ChatInputCommandInteraction): Promise<void> {
    const prompt = interaction.options.getString("prompt")?.trim();
    const channelId = interaction.channelId;
    const isDM = !interaction.guild;
    const userId = interaction.user.id;
    if (!prompt) {
      await interaction.showModal(this.buildAskModal());
      return;
    }
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    await interaction.deferReply();

    try {
      const sessionKey = this.getEffectiveSessionKey(channelId, isDM, userId, threadInfo);
      const runPromptText = await this.maybeInjectTrustedTopicContext({
        prompt,
        sessionKey,
        channel: interaction.channel as any,
      });
      const result = await this.core!.runPrompt({
        sessionKey,
        prompt: runPromptText,
        channel: "discord",
        accountId: this.accountId,
        userId,
        agentId: this.resolveActiveAgentId(channelId),
        chatType: this.resolveRunChatType(isDM, threadInfo),
        onEvent: this.createSubagentEventHandler(async (text) => {
          await interaction.followUp(text);
        }),
      });

      if (result.stopReason === "aborted") {
        await interaction.editReply("(aborted)");
        return;
      }

      await this.sendInteractionResponse(interaction, result.text);
    } catch (err) {
      await interaction.editReply(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleSlashAgent(interaction: ChatInputCommandInteraction): Promise<void> {
    const sub = interaction.options.getSubcommand();

    if (sub === "list") {
      const items = this.cfg!.agents?.items ?? {};
      const ids = Object.keys(items);
      if (ids.length === 0) {
        await interaction.reply("No agents configured.");
        return;
      }
      const current = this.activeAgents.get(interaction.channelId);
      const lines = ids.map((id) => {
        const agent = items[id];
        const active = id === current ? " \u2713" : "";
        return `\u2022 **${id}** - ${agent.name} [${agent.profile}]${active}`;
      });
      await interaction.reply({
        content: lines.join("\n"),
        components: [
          this.buildAgentSelectRow(ids.map((id) => ({ id, name: `${items[id]?.name ?? id}` }))),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(COMP_BUTTON_AGENT_CLEAR)
              .setLabel("Clear active agent")
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(!current),
          ),
        ],
      });
      return;
    }

    if (sub === "use") {
      const agentId = interaction.options.getString("id")?.trim();
      const channelId = interaction.channelId;

      if (!agentId) {
        this.activeAgents.delete(channelId);
        await interaction.reply("Cleared active agent. Using default session.");
        return;
      }

      try {
        const { agent } = getAgent(this.cfg!, agentId);
        this.activeAgents.set(channelId, agentId);
        await interaction.reply(`Active agent set to: **${agent.name}** (${agentId})`);
      } catch (err) {
        await interaction.reply({
          content: err instanceof Error ? err.message : String(err),
          ephemeral: true,
        });
      }
    }
  }

  private async handleSlashTeam(interaction: ChatInputCommandInteraction): Promise<void> {
    const sub = interaction.options.getSubcommand();

    if (sub === "list") {
      const items = this.cfg!.teams?.items ?? {};
      const ids = Object.keys(items);
      if (ids.length === 0) {
        await interaction.reply("No teams configured.");
        return;
      }
      const current = this.activeTeams.get(interaction.channelId);
      const lines = ids.map((id) => {
        const team = items[id];
        const active = id === current ? " ✓" : "";
        const mode = team.mode ?? "chain";
        return `\u2022 **${id}** - ${team.name} [${mode}] (${team.agents.join(", ")})${active}`;
      });
      await interaction.reply({
        content: lines.join("\n"),
        components: [
          this.buildTeamSelectRow(ids.map((id) => ({ id, name: `${items[id]?.name ?? id}` }))),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(COMP_BUTTON_TEAM_RUN)
              .setLabel("Run selected team")
              .setStyle(ButtonStyle.Primary)
              .setDisabled(!Boolean(current)),
            new ButtonBuilder()
              .setCustomId(COMP_BUTTON_TEAM_CLEAR)
              .setLabel("Clear active team")
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(!Boolean(current)),
          ),
        ],
      });
      return;
    }

    if (sub === "run") {
      const teamId = interaction.options.getString("id")?.trim();
      const goal = interaction.options.getString("goal")?.trim();
      const userId = interaction.user.id;
      const channelId = interaction.channelId;
      const isDM = !interaction.guild;
      const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
      const resolvedTeamId = teamId || this.activeTeams.get(channelId);

      if (!goal) {
        if (!resolvedTeamId) {
          await interaction.reply("No team selected. Use /team run <teamId> <goal> or choose a team in /team list.");
          return;
        }
        await interaction.showModal(this.buildTeamRunModal(resolvedTeamId));
        return;
      }

      if (!resolvedTeamId) {
        await interaction.reply({
          content: "No team selected. Use /team run <teamId> <goal> or choose a team in /team list.",
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply();

      await this.handleTeamRunById({
        interaction,
        channelId,
        isDM,
        teamId: resolvedTeamId,
        userId,
        threadInfo,
        goal,
      });
    }
  }

  private async handleSlashStatus(interaction: ChatInputCommandInteraction): Promise<void> {
    const { buildStatusInfo, formatStatusDiscord } = await import("../core/status.js");
    const isDM = !interaction.guild;
    const agent = this.activeAgents.get(interaction.channelId);
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const chatType = this.resolveRunChatType(isDM, threadInfo);
    const sessionKey = this.getEffectiveSessionKey(
      interaction.channelId,
      isDM,
      interaction.user.id,
      threadInfo,
    );
    const info = await buildStatusInfo({
      core: this.core!,
      cfg: this.cfg!,
      sessionKey,
      activeAgent: agent,
      runtimeMode: chatType,
      channel: "discord",
      accountId: this.accountId,
      chatType,
    });
    await interaction.reply(formatStatusDiscord(info));
  }

  private async handleSlashServer(interaction: ChatInputCommandInteraction): Promise<void> {
    const { buildStatusInfo, formatServerDiscord } = await import("../core/status.js");
    const isDM = !interaction.guild;
    const agent = this.activeAgents.get(interaction.channelId);
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const chatType = this.resolveRunChatType(isDM, threadInfo);
    const sessionKey = this.getEffectiveSessionKey(
      interaction.channelId,
      isDM,
      interaction.user.id,
      threadInfo,
    );
    const info = await buildStatusInfo({
      core: this.core!,
      cfg: this.cfg!,
      sessionKey,
      activeAgent: agent,
      runtimeMode: chatType,
      channel: "discord",
      accountId: this.accountId,
      chatType,
    });
    await interaction.reply(formatServerDiscord(info, this.cfg!));
  }

  private async handleSlashNew(interaction: ChatInputCommandInteraction): Promise<void> {
    const isDM = !interaction.guild;

    // Manual threading: create a thread from /new in a non-thread, non-DM channel
    if (this.threadingMode === "manual" && !isDM && interaction.channel && !interaction.channel.isThread()) {
      const ch = interaction.channel as TextChannel;
      const threadName = `Session ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
      const thread = await ch.threads.create({
        name: threadName,
        autoArchiveDuration: (this.discordConfig?.threadAutoArchiveMinutes ?? 1440) as 60 | 1440 | 4320 | 10080,
      });
      const threadInfo = { parentId: interaction.channelId, threadId: thread.id };
      const sessionKey = this.getSessionKey(interaction.channelId, false, interaction.user.id, threadInfo);
      const entry = await this.core!.reset(sessionKey);
      await interaction.reply(`New session in thread: ${entry.sessionId}`);
      await thread.send("New session started. Continue the conversation here.");
      return;
    }

    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sessionKey = this.getSessionKey(
      interaction.channelId,
      isDM,
      interaction.user.id,
      threadInfo,
    );
    const entry = await this.core!.reset(sessionKey);
    await interaction.reply(`New session: ${entry.sessionId}`);
  }

  private async handleSlashSubagent(interaction: ChatInputCommandInteraction): Promise<void> {
    const sub = interaction.options.getSubcommand();
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    if (!threadInfo) {
      await interaction.reply({
        content: "/subagent is only available in thread channels.",
        ephemeral: true,
      });
      return;
    }

    const baseSessionKey = this.getSessionKey(
      interaction.channelId,
      false,
      interaction.user.id,
      threadInfo,
    );
    const runs = await this.listThreadSubagentRuns(baseSessionKey);

    if (sub === "list") {
      if (runs.length === 0) {
        await interaction.reply("No subagent runs found for this thread.");
        return;
      }
      const focused = this.focusedSubagentSessionByThread.get(threadInfo.threadId);
      const lines = runs.slice(0, 20).map((run) => {
        const marker = focused === run.childSessionKey ? " *focused*" : "";
        const label = run.label?.trim() || run.task?.trim() || "(no label)";
        return `• \`${run.runId}\` [${run.status}] ${label}${marker}`;
      });
      if (runs.length > 20) {
        lines.push(`... and ${runs.length - 20} more`);
      }
      await interaction.reply(lines.join("\n"));
      return;
    }

    if (sub === "focus") {
      const runId = interaction.options.getString("run_id")?.trim();
      if (!runId) {
        this.focusedSubagentSessionByThread.delete(threadInfo.threadId);
        await interaction.reply("Cleared subagent focus for this thread.");
        return;
      }
      const run = runs.find((entry) => entry.runId === runId);
      if (!run) {
        await interaction.reply({
          content: `Run not found in this thread: ${runId}`,
          ephemeral: true,
        });
        return;
      }
      this.focusedSubagentSessionByThread.set(threadInfo.threadId, run.childSessionKey);
      await interaction.reply(`Focused thread on subagent run \`${run.runId}\`.`);
      return;
    }

    await interaction.reply({ content: "Unknown /subagent action.", ephemeral: true });
  }

  // ---- New command handlers ─────────────────────────────────────

  private async handleSlashStop(interaction: ChatInputCommandInteraction): Promise<void> {
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getEffectiveSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    const ok = this.core!.abort(sk);
    await interaction.reply(ok ? "Aborted." : "No active run.");
  }

  private async handleSlashModel(interaction: ChatInputCommandInteraction): Promise<void> {
    const ref = interaction.options.getString("ref")?.trim();
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    if (!ref) {
      const sessions = await this.core!.listSessions();
      const current = sessions.find((s) => s.sessionKey === sk);
      const llm = resolveSessionLlm(this.cfg!, current?.entry ?? {
        sessionId: "discord-model-preview",
        profile: this.cfg!.profiles.default,
        updatedAt: Date.now(),
      });
      await interaction.reply(`Current model: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})`);
      return;
    }
    const parsed = parseModelRef(ref);
    const entry = await this.core!.setModel(sk, parsed);
    const llm = resolveSessionLlm(this.cfg!, entry);
    await interaction.reply(`Model set: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})`);
  }

  private async handleSlashLanguage(interaction: ChatInputCommandInteraction): Promise<void> {
    const value = interaction.options.getString("value")?.trim();
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    const accountLanguage = this.discordConfig?.language;

    if (!value) {
      const sessions = await this.core!.listSessions();
      const current = sessions.find((s) => s.sessionKey === sk);
      const policy = resolveLanguagePolicy({
        accountLanguage,
        sessionEntry: current?.entry,
      });
      await interaction.reply(
        `Language: ${policy.mode}${policy.fixed ? ` (${policy.fixed})` : ""} [${policy.source}]`,
      );
      return;
    }

    const parsed = parseLanguageInput(value);
    try {
      const entry = await this.core!.setLanguage(sk, parsed, { accountLanguage });
      const policy = resolveLanguagePolicy({
        accountLanguage,
        sessionEntry: entry,
      });
      await interaction.reply(
        `Language set: ${policy.mode}${policy.fixed ? ` (${policy.fixed})` : ""} [${policy.source}]`,
      );
    } catch (err) {
      await interaction.reply({
        content: err instanceof Error ? err.message : String(err),
        ephemeral: true,
      });
    }
  }

  private async handleSlashModels(interaction: ChatInputCommandInteraction): Promise<void> {
    const llm = this.cfg!.llm;
    const customModels = this.cfg!.customModels ?? {};
    const lines = [`Default: ${llm.provider}/${llm.model}`];
    for (const [key, val] of Object.entries(customModels)) {
      lines.push(`${key} (${val.api}, ctx: ${val.contextWindow})`);
    }
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashThink(interaction: ChatInputCommandInteraction): Promise<void> {
    const level = interaction.options.getString("level")?.trim();
    const valid = ["off", "minimal", "low", "medium", "high", "xhigh"];
    if (!level || !valid.includes(level)) {
      await interaction.reply(`Usage: /think <${valid.join("|")}>`);
      return;
    }
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    const provider = this.cfg!.llm.provider;
    const model = this.cfg!.llm.model;
    await this.core!.setModel(sk, { provider, model, thinkingLevel: level as any });
    await interaction.reply(`Thinking level: ${level}`);
  }

  private async handleSlashProfile(interaction: ChatInputCommandInteraction): Promise<void> {
    const name = interaction.options.getString("name")?.trim();
    if (!name) {
      await interaction.reply("Usage: /profile <name>");
      return;
    }
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    const entry = await this.core!.setProfile(sk, name);
    await interaction.reply(`Profile set: ${entry.profile}`);
  }

  private async handleSlashUse(interaction: ChatInputCommandInteraction): Promise<void> {
    const agentId = interaction.options.getString("id")?.trim();
    const channelId = interaction.channelId;
    if (!agentId) {
      this.activeAgents.delete(channelId);
      await interaction.reply("Cleared active agent. Using default session.");
      return;
    }
    try {
      const { agent } = getAgent(this.cfg!, agentId);
      this.activeAgents.set(channelId, agentId);
      await interaction.reply(`Active agent set to: **${agent.name}** (${agentId})`);
    } catch (err) {
      await interaction.reply({ content: err instanceof Error ? err.message : String(err), ephemeral: true });
    }
  }

  private async handleSlashAgents(interaction: ChatInputCommandInteraction): Promise<void> {
    const items = this.cfg!.agents?.items ?? {};
    const ids = Object.keys(items);
    if (ids.length === 0) {
      await interaction.reply("No agents configured.");
      return;
    }
    const current = this.activeAgents.get(interaction.channelId);
    const lines = ids.map((id) => {
      const agent = items[id];
      const active = id === current ? " \u2713" : "";
      return `\u2022 **${id}** - ${agent.name} [${agent.profile}]${active}`;
    });
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashHealth(interaction: ChatInputCommandInteraction): Promise<void> {
    const mem = process.memoryUsage();
    const heapMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
    const lines = [
      `Node.js: ${process.version}`,
      `Platform: ${process.platform} ${process.arch}`,
      `Heap: ${heapMb} MB`,
      `PID: ${process.pid}`,
      `Profiles: ${Object.keys(this.cfg!.profiles.items).join(", ")}`,
      `Agents: ${Object.keys(this.cfg!.agents?.items ?? {}).length}`,
      `Teams: ${Object.keys(this.cfg!.teams?.items ?? {}).length}`,
    ];
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashTools(interaction: ChatInputCommandInteraction): Promise<void> {
    const { profile } = getProfile(this.cfg!, undefined);
    const toolFlags = profile.tools;
    const enabled = Object.entries(toolFlags).filter(([, v]) => v).map(([k]) => k);
    const disabled = Object.entries(toolFlags).filter(([, v]) => !v).map(([k]) => k);
    const lines = [`Enabled: ${enabled.join(", ") || "(none)"}`];
    lines.push(`Disabled: ${disabled.join(", ") || "(none)"}`);
    if (profile.skills?.length) {
      lines.push(`Skills: ${profile.skills.join(", ")}`);
    }
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashContext(interaction: ChatInputCommandInteraction): Promise<void> {
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getEffectiveSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    const sessions = await this.core!.listSessions();
    const current = sessions.find((s) => s.sessionKey === sk);
    if (!current) {
      await interaction.reply("No active session.");
      return;
    }
    const e = current.entry;
    const lines = [
      `Session: ${sk}`,
      `Session ID: ${e.sessionId}`,
      `Profile: ${e.profile}`,
      `Model: ${e.llmOverride?.provider ?? this.cfg!.llm.provider}/${e.llmOverride?.model ?? this.cfg!.llm.model}`,
      `Thinking: ${e.llmOverride?.thinkingLevel ?? this.cfg!.llm.thinkingLevel ?? "off"}`,
      `Has summary: ${e.summary ? "yes" : "no"}`,
      `Updated: ${new Date(e.updatedAt).toISOString()}`,
    ];
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashCompact(interaction: ChatInputCommandInteraction): Promise<void> {
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getEffectiveSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    await interaction.deferReply();
    try {
      await this.core!.runPrompt({
        sessionKey: sk,
        prompt: "Summarize our conversation so far in a few bullet points.",
        channel: "discord",
        accountId: this.accountId,
        userId: interaction.user.id,
        agentId: this.resolveActiveAgentId(interaction.channelId),
        chatType: this.resolveRunChatType(isDM, threadInfo),
        onEvent: this.createSubagentEventHandler(async (text) => {
          await interaction.followUp(text);
        }),
      });
      await interaction.editReply("Context compacted.");
    } catch (err) {
      await interaction.editReply(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleSlashWhoami(interaction: ChatInputCommandInteraction): Promise<void> {
    const isDM = !interaction.guild;
    const threadInfo = interaction.channel ? this.getThreadInfo(interaction.channel as any) : undefined;
    const sk = this.getEffectiveSessionKey(interaction.channelId, isDM, interaction.user.id, threadInfo);
    const agent = this.activeAgents.get(interaction.channelId);
    const sessions = await this.core!.listSessions();
    const current = sessions.find((s) => s.sessionKey === sk);
    const { buildStatusInfo } = await import("../core/status.js");
    const chatType = this.resolveRunChatType(isDM, threadInfo);
    const info = await buildStatusInfo({
      core: this.core!,
      cfg: this.cfg!,
      sessionKey: sk,
      activeAgent: agent,
      runtimeMode: chatType,
      channel: "discord",
      accountId: this.accountId,
      chatType,
    });
    const lines = [
      `Session key: ${sk}`,
      `Account: ${this.accountId}`,
      `Agent: ${agent ?? current?.entry.agentId ?? "(none)"}`,
      `Team: ${current?.entry.teamId ?? "(none)"}`,
      `Profile: ${current?.entry.profile ?? this.cfg!.profiles.default}`,
      `Model: ${info.provider}/${info.model} (thinking: ${info.thinkingLevel})`,
      `Language: ${info.language.mode}${info.language.fixed ? ` (${info.language.fixed})` : ""} [${info.language.source ?? "fallback"}]`,
      `Host: ${info.host.hostname ?? "(hidden)"} · ${info.host.platform} ${info.host.release} (${info.host.arch})`,
      `Memory backend: ${info.memory.configuredBackend} -> ${info.memory.activeBackend}${info.memory.fallbackActive ? " (fallback)" : ""}`,
      `User: ${interaction.user.tag} (${interaction.user.id})`,
    ];
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashSkills(interaction: ChatInputCommandInteraction): Promise<void> {
    const skillsRoot = this.cfg!.skills?.root ?? path.join(this.cfg!.workspaceRoot, "skills");
    const skills = await listSkills(skillsRoot);
    if (skills.length === 0) {
      await interaction.reply("No skills found.");
      return;
    }
    const lines = skills.map((s) => {
      const desc = s.manifest?.description ?? "(no description)";
      return `\u2022 ${s.id} \u2014 ${desc}`;
    });
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashSessions(interaction: ChatInputCommandInteraction): Promise<void> {
    const sessions = await this.core!.listSessions();
    if (sessions.length === 0) {
      await interaction.reply("No sessions.");
      return;
    }
    const lines = sessions.slice(0, 20).map((s) => {
      const date = new Date(s.entry.updatedAt).toISOString().slice(0, 16);
      return `${s.sessionKey} [${s.entry.profile}] ${date}`;
    });
    if (sessions.length > 20) {
      lines.push(`... and ${sessions.length - 20} more`);
    }
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashUsage(interaction: ChatInputCommandInteraction): Promise<void> {
    const usageData = await this.core!.getUsageTracker().getUsage();
    const entries = Object.entries(usageData.byModel);
    if (entries.length === 0) {
      await interaction.reply("No usage recorded yet.");
      return;
    }
    const lines: string[] = ["**Token usage:**"];
    for (const [key, m] of entries) {
      const name = key.split("/").pop() ?? key;
      const cost = m.totalCost > 0 ? ` \u00B7 $${m.totalCost.toFixed(4)}` : "";
      lines.push(`  ${name}: ${formatTokenCount(m.inputTokens)} in / ${formatTokenCount(m.outputTokens)} out (${m.requests} reqs${cost})`);
    }
    lines.push(`Compactions: ${usageData.compactionCount}`);
    await interaction.reply(lines.join("\n"));
  }

  private async handleSlashUptime(interaction: ChatInputCommandInteraction): Promise<void> {
    const secs = Math.floor(process.uptime());
    const days = Math.floor(secs / 86400);
    const hours = Math.floor((secs % 86400) / 3600);
    const minutes = Math.floor((secs % 3600) / 60);
    const seconds = secs % 60;
    const parts: string[] = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0) parts.push(`${hours}h`);
    parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    await interaction.reply(`Uptime: ${parts.join(" ")}`);
  }

  // ---- Message Handling (mentions / DMs) ----

  private async handleMessage(message: Message): Promise<void> {
    if (message.author.bot) return;
    if (!this.core) return;

    const isDM = message.channel.type === ChannelType.DM;
    const isInThread = message.channel.isThread();
    const isMention =
      !isDM && this.client?.user && message.mentions.has(this.client.user);

    // In threads, always respond (no mention needed)
    if (!isDM && !isMention && !isInThread) return;

    const userId = message.author.id;
    const roles = message.member
      ? [...message.member.roles.cache.keys()]
      : [];

    if (!this.checkAccess(userId, roles)) return;
    const approved = await this.ensureSenderApproved(
      userId,
      message.author.username,
      async (pairingMessage) => {
        await message.reply(pairingMessage);
      },
    );
    if (!approved) return;

    let text = message.content.trim();

    // Strip bot mention from text
    if (this.client?.user) {
      text = text.replace(new RegExp(`<@!?${this.client.user.id}>`, "g"), "").trim();
    }
    const mediaPrompt = await this.buildMediaPrompt(message, text);
    if (mediaPrompt) {
      text = mediaPrompt;
    }
    if (!text) return;

    const channelId = message.channelId;

    // Determine thread info and where to send the response
    let threadInfo = this.getThreadInfo(message.channel as any);
    let responseCh: TextChannel;

    // Auto-threading: create a thread from the user's message in regular channels
    if (
      this.threadingMode === "auto" &&
      !isDM &&
      !isInThread &&
      typeof (message as any).startThread === "function"
    ) {
      const threadName = text.slice(0, 50) || "Conversation";
      const thread = await message.startThread({
        name: threadName,
        autoArchiveDuration: (this.discordConfig?.threadAutoArchiveMinutes ?? 1440) as 60 | 1440 | 4320 | 10080,
      });
      threadInfo = { parentId: channelId, threadId: thread.id };
      responseCh = thread as unknown as TextChannel;
    } else {
      // Channel must support send/sendTyping
      const ch = message.channel;
      if (!("send" in ch) || typeof ch.send !== "function") return;
      responseCh = ch as TextChannel;
    }

    const sessionKey = this.getEffectiveSessionKey(channelId, isDM, userId, threadInfo);
    const promptText = await this.maybeInjectTrustedTopicContext({
      prompt: text,
      sessionKey,
      channel: message.channel as any,
    });

    // F3: Ack reaction before processing
    const discordAck = this.discordConfig?.ack;
    if (discordAck?.enabled) {
      void message.react(discordAck.emoji ?? "👀").catch(() => undefined);
    }

    const lifecycle = createLifecycleReactionController({
      config: resolveLifecycleReactionsConfig((this.discordConfig as any)?.reactions?.lifecycle),
      react: async (emoji) => {
        await message.react(emoji);
      },
    });
    lifecycle.start();

    const streamCfg = resolveDiscordStreamingConfig(this.discordConfig);
    const canReplyToOriginal = !(this.threadingMode === "auto" && !isInThread && !isDM);
    let streamStateText = "";
    let streamTimer: ReturnType<typeof setTimeout> | undefined;
    let streamQueue: Promise<void> = Promise.resolve();
    let streamSentFirst = false;
    let partialPreviewText = "";
    let partialDraftMessage: Message | undefined;
    let blockEmittedText = "";
    const streamedMessages: Array<{ delete?: () => Promise<unknown>; edit?: (payload: string) => Promise<unknown> }> = [];

    const queueStreamTask = (task: () => Promise<void>): void => {
      streamQueue = streamQueue.then(task, task).catch(() => undefined);
    };

    const trackStreamMessage = (candidate: unknown): void => {
      if (!candidate || typeof candidate !== "object") return;
      if (typeof (candidate as { delete?: unknown }).delete === "function") {
        streamedMessages.push(candidate as any);
      }
    };

    const sendStreamChunk = async (chunk: string, mode: DiscordStreamingMode): Promise<void> => {
      const parts = splitDiscord(chunk || "");
      for (const part of parts) {
        if (!part) continue;
        const shouldReply = canReplyToOriginal
          && (mode === "block"
            ? !streamSentFirst
            : streamCfg.replyToMode === "always" || !streamSentFirst);
        const sent = shouldReply ? await message.reply(part) : await responseCh.send(part);
        trackStreamMessage(sent);
        streamSentFirst = true;
        if (mode === "block") {
          blockEmittedText += part;
        }
      }
    };

    const flushPartialStream = async (force = false): Promise<void> => {
      const raw = streamStateText.trimEnd();
      if (!raw) return;
      const nextPreview = raw.length <= streamCfg.chunkChars
        ? raw
        : `...${raw.slice(-Math.max(1, streamCfg.chunkChars - 3))}`;
      if (!force && nextPreview === partialPreviewText) return;

      if (!partialDraftMessage) {
        const shouldReply = canReplyToOriginal
          && (streamCfg.replyToMode === "always" || !streamSentFirst);
        const sent = shouldReply ? await message.reply(nextPreview) : await responseCh.send(nextPreview);
        trackStreamMessage(sent);
        partialDraftMessage = sent as Message;
        partialPreviewText = nextPreview;
        streamSentFirst = true;
        return;
      }

      if (typeof (partialDraftMessage as any).edit === "function") {
        await (partialDraftMessage as any).edit(nextPreview);
        partialPreviewText = nextPreview;
        return;
      }

      const sent = await responseCh.send(nextPreview);
      trackStreamMessage(sent);
      partialDraftMessage = sent as Message;
      partialPreviewText = nextPreview;
      streamSentFirst = true;
    };

    const flushBlockStream = async (force = false): Promise<void> => {
      const textState = streamStateText;
      if (!textState) return;
      if (!force && textState.length <= blockEmittedText.length) return;
      const remaining = textState.slice(blockEmittedText.length);
      if (!remaining) return;
      for (const segment of splitByChars(remaining, streamCfg.chunkChars)) {
        await sendStreamChunk(segment, "block");
      }
    };

    const flushStreamNow = (force = false): void => {
      if (!streamCfg.enabled || streamCfg.mode === "off") return;
      queueStreamTask(async () => {
        if (streamCfg.mode === "partial") {
          await flushPartialStream(force);
          return;
        }
        await flushBlockStream(force);
      });
    };

    const scheduleStreamFlush = (): void => {
      if (!streamCfg.enabled || streamCfg.mode === "off") return;
      if (streamTimer) return;
      streamTimer = setTimeout(() => {
        streamTimer = undefined;
        flushStreamNow(false);
      }, streamCfg.flushMs);
    };

    const applyStreamingDelta = (incoming: string): void => {
      if (!incoming) return;
      if (!streamStateText) {
        streamStateText = incoming;
      } else if (incoming.startsWith(streamStateText)) {
        streamStateText = incoming;
      } else if (streamStateText.startsWith(incoming) && incoming.length < streamStateText.length) {
        return;
      } else {
        // Delegate providers differ: some emit full snapshots, others emit append-only deltas.
        streamStateText += incoming;
      }
      scheduleStreamFlush();
    };

    const clearStreamedMessages = async (): Promise<void> => {
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = undefined;
      }
      await streamQueue;
      const seen = new Set<unknown>();
      for (const streamed of streamedMessages) {
        if (seen.has(streamed)) continue;
        seen.add(streamed);
        try {
          await streamed.delete?.();
        } catch {
          // ignore cleanup failures
        }
      }
      streamedMessages.length = 0;
      streamSentFirst = false;
      partialPreviewText = "";
      partialDraftMessage = undefined;
      blockEmittedText = "";
      streamStateText = "";
    };

    const finalizeTextStream = async (finalTextRaw: string): Promise<boolean> => {
      if (!streamCfg.enabled || streamCfg.mode === "off") return false;
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = undefined;
      }

      const finalText = finalTextRaw || "(empty)";
      if (streamCfg.mode === "partial") {
        streamStateText = finalText;
        flushStreamNow(true);
        await streamQueue;
        const chunks = splitDiscord(finalText);
        if (chunks.length === 0) return false;
        const first = chunks[0]!;
        if (partialDraftMessage && typeof (partialDraftMessage as any).edit === "function") {
          await (partialDraftMessage as any).edit(first).catch(async () => {
            const sent = await responseCh.send(first);
            trackStreamMessage(sent);
            partialDraftMessage = sent as Message;
            streamSentFirst = true;
          });
        } else {
          const shouldReply = canReplyToOriginal
            && (streamCfg.replyToMode === "always" || !streamSentFirst);
          const sent = shouldReply ? await message.reply(first) : await responseCh.send(first);
          trackStreamMessage(sent);
          streamSentFirst = true;
        }
        for (let i = 1; i < chunks.length; i++) {
          const shouldReply = canReplyToOriginal && streamCfg.replyToMode === "always";
          const sent = shouldReply ? await message.reply(chunks[i]!) : await responseCh.send(chunks[i]!);
          trackStreamMessage(sent);
        }
        return true;
      }

      streamStateText = finalText;
      flushStreamNow(true);
      await streamQueue;
      if (!finalText.startsWith(blockEmittedText)) {
        await clearStreamedMessages();
        return false;
      }
      const remaining = finalText.slice(blockEmittedText.length);
      if (!remaining) {
        return blockEmittedText.length > 0;
      }
      for (const segment of splitByChars(remaining, streamCfg.chunkChars)) {
        await sendStreamChunk(segment, "block");
      }
      return true;
    };

    // Typing indicator with refresh
    const timer = setInterval(() => {
      void responseCh.sendTyping().catch(() => undefined);
    }, 8000);

    try {
      await responseCh.sendTyping();
      const result = await this.core.runPrompt({
        sessionKey,
        prompt: promptText,
        channel: "discord",
        accountId: this.accountId,
        userId,
        agentId: this.resolveActiveAgentId(channelId),
        chatType: this.resolveRunChatType(isDM, threadInfo),
        onEvent: this.createSubagentEventHandler(
          async (announceText) => {
            await responseCh.send(announceText);
          },
          (event) => {
            lifecycle.onEvent(event);
            if (
              streamCfg.enabled &&
              event.type === "message_update" &&
              "assistantMessageEvent" in event &&
              (event as any).assistantMessageEvent?.type === "text_delta"
            ) {
              const rawDelta = (event as any).assistantMessageEvent.delta;
              if (typeof rawDelta === "string") {
                applyStreamingDelta(rawDelta);
              }
            }
          },
        ),
      });

      if (result.stopReason === "aborted") return;
      lifecycle.done();

      const responseText = result.text || "(empty)";
      const parsed = extractDiscordComponentsPayload(responseText);
      if (parsed.error) {
        process.stderr.write(`Discord components payload parse warning: ${parsed.error}\n`);
      }
      const textWithoutPayload = parsed.payload ? parsed.text || parsed.payload.content || "" : responseText;

      // Handle file tags
      const fileTags = extractFileTags(textWithoutPayload);
      if (fileTags.length > 0) {
        if (streamCfg.enabled) {
          await clearStreamedMessages();
        }
        const cleanText = stripFileTags(textWithoutPayload);
        if (parsed.payload) {
          let sentFirst = false;
          const componentChannel = {
            send: async (payload: { content?: string; components?: any[] }) => {
              if (!sentFirst && !(this.threadingMode === "auto" && !isInThread && !isDM)) {
                sentFirst = true;
                return await message.reply(payload as any);
              }
              sentFirst = true;
              return await responseCh.send(payload as any);
            },
          };
          await sendDiscordComponents({
            channel: componentChannel,
            sessionKey,
            payload: parsed.payload,
            registry: this.componentsRegistry,
            fallbackText: cleanText || undefined,
          });
        } else if (cleanText.trim()) {
          const chunks = splitDiscord(cleanText);
          // In auto-thread mode, first message goes to the thread (not reply)
          if (this.threadingMode === "auto" && !isInThread && !isDM) {
            await responseCh.send(chunks[0]!);
          } else {
            await message.reply(chunks[0]!);
          }
          for (let i = 1; i < chunks.length; i++) {
            await responseCh.send(chunks[i]!);
          }
        }
        for (const tag of fileTags) {
          try {
            await fs.access(tag.path);
            const attachment = new AttachmentBuilder(tag.path);
            await responseCh.send({ files: [attachment] });
          } catch {
            await responseCh.send(`Could not send file: ${tag.path}`);
          }
        }
        return;
      }

      if (parsed.payload) {
        if (streamCfg.enabled) {
          await clearStreamedMessages();
        }
        let sentFirst = false;
        const componentChannel = {
          send: async (payload: { content?: string; components?: any[] }) => {
            if (!sentFirst && !(this.threadingMode === "auto" && !isInThread && !isDM)) {
              sentFirst = true;
              return await message.reply(payload as any);
            }
            sentFirst = true;
            return await responseCh.send(payload as any);
          },
        };
        await sendDiscordComponents({
          channel: componentChannel,
          sessionKey,
          payload: parsed.payload,
          registry: this.componentsRegistry,
          fallbackText: textWithoutPayload || undefined,
        });
        return;
      }

      if (await finalizeTextStream(textWithoutPayload)) {
        return;
      }

      // Regular text response
      const chunks = splitDiscord(textWithoutPayload);
      // In auto-thread mode with new thread, send into the thread (not reply to original)
      if (this.threadingMode === "auto" && !isInThread && !isDM) {
        await responseCh.send(chunks[0]!);
      } else {
        await message.reply(chunks[0]!);
      }
      for (let i = 1; i < chunks.length; i++) {
        await responseCh.send(chunks[i]!);
      }
    } catch (err) {
      lifecycle.error();
      if (this.threadingMode === "auto" && !isInThread && !isDM) {
        await responseCh.send(`Error: ${err instanceof Error ? err.message : String(err)}`);
      } else {
        await message.reply(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = undefined;
      }
      await streamQueue;
      await lifecycle.stop();
      clearInterval(timer);
    }
  }

  // ---- Response Helpers ----

  private async sendInteractionResponse(
    interaction:
      | ChatInputCommandInteraction
      | ModalSubmitInteraction
      | ButtonInteraction
      | StringSelectMenuInteraction,
    text: string,
    sessionKeyOverride?: string,
  ): Promise<void> {
    if (!interaction.isRepliable()) return;

    const sendInitialText = async (payload: string): Promise<void> => {
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply(payload);
      } else {
        await interaction.reply(payload);
      }
    };
    const sendInitialPayload = async (payload: {
      content?: string;
      components?: any[];
    }): Promise<{ id?: string }> => {
      if (interaction.replied || interaction.deferred) {
        const msg = await interaction.editReply(payload as any);
        return { id: (msg as any)?.id };
      }
      const reply = await interaction.reply({ ...(payload as any), fetchReply: true } as any);
      return { id: (reply as any)?.id };
    };

    const responseText = text || "(empty)";
    const parsed = extractDiscordComponentsPayload(responseText);
    if (parsed.error) {
      process.stderr.write(`Discord components payload parse warning: ${parsed.error}\n`);
    }
    const textWithoutPayload = parsed.payload ? parsed.text || parsed.payload.content || "" : responseText;

    // Handle file tags
    const fileTags = extractFileTags(textWithoutPayload);
    if (fileTags.length > 0) {
      const cleanText = stripFileTags(textWithoutPayload);
      if (parsed.payload) {
        await sendDiscordComponents({
          channel: { send: sendInitialPayload },
          sessionKey: sessionKeyOverride ?? this.resolveInteractionSessionKey(interaction),
          payload: parsed.payload,
          registry: this.componentsRegistry,
          fallbackText: cleanText || undefined,
        });
      } else if (cleanText.trim()) {
        const chunks = splitDiscord(cleanText);
        await sendInitialText(chunks[0]!);
        for (let i = 1; i < chunks.length; i++) {
          await interaction.followUp(chunks[i]!);
        }
      } else {
        await sendInitialText("(files attached)");
      }
      for (const tag of fileTags) {
        try {
          await fs.access(tag.path);
          const attachment = new AttachmentBuilder(tag.path);
          await interaction.followUp({ files: [attachment] });
        } catch {
          await interaction.followUp(`Could not send file: ${tag.path}`);
        }
      }
      return;
    }

    if (parsed.payload) {
      await sendDiscordComponents({
        channel: { send: sendInitialPayload },
        sessionKey: sessionKeyOverride ?? this.resolveInteractionSessionKey(interaction),
        payload: parsed.payload,
        registry: this.componentsRegistry,
        fallbackText: textWithoutPayload || undefined,
      });
      return;
    }

    // Regular text response
    const chunks = splitDiscord(textWithoutPayload);
    await sendInitialText(chunks[0]!);
    for (let i = 1; i < chunks.length; i++) {
      await interaction.followUp(chunks[i]!);
    }
  }
}

/** Convenience factory matching startGmailChannel / startWhatsAppBot pattern. */
export async function startDiscordBot(params: {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
}): Promise<DiscordBot> {
  const bot = new DiscordBot();
  await bot.start(params);
  return bot;
}

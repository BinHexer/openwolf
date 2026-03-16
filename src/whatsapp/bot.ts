import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig, WhatsAppAccountConfig } from "../core/config.js";
import { getProfile } from "../core/config.js";
import { parseModelRef } from "../core/agent-runner.js";
import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import { WhatsAppApi } from "./api.js";
import { verifyHubChallenge, verifySignature, ReplayDetector } from "./webhook.js";
import { SenderStore } from "../core/sender-pairing.js";
import { extractFileTags, stripFileTags, isLongResponse, guessMimeType } from "../core/file-handler.js";
import { listSkills } from "../core/skills.js";
import { formatTokenCount } from "../core/status.js";
import { getHelpText, getCommandDefs } from "../core/commands.js";
import type { WhatsAppWebhookPayload, InboundMessage } from "./types.js";
import { createWhatsAppApprovalAdapter, type WhatsAppApprovalAdapter } from "./whatsapp-approval-adapter.js";
import { resolveSessionLlm } from "../core/runtime-facts.js";
import { parseLanguageInput, resolveLanguagePolicy } from "../core/language-policy.js";
import { resolveWhatsAppAccounts } from "../core/channel-accounts.js";

type WhatsAppConfig = WhatsAppAccountConfig;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseQuery(url: string): Record<string, string> {
  const idx = url.indexOf("?");
  if (idx === -1) return {};
  const params = new URLSearchParams(url.slice(idx + 1));
  const result: Record<string, string> = {};
  for (const [key, value] of params) {
    result[key] = value;
  }
  return result;
}

const MEDIA_TYPES = new Set(["image", "document", "audio", "video", "sticker"]);

export function mimeToExtension(mime: string): string {
  const map: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "audio/ogg": ".ogg",
    "audio/mpeg": ".mp3",
    "audio/aac": ".aac",
    "video/mp4": ".mp4",
    "video/3gpp": ".3gp",
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  };
  return map[mime] ?? "";
}

function splitWhatsApp(text: string, maxLen = 4096): string[] {
  const out: string[] = [];
  let buf = text.trim();
  while (buf.length > maxLen) {
    const slice = buf.slice(0, maxLen);
    const cut = Math.max(slice.lastIndexOf("\n\n"), slice.lastIndexOf("\n"), slice.lastIndexOf(". "));
    const idx = cut > 500 ? cut : maxLen;
    out.push(buf.slice(0, idx).trim());
    buf = buf.slice(idx).trim();
  }
  if (buf) out.push(buf);
  return out.length > 0 ? out : ["(empty)"];
}

export class WhatsAppBot implements ChannelAdapter {
  readonly id = "whatsapp";
  readonly name = "WhatsApp Business";
  private server: http.Server | null = null;
  private api: WhatsAppApi;
  private core: OpenWolfCore | null = null;
  private senderStore: SenderStore;
  private replayDetector = new ReplayDetector();
  private config: WhatsAppConfig;
  private cfg: OpenWolfConfig | null = null;
  private workspaceRoot: string;
  private senderPairingEnabled = false;
  private approvalAdapter: WhatsAppApprovalAdapter | null = null;
  private readonly accountId: string;

  constructor(
    config: WhatsAppConfig,
    senderStorePath: string,
    workspaceRoot: string,
    options?: { accountId?: string },
  ) {
    this.config = config;
    this.workspaceRoot = workspaceRoot;
    this.api = new WhatsAppApi(config.phoneNumberId, config.accessToken);
    this.senderStore = new SenderStore(senderStorePath);
    this.accountId = options?.accountId?.trim() || "default";
  }

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    this.core = params.core;
    this.cfg = params.cfg;
    this.senderPairingEnabled = params.cfg.senderPairing?.enabled ?? false;

    // Register approval adapter for exec approval gates.
    this.approvalAdapter = createWhatsAppApprovalAdapter(this.api);
    params.core.registerApprovalAdapter("whatsapp", this.approvalAdapter);
    const port = this.config.webhookPort ?? 3000;

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        process.stderr.write(`WhatsApp webhook error: ${err instanceof Error ? err.message : String(err)}\n`);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal_error" }));
        }
      });
    });

    return new Promise<void>((resolve) => {
      this.server!.listen(port, () => {
        process.stdout.write(`WhatsApp webhook listening on port ${port}\n`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.server) {
      return new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
        this.server = null;
      });
    }
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    const chunks = splitWhatsApp(text);
    for (const chunk of chunks) {
      await this.api.sendText(target.recipientId, chunk);
    }
  }

  async sendFile(target: ChannelTarget, filePath: string, mimeType: string): Promise<void> {
    const buffer = await fs.readFile(filePath);
    const filename = path.basename(filePath);
    const mediaId = await this.api.uploadMedia(buffer, mimeType, filename);

    const mediaType = mimeType.startsWith("image/")
      ? "image" as const
      : mimeType.startsWith("audio/")
        ? "audio" as const
        : mimeType.startsWith("video/")
          ? "video" as const
          : "document" as const;

    await this.api.sendMedia(target.recipientId, mediaType, mediaId);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    // GET: Webhook verification (hub challenge)
    if (method === "GET") {
      const query = parseQuery(url);
      const challenge = verifyHubChallenge(query, this.config.verifyToken);
      if (challenge) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(challenge);
        return;
      }
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "verification_failed" }));
      return;
    }

    // POST: Incoming webhook events
    if (method === "POST") {
      const body = await readBody(req);

      // Verify signature
      const signature =
        (req.headers["x-hub-signature-256"] as string | undefined) ??
        (req.headers["x-hub-signature"] as string | undefined);

      if (!verifySignature(body, signature, this.config.appSecret)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_signature" }));
        return;
      }

      // Replay detection
      const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
      if (this.replayDetector.isDuplicate(signature ?? "", bodyHash)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "duplicate_ignored" }));
        return;
      }

      // Always respond 200 quickly to Meta (they retry on non-2xx)
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));

      // Parse and handle payload asynchronously
      let payload: WhatsAppWebhookPayload;
      try {
        payload = JSON.parse(body) as WhatsAppWebhookPayload;
      } catch {
        return;
      }

      if (payload.object !== "whatsapp_business_account") {
        return;
      }

      for (const entry of payload.entry) {
        for (const change of entry.changes) {
          if (change.field !== "messages") continue;
          const messages = change.value.messages;
          if (!messages) continue;
          for (const msg of messages) {
            void this.handleInboundMessage(msg).catch((err) => {
              process.stderr.write(
                `WhatsApp message handler error: ${err instanceof Error ? err.message : String(err)}\n`,
              );
            });
          }
        }
      }
      return;
    }

    // Other methods
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
  }

  private getMediaId(msg: InboundMessage): string | undefined {
    switch (msg.type) {
      case "image":
        return msg.image?.id;
      case "document":
        return msg.document?.id;
      case "audio":
        return msg.audio?.id;
      case "video":
        return msg.video?.id;
      case "sticker":
        return msg.sticker?.id;
      default:
        return undefined;
    }
  }

  private getMediaCaption(msg: InboundMessage): string | undefined {
    switch (msg.type) {
      case "image":
        return msg.image?.caption;
      case "document":
        return msg.document?.caption;
      case "video":
        return msg.video?.caption;
      default:
        return undefined;
    }
  }

  private async downloadAndSaveMedia(msg: InboundMessage): Promise<string> {
    const mediaId = this.getMediaId(msg);
    if (!mediaId) {
      throw new Error("No media ID found in message");
    }

    const { url, mimeType } = await this.api.getMediaUrl(mediaId);
    const buffer = await this.api.downloadMedia(url);

    const ext = mimeToExtension(mimeType);
    const mediaDir = path.join(this.workspaceRoot, ".openwolf", "media");
    await fs.mkdir(mediaDir, { recursive: true });

    const filename = `${msg.type}_${msg.id}${ext}`;
    const filePath = path.join(mediaDir, filename);
    await fs.writeFile(filePath, buffer);

    return filePath;
  }

  private async handleInboundMessage(msg: InboundMessage): Promise<void> {
    if (!this.core) return;
    const senderId = msg.from;

    // Intercept approval button replies before any other processing.
    if (msg.type === "interactive" && msg.interactive?.button_reply) {
      const buttonId = msg.interactive.button_reply.id;
      if (this.approvalAdapter?.handleButtonReply(buttonId, senderId)) {
        return;
      }
    }

    if (this.senderPairingEnabled) {
      const record = await this.senderStore.getSenderStatus("whatsapp", senderId);

      if (!record) {
        const pending = await this.senderStore.addPendingSender("whatsapp", senderId);
        await this.api.sendText(
          senderId,
          `Your pairing code is: ${pending.pairingCode}\n\nPlease share this code with the OpenWolf admin to get approved.\nRun: openwolf pairing approve ${pending.pairingCode}`,
        );
        return;
      }

      if (record.status === "pending") {
        return;
      }
    }

    let text: string;

    // Handle media messages: download and save to disk
    if (MEDIA_TYPES.has(msg.type)) {
      try {
        const filePath = await this.downloadAndSaveMedia(msg);
        const caption = this.getMediaCaption(msg);
        text = caption
          ? `User sent [${msg.type}]: ${filePath}\nCaption: ${caption}`
          : `User sent [${msg.type}]: ${filePath}`;
      } catch (err) {
        text = `User sent [${msg.type}] (download failed: ${err instanceof Error ? err.message : String(err)})`;
      }
    } else {
      text = this.extractText(msg);
      if (!text) return;
    }

    const sessionKey = `wa:${this.accountId}:${msg.from}`;

    // Mark as read
    void this.api.markAsRead(msg.id).catch(() => undefined);

    // F3: Per-channel ack reaction
    const ackCfg = this.config.ack;
    if (ackCfg?.enabled) {
      void this.api.sendReaction(msg.from, msg.id, ackCfg.emoji ?? "👀").catch(() => undefined);
    }

    // Handle slash commands
    if (text.startsWith("/")) {
      const handled = await this.handleWhatsAppCommand(text, msg.from, sessionKey, senderId);
      if (handled) return;
    }

    try {
      const result = await this.core.runPrompt({
        sessionKey,
        prompt: text,
        channel: "whatsapp",
        accountId: this.accountId,
        userId: senderId,
        chatType: "direct",
      });

      if (result.stopReason === "aborted") return;

      let responseText = result.text || "(empty)";

      // Handle file tags in response
      const fileTags = extractFileTags(responseText);
      if (fileTags.length > 0) {
        const target: ChannelTarget = {
          channel: "whatsapp",
          recipientId: msg.from,
        };

        const cleanText = stripFileTags(responseText);
        if (cleanText.trim()) {
          await this.sendMessage(target, cleanText);
        }

        for (const tag of fileTags) {
          try {
            const mime = guessMimeType(tag.path);
            await this.sendFile(target, tag.path, mime);
          } catch (fileErr) {
            await this.api.sendText(
              msg.from,
              `Failed to send file: ${tag.path} (${fileErr instanceof Error ? fileErr.message : String(fileErr)})`,
            );
          }
        }
        return;
      }

      // Regular text response
      const chunks = splitWhatsApp(responseText);
      for (const chunk of chunks) {
        await this.api.sendText(msg.from, chunk);
      }
    } catch (err) {
      await this.api.sendText(
        msg.from,
        `Error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Handle slash commands in WhatsApp. Returns true if the command was handled.
   */
  private async handleWhatsAppCommand(
    text: string,
    recipientPhone: string,
    sessionKey: string,
    senderId: string,
  ): Promise<boolean> {
    if (!this.core || !this.cfg) return false;
    const [rawCmd, ...rest] = text.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const arg = rest.join(" ").trim();
    const reply = async (msg: string) => {
      await this.api.sendText(recipientPhone, msg);
    };

    // Verify it's a known command
    const knownCommands = new Set(getCommandDefs("whatsapp").map((c) => `/${c.name}`));
    if (!knownCommands.has(cmd)) return false;

    switch (cmd) {
      case "/help":
        await reply(getHelpText("whatsapp"));
        return true;
      case "/new": {
        const entry = await this.core.reset(sessionKey);
        await reply(`Session reset. New session: ${entry.sessionId}`);
        return true;
      }
      case "/stop": {
        const ok = this.core.abort(sessionKey);
        await reply(ok ? "Aborted." : "No active run.");
        return true;
      }
      case "/status": {
        const { buildStatusInfo, formatStatusCli } = await import("../core/status.js");
        const info = await buildStatusInfo({
          core: this.core,
          cfg: this.cfg,
          sessionKey,
          runtimeMode: "direct",
          channel: "whatsapp",
          accountId: this.accountId,
          chatType: "direct",
        });
        await reply(formatStatusCli(info));
        return true;
      }
      case "/server": {
        const { buildStatusInfo, formatServerCli } = await import("../core/status.js");
        const info = await buildStatusInfo({
          core: this.core,
          cfg: this.cfg,
          sessionKey,
          runtimeMode: "direct",
          channel: "whatsapp",
          accountId: this.accountId,
          chatType: "direct",
        });
        await reply(formatServerCli(info, this.cfg));
        return true;
      }
      case "/health": {
        const mem = process.memoryUsage();
        await reply([
          `Node.js: ${process.version}`,
          `Heap: ${(mem.heapUsed / 1024 / 1024).toFixed(1)} MB`,
          `PID: ${process.pid}`,
          `Agents: ${Object.keys(this.cfg.agents?.items ?? {}).length}`,
        ].join("\n"));
        return true;
      }
      case "/model": {
        if (!arg) {
          const sessions = await this.core.listSessions();
          const current = sessions.find((s) => s.sessionKey === sessionKey);
          const llm = resolveSessionLlm(this.cfg, current?.entry ?? {
            sessionId: "whatsapp-model-preview",
            profile: this.cfg.profiles.default,
            updatedAt: Date.now(),
          });
          await reply(`Current model: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})`);
        } else {
          const ref = parseModelRef(arg);
          const entry = await this.core.setModel(sessionKey, ref);
          const llm = resolveSessionLlm(this.cfg, entry);
          await reply(`Model set: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})`);
        }
        return true;
      }
      case "/language": {
        const accountLanguage = this.config.language;
        if (!arg) {
          const sessions = await this.core.listSessions();
          const current = sessions.find((s) => s.sessionKey === sessionKey);
          const policy = resolveLanguagePolicy({
            accountLanguage,
            sessionEntry: current?.entry,
          });
          await reply(`Language: ${policy.mode}${policy.fixed ? ` (${policy.fixed})` : ""} [${policy.source}]`);
          return true;
        }
        const parsed = parseLanguageInput(arg);
        try {
          const entry = await this.core.setLanguage(sessionKey, parsed, { accountLanguage });
          const policy = resolveLanguagePolicy({
            accountLanguage,
            sessionEntry: entry,
          });
          await reply(`Language set: ${policy.mode}${policy.fixed ? ` (${policy.fixed})` : ""} [${policy.source}]`);
        } catch (err) {
          await reply(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/models": {
        const llm = this.cfg.llm;
        const customModels = this.cfg.customModels ?? {};
        const lines = [`Default: ${llm.provider}/${llm.model}`];
        for (const [key, val] of Object.entries(customModels)) {
          lines.push(`${key} (${val.api}, ctx: ${val.contextWindow})`);
        }
        await reply(lines.join("\n"));
        return true;
      }
      case "/think": {
        const valid = ["off", "minimal", "low", "medium", "high", "xhigh"];
        if (!arg || !valid.includes(arg)) {
          await reply(`Usage: /think <${valid.join("|")}>`);
        } else {
          await this.core.setModel(sessionKey, {
            provider: this.cfg.llm.provider,
            model: this.cfg.llm.model,
            thinkingLevel: arg as any,
          });
          await reply(`Thinking level: ${arg}`);
        }
        return true;
      }
      case "/profile": {
        if (!arg) {
          await reply("Usage: /profile <name>");
        } else {
          const entry = await this.core.setProfile(sessionKey, arg);
          await reply(`Profile set: ${entry.profile}`);
        }
        return true;
      }
      case "/agents": {
        const items = this.cfg.agents?.items ?? {};
        const ids = Object.keys(items);
        if (ids.length === 0) {
          await reply("No agents configured.");
        } else {
          const lines = ids.map((id) => `- ${id}: ${items[id].name} [${items[id].profile}]`);
          await reply(lines.join("\n"));
        }
        return true;
      }
      case "/use":
        await reply("Agent switching is managed via session keys in WhatsApp.");
        return true;
      case "/team":
        await reply("Team workflows require Telegram or Discord for interactive UI.");
        return true;
      case "/tools": {
        const { profile } = getProfile(this.cfg, undefined);
        const enabled = Object.entries(profile.tools).filter(([, v]) => v).map(([k]) => k);
        await reply(`Enabled tools: ${enabled.join(", ") || "(none)"}`);
        return true;
      }
      case "/context": {
        const sessions = await this.core.listSessions();
        const current = sessions.find((s) => s.sessionKey === sessionKey);
        if (!current) {
          await reply("No active session.");
        } else {
          const e = current.entry;
          await reply([
            `Session: ${sessionKey}`,
            `Profile: ${e.profile}`,
            `Model: ${e.llmOverride?.provider ?? this.cfg.llm.provider}/${e.llmOverride?.model ?? this.cfg.llm.model}`,
            `Summary: ${e.summary ? "yes" : "no"}`,
          ].join("\n"));
        }
        return true;
      }
      case "/compact":
        await reply("Compacting context...");
        try {
          await this.core.runPrompt({
            sessionKey,
            prompt: "Summarize our conversation so far in a few bullet points.",
            channel: "whatsapp",
            accountId: this.accountId,
            userId: senderId,
            chatType: "direct",
          });
          await reply("Context compacted.");
        } catch (err) {
          await reply(`Error: ${err instanceof Error ? err.message : String(err)}`);
        }
        return true;
      case "/whoami":
        {
          const sessions = await this.core.listSessions();
          const current = sessions.find((s) => s.sessionKey === sessionKey);
          const { buildStatusInfo } = await import("../core/status.js");
          const info = await buildStatusInfo({
            core: this.core,
            cfg: this.cfg,
            sessionKey,
            runtimeMode: "direct",
            channel: "whatsapp",
            accountId: this.accountId,
            chatType: "direct",
          });
          await reply([
            `Session: ${sessionKey}`,
            `Account: ${this.accountId}`,
            `Agent: ${current?.entry.agentId ?? "(none)"}`,
            `Team: ${current?.entry.teamId ?? "(none)"}`,
            `Profile: ${current?.entry.profile ?? this.cfg.profiles.default}`,
            `Model: ${info.provider}/${info.model} (thinking: ${info.thinkingLevel})`,
            `Language: ${info.language.mode}${info.language.fixed ? ` (${info.language.fixed})` : ""} [${info.language.source ?? "fallback"}]`,
            `Host: ${info.host.hostname ?? "(hidden)"} · ${info.host.platform} ${info.host.release} (${info.host.arch})`,
            `Memory backend: ${info.memory.configuredBackend} -> ${info.memory.activeBackend}${info.memory.fallbackActive ? " (fallback)" : ""}`,
            `Phone: ${senderId}`,
          ].join("\n"));
        }
        return true;
      case "/skills": {
        const skillsRoot = this.cfg.skills?.root ?? path.join(this.cfg.workspaceRoot, "skills");
        const skills = await listSkills(skillsRoot);
        if (skills.length === 0) {
          await reply("No skills found.");
        } else {
          const lines = skills.map((s) => `- ${s.id}: ${s.manifest?.description ?? "(no description)"}`);
          await reply(lines.join("\n"));
        }
        return true;
      }
      case "/usage": {
        const usageData = await this.core.getUsageTracker().getUsage();
        const entries = Object.entries(usageData.byModel);
        if (entries.length === 0) {
          await reply("No usage recorded yet.");
        } else {
          const lines = entries.map(([key, m]) => {
            const name = key.split("/").pop() ?? key;
            const cost = m.totalCost > 0 ? ` · $${m.totalCost.toFixed(4)}` : "";
            return `${name}: ${formatTokenCount(m.inputTokens)} in / ${formatTokenCount(m.outputTokens)} out (${m.requests} reqs${cost})`;
          });
          await reply(lines.join("\n"));
        }
        return true;
      }
      case "/uptime": {
        const secs = Math.floor(process.uptime());
        const days = Math.floor(secs / 86400);
        const hours = Math.floor((secs % 86400) / 3600);
        const mins = Math.floor((secs % 3600) / 60);
        const s = secs % 60;
        const parts: string[] = [];
        if (days > 0) parts.push(`${days}d`);
        if (hours > 0) parts.push(`${hours}h`);
        parts.push(`${mins}m`);
        parts.push(`${s}s`);
        await reply(`Uptime: ${parts.join(" ")}`);
        return true;
      }
      default:
        return false;
    }
  }

  private extractText(msg: InboundMessage): string {
    switch (msg.type) {
      case "text":
        return msg.text?.body ?? "";
      case "image":
        return msg.image?.caption ?? "[Image received]";
      case "document":
        return msg.document?.caption ?? `[Document: ${msg.document?.filename ?? "unknown"}]`;
      case "audio":
        return "[Audio message received]";
      case "video":
        return msg.video?.caption ?? "[Video received]";
      case "sticker":
        return "[Sticker received]";
      case "location": {
        const loc = msg.location;
        if (!loc) return "[Location received]";
        const parts = [`[Location: ${loc.latitude}, ${loc.longitude}`];
        if (loc.name) parts.push(` - ${loc.name}`);
        if (loc.address) parts.push(` (${loc.address})`);
        parts.push("]");
        return parts.join("");
      }
      case "contacts": {
        const contacts = msg.contacts;
        if (!contacts?.length) return "[Contacts received]";
        const names = contacts.map((c) => c.name.formatted_name).join(", ");
        return `[Contacts: ${names}]`;
      }
      case "interactive": {
        const interactive = msg.interactive;
        if (interactive?.button_reply) return interactive.button_reply.title;
        if (interactive?.list_reply) return interactive.list_reply.title;
        return "[Interactive response]";
      }
      case "button":
        return msg.button?.text ?? "[Button press]";
      case "reaction":
        return msg.reaction ? `[Reaction: ${msg.reaction.emoji} to ${msg.reaction.message_id}]` : "[Reaction]";
      default:
        return `[${msg.type} message received]`;
    }
  }
}

export async function startWhatsAppBot(params: {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
}): Promise<WhatsAppBot> {
  const accounts = resolveWhatsAppAccounts(params.cfg);
  const primary = accounts.find((entry) => entry.isDefault) ?? accounts[0];
  if (!primary) {
    throw new Error("WhatsApp config missing. Add channels.whatsapp or channels.whatsapp.accounts to config.");
  }

  const senderStorePath = path.join(
    params.cfg.workspaceRoot,
    ".openwolf",
    `whatsapp-senders-${primary.id}.json`,
  );
  await fs.mkdir(path.dirname(senderStorePath), { recursive: true });

  const bot = new WhatsAppBot(primary.account, senderStorePath, params.cfg.workspaceRoot, {
    accountId: primary.id,
  });
  await bot.start(params);
  return bot;
}

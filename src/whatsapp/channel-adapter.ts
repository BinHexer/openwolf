import fs from "node:fs/promises";
import path from "node:path";
import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import { resolveWhatsAppAccounts } from "../core/channel-accounts.js";
import { WhatsAppBot } from "./bot.js";

export class WhatsAppChannelAdapter implements ChannelAdapter {
  readonly id = "whatsapp";
  readonly name = "WhatsApp Business";

  private bots = new Map<string, WhatsAppBot>();
  private defaultAccountId = "default";

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const accounts = resolveWhatsAppAccounts(params.cfg);
    if (accounts.length === 0) {
      throw new Error("No WhatsApp accounts configured.");
    }

    this.defaultAccountId = accounts.find((entry) => entry.isDefault)?.id ?? accounts[0]!.id;

    for (const entry of accounts) {
      const senderStorePath = path.join(
        params.cfg.workspaceRoot,
        ".openwolf",
        `whatsapp-senders-${entry.id}.json`,
      );
      await fs.mkdir(path.dirname(senderStorePath), { recursive: true });
      const bot = new WhatsAppBot(entry.account, senderStorePath, params.cfg.workspaceRoot, {
        accountId: entry.id,
      });
      await bot.start(params);
      this.bots.set(entry.id, bot);
    }
  }

  async stop(): Promise<void> {
    const stops: Array<Promise<void>> = [];
    for (const bot of this.bots.values()) {
      stops.push(bot.stop().catch(() => undefined));
    }
    await Promise.all(stops);
    this.bots.clear();
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    const accountId = target.accountId?.trim() || this.defaultAccountId;
    const bot = this.bots.get(accountId);
    if (!bot) {
      throw new Error(`WhatsApp account not started: ${accountId}`);
    }
    await bot.sendMessage(target, text);
  }

  async sendFile(target: ChannelTarget, filePath: string, mimeType: string): Promise<void> {
    const accountId = target.accountId?.trim() || this.defaultAccountId;
    const bot = this.bots.get(accountId);
    if (!bot?.sendFile) {
      throw new Error(`WhatsApp account not started: ${accountId}`);
    }
    await bot.sendFile(target, filePath, mimeType);
  }
}

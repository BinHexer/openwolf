import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import { resolveDiscordAccounts } from "../core/channel-accounts.js";
import { DiscordBot } from "./bot.js";

export class DiscordChannelAdapter implements ChannelAdapter {
  readonly id = "discord";
  readonly name = "Discord";

  private bots = new Map<string, DiscordBot>();
  private defaultAccountId = "default";

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const accounts = resolveDiscordAccounts(params.cfg);
    if (accounts.length === 0) {
      throw new Error("No Discord accounts configured.");
    }

    this.defaultAccountId = accounts.find((entry) => entry.isDefault)?.id ?? accounts[0]!.id;
    for (const entry of accounts) {
      const bot = new DiscordBot({ accountId: entry.id, account: entry.account });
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
      throw new Error(`Discord account not started: ${accountId}`);
    }
    await bot.sendMessage(target, text);
  }

  async sendFile(target: ChannelTarget, filePath: string, mimeType: string): Promise<void> {
    const accountId = target.accountId?.trim() || this.defaultAccountId;
    const bot = this.bots.get(accountId);
    if (!bot?.sendFile) {
      throw new Error(`Discord account not started: ${accountId}`);
    }
    await bot.sendFile(target, filePath, mimeType);
  }
}

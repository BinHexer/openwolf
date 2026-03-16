import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import type { TelegramBotRuntime } from "./bot.js";
import { resolveTelegramAccounts } from "../core/channel-accounts.js";

export class TelegramChannelAdapter implements ChannelAdapter {
  readonly id = "telegram";
  readonly name = "Telegram";
  private runtimes = new Map<string, TelegramBotRuntime>();
  private defaultAccountId = "default";

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const { startTelegramBot } = await import("./bot.js");
    const accounts = resolveTelegramAccounts(params.cfg);
    if (accounts.length === 0) {
      throw new Error("No Telegram accounts configured.");
    }
    this.defaultAccountId = accounts.find((entry) => entry.isDefault)?.id ?? accounts[0]!.id;
    for (const entry of accounts) {
      const runtime: TelegramBotRuntime = await startTelegramBot({
        ...params,
        accountId: entry.id,
        account: entry.account,
      });
      this.runtimes.set(entry.id, runtime);
    }
  }

  async stop(): Promise<void> {
    const stops: Array<Promise<void>> = [];
    for (const runtime of this.runtimes.values()) {
      stops.push(runtime.stop().catch(() => undefined));
    }
    await Promise.all(stops);
    this.runtimes.clear();
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    const accountId = target.accountId?.trim() || this.defaultAccountId;
    const runtime = this.runtimes.get(accountId);
    if (!runtime) throw new Error(`Telegram bot account not started: ${accountId}`);
    await runtime.bot.api.sendMessage(Number(target.recipientId), text);
  }
}

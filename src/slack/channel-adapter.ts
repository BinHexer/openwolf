import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import { resolveSlackAccounts } from "../core/channel-accounts.js";
import { SlackRuntime } from "./runtime.js";

export class SlackChannelAdapter implements ChannelAdapter {
  readonly id = "slack";
  readonly name = "Slack";

  private runtimes = new Map<string, SlackRuntime>();
  private defaultAccountId = "default";

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const accounts = resolveSlackAccounts(params.cfg);
    if (accounts.length === 0) {
      throw new Error("No Slack accounts configured.");
    }

    this.defaultAccountId = accounts.find((entry) => entry.isDefault)?.id ?? accounts[0]!.id;
    for (const entry of accounts) {
      const runtime = new SlackRuntime({
        accountId: entry.id,
        account: entry.account,
      });
      await runtime.start(params);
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
    const runtime = this.pickRuntime(target.accountId);
    await runtime.sendMessage(target, text);
  }

  async editMessage(target: ChannelTarget, messageTs: string, text: string): Promise<void> {
    const runtime = this.pickRuntime(target.accountId);
    await runtime.editMessage(target, messageTs, text);
  }

  async deleteMessage(target: ChannelTarget, messageTs: string): Promise<void> {
    const runtime = this.pickRuntime(target.accountId);
    await runtime.deleteMessage(target, messageTs);
  }

  private pickRuntime(accountId?: string): SlackRuntime {
    const picked = accountId?.trim() || this.defaultAccountId;
    const runtime = this.runtimes.get(picked);
    if (!runtime) {
      throw new Error(`Slack account not started: ${picked}`);
    }
    return runtime;
  }
}

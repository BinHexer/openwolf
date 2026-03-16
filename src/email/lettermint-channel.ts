import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import { enforceOutboundRecipient, type OutboundPolicy } from "../core/outbound-policy.js";

export class LettermintChannel implements ChannelAdapter {
  readonly id = "lettermint";
  readonly name = "Lettermint Email API";

  private apiToken: string | undefined;
  private apiBaseUrl: string | undefined;
  private fromAddress: string | undefined;
  private outboundPolicy: OutboundPolicy | undefined;

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const lm = params.cfg.lettermint;
    if (!lm?.enabled) throw new Error("Lettermint channel not enabled in config.");
    if (!lm.apiToken?.trim()) throw new Error("Missing lettermint.apiToken in config.");
    if (!lm.fromAddress?.trim()) throw new Error("Missing lettermint.fromAddress in config.");

    this.apiToken = lm.apiToken;
    this.apiBaseUrl = lm.apiBaseUrl?.trim() || "https://api.lettermint.co/v1";
    this.fromAddress = lm.fromAddress;
    this.outboundPolicy = params.cfg.outboundPolicy;
  }

  async stop(): Promise<void> {
    // No persistent connections to clean up
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    if (!this.apiToken || !this.fromAddress) {
      throw new Error("Lettermint channel not started");
    }

    enforceOutboundRecipient(this.outboundPolicy, "lettermint", target.recipientId);

    const response = await fetch(`${this.apiBaseUrl}/send`, {
      method: "POST",
      headers: {
        "x-lettermint-token": this.apiToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.fromAddress,
        to: [target.recipientId],
        subject: target.threadId ?? "OpenWolf",
        text: text,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "(unreadable)");
      throw new Error(`Lettermint API error ${response.status}: ${body}`);
    }
  }
}

export async function startLettermintChannel(params: { cfg: OpenWolfConfig; core: OpenWolfCore }): Promise<LettermintChannel> {
  const channel = new LettermintChannel();
  await channel.start(params);
  return channel;
}

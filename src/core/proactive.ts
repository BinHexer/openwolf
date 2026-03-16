import { enforceOutboundRecipient, normalizeChannelKey, type OutboundPolicy } from "./outbound-policy.js";
import type { ChannelAdapter, ChannelTarget } from "./channel.js";
import type { OpenWolfConfig } from "./config.js";
import { resolveChannelDefaultTarget } from "./channel-policy.js";

export type ProactiveMessage = {
  channel: string;
  target?: string;
  content: string;
  agentId?: string;
  accountId?: string;
};

export type ProactiveDeliveryEvent = {
  type: "channel_delivery";
  timestamp: number;
  channel: string;
  target: string;
  ok: boolean;
  error?: string;
  source: "proactive";
};

export class ProactiveMessenger {
  private adapters: Map<string, ChannelAdapter> = new Map();
  private outboundPolicy?: OutboundPolicy;
  private onDelivery?: (event: ProactiveDeliveryEvent) => void;
  private cfg?: OpenWolfConfig;

  constructor(
    outboundPolicy?: OutboundPolicy,
    options?: { onDelivery?: (event: ProactiveDeliveryEvent) => void; cfg?: OpenWolfConfig },
  ) {
    this.outboundPolicy = outboundPolicy;
    this.onDelivery = options?.onDelivery;
    this.cfg = options?.cfg;
  }

  registerAdapter(adapter: ChannelAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  private resolveRecipientTarget(msg: ProactiveMessage): string | undefined {
    const explicit = msg.target?.trim();
    if (explicit) {
      return explicit;
    }
    if (!this.cfg) {
      return undefined;
    }
    const rawChannel = msg.channel.trim();
    const normalizedChannel = normalizeChannelKey(rawChannel);
    return resolveChannelDefaultTarget(this.cfg, {
      channel: rawChannel,
      accountId: msg.accountId,
    }) ?? resolveChannelDefaultTarget(this.cfg, {
      channel: normalizedChannel,
      accountId: msg.accountId,
    });
  }

  async sendProactive(msg: ProactiveMessage): Promise<{ ok: boolean; error?: string }> {
    const rawChannel = msg.channel.trim();
    const channel = normalizeChannelKey(rawChannel);
    const target = this.resolveRecipientTarget(msg);
    if (!target) {
      const suffix = msg.accountId?.trim() ? ` (account=${msg.accountId.trim()})` : "";
      const error = `No proactive target provided and no channels.defaultTo mapping found for channel "${channel}"${suffix}`;
      this.emitDelivery({
        type: "channel_delivery",
        timestamp: Date.now(),
        channel,
        target: msg.target?.trim() || "",
        ok: false,
        error,
        source: "proactive",
      });
      return { ok: false, error };
    }

    try {
      enforceOutboundRecipient(this.outboundPolicy, channel, target);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.emitDelivery({
        type: "channel_delivery",
        timestamp: Date.now(),
        channel,
        target,
        ok: false,
        error,
        source: "proactive",
      });
      return { ok: false, error };
    }

    const adapter = this.adapters.get(channel);
    if (!adapter) {
      const error = `No adapter for channel: ${channel}`;
      this.emitDelivery({
        type: "channel_delivery",
        timestamp: Date.now(),
        channel,
        target,
        ok: false,
        error,
        source: "proactive",
      });
      return { ok: false, error };
    }
    const deliveryTarget: ChannelTarget = {
      channel,
      recipientId: target,
      accountId: msg.accountId?.trim() || undefined,
    };
    try {
      await adapter.sendMessage(deliveryTarget, msg.content);
      this.emitDelivery({
        type: "channel_delivery",
        timestamp: Date.now(),
        channel,
        target,
        ok: true,
        source: "proactive",
      });
      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.emitDelivery({
        type: "channel_delivery",
        timestamp: Date.now(),
        channel,
        target,
        ok: false,
        error,
        source: "proactive",
      });
      return { ok: false, error };
    }
  }

  listChannels(): string[] {
    return [...this.adapters.keys()];
  }

  private emitDelivery(event: ProactiveDeliveryEvent): void {
    try {
      this.onDelivery?.(event);
    } catch {
      // Telemetry callback should never break message flow.
    }
  }
}

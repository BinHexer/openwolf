import process from "node:process";
import type { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";
import { resolveTeamSubagentLimits } from "./config.js";
import type { ChannelAdapter } from "./channel.js";
import { ProactiveMessenger } from "./proactive.js";
import { InboundWebhookServer, type WebhookPayload } from "./inbound-webhook.js";
import {
  TelephonyEventWebhookServer,
  type TelephonyEventPayload,
} from "./telephony-event-webhook.js";
import { verifyInboundTelephonyNumber } from "./telephony.js";
import { TeamOrchestrator } from "./team-orchestrator.js";
import { TeamActivityEventEmitter } from "./team-events.js";
import { ControlServer } from "../control/control-server.js";
import { RuntimeEventBus } from "../control/runtime-events.js";
import { initializeOtel, shutdownOtel } from "../observability/otel.js";
import {
  resolveTelegramAccounts,
  resolveWhatsAppAccounts,
} from "./channel-accounts.js";

export type ChannelHealth = {
  channelId: string;
  name: string;
  status: "starting" | "running" | "error" | "stopped";
  startedAt?: number;
  lastMessageAt?: number;
  errorCount: number;
  lastError?: string;
};

export type ServerOptions = {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
  channels?: string[]; // subset filter; default = all enabled
  onHealthChange?: (health: ChannelHealth[]) => void;
};

type ChannelSpec = {
  id: string;
  name: string;
  load: () => Promise<ChannelAdapter>;
};

/**
 * Determine which channel IDs are enabled in the config.
 * Returns the set of channel IDs that have sufficient config to start.
 */
function detectEnabledChannels(cfg: OpenWolfConfig): Set<string> {
  const enabled = new Set<string>();

  if (resolveTelegramAccounts(cfg, { strict: false }).length > 0) {
    enabled.add("telegram");
  }
  if (resolveWhatsAppAccounts(cfg, { strict: false }).length > 0) {
    enabled.add("whatsapp");
  }

  return enabled;
}

export class OpenWolfServer {
  private static activeSignalServers = new Set<OpenWolfServer>();
  private static processSignalHandler: (() => void) | null = null;
  private adapters: ChannelAdapter[] = [];
  private healthMap = new Map<string, ChannelHealth>();
  private messenger: ProactiveMessenger;
  private runtimeEvents = new RuntimeEventBus();
  private options: ServerOptions;
  private webhookServer: InboundWebhookServer | null = null;
  private controlServer: ControlServer | null = null;
  private orchestrator: TeamOrchestrator | null = null;
  private eventEmitter: TeamActivityEventEmitter | null = null;
  private stopped = false;
  private telephonyWebhookServers: TelephonyEventWebhookServer[] = [];

  constructor(options: ServerOptions) {
    this.options = options;
    this.messenger = new ProactiveMessenger(this.options.cfg.outboundPolicy, {
      cfg: this.options.cfg,
      onDelivery: (event) => {
        this.runtimeEvents.publish({
          type: "channel_delivery",
          timestamp: event.timestamp,
          data: {
            channel: event.channel,
            target: event.target,
            ok: event.ok,
            error: event.error,
            source: event.source,
          },
        });
      },
    });
  }

  async start(): Promise<void> {
    const { cfg, core, channels: channelFilter, onHealthChange } = this.options;

    // OTEL initialization is best-effort and must never block startup.
    await initializeOtel(cfg);

    // 1. Determine which channels are enabled by config
    const enabledSet = detectEnabledChannels(cfg);

    // 2. Apply explicit filter from options.channels
    let targetChannels: Set<string>;
    if (channelFilter && channelFilter.length > 0) {
      targetChannels = new Set(channelFilter.filter((ch) => enabledSet.has(ch)));
    } else {
      targetChannels = enabledSet;
    }

    // 3. Apply daemon.channels filter if present
    if (cfg.daemon?.channels && cfg.daemon.channels.length > 0) {
      const daemonSet = new Set(cfg.daemon.channels);
      targetChannels = new Set([...targetChannels].filter((ch) => daemonSet.has(ch)));
    }

    if (targetChannels.size === 0) {
      process.stdout.write("OpenWolfServer: no channels enabled or matched filters; continuing with control-plane services.\n");
    }

    // 4. Build channel specs for dynamic import
    const specs = this.buildChannelSpecs(targetChannels);

    // 5. Start each channel adapter
    for (const spec of specs) {
      const health: ChannelHealth = {
        channelId: spec.id,
        name: spec.name,
        status: "starting",
        errorCount: 0,
      };
      this.healthMap.set(spec.id, health);
      this.emitHealthChange(onHealthChange);

      try {
        const adapter = await spec.load();
        await adapter.start({ core, cfg });

        health.status = "running";
        health.startedAt = Date.now();
        this.adapters.push(adapter);
        this.messenger.registerAdapter(adapter);
        process.stdout.write(`OpenWolfServer: ${spec.name} started.\n`);
      } catch (err) {
        health.status = "error";
        health.errorCount += 1;
        health.lastError = err instanceof Error ? err.message : String(err);
        process.stderr.write(
          `OpenWolfServer: ${spec.name} failed to start: ${health.lastError}\n`,
        );
      }

      this.emitHealthChange(onHealthChange);
    }

    // 6. Start inbound webhook if enabled
    if (cfg.inboundWebhook?.enabled) {
      try {
        const handler = async (payload: WebhookPayload): Promise<{ ok: boolean; error?: string }> => {
          try {
            const metadata = payload.metadata ?? {};
            const sessionKeyOverride =
              typeof metadata.sessionKey === "string" ? metadata.sessionKey.trim() : "";
            const agentIdOverride =
              typeof metadata.agentId === "string" ? metadata.agentId.trim() : "";
            await core.runPrompt({
              prompt: payload.text,
              sessionKey: sessionKeyOverride || `webhook:${payload.sender}`,
              channel: "webhook",
              userId: payload.sender,
              agentId: agentIdOverride || undefined,
              chatType: "unknown",
            });
            return { ok: true };
          } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        };
        const securityWebhook = cfg.security?.webhooks;
        this.webhookServer = new InboundWebhookServer({
          ...cfg.inboundWebhook,
          allowedAgentIds:
            cfg.inboundWebhook.allowedAgentIds ?? securityWebhook?.allowedAgentIds,
          allowedSessionKeyPrefixes:
            cfg.inboundWebhook.allowedSessionKeyPrefixes
            ?? securityWebhook?.allowedSessionKeyPrefixes,
          allowSessionKeyOverride:
            cfg.inboundWebhook.allowSessionKeyOverride
            ?? securityWebhook?.allowSessionKeyOverride
            ?? false,
        }, handler);
        await this.webhookServer.start();
        process.stdout.write(
          `OpenWolfServer: inbound webhook started on port ${this.webhookServer.getPort()}.\n`,
        );
      } catch (err) {
        process.stderr.write(
          `OpenWolfServer: inbound webhook failed to start: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }

    // 7. Start telephony event webhook for the default provider (if enabled)
    if (cfg.telephony?.enabled) {
      const providers = cfg.telephony.providers ?? [];
      const defaultProviderId = cfg.telephony.defaultProviderId?.trim() || providers[0]?.id;
      const provider = providers.find((entry) => entry.id === defaultProviderId);
      const inboundWebhook = provider?.inboundWebhook;

      if (provider && inboundWebhook?.enabled) {
        try {
          const telephonyWebhook = new TelephonyEventWebhookServer({
            providerId: provider.id,
            path: inboundWebhook.path,
            port: inboundWebhook.port,
            secret: inboundWebhook.secret,
            secretEnv: inboundWebhook.secretEnv,
            signatureHeader: inboundWebhook.signatureHeader,
            triggerEvents: inboundWebhook.triggerEvents,
          }, async (payload: TelephonyEventPayload): Promise<{ ok: boolean; error?: string }> => {
            try {
              const caller = payload.fromNumber?.trim() || payload.toNumber?.trim() || "";
              if (!caller) {
                process.stdout.write(
                  `OpenWolfServer: telephony event ignored (missing caller number) for provider ${provider.id}.\n`,
                );
                return { ok: true };
              }

              const verified = await verifyInboundTelephonyNumber(cfg, { number: caller });
              if (!verified.verified) {
                if (verified.pendingCreated && verified.pairingCode) {
                  process.stdout.write(
                    `OpenWolfServer: telephony caller ${verified.normalizedNumber} pending pairing approval (code: ${verified.pairingCode}).\n`,
                  );
                } else {
                  process.stdout.write(
                    `OpenWolfServer: telephony caller ${verified.normalizedNumber || caller} rejected by verified-number policy.\n`,
                  );
                }
                return { ok: true };
              }

              const promptLines = [
                `Telephony event: ${payload.event}`,
                payload.conversationId ? `Conversation ID: ${payload.conversationId}` : undefined,
                payload.direction ? `Direction: ${payload.direction}` : undefined,
                payload.fromNumber ? `From: ${payload.fromNumber}` : undefined,
                payload.toNumber ? `To: ${payload.toNumber}` : undefined,
                payload.transcriptSummary ? `Transcript summary: ${payload.transcriptSummary}` : undefined,
                payload.failureReason ? `Failure reason: ${payload.failureReason}` : undefined,
              ].filter((line): line is string => Boolean(line && line.trim()));

              await core.runPrompt({
                prompt: promptLines.join("\n"),
                sessionKey: `telephony:${verified.normalizedNumber}`,
                channel: "telephony",
                accountId: provider.id,
                userId: verified.normalizedNumber,
                agentId: payload.agentId,
                chatType: "direct",
              });
              return { ok: true };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
          });

          await telephonyWebhook.start();
          this.telephonyWebhookServers.push(telephonyWebhook);
          process.stdout.write(
            `OpenWolfServer: telephony webhook (${provider.id}) started on port ${telephonyWebhook.getPort()} path ${telephonyWebhook.getPath()}.\n`,
          );
        } catch (err) {
          process.stderr.write(
            `OpenWolfServer: telephony webhook (${provider.id}) failed to start: ${err instanceof Error ? err.message : String(err)}\n`,
          );
        }
      }
    }

    // 8. Create team orchestrator if teams are configured
    if (cfg.teams?.items && Object.keys(cfg.teams.items).length > 0) {
      this.eventEmitter = new TeamActivityEventEmitter();

      // Use the first team's limits as default; individual runs resolve per-team
      const firstTeamId = Object.keys(cfg.teams.items)[0]!;
      const firstTeam = cfg.teams.items[firstTeamId]!;

      this.orchestrator = new TeamOrchestrator(
        cfg.teams.items,
        cfg.agents?.items ?? {},
        async ({ agentId, sessionKey, prompt }) => {
          const teamId = sessionKey.match(/:team:([^:]+)/)?.[1]
            || sessionKey.match(/^team:([^:]+)/)?.[1];
          const result = await core.runPrompt({
            sessionKey,
            prompt,
            agentId,
            teamId: teamId?.trim() || undefined,
            chatType: "unknown",
          });
          return result.text;
        },
        resolveTeamSubagentLimits(cfg, firstTeam),
      );
    }

    // 9. Start control server if enabled
    const hasControlAuth = Boolean(
      cfg.controlServer?.token?.trim() ||
      cfg.controlServer?.readToken?.trim() ||
      cfg.controlServer?.writeToken?.trim(),
    );

    if (cfg.controlServer?.enabled && hasControlAuth) {
      try {
        this.controlServer = new ControlServer({
          cfg,
          core,
          server: this,
          host: cfg.controlServer.host,
          port: cfg.controlServer.port,
          token: cfg.controlServer.token,
          readToken: cfg.controlServer.readToken,
          writeToken: cfg.controlServer.writeToken,
          allowCidrs: cfg.controlServer.allowCidrs,
          runStatePath: cfg.controlServer.runStatePath,
          instanceId: cfg.controlServer.instanceId,
          cors: cfg.controlServer.cors,
          orchestrator: this.orchestrator ?? undefined,
          eventEmitter: this.eventEmitter ?? undefined,
          runtimeEvents: this.runtimeEvents,
        });
        await this.controlServer.start();
        process.stdout.write(
          `OpenWolfServer: control server started on ${this.controlServer.getHost()}:${this.controlServer.getPort()} (instance: ${this.controlServer.getInstanceId()}).\n`,
        );
      } catch (err) {
        process.stderr.write(
          `OpenWolfServer: control server failed to start: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }

    // 10. Install signal handlers
    this.installSignalHandlers();

    const running = [...this.healthMap.values()].filter((h) => h.status === "running");
    process.stdout.write(
      `OpenWolfServer: ${running.length}/${specs.length} channels running.\n`,
    );
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;

    // Remove this server from shared process signal handling.
    this.uninstallSignalHandlers();

    // Stop control server if running
    if (this.controlServer) {
      await this.controlServer.stop().catch(() => {});
      this.controlServer = null;
    }

    // Stop inbound webhook if running
    if (this.webhookServer) {
      await this.webhookServer.stop().catch(() => {});
      this.webhookServer = null;
    }

    if (this.telephonyWebhookServers.length > 0) {
      await Promise.allSettled(
        this.telephonyWebhookServers.map(async (server) => {
          await server.stop();
        }),
      );
      this.telephonyWebhookServers = [];
    }

    // Stop all adapters concurrently
    const results = await Promise.allSettled(
      this.adapters.map(async (adapter) => {
        const health = this.healthMap.get(adapter.id);
        try {
          await adapter.stop();
          if (health) health.status = "stopped";
        } catch (err) {
          if (health) {
            health.status = "error";
            health.errorCount += 1;
            health.lastError = err instanceof Error ? err.message : String(err);
          }
        }
      }),
    );

    this.emitHealthChange(this.options.onHealthChange);
    this.adapters = [];

    await shutdownOtel();

    process.stdout.write("OpenWolfServer: all channels stopped.\n");
  }

  getHealth(): ChannelHealth[] {
    return [...this.healthMap.values()];
  }

  getMessenger(): ProactiveMessenger {
    return this.messenger;
  }

  /** Record that a message was received on a channel (updates lastMessageAt). */
  recordMessage(channelId: string): void {
    const health = this.healthMap.get(channelId);
    if (health) {
      health.lastMessageAt = Date.now();
    }
  }

  /** Get the team orchestrator (if teams are configured). */
  getOrchestrator(): TeamOrchestrator | null {
    return this.orchestrator;
  }

  /** Get the control server instance (if enabled). */
  getControlServer(): ControlServer | null {
    return this.controlServer;
  }

  getRuntimeEventBus(): RuntimeEventBus {
    return this.runtimeEvents;
  }

  private buildChannelSpecs(targets: Set<string>): ChannelSpec[] {
    const specs: ChannelSpec[] = [];

    if (targets.has("telegram")) {
      specs.push({
        id: "telegram",
        name: "Telegram",
        load: async () => {
          const mod = await import("../telegram/channel-adapter.js");
          return new mod.TelegramChannelAdapter();
        },
      });
    }

    if (targets.has("whatsapp")) {
      specs.push({
        id: "whatsapp",
        name: "WhatsApp",
        load: async () => {
          const mod = await import("../whatsapp/channel-adapter.js");
          return new mod.WhatsAppChannelAdapter();
        },
      });
    }

    return specs;
  }

  private installSignalHandlers(): void {
    OpenWolfServer.activeSignalServers.add(this);
    if (OpenWolfServer.processSignalHandler) {
      return;
    }

    OpenWolfServer.processSignalHandler = () => {
      process.stdout.write("\nOpenWolfServer: shutting down...\n");
      const servers = [...OpenWolfServer.activeSignalServers];
      void Promise.allSettled(servers.map(async (server) => {
        await server.stop();
      })).then(() => {
        process.exit(0);
      });
    };

    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, OpenWolfServer.processSignalHandler);
    }
  }

  private uninstallSignalHandlers(): void {
    OpenWolfServer.activeSignalServers.delete(this);
    if (OpenWolfServer.activeSignalServers.size > 0) {
      return;
    }
    if (!OpenWolfServer.processSignalHandler) {
      return;
    }
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.removeListener(signal, OpenWolfServer.processSignalHandler);
    }
    OpenWolfServer.processSignalHandler = null;
  }

  private emitHealthChange(cb?: (health: ChannelHealth[]) => void): void {
    if (cb) {
      cb(this.getHealth());
    }
  }
}

/** Convenience function to create and start a OpenWolfServer. */
export async function startServer(options: ServerOptions): Promise<OpenWolfServer> {
  const server = new OpenWolfServer(options);
  await server.start();
  return server;
}

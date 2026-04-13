import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const tempDirs: string[] = [];

async function loadWithConfig(config: unknown) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-config-platform-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "config.json");
  await fs.writeFile(configPath, JSON.stringify(config), "utf8");
  return loadConfig(configPath);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("platform config validation", () => {
  it("accepts telephony phone-backend auth + webhook + endpoint config", async () => {
    const cfg = await loadWithConfig({
      profiles: {
        items: {
          coder: {
            tools: {
              telephony: true,
            },
          },
        },
      },
      telephony: {
        enabled: true,
        defaultProviderId: "voice-api",
        requireVerifiedNumbers: true,
        adminNumbers: ["+15550001234"],
        allowPairedNumbers: true,
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
            apiKeyEnv: "PHONE_BACKEND_KEY",
            apiKeyHeader: "X-API-Key",
            apiKeyPrefix: "",
            inboundWebhook: {
              enabled: true,
              path: "/telephony/inbound",
              port: 9780,
              secretEnv: "PHONE_BACKEND_WEBHOOK_SECRET",
              signatureHeader: "X-Phone-Agent-Webhook-Signature",
              triggerEvents: ["call.completed", "call.failed"],
            },
            endpoints: {
              outbound: "/calls/outbound",
              monitoringLive: "/monitoring/live",
              monitoringActive: "/monitoring/active-calls",
              requestEnd: "/calls/{conversationId}/request-end",
              requestEndAll: "/calls/request-end-all",
              transcriptToken: "/monitoring/transcript-token",
            },
          },
        ],
      },
    });

    expect(cfg.telephony?.providers?.[0]?.apiKeyHeader).toBe("X-API-Key");
    expect(cfg.telephony?.providers?.[0]?.inboundWebhook?.triggerEvents).toEqual([
      "call.completed",
      "call.failed",
    ]);
    expect(cfg.telephony?.adminNumbers).toContain("+15550001234");
    expect(cfg.profiles.items.coder.tools.telephony).toBe(true);
  });

  it("rejects malformed telephony adminNumbers", async () => {
    await expect(loadWithConfig({
      telephony: {
        enabled: true,
        adminNumbers: ["5550001234"],
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
          },
        ],
      },
    })).rejects.toThrow("telephony.adminNumbers[0]");
  });

  it("rejects invalid telephony inbound webhook path and port", async () => {
    await expect(loadWithConfig({
      telephony: {
        enabled: true,
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
            inboundWebhook: {
              enabled: true,
              path: "telephony/inbound",
            },
          },
        ],
      },
    })).rejects.toThrow("inboundWebhook.path");

    await expect(loadWithConfig({
      telephony: {
        enabled: true,
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
            inboundWebhook: {
              enabled: true,
              path: "/telephony/inbound",
              port: 70000,
            },
          },
        ],
      },
    })).rejects.toThrow("inboundWebhook.port");
  });

  it("rejects invalid telephony triggerEvents entries", async () => {
    await expect(loadWithConfig({
      telephony: {
        enabled: true,
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
            inboundWebhook: {
              enabled: true,
              path: "/telephony/inbound",
              triggerEvents: ["call.completed", "   "],
            },
          },
        ],
      },
    })).rejects.toThrow("triggerEvents[1]");
  });

  it("rejects invalid profiles.items.<id>.tools.telephony type", async () => {
    await expect(loadWithConfig({
      profiles: {
        items: {
          coder: {
            tools: {
              telephony: "true",
            },
          },
        },
      },
    })).rejects.toThrow("profiles.items.coder.tools.telephony");
  });

  it("accepts updates channel/automation config", async () => {
    const cfg = await loadWithConfig({
      updates: {
        channel: "stable",
        allowPrerelease: false,
        npmPrefix: "/var/lib/openwolf/.local",
        registry: "https://registry.npmjs.org",
        auto: {
          enabled: true,
          schedule: "hourly",
          backup: true,
        },
      },
    });

    expect(cfg.updates?.channel).toBe("stable");
    expect(cfg.updates?.auto?.enabled).toBe(true);
    expect(cfg.updates?.npmPrefix).toBe("/var/lib/openwolf/.local");
  });

  it("rejects invalid updates channel", async () => {
    await expect(loadWithConfig({
      updates: {
        channel: "nightly",
      },
    })).rejects.toThrow("updates.channel");
  });

  it("accepts control hardening + observability OTEL config", async () => {
    const cfg = await loadWithConfig({
      controlServer: {
        enabled: true,
        host: "127.0.0.1",
        readToken: "read-token-value",
        writeToken: "write-token-value",
        securityHeaders: true,
        strictTransportSecurity: "max-age=63072000; includeSubDomains; preload",
        allowLegacyDashboardQueryToken: false,
        dashboardSessionTtlSec: 900,
      },
      observability: {
        otel: {
          enabled: true,
          endpoint: "https://otel.example.com/v1/otlp",
          serviceName: "openwolf",
          serviceVersion: "0.1.0",
          environment: "production",
          headers: {
            Authorization: "Bearer abc",
          },
          tracesSampleRatio: 0.2,
          metricsIntervalMs: 15000,
          includePii: false,
        },
      },
    });

    expect(cfg.controlServer?.host).toBe("127.0.0.1");
    expect(cfg.controlServer?.securityHeaders).toBe(true);
    expect(cfg.controlServer?.strictTransportSecurity).toBe("max-age=63072000; includeSubDomains; preload");
    expect(cfg.controlServer?.allowLegacyDashboardQueryToken).toBe(false);
    expect(cfg.observability?.otel?.enabled).toBe(true);
    expect(cfg.observability?.otel?.tracesSampleRatio).toBe(0.2);
  });

  it("accepts sessions maintenance config and rejects invalid highWaterBytes combinations", async () => {
    const cfg = await loadWithConfig({
      sessions: {
        maintenance: {
          mode: "enforce",
          pruneAfter: "45d",
          maxEntries: 800,
          maxDiskBytes: 5_000_000,
          highWaterBytes: 4_000_000,
        },
      },
      controlServer: {
        enabled: true,
        readToken: "read-token",
        writeToken: "write-token",
      },
    });

    expect(cfg.sessions.maintenance?.mode).toBe("enforce");
    expect(cfg.sessions.maintenance?.pruneAfter).toBe("45d");
    expect(cfg.sessions.maintenance?.maxEntries).toBe(800);

    await expect(loadWithConfig({
      sessions: {
        maintenance: {
          highWaterBytes: 1000,
        },
      },
      controlServer: {
        enabled: true,
        readToken: "read-token",
        writeToken: "write-token",
      },
    })).rejects.toThrow("sessions.maintenance.highWaterBytes requires sessions.maintenance.maxDiskBytes");
  });

  it("rejects invalid observability.otel.tracesSampleRatio", async () => {
    await expect(loadWithConfig({
      observability: {
        otel: {
          enabled: true,
          tracesSampleRatio: 1.5,
        },
      },
    })).rejects.toThrow("observability.otel.tracesSampleRatio");
  });

  it("rejects invalid controlServer.strictTransportSecurity values", async () => {
    await expect(loadWithConfig({
      controlServer: {
        enabled: true,
        readToken: "read-token",
        writeToken: "write-token",
        strictTransportSecurity: true,
      },
    })).rejects.toThrow("controlServer.strictTransportSecurity");
  });

  it("accepts discord streaming/reaction/trusted metadata config", async () => {
    const cfg = await loadWithConfig({
      discord: {
        enabled: true,
        token: "discord-token",
        applicationId: "discord-app-id",
        streaming: {
          enabled: true,
          mode: "partial",
          chunkChars: 700,
          flushMs: 350,
          replyToMode: "first",
        },
        reactions: {
          lifecycle: {
            enabled: true,
            minIntervalMs: 800,
            emojis: {
              queued: "🟡",
              thinking: "🤔",
              tool: "🛠",
              done: "🟢",
              error: "🔴",
            },
          },
        },
        ephemeralDefault: true,
        trustedMetadata: {
          includeTopicOnNewSession: true,
        },
      },
    });

    expect((cfg.discord as any)?.streaming?.mode).toBe("partial");
    expect((cfg.discord as any)?.reactions?.lifecycle?.enabled).toBe(true);
    expect((cfg.discord as any)?.trustedMetadata?.includeTopicOnNewSession).toBe(true);
  });

  it("rejects conflicting discord ephemeral defaults", async () => {
    await expect(loadWithConfig({
      discord: {
        enabled: true,
        token: "discord-token",
        applicationId: "discord-app-id",
        ephemeralDefault: true,
        interactions: {
          defaultEphemeral: false,
        },
      },
    })).rejects.toThrow("discord.ephemeralDefault and discord.interactions.defaultEphemeral");
  });

  it("rejects invalid discord lifecycle reaction key", async () => {
    await expect(loadWithConfig({
      discord: {
        enabled: true,
        token: "discord-token",
        applicationId: "discord-app-id",
        reactions: {
          lifecycle: {
            enabled: true,
            emojis: {
              invalid: "🔥",
            },
          },
        },
      },
    })).rejects.toThrow("discord.reactions.lifecycle.emojis.invalid");
  });

  it("accepts teams policy/session config extensions", async () => {
    const cfg = await loadWithConfig({
      channels: {
        teams: {
          enabled: true,
          botToken: "teams-bot-token",
          appId: "teams-app-id",
          tenantId: "teams-tenant-id",
          secret: "teams-secret",
          allowUserIds: ["user-a", "user-b"],
          allowConversationIds: ["conv-a"],
          requireMentionInChannels: true,
          sessionKeyMode: "conversation_user",
          privateChannelPolicy: "unsupported",
        },
      },
    });

    expect(cfg.channels?.teams?.sessionKeyMode).toBe("conversation_user");
    expect(cfg.channels?.teams?.privateChannelPolicy).toBe("unsupported");
    expect(cfg.channels?.teams?.allowUserIds).toEqual(["user-a", "user-b"]);
  });

  it("rejects invalid teams sessionKeyMode", async () => {
    await expect(loadWithConfig({
      channels: {
        teams: {
          enabled: true,
          botToken: "teams-bot-token",
          appId: "teams-app-id",
          tenantId: "teams-tenant-id",
          secret: "teams-secret",
          sessionKeyMode: "conversation",
        },
      },
    })).rejects.toThrow("channels.teams.sessionKeyMode");
  });

  it("rejects invalid teams privateChannelPolicy", async () => {
    await expect(loadWithConfig({
      channels: {
        teams: {
          enabled: true,
          botToken: "teams-bot-token",
          appId: "teams-app-id",
          tenantId: "teams-tenant-id",
          secret: "teams-secret",
          privateChannelPolicy: "allow",
        },
      },
    })).rejects.toThrow("channels.teams.privateChannelPolicy");
  });
});

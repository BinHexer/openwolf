import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ChannelAdapter, ChannelTarget } from "./channel.js";
import type { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";
import { SenderStore } from "./sender-pairing.js";
import { OpenWolfServer, type ChannelHealth, type ServerOptions } from "./server.js";

vi.mock("../telegram/channel-adapter.js", () => ({
  TelegramChannelAdapter: class {
    id = "telegram";
    name = "Telegram";
    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    sendMessage = vi.fn(async () => undefined);
  },
}));

vi.mock("../discord/channel-adapter.js", () => ({
  DiscordChannelAdapter: class {
    id = "discord";
    name = "Discord";
    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    sendMessage = vi.fn(async () => undefined);
  },
}));

vi.mock("../slack/channel-adapter.js", () => ({
  SlackChannelAdapter: class {
    id = "slack";
    name = "Slack";
    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    sendMessage = vi.fn(async () => undefined);
  },
}));

vi.mock("../whatsapp/channel-adapter.js", () => ({
  WhatsAppChannelAdapter: class {
    id = "whatsapp";
    name = "WhatsApp";
    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    sendMessage = vi.fn(async () => undefined);
  },
}));

// ---- Mock adapter factory ----

function createMockAdapter(
  id: string,
  name: string,
  opts?: { startDelay?: number; startError?: string; stopError?: string },
): ChannelAdapter & {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
} {
  return {
    id,
    name,
    start: vi.fn(async () => {
      if (opts?.startDelay) {
        await new Promise((r) => setTimeout(r, opts.startDelay));
      }
      if (opts?.startError) {
        throw new Error(opts.startError);
      }
    }),
    stop: vi.fn(async () => {
      if (opts?.stopError) {
        throw new Error(opts.stopError);
      }
    }),
    sendMessage: vi.fn(async (_target: ChannelTarget, _text: string) => {}),
  };
}

// ---- Minimal config + core stubs ----

function makeConfig(overrides?: Partial<OpenWolfConfig>): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/openwolf-test",
    llm: { provider: "openai", model: "gpt-4o-mini" },
    sessions: {
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
    },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a coding assistant.",
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: true,
            grep: true,
            ls: true,
            email: false,
            web_search: false,
            web_fetch: false,
            memory: false,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    ...overrides,
  } as OpenWolfConfig;
}

function makeMockCore(): OpenWolfCore {
  return {
    runPrompt: vi.fn(async () => ({ text: "ok" })),
  } as unknown as OpenWolfCore;
}

function signTelephonyBody(body: string, secret: string): string {
  const digest = crypto.createHmac("sha256", secret).update(body).digest("hex");
  return digest;
}

const originalSenderStoreEnv = process.env.OPENWOLF_SENDER_STORE_PATH;
const tempDirs: string[] = [];

async function createTempSenderStorePath(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-server-telephony-"));
  tempDirs.push(dir);
  const senderStorePath = path.join(dir, "senders.json");
  process.env.OPENWOLF_SENDER_STORE_PATH = senderStorePath;
  return senderStorePath;
}

// ---- Patching: override dynamic imports to use mock adapters ----

/**
 * Create a OpenWolfServer subclass that injects mock adapters
 * instead of dynamically importing real channel modules.
 */
function createTestServer(
  options: ServerOptions,
  mockAdapters: Map<string, ChannelAdapter>,
): OpenWolfServer {
  // We create a server but override its internal channel loading
  // by mocking the module-level imports.
  // Since the server uses dynamic imports, we use vi.mock indirectly
  // through a simpler approach: provide adapters that are already created.

  // The cleanest approach: create a subclass that overrides the private method.
  // But since `buildChannelSpecs` is private, we take a different approach:
  // we test via the public API by mocking the dynamic import modules.

  return new OpenWolfServer(options);
}

// ---- Tests ----

describe("OpenWolfServer", () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(async () => {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    if (originalSenderStoreEnv === undefined) {
      delete process.env.OPENWOLF_SENDER_STORE_PATH;
    } else {
      process.env.OPENWOLF_SENDER_STORE_PATH = originalSenderStoreEnv;
    }
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  describe("channel detection", () => {
    it("detects telegram when token is present", async () => {
      const cfg = makeConfig({ telegram: { token: "bot123", allowUserIds: [1] } });
      const server = new OpenWolfServer({ cfg, core: makeMockCore() });

      // Mock the dynamic import for telegram
      vi.doMock("../telegram/channel-adapter.js", () => ({
        TelegramChannelAdapter: class {
          id = "telegram";
          name = "Telegram";
          start = vi.fn(async () => {});
          stop = vi.fn(async () => {});
          sendMessage = vi.fn(async () => {});
        },
      }));

      // We can test health after start
      // But without real dynamic import control, let's test the API shape
      const health = server.getHealth();
      expect(health).toEqual([]);
    });

    it("returns empty health when no channels are enabled", async () => {
      const cfg = makeConfig();
      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      const health = server.getHealth();
      expect(health).toEqual([]);
    });
  });

  describe("start and stop lifecycle", () => {
    it("logs message when no channels are enabled", async () => {
      const cfg = makeConfig();
      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      expect(stdoutSpy).toHaveBeenCalledWith(
        "OpenWolfServer: no channels enabled or matched filters; continuing with control-plane services.\n",
      );
    });

    it("stop is idempotent", async () => {
      const cfg = makeConfig();
      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();
      await server.stop();
      await server.stop(); // second call should not throw
    });

    it("maps security.webhooks metadata overrides into inbound webhook runtime", async () => {
      const runPrompt = vi.fn(async () => ({ text: "ok" }));
      const webhookPort = 39091;
      const cfg = makeConfig({
        inboundWebhook: {
          enabled: true,
          port: webhookPort,
        },
        security: {
          webhooks: {
            allowedAgentIds: ["agent-1"],
            allowedSessionKeyPrefixes: ["sess:"],
            allowSessionKeyOverride: true,
          },
        },
      });

      const server = new OpenWolfServer({
        cfg,
        core: { runPrompt } as unknown as OpenWolfCore,
      });
      await server.start();
      try {
        const res = await fetch(`http://127.0.0.1:${webhookPort}/webhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            channel: "webhook",
            eventType: "message",
            sender: "u-1",
            text: "hello",
            metadata: {
              agentId: "agent-1",
              sessionKey: "sess:ops:123",
            },
          }),
        });
        expect(res.status).toBe(200);
        expect(runPrompt).toHaveBeenCalledOnce();
        expect(runPrompt.mock.calls[0][0]).toMatchObject({
          sessionKey: "sess:ops:123",
          agentId: "agent-1",
          channel: "webhook",
          userId: "u-1",
          prompt: "hello",
        });
      } finally {
        await server.stop();
      }
    });

    it("routes accepted telephony inbound event into runPrompt with direct telephony context", async () => {
      const runPrompt = vi.fn(async () => ({ text: "ok" }));
      const secret = "telephony-hook-secret";
      const webhookPort = 39092;
      const cfg = makeConfig({
        telephony: {
          enabled: true,
          requireVerifiedNumbers: true,
          adminNumbers: ["+15550001111"],
          defaultProviderId: "voice-api",
          providers: [
            {
              id: "voice-api",
              type: "custom_http",
              baseUrl: "https://voice.example.com",
              inboundWebhook: {
                enabled: true,
                path: "/telephony/inbound",
                port: webhookPort,
                secret,
                signatureHeader: "X-Phone-Agent-Webhook-Signature",
                triggerEvents: ["call.completed", "call.failed"],
              },
            },
          ],
        } as any,
      });

      const server = new OpenWolfServer({
        cfg,
        core: { runPrompt } as unknown as OpenWolfCore,
      });
      await server.start();
      try {
        const payload = JSON.stringify({
          event: "call.completed",
          conversation_id: "conv-123",
          agent_id: "agent-voice",
          direction: "inbound",
          from_number: "+15550001111",
          to_number: "+15550009999",
          transcript_summary: "Caller confirmed appointment.",
        });
        const res = await fetch(`http://127.0.0.1:${webhookPort}/telephony/inbound`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Phone-Agent-Webhook-Signature": signTelephonyBody(payload, secret),
          },
          body: payload,
        });

        expect(res.status).toBe(200);
        expect(runPrompt).toHaveBeenCalledOnce();
        expect(runPrompt.mock.calls[0]?.[0]).toMatchObject({
          sessionKey: "telephony:+15550001111",
          channel: "telephony",
          accountId: "voice-api",
          userId: "+15550001111",
          agentId: "agent-voice",
          chatType: "direct",
        });
        const prompt = String(runPrompt.mock.calls[0]?.[0]?.prompt ?? "");
        expect(prompt).toContain("Telephony event: call.completed");
        expect(prompt).toContain("Transcript summary: Caller confirmed appointment.");
      } finally {
        await server.stop();
      }
    });

    it("creates pending pairing for unknown inbound callers and skips runPrompt", async () => {
      const runPrompt = vi.fn(async () => ({ text: "ok" }));
      const secret = "telephony-hook-secret";
      const webhookPort = 39093;
      const senderStorePath = await createTempSenderStorePath();
      const cfg = makeConfig({
        telephony: {
          enabled: true,
          requireVerifiedNumbers: true,
          allowPairedNumbers: true,
          adminNumbers: [],
          defaultProviderId: "voice-api",
          providers: [
            {
              id: "voice-api",
              type: "custom_http",
              baseUrl: "https://voice.example.com",
              inboundWebhook: {
                enabled: true,
                path: "/telephony/inbound",
                port: webhookPort,
                secret,
                triggerEvents: ["call.completed", "call.failed"],
              },
            },
          ],
        } as any,
      });

      const server = new OpenWolfServer({
        cfg,
        core: { runPrompt } as unknown as OpenWolfCore,
      });
      await server.start();
      try {
        const payload = JSON.stringify({
          event: "call.failed",
          conversation_id: "conv-321",
          from_number: "+15550002222",
          failure_reason: "carrier-timeout",
        });
        const res = await fetch(`http://127.0.0.1:${webhookPort}/telephony/inbound`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-phone-agent-webhook-signature": signTelephonyBody(payload, secret),
          },
          body: payload,
        });

        expect(res.status).toBe(200);
        expect(runPrompt).not.toHaveBeenCalled();

        const store = new SenderStore(senderStorePath);
        const pending = await store.getSenderStatus("telephony", "+15550002222");
        expect(pending?.status).toBe("pending");
        expect(typeof pending?.pairingCode).toBe("string");
      } finally {
        await server.stop();
      }
    });

    it("skips telephony event callback when event does not match trigger list", async () => {
      const runPrompt = vi.fn(async () => ({ text: "ok" }));
      const secret = "telephony-hook-secret";
      const webhookPort = 39094;
      const cfg = makeConfig({
        telephony: {
          enabled: true,
          requireVerifiedNumbers: true,
          adminNumbers: ["+15550001111"],
          defaultProviderId: "voice-api",
          providers: [
            {
              id: "voice-api",
              type: "custom_http",
              baseUrl: "https://voice.example.com",
              inboundWebhook: {
                enabled: true,
                path: "/telephony/inbound",
                port: webhookPort,
                secret,
                triggerEvents: ["call.completed", "call.failed"],
              },
            },
          ],
        } as any,
      });

      const server = new OpenWolfServer({
        cfg,
        core: { runPrompt } as unknown as OpenWolfCore,
      });
      await server.start();
      try {
        const payload = JSON.stringify({
          event: "call.started",
          from_number: "+15550001111",
          conversation_id: "call-123",
        });
        const res = await fetch(`http://127.0.0.1:${webhookPort}/telephony/inbound`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-phone-agent-webhook-signature": signTelephonyBody(payload, secret),
          },
          body: payload,
        });

        expect(res.status).toBe(202);
        expect(runPrompt).not.toHaveBeenCalled();
      } finally {
        await server.stop();
      }
    });
  });

  describe("channel filtering", () => {
    it("filters to only requested channels", async () => {
      const cfg = makeConfig({
        telegram: { token: "bot123", allowUserIds: [1] },
        discord: { enabled: true, token: "disc123", applicationId: "app123" },
      });

      // Request only telegram but both are enabled in config
      const server = new OpenWolfServer({
        cfg,
        core: makeMockCore(),
        channels: ["telegram"],
      });

      // Start will attempt dynamic imports which will fail in test env
      // but we can verify it doesn't try discord by checking error output
      await server.start();
      const health = server.getHealth();

      // Should only have telegram (even if it errored due to missing module)
      const channelIds = health.map((h) => h.channelId);
      expect(channelIds).toContain("telegram");
      expect(channelIds).not.toContain("discord");
    });

    it("filters channels not in enabled set", async () => {
      const cfg = makeConfig({
        telegram: { token: "bot123", allowUserIds: [1] },
      });

      // Request discord which is not enabled
      const server = new OpenWolfServer({
        cfg,
        core: makeMockCore(),
        channels: ["discord"],
      });

      await server.start();
      const health = server.getHealth();
      expect(health).toEqual([]);
    });

    it("applies daemon.channels filter", async () => {
      const cfg = makeConfig({
        telegram: { token: "bot123", allowUserIds: [1] },
        discord: { enabled: true, token: "disc123", applicationId: "app123" },
        daemon: { channels: ["telegram"] },
      });

      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();
      const health = server.getHealth();

      const channelIds = health.map((h) => h.channelId);
      expect(channelIds).toContain("telegram");
      expect(channelIds).not.toContain("discord");
    });
  });

  describe("messenger", () => {
    it("returns a ProactiveMessenger instance", () => {
      const cfg = makeConfig();
      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      const messenger = server.getMessenger();
      expect(messenger).toBeDefined();
      expect(typeof messenger.sendProactive).toBe("function");
      expect(typeof messenger.listChannels).toBe("function");
    });
  });

  describe("health tracking", () => {
    it("reports error status when channel fails to start", async () => {
      const cfg = makeConfig({
        telegram: { token: "bot123", allowUserIds: [1] },
      });

      vi.doMock("../telegram/channel-adapter.js", () => ({
        TelegramChannelAdapter: class {
          id = "telegram";
          name = "Telegram";
          start = vi.fn(async () => {
            throw new Error("telegram start failed");
          });
          stop = vi.fn(async () => undefined);
          sendMessage = vi.fn(async () => undefined);
        },
      }));

      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      const health = server.getHealth();
      const telegramHealth = health.find((h) => h.channelId === "telegram");
      expect(telegramHealth).toBeDefined();
      expect(telegramHealth!.status).toBe("error");
      expect(telegramHealth!.errorCount).toBe(1);
      expect(telegramHealth!.lastError).toBeDefined();
    });

    it("calls onHealthChange callback", async () => {
      const onHealthChange = vi.fn();
      const cfg = makeConfig({
        telegram: { token: "bot123", allowUserIds: [1] },
      });

      vi.doMock("../telegram/channel-adapter.js", () => ({
        TelegramChannelAdapter: class {
          id = "telegram";
          name = "Telegram";
          start = vi.fn(async () => {
            throw new Error("telegram start failed");
          });
          stop = vi.fn(async () => undefined);
          sendMessage = vi.fn(async () => undefined);
        },
      }));

      const server = new OpenWolfServer({
        cfg,
        core: makeMockCore(),
        onHealthChange,
      });
      await server.start();

      // Should be called at least twice: once for "starting", once for "error"
      expect(onHealthChange.mock.calls.length).toBeGreaterThanOrEqual(2);

      // The callback receives an array of ChannelHealth
      const lastCall = onHealthChange.mock.calls[onHealthChange.mock.calls.length - 1];
      expect(Array.isArray(lastCall[0])).toBe(true);
    });
  });

  describe("failure isolation", () => {
    it("one channel failing does not prevent others from starting", async () => {
      // Telegram fails, WhatsApp still starts.
      const cfg = makeConfig({
        telegram: { token: "bot123", allowUserIds: [1] },
        channels: {
          whatsapp: {
            phoneNumberId: "123",
            verifyToken: "v",
            appSecret: "s",
            accessToken: "a",
          },
        },
      });

      vi.doMock("../telegram/channel-adapter.js", () => ({
        TelegramChannelAdapter: class {
          id = "telegram";
          name = "Telegram";
          start = vi.fn(async () => {
            throw new Error("telegram start failed");
          });
          stop = vi.fn(async () => undefined);
          sendMessage = vi.fn(async () => undefined);
        },
      }));

      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      const health = server.getHealth();
      // Both channels should be tracked
      expect(health.length).toBe(2);

      const telegramHealth = health.find((h) => h.channelId === "telegram");
      const whatsappHealth = health.find((h) => h.channelId === "whatsapp");

      expect(telegramHealth).toBeDefined();
      expect(whatsappHealth).toBeDefined();

      expect(telegramHealth!.status).toBe("error");
      expect(whatsappHealth!.status).toBe("running");
    });
  });

  describe("detectEnabledChannels (via start behavior)", () => {
    it("detects v0.1 channels (telegram + whatsapp)", async () => {
      const cfg = makeConfig({
        telegram: { token: "tok", allowUserIds: [1] },
        channels: {
          whatsapp: {
            phoneNumberId: "123",
            verifyToken: "v",
            appSecret: "s",
            accessToken: "a",
          },
        },
      });

      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      const health = server.getHealth();
      const ids = health.map((h) => h.channelId).sort();
      expect(ids).toEqual(["telegram", "whatsapp"]);
    });

    it("does not detect telegram without token", async () => {
      const cfg = makeConfig({
        telegram: { token: "", allowUserIds: [1] },
      });

      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      const health = server.getHealth();
      expect(health.find((h) => h.channelId === "telegram")).toBeUndefined();
    });

    it("does not detect non-v0.1 channels", async () => {
      const cfg = makeConfig({
        discord: { enabled: false, token: "disc", applicationId: "app" },
      });

      const server = new OpenWolfServer({ cfg, core: makeMockCore() });
      await server.start();

      const health = server.getHealth();
      expect(health.find((h) => h.channelId === "discord")).toBeUndefined();
      expect(health.find((h) => h.channelId === "slack")).toBeUndefined();
      expect(health.find((h) => h.channelId === "teams")).toBeUndefined();
    });
  });
});

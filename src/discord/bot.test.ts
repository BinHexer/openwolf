import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DiscordBot } from "./bot.js";

function makeMockConfig(overrides: Record<string, unknown> = {}) {
  return {
    workspaceRoot: "/tmp/test",
    llm: { provider: "openai", model: "gpt-4o-mini" },
    sessions: { pruning: { reserveTokens: 8192, keepLastTurns: 10, maxSummaryChars: 12000, summaryChunkChars: 20000 } },
    profiles: { default: "coder", items: { coder: { systemPrompt: "test", tools: { read: true, write: false, edit: false, bash: false, grep: false, ls: false, email: false, web_search: false, web_fetch: false, memory: false }, bashPolicy: { allowDangerous: false } } } },
    discord: {
      enabled: true,
      token: "test-token",
      applicationId: "test-app-id",
      guildId: "test-guild",
      ...overrides,
    },
  } as any;
}

function makeMockCore() {
  return {
    runPrompt: vi.fn().mockResolvedValue({ text: "Hello!", stopReason: "done" }),
    reset: vi.fn().mockResolvedValue({ sessionId: "new-id", profile: "coder", updatedAt: Date.now() }),
    listSessions: vi.fn().mockResolvedValue([]),
    abort: vi.fn().mockReturnValue(true),
    setProfile: vi.fn().mockResolvedValue({ profile: "coder", updatedAt: Date.now() }),
    setModel: vi.fn().mockResolvedValue({ llmOverride: { provider: "openai", model: "gpt-4o" }, updatedAt: Date.now() }),
  } as any;
}

/** Create a DiscordBot with injected discordConfig (no login needed). */
function makeBotWithConfig(discordOverrides: Record<string, unknown> = {}): DiscordBot {
  const bot = new DiscordBot();
  const cfg = makeMockConfig(discordOverrides);
  // Inject private fields directly to avoid needing Client login
  (bot as any).discordConfig = cfg.discord;
  (bot as any).cfg = cfg;
  (bot as any).core = makeMockCore();
  return bot;
}

describe("DiscordBot", () => {
  it("has correct id and name", () => {
    const bot = new DiscordBot();
    expect(bot.id).toBe("discord");
    expect(bot.name).toBe("Discord");
  });

  it("throws on start with missing config", async () => {
    const bot = new DiscordBot();
    const cfg = makeMockConfig({ enabled: false });
    const core = makeMockCore();
    await expect(bot.start({ core, cfg })).rejects.toThrow("not enabled");
  });

  it("throws on start with missing token", async () => {
    const bot = new DiscordBot();
    const cfg = makeMockConfig({ token: "" });
    const core = makeMockCore();
    await expect(bot.start({ core, cfg })).rejects.toThrow("token");
  });

  it("throws on start with missing applicationId", async () => {
    const bot = new DiscordBot();
    const cfg = makeMockConfig({ applicationId: "" });
    const core = makeMockCore();
    await expect(bot.start({ core, cfg })).rejects.toThrow("applicationId");
  });

  it("throws sendMessage when not started", async () => {
    const bot = new DiscordBot();
    await expect(
      bot.sendMessage({ channel: "discord", recipientId: "123" }, "hello"),
    ).rejects.toThrow("not started");
  });

  it("throws sendFile when not started", async () => {
    const bot = new DiscordBot();
    await expect(
      bot.sendFile!({ channel: "discord", recipientId: "123" }, "/tmp/file.txt", "text/plain"),
    ).rejects.toThrow("not started");
  });

  it("stop does not throw when not started", async () => {
    const bot = new DiscordBot();
    await expect(bot.stop()).resolves.toBeUndefined();
  });
});

describe("DiscordBot media inbound", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(Buffer.from("audio-bytes"), { status: 200 });
    }) as any;
  });

  it("builds audio prompt from attachment when media inbound is enabled", async () => {
    const bot = makeBotWithConfig({ mediaInbound: true });
    const message = {
      attachments: new Map([
        [
          "a1",
          {
            id: "a1",
            url: "https://cdn.example.com/voice.ogg",
            contentType: "audio/ogg",
            name: "voice.ogg",
          },
        ],
      ]),
    } as any;

    const prompt = await (bot as any).buildMediaPrompt(message, "");
    expect(prompt).toContain("User sent [audio]:");
    expect(prompt).toContain(".ogg");
  });

  it("skips attachment processing when media inbound is disabled", async () => {
    const bot = makeBotWithConfig({ mediaInbound: false });
    const message = {
      attachments: new Map([
        [
          "a1",
          {
            id: "a1",
            url: "https://cdn.example.com/voice.ogg",
            contentType: "audio/ogg",
            name: "voice.ogg",
          },
        ],
      ]),
    } as any;
    const prompt = await (bot as any).buildMediaPrompt(message, "");
    expect(prompt).toBeUndefined();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
});

describe("DiscordBot thread support", () => {
  describe("getSessionKey", () => {
    it("returns DM key for DM channels", () => {
      const bot = makeBotWithConfig();
      const key = (bot as any).getSessionKey("ch-123", true, "user-456");
      expect(key).toBe("discord:default:dm:user-456");
    });

    it("returns regular key for non-thread channels", () => {
      const bot = makeBotWithConfig();
      const key = (bot as any).getSessionKey("ch-123", false, "user-456");
      expect(key).toBe("discord:default:ch-123");
    });

    it("returns thread key with parent and thread IDs", () => {
      const bot = makeBotWithConfig();
      const key = (bot as any).getSessionKey("ch-123", false, "user-456", {
        parentId: "parent-789",
        threadId: "thread-101",
      });
      expect(key).toBe("discord:default:parent-789:thread:thread-101");
    });

    it("DM takes precedence over threadInfo", () => {
      const bot = makeBotWithConfig();
      const key = (bot as any).getSessionKey("ch-123", true, "user-456", {
        parentId: "parent-789",
        threadId: "thread-101",
      });
      expect(key).toBe("discord:default:dm:user-456");
    });
  });

  describe("getEffectiveSessionKey", () => {
    it("appends agent suffix to thread key", () => {
      const bot = makeBotWithConfig({ defaultAgentId: "coder" });
      const key = (bot as any).getEffectiveSessionKey("ch-123", false, "user-456", {
        parentId: "parent-789",
        threadId: "thread-101",
      });
      expect(key).toBe("discord:default:parent-789:thread:thread-101:agent:coder");
    });

    it("returns thread key without agent when no agent set", () => {
      const bot = makeBotWithConfig();
      const key = (bot as any).getEffectiveSessionKey("ch-123", false, "user-456", {
        parentId: "parent-789",
        threadId: "thread-101",
      });
      expect(key).toBe("discord:default:parent-789:thread:thread-101");
    });
  });

  describe("getThreadInfo", () => {
    it("returns thread info for thread channels", () => {
      const bot = makeBotWithConfig();
      const channel = { isThread: () => true, id: "thread-101", parentId: "parent-789" };
      const info = (bot as any).getThreadInfo(channel);
      expect(info).toEqual({ parentId: "parent-789", threadId: "thread-101" });
    });

    it("returns undefined for non-thread channels", () => {
      const bot = makeBotWithConfig();
      const channel = { isThread: () => false, id: "ch-123", parentId: null };
      const info = (bot as any).getThreadInfo(channel);
      expect(info).toBeUndefined();
    });

    it("returns undefined for thread without parentId", () => {
      const bot = makeBotWithConfig();
      const channel = { isThread: () => true, id: "thread-101", parentId: null };
      const info = (bot as any).getThreadInfo(channel);
      expect(info).toBeUndefined();
    });
  });

  describe("threadingMode", () => {
    it("defaults to disabled when threading not configured", () => {
      const bot = makeBotWithConfig();
      expect((bot as any).threadingMode).toBe("disabled");
    });

    it("returns auto when configured", () => {
      const bot = makeBotWithConfig({ threading: "auto" });
      expect((bot as any).threadingMode).toBe("auto");
    });

    it("returns manual when configured", () => {
      const bot = makeBotWithConfig({ threading: "manual" });
      expect((bot as any).threadingMode).toBe("manual");
    });

    it("returns disabled when explicitly set", () => {
      const bot = makeBotWithConfig({ threading: "disabled" });
      expect((bot as any).threadingMode).toBe("disabled");
    });
  });

  describe("handleMessage with threads", () => {
    it("responds to messages in threads without requiring a mention", async () => {
      const bot = makeBotWithConfig();
      const core = (bot as any).core;
      const sendFn = vi.fn().mockResolvedValue(undefined);
      const sendTypingFn = vi.fn().mockResolvedValue(undefined);
      const replyFn = vi.fn().mockResolvedValue(undefined);

      const message = {
        author: { bot: false, id: "user-1" },
        channel: {
          type: 11, // ChannelType.PublicThread
          isThread: () => true,
          id: "thread-101",
          parentId: "parent-789",
          send: sendFn,
          sendTyping: sendTypingFn,
        },
        channelId: "thread-101",
        content: "hello from thread",
        member: null,
        mentions: { has: () => false },
        reply: replyFn,
      };

      await (bot as any).handleMessage(message);

      expect(core.runPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: "discord:default:parent-789:thread:thread-101",
          prompt: "hello from thread",
          channel: "discord",
          userId: "user-1",
        }),
      );
      expect(replyFn).toHaveBeenCalledWith("Hello!");
    });

    it("auto-threading creates thread and sends response in it", async () => {
      const bot = makeBotWithConfig({ threading: "auto" });
      const core = (bot as any).core;

      const threadSendFn = vi.fn().mockResolvedValue(undefined);
      const threadSendTypingFn = vi.fn().mockResolvedValue(undefined);
      const thread = {
        id: "new-thread-99",
        send: threadSendFn,
        sendTyping: threadSendTypingFn,
      };
      const startThreadFn = vi.fn().mockResolvedValue(thread);
      const replyFn = vi.fn().mockResolvedValue(undefined);

      const message = {
        author: { bot: false, id: "user-1" },
        channel: {
          type: 0, // ChannelType.GuildText
          isThread: () => false,
          id: "ch-123",
          parentId: null,
          send: vi.fn(),
          sendTyping: vi.fn().mockResolvedValue(undefined),
        },
        channelId: "ch-123",
        content: "start a conversation",
        member: null,
        mentions: { has: () => true },
        reply: replyFn,
        startThread: startThreadFn,
      };

      // Inject client.user so mention stripping works
      (bot as any).client = { user: { id: "bot-id" } };

      await (bot as any).handleMessage(message);

      // Thread should be created from the message
      expect(startThreadFn).toHaveBeenCalledWith({
        name: "start a conversation",
        autoArchiveDuration: 1440,
      });

      // Response goes to thread, not channel reply
      expect(replyFn).not.toHaveBeenCalled();
      expect(threadSendFn).toHaveBeenCalledWith("Hello!");

      // Session key uses thread info
      expect(core.runPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: "discord:default:ch-123:thread:new-thread-99",
          prompt: "start a conversation",
          channel: "discord",
          userId: "user-1",
        }),
      );
    });

    it("auto-threading uses custom autoArchiveDuration from config", async () => {
      const bot = makeBotWithConfig({ threading: "auto", threadAutoArchiveMinutes: 4320 });

      const thread = {
        id: "new-thread-42",
        send: vi.fn().mockResolvedValue(undefined),
        sendTyping: vi.fn().mockResolvedValue(undefined),
      };
      const startThreadFn = vi.fn().mockResolvedValue(thread);

      const message = {
        author: { bot: false, id: "user-1" },
        channel: {
          type: 0,
          isThread: () => false,
          id: "ch-123",
          parentId: null,
          send: vi.fn(),
          sendTyping: vi.fn().mockResolvedValue(undefined),
        },
        channelId: "ch-123",
        content: "test prompt",
        member: null,
        mentions: { has: () => true },
        reply: vi.fn(),
        startThread: startThreadFn,
      };

      (bot as any).client = { user: { id: "bot-id" } };

      await (bot as any).handleMessage(message);

      expect(startThreadFn).toHaveBeenCalledWith({
        name: "test prompt",
        autoArchiveDuration: 4320,
      });
    });

    it("auto-threading truncates thread name to 50 chars", async () => {
      const bot = makeBotWithConfig({ threading: "auto" });

      const thread = {
        id: "new-thread-77",
        send: vi.fn().mockResolvedValue(undefined),
        sendTyping: vi.fn().mockResolvedValue(undefined),
      };
      const startThreadFn = vi.fn().mockResolvedValue(thread);

      const longPrompt = "A".repeat(100);
      const message = {
        author: { bot: false, id: "user-1" },
        channel: {
          type: 0,
          isThread: () => false,
          id: "ch-123",
          parentId: null,
          send: vi.fn(),
          sendTyping: vi.fn().mockResolvedValue(undefined),
        },
        channelId: "ch-123",
        content: longPrompt,
        member: null,
        mentions: { has: () => true },
        reply: vi.fn(),
        startThread: startThreadFn,
      };

      (bot as any).client = { user: { id: "bot-id" } };

      await (bot as any).handleMessage(message);

      expect(startThreadFn).toHaveBeenCalledWith(
        expect.objectContaining({ name: "A".repeat(50) }),
      );
    });

    it("disabled mode does not create threads for mentions", async () => {
      const bot = makeBotWithConfig({ threading: "disabled" });
      const core = (bot as any).core;
      const sendFn = vi.fn().mockResolvedValue(undefined);
      const sendTypingFn = vi.fn().mockResolvedValue(undefined);
      const replyFn = vi.fn().mockResolvedValue(undefined);

      const message = {
        author: { bot: false, id: "user-1" },
        channel: {
          type: 0,
          isThread: () => false,
          id: "ch-123",
          parentId: null,
          send: sendFn,
          sendTyping: sendTypingFn,
        },
        channelId: "ch-123",
        content: "hello",
        member: null,
        mentions: { has: () => true },
        reply: replyFn,
      };

      (bot as any).client = { user: { id: "bot-id" } };

      await (bot as any).handleMessage(message);

      // Should reply in channel, not create thread
      expect(replyFn).toHaveBeenCalledWith("Hello!");
      expect(core.runPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: "discord:default:ch-123",
          prompt: "hello",
          channel: "discord",
          userId: "user-1",
        }),
      );
    });

    it("messages in existing threads work regardless of threading mode", async () => {
      // Even when threading is disabled, messages IN threads should use thread session keys
      const bot = makeBotWithConfig({ threading: "disabled" });
      const core = (bot as any).core;
      const replyFn = vi.fn().mockResolvedValue(undefined);

      const message = {
        author: { bot: false, id: "user-1" },
        channel: {
          type: 11,
          isThread: () => true,
          id: "thread-200",
          parentId: "parent-100",
          send: vi.fn().mockResolvedValue(undefined),
          sendTyping: vi.fn().mockResolvedValue(undefined),
        },
        channelId: "thread-200",
        content: "follow up in thread",
        member: null,
        mentions: { has: () => false },
        reply: replyFn,
      };

      await (bot as any).handleMessage(message);

      expect(core.runPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: "discord:default:parent-100:thread:thread-200",
          prompt: "follow up in thread",
          channel: "discord",
          userId: "user-1",
        }),
      );
      expect(replyFn).toHaveBeenCalledWith("Hello!");
    });
  });
});

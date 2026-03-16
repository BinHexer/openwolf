import { describe, expect, it, vi } from "vitest";
import type { ChannelAdapter, ChannelTarget } from "./channel.js";
import { ProactiveMessenger } from "./proactive.js";

function createMockAdapter(id: string, name: string): ChannelAdapter & { sendMessage: ReturnType<typeof vi.fn> } {
  return {
    id,
    name,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    sendMessage: vi.fn(async (_target: ChannelTarget, _text: string) => {}),
  };
}

describe("ProactiveMessenger", () => {
  it("routes message to correct adapter", async () => {
    const messenger = new ProactiveMessenger();
    const adapter = createMockAdapter("telegram", "Telegram");
    messenger.registerAdapter(adapter);

    const result = await messenger.sendProactive({
      channel: "telegram",
      target: "chat123",
      content: "Hello!",
    });

    expect(result).toEqual({ ok: true });
    expect(adapter.sendMessage).toHaveBeenCalledWith(
      { channel: "telegram", recipientId: "chat123" },
      "Hello!",
    );
  });

  it("returns error for missing channel adapter", async () => {
    const messenger = new ProactiveMessenger();
    const result = await messenger.sendProactive({
      channel: "whatsapp",
      target: "phone123",
      content: "Hello!",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("No adapter for channel: whatsapp");
  });

  it("handles adapter sendMessage errors", async () => {
    const messenger = new ProactiveMessenger();
    const adapter = createMockAdapter("lettermint", "Email");
    adapter.sendMessage.mockRejectedValue(new Error("SMTP connection failed"));
    messenger.registerAdapter(adapter);

    const result = await messenger.sendProactive({
      channel: "email",
      target: "user@example.com",
      content: "Test",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("SMTP connection failed");
  });

  it("handles non-Error throws from adapter", async () => {
    const messenger = new ProactiveMessenger();
    const adapter = createMockAdapter("lettermint", "Email");
    adapter.sendMessage.mockRejectedValue("string error");
    messenger.registerAdapter(adapter);

    const result = await messenger.sendProactive({
      channel: "email",
      target: "user@example.com",
      content: "Test",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("string error");
  });

  it("resolves target from channels.defaultTo when target is omitted", async () => {
    const messenger = new ProactiveMessenger(undefined, {
      cfg: {
        channels: {
          defaultTo: {
            "telegram:ops": "ops-chat",
            telegram: "default-chat",
          },
        },
      } as any,
    });
    const adapter = createMockAdapter("telegram", "Telegram");
    messenger.registerAdapter(adapter);

    const result = await messenger.sendProactive({
      channel: "telegram",
      accountId: "ops",
      content: "Hello!",
    });

    expect(result).toEqual({ ok: true });
    expect(adapter.sendMessage).toHaveBeenCalledWith(
      { channel: "telegram", recipientId: "ops-chat", accountId: "ops" },
      "Hello!",
    );
  });

  it("returns error when target and channels.defaultTo are both missing", async () => {
    const messenger = new ProactiveMessenger();
    const result = await messenger.sendProactive({
      channel: "telegram",
      content: "Hello!",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("No proactive target provided");
  });

  it("lists registered channel IDs", () => {
    const messenger = new ProactiveMessenger();
    expect(messenger.listChannels()).toEqual([]);

    messenger.registerAdapter(createMockAdapter("telegram", "Telegram"));
    messenger.registerAdapter(createMockAdapter("email", "Email"));

    const channels = messenger.listChannels();
    expect(channels).toContain("telegram");
    expect(channels).toContain("email");
    expect(channels).toHaveLength(2);
  });

  it("replaces adapter when registering with same ID", async () => {
    const messenger = new ProactiveMessenger();
    const first = createMockAdapter("telegram", "Telegram v1");
    const second = createMockAdapter("telegram", "Telegram v2");

    messenger.registerAdapter(first);
    messenger.registerAdapter(second);

    await messenger.sendProactive({
      channel: "telegram",
      target: "chat1",
      content: "Hi",
    });

    expect(first.sendMessage).not.toHaveBeenCalled();
    expect(second.sendMessage).toHaveBeenCalled();
    expect(messenger.listChannels()).toHaveLength(1);
  });

  it("emits delivery events for success and failure", async () => {
    const onDelivery = vi.fn();
    const messenger = new ProactiveMessenger(undefined, { onDelivery });
    const adapter = createMockAdapter("telegram", "Telegram");
    messenger.registerAdapter(adapter);

    await messenger.sendProactive({
      channel: "telegram",
      target: "chat123",
      content: "ok",
    });
    expect(onDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "channel_delivery",
        channel: "telegram",
        target: "chat123",
        ok: true,
      }),
    );

    adapter.sendMessage.mockRejectedValueOnce(new Error("boom"));
    await messenger.sendProactive({
      channel: "telegram",
      target: "chat123",
      content: "fail",
    });
    expect(onDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "channel_delivery",
        channel: "telegram",
        target: "chat123",
        ok: false,
        error: "boom",
      }),
    );
  });
});

import { vi, describe, it, expect, beforeEach } from "vitest";
import { LettermintChannel } from "./lettermint-channel.js";

const mockConfig = {
  lettermint: {
    enabled: true,
    apiToken: "test-token",
    fromAddress: "Bot <bot@example.com>",
    apiBaseUrl: "https://api.lettermint.co/v1",
  },
} as any;

const mockCore = {} as any;

describe("LettermintChannel", () => {
  let channel: LettermintChannel;

  beforeEach(() => {
    channel = new LettermintChannel();
    vi.restoreAllMocks();
  });

  it("start() throws if lettermint not enabled", async () => {
    const cfg = { lettermint: { enabled: false, apiToken: "t", fromAddress: "f" } } as any;
    await expect(channel.start({ core: mockCore, cfg })).rejects.toThrow(
      "Lettermint channel not enabled in config.",
    );
  });

  it("start() throws if apiToken missing", async () => {
    const cfg = { lettermint: { enabled: true, apiToken: "", fromAddress: "Bot <b@x.com>" } } as any;
    await expect(channel.start({ core: mockCore, cfg })).rejects.toThrow(
      "Missing lettermint.apiToken in config.",
    );
  });

  it("start() throws if fromAddress missing", async () => {
    const cfg = { lettermint: { enabled: true, apiToken: "tok", fromAddress: "" } } as any;
    await expect(channel.start({ core: mockCore, cfg })).rejects.toThrow(
      "Missing lettermint.fromAddress in config.",
    );
  });

  it("start() succeeds with valid config", async () => {
    await expect(channel.start({ core: mockCore, cfg: mockConfig })).resolves.toBeUndefined();
  });

  it("sendMessage() throws if not started", async () => {
    await expect(
      channel.sendMessage({ channel: "lettermint", recipientId: "a@b.com" }, "hi"),
    ).rejects.toThrow("Lettermint channel not started");
  });

  it("sendMessage() calls fetch with correct params", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    await channel.start({ core: mockCore, cfg: mockConfig });
    await channel.sendMessage(
      { channel: "lettermint", recipientId: "user@test.com", threadId: "Hello" },
      "Test body",
    );

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe("https://api.lettermint.co/v1/send");
    expect(options.method).toBe("POST");
    expect(options.headers["x-lettermint-token"]).toBe("test-token");
    expect(options.headers["Content-Type"]).toBe("application/json");

    const body = JSON.parse(options.body);
    expect(body.from).toBe("Bot <bot@example.com>");
    expect(body.to).toEqual(["user@test.com"]);
    expect(body.subject).toBe("Hello");
    expect(body.text).toBe("Test body");
  });

  it("sendMessage() throws on API error", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      text: () => Promise.resolve("Invalid recipient"),
    });
    vi.stubGlobal("fetch", mockFetch);

    await channel.start({ core: mockCore, cfg: mockConfig });
    await expect(
      channel.sendMessage({ channel: "lettermint", recipientId: "bad" }, "hi"),
    ).rejects.toThrow("Lettermint API error 422: Invalid recipient");
  });
});

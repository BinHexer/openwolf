import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WhatsAppApi } from "./api.js";

describe("WhatsAppApi", () => {
  let api: WhatsAppApi;

  beforeEach(() => {
    api = new WhatsAppApi("phone123", "access-token-456");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ messages: [{ id: "wamid.abc123" }] }),
        json: async () => ({ messages: [{ id: "wamid.abc123" }] }),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sendText constructs correct payload", async () => {
    const result = await api.sendText("+1234567890", "Hello World");

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.facebook.com/v21.0/phone123/messages");
    expect(options.method).toBe("POST");
    expect(options.headers.Authorization).toBe("Bearer access-token-456");
    expect(options.headers["Content-Type"]).toBe("application/json");

    const body = JSON.parse(options.body);
    expect(body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+1234567890",
      type: "text",
      text: { preview_url: false, body: "Hello World" },
    });

    expect(result.messageId).toBe("wamid.abc123");
  });

  it("sendText includes context for reply", async () => {
    await api.sendText("+1234567890", "Reply", "wamid.original123");

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.context).toEqual({ message_id: "wamid.original123" });
  });

  it("sendReaction constructs correct payload", async () => {
    // Need a void response for reactions
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true }),
        json: async () => ({ success: true }),
      })),
    );

    await api.sendReaction("+1234567890", "wamid.msg123", "\u{1F44D}");

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.facebook.com/v21.0/phone123/messages");

    const body = JSON.parse(options.body);
    expect(body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+1234567890",
      type: "reaction",
      reaction: { message_id: "wamid.msg123", emoji: "\u{1F44D}" },
    });
  });

  it("markAsRead constructs correct payload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true }),
        json: async () => ({ success: true }),
      })),
    );

    await api.markAsRead("wamid.msg123");

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.facebook.com/v21.0/phone123/messages");

    const body = JSON.parse(options.body);
    expect(body).toEqual({
      messaging_product: "whatsapp",
      status: "read",
      message_id: "wamid.msg123",
    });
  });

  it("throws on API error response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ error: { message: "Invalid phone number" } }),
        json: async () => ({ error: { message: "Invalid phone number" } }),
      })),
    );

    await expect(api.sendText("+invalid", "Hello")).rejects.toThrow(/WhatsApp API error \(400\)/);
  });

  it("sendMedia with URL uses link field", async () => {
    await api.sendMedia("+1234567890", "image", "https://example.com/photo.jpg", "A photo");

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.type).toBe("image");
    expect(body.image).toEqual({ link: "https://example.com/photo.jpg", caption: "A photo" });
  });

  it("sendMedia with ID uses id field", async () => {
    await api.sendMedia("+1234567890", "document", "media-id-789");

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.type).toBe("document");
    expect(body.document).toEqual({ id: "media-id-789" });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mimeToExtension, WhatsAppBot } from "./bot.js";
import type { InboundMessage } from "./types.js";

// ─── mimeToExtension ────────────────────────────────────────────────

describe("mimeToExtension", () => {
  it("returns .jpg for image/jpeg", () => {
    expect(mimeToExtension("image/jpeg")).toBe(".jpg");
  });

  it("returns .png for image/png", () => {
    expect(mimeToExtension("image/png")).toBe(".png");
  });

  it("returns .webp for image/webp", () => {
    expect(mimeToExtension("image/webp")).toBe(".webp");
  });

  it("returns .gif for image/gif", () => {
    expect(mimeToExtension("image/gif")).toBe(".gif");
  });

  it("returns .ogg for audio/ogg", () => {
    expect(mimeToExtension("audio/ogg")).toBe(".ogg");
  });

  it("returns .mp3 for audio/mpeg", () => {
    expect(mimeToExtension("audio/mpeg")).toBe(".mp3");
  });

  it("returns .aac for audio/aac", () => {
    expect(mimeToExtension("audio/aac")).toBe(".aac");
  });

  it("returns .mp4 for video/mp4", () => {
    expect(mimeToExtension("video/mp4")).toBe(".mp4");
  });

  it("returns .3gp for video/3gpp", () => {
    expect(mimeToExtension("video/3gpp")).toBe(".3gp");
  });

  it("returns .pdf for application/pdf", () => {
    expect(mimeToExtension("application/pdf")).toBe(".pdf");
  });

  it("returns .docx for Word documents", () => {
    expect(
      mimeToExtension(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toBe(".docx");
  });

  it("returns .xlsx for Excel spreadsheets", () => {
    expect(
      mimeToExtension(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
    ).toBe(".xlsx");
  });

  it("returns empty string for unknown MIME type", () => {
    expect(mimeToExtension("application/x-unknown")).toBe("");
  });
});

// ─── WhatsAppBot media handling ─────────────────────────────────────

describe("WhatsAppBot media handling", () => {
  let tmpDir: string;
  let bot: WhatsAppBot;
  let mockCore: any;
  let mockApi: any;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "wa-bot-test-"));

    // Stub fetch globally so WhatsAppApi constructor doesn't need real network
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ messages: [{ id: "wamid.resp1" }] }),
        json: async () => ({ messages: [{ id: "wamid.resp1" }] }),
      })),
    );

    const senderStorePath = path.join(tmpDir, "senders.json");
    bot = new WhatsAppBot(
      {
        phoneNumberId: "phone123",
        accessToken: "token456",
        appSecret: "secret789",
        verifyToken: "verify000",
      },
      senderStorePath,
      tmpDir,
    );

    mockCore = {
      runPrompt: vi.fn(async () => ({
        text: "I see your image!",
        stopReason: "end_turn",
      })),
      reset: vi.fn(),
      abort: vi.fn(),
    };

    // Access private api field via any cast to set up spies
    mockApi = (bot as any).api;
    vi.spyOn(mockApi, "getMediaUrl").mockResolvedValue({
      url: "https://media.whatsapp.com/download/abc123",
      mimeType: "image/jpeg",
    });
    vi.spyOn(mockApi, "downloadMedia").mockResolvedValue(
      Buffer.from("fake-image-data"),
    );
    vi.spyOn(mockApi, "markAsRead").mockResolvedValue(undefined);
    vi.spyOn(mockApi, "sendText").mockResolvedValue({ messageId: "wamid.resp1" });

    // Set the private core field
    (bot as any).core = mockCore;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("downloads and saves image, passes file path to prompt", async () => {
    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.img001",
      timestamp: "1700000000",
      type: "image",
      image: { id: "media-id-123", mime_type: "image/jpeg", caption: "Look at this" },
    };

    await (bot as any).handleInboundMessage(msg);

    // Should have fetched media URL and downloaded
    expect(mockApi.getMediaUrl).toHaveBeenCalledWith("media-id-123");
    expect(mockApi.downloadMedia).toHaveBeenCalledWith(
      "https://media.whatsapp.com/download/abc123",
    );

    // Should have saved the file
    const expectedPath = path.join(tmpDir, ".openwolf", "media", "image_wamid.img001.jpg");
    const fileExists = await fs.access(expectedPath).then(
      () => true,
      () => false,
    );
    expect(fileExists).toBe(true);

    // Should have called runPrompt with the file path and caption
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: `User sent [image]: ${expectedPath}\nCaption: Look at this`,
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("downloads image without caption", async () => {
    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.img002",
      timestamp: "1700000001",
      type: "image",
      image: { id: "media-id-456", mime_type: "image/png" },
    };

    await (bot as any).handleInboundMessage(msg);

    const expectedPath = path.join(tmpDir, ".openwolf", "media", "image_wamid.img002.jpg");
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: `User sent [image]: ${expectedPath}`,
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("downloads audio message", async () => {
    vi.spyOn(mockApi, "getMediaUrl").mockResolvedValue({
      url: "https://media.whatsapp.com/download/audio789",
      mimeType: "audio/ogg",
    });

    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.aud001",
      timestamp: "1700000002",
      type: "audio",
      audio: { id: "media-id-789", mime_type: "audio/ogg" },
    };

    await (bot as any).handleInboundMessage(msg);

    const expectedPath = path.join(tmpDir, ".openwolf", "media", "audio_wamid.aud001.ogg");
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: `User sent [audio]: ${expectedPath}`,
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("downloads document with caption", async () => {
    vi.spyOn(mockApi, "getMediaUrl").mockResolvedValue({
      url: "https://media.whatsapp.com/download/doc000",
      mimeType: "application/pdf",
    });

    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.doc001",
      timestamp: "1700000003",
      type: "document",
      document: {
        id: "media-id-doc",
        mime_type: "application/pdf",
        filename: "report.pdf",
        caption: "Monthly report",
      },
    };

    await (bot as any).handleInboundMessage(msg);

    const expectedPath = path.join(tmpDir, ".openwolf", "media", "document_wamid.doc001.pdf");
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: `User sent [document]: ${expectedPath}\nCaption: Monthly report`,
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("downloads video message", async () => {
    vi.spyOn(mockApi, "getMediaUrl").mockResolvedValue({
      url: "https://media.whatsapp.com/download/vid111",
      mimeType: "video/mp4",
    });

    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.vid001",
      timestamp: "1700000004",
      type: "video",
      video: { id: "media-id-vid", mime_type: "video/mp4" },
    };

    await (bot as any).handleInboundMessage(msg);

    const expectedPath = path.join(tmpDir, ".openwolf", "media", "video_wamid.vid001.mp4");
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: `User sent [video]: ${expectedPath}`,
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("downloads sticker message", async () => {
    vi.spyOn(mockApi, "getMediaUrl").mockResolvedValue({
      url: "https://media.whatsapp.com/download/stk222",
      mimeType: "image/webp",
    });

    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.stk001",
      timestamp: "1700000005",
      type: "sticker",
      sticker: { id: "media-id-stk", mime_type: "image/webp" },
    };

    await (bot as any).handleInboundMessage(msg);

    const expectedPath = path.join(tmpDir, ".openwolf", "media", "sticker_wamid.stk001.webp");
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: `User sent [sticker]: ${expectedPath}`,
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("handles download failure gracefully", async () => {
    vi.spyOn(mockApi, "getMediaUrl").mockRejectedValue(
      new Error("Network timeout"),
    );

    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.fail001",
      timestamp: "1700000006",
      type: "image",
      image: { id: "media-id-fail", mime_type: "image/jpeg" },
    };

    await (bot as any).handleInboundMessage(msg);

    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: "User sent [image] (download failed: Network timeout)",
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("handles downloadMedia failure gracefully", async () => {
    vi.spyOn(mockApi, "downloadMedia").mockRejectedValue(
      new Error("403 Forbidden"),
    );

    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.fail002",
      timestamp: "1700000007",
      type: "audio",
      audio: { id: "media-id-fail2", mime_type: "audio/ogg" },
    };

    await (bot as any).handleInboundMessage(msg);

    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: "User sent [audio] (download failed: 403 Forbidden)",
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });

  it("still handles text messages normally", async () => {
    const msg: InboundMessage = {
      from: "+1234567890",
      id: "wamid.txt001",
      timestamp: "1700000008",
      type: "text",
      text: { body: "Hello there" },
    };

    await (bot as any).handleInboundMessage(msg);

    expect(mockApi.getMediaUrl).not.toHaveBeenCalled();
    expect(mockCore.runPrompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionKey: "wa:default:+1234567890",
      prompt: "Hello there",
      channel: "whatsapp",
      accountId: "default",
      userId: "+1234567890",
      chatType: "direct",
    }));
  });
});

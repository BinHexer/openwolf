import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

const { mockImapClient, mockTransport, mockSimpleParser } = vi.hoisted(() => {
  const mockImapClient = {
    connect: vi.fn().mockResolvedValue(undefined),
    mailboxOpen: vi.fn().mockResolvedValue({}),
    search: vi.fn().mockResolvedValue([]),
    fetchOne: vi.fn(),
    messageFlagsAdd: vi.fn().mockResolvedValue(true),
    logout: vi.fn().mockResolvedValue(undefined),
  };

  const mockTransport = {
    sendMail: vi.fn().mockResolvedValue({ messageId: "test-id" }),
    close: vi.fn(),
  };

  const mockSimpleParser = vi.fn();

  return { mockImapClient, mockTransport, mockSimpleParser };
});

vi.mock("imapflow", () => ({
  ImapFlow: vi.fn().mockImplementation(() => mockImapClient),
}));

vi.mock("nodemailer", () => ({
  createTransport: vi.fn().mockReturnValue(mockTransport),
}));

vi.mock("mailparser", () => ({
  simpleParser: mockSimpleParser,
}));

import { GmailChannel, startGmailChannel } from "./gmail-channel.js";

const mockConfig = {
  gmail: {
    enabled: true,
    imap: { host: "imap.gmail.com", port: 993, secure: true },
    smtp: { host: "smtp.gmail.com", port: 587, secure: false },
    auth: { user: "bot@gmail.com", pass: "test-pass" },
    allowFrom: ["allowed@example.com"],
    pollIntervalMs: 60_000,
  },
} as any;

const mockCore = {
  runPrompt: vi.fn().mockResolvedValue({ text: "response", stopReason: "end" }),
} as any;

describe("GmailChannel", () => {
  let channel: GmailChannel;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    channel = new GmailChannel();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("start() throws if gmail not enabled", async () => {
    const cfg = { gmail: { enabled: false } } as any;
    await expect(channel.start({ core: mockCore, cfg })).rejects.toThrow(
      "Gmail channel is not enabled in config.",
    );
  });

  it("start() throws if gmail config is missing", async () => {
    const cfg = {} as any;
    await expect(channel.start({ core: mockCore, cfg })).rejects.toThrow(
      "Gmail channel is not enabled in config.",
    );
  });

  it("start() throws if allowFrom is empty", async () => {
    const cfg = {
      gmail: {
        enabled: true,
        imap: { host: "imap.gmail.com", port: 993, secure: true },
        smtp: { host: "smtp.gmail.com", port: 587, secure: false },
        auth: { user: "bot@gmail.com", pass: "test-pass" },
        allowFrom: [],
      },
    } as any;
    await expect(channel.start({ core: mockCore, cfg })).rejects.toThrow(
      "gmail.allowFrom must be non-empty.",
    );
  });

  it("start() connects IMAP and creates SMTP transport when configured correctly", async () => {
    await channel.start({ core: mockCore, cfg: mockConfig });

    expect(mockImapClient.connect).toHaveBeenCalledOnce();

    const { ImapFlow } = await import("imapflow");
    expect(ImapFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "imap.gmail.com",
        port: 993,
        secure: true,
        auth: { user: "bot@gmail.com", pass: "test-pass" },
        logger: false,
      }),
    );

    const { createTransport } = await import("nodemailer");
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.gmail.com",
        port: 587,
        secure: false,
        auth: { user: "bot@gmail.com", pass: "test-pass" },
      }),
    );

    await channel.stop();
  });

  it("sendMessage() sends email via SMTP", async () => {
    await channel.start({ core: mockCore, cfg: mockConfig });

    await channel.sendMessage(
      { channel: "gmail", recipientId: "someone@example.com" },
      "Hello from OpenWolf",
    );

    expect(mockTransport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "bot@gmail.com",
        to: "someone@example.com",
        text: "Hello from OpenWolf",
        subject: "OpenWolf",
      }),
    );

    await channel.stop();
  });

  it("sendMessage() applies reply headers when thread info exists", async () => {
    await channel.start({ core: mockCore, cfg: mockConfig });

    // Simulate having received an email (populating threadMap) by calling pollInbox
    // with a matching sender
    mockSimpleParser.mockResolvedValueOnce({
      from: { value: [{ address: "allowed@example.com" }] },
      text: "Hello",
      messageId: "<original@example.com>",
      subject: "Test Subject",
      date: new Date("2026-01-15T12:00:00Z"),
    });

    mockImapClient.search.mockResolvedValueOnce([1]);
    mockImapClient.fetchOne.mockResolvedValueOnce({
      source: Buffer.from("raw email"),
      uid: 1,
    });

    await channel.pollInbox();

    // Now send a reply
    mockTransport.sendMail.mockClear();
    await channel.sendMessage(
      { channel: "gmail", recipientId: "allowed@example.com" },
      "Reply text",
    );

    expect(mockTransport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "bot@gmail.com",
        to: "allowed@example.com",
        text: "Reply text",
        subject: "Re: Test Subject",
        inReplyTo: "<original@example.com>",
        references: "<original@example.com>",
      }),
    );

    await channel.stop();
  });

  it("stop() cleans up resources", async () => {
    await channel.start({ core: mockCore, cfg: mockConfig });
    await channel.stop();

    expect(mockImapClient.logout).toHaveBeenCalledOnce();
    expect(mockTransport.close).toHaveBeenCalledOnce();
  });

  it("startGmailChannel() convenience function returns a started channel", async () => {
    const result = await startGmailChannel({ cfg: mockConfig, core: mockCore });

    expect(result).toBeInstanceOf(GmailChannel);
    expect(result.id).toBe("gmail");
    expect(result.name).toBe("Gmail IMAP/SMTP");
    expect(mockImapClient.connect).toHaveBeenCalled();

    await result.stop();
  });

  it("pollInbox() skips messages from disallowed senders", async () => {
    mockSimpleParser.mockResolvedValueOnce({
      from: { value: [{ address: "stranger@example.com" }] },
      text: "Hello",
      messageId: "<stranger@example.com>",
      subject: "Spam",
    });

    mockImapClient.search.mockResolvedValueOnce([1]);
    mockImapClient.fetchOne.mockResolvedValueOnce({
      source: Buffer.from("raw email"),
      uid: 1,
    });

    await channel.start({ core: mockCore, cfg: mockConfig });
    mockCore.runPrompt.mockClear();

    await channel.pollInbox();

    // runPrompt should NOT have been called for a disallowed sender
    expect(mockCore.runPrompt).not.toHaveBeenCalled();
    // But the message should still be marked as seen
    expect(mockImapClient.messageFlagsAdd).toHaveBeenCalled();

    await channel.stop();
  });

  it("pollInbox() processes allowed sender and calls runPrompt", async () => {
    await channel.start({ core: mockCore, cfg: mockConfig });

    // Wait for the immediate poll (fire-and-forget) from start() to complete
    await vi.advanceTimersToNextTimerAsync();

    // Now clear mocks and set up for our explicit pollInbox call
    mockCore.runPrompt.mockClear();
    mockTransport.sendMail.mockClear();
    mockImapClient.messageFlagsAdd.mockClear();

    mockSimpleParser.mockResolvedValueOnce({
      from: { value: [{ address: "allowed@example.com" }] },
      text: "What is 2+2?",
      messageId: "<msg-1@example.com>",
      subject: "Math",
      date: new Date("2026-01-15T12:00:00Z"),
    });

    mockImapClient.search.mockResolvedValueOnce([42]);
    mockImapClient.fetchOne.mockResolvedValueOnce({
      source: Buffer.from("raw email"),
      uid: 42,
    });

    await channel.pollInbox();

    expect(mockCore.runPrompt).toHaveBeenCalledWith({
      sessionKey: "email:allowed@example.com",
      prompt: "What is 2+2?",
      channel: "gmail",
      userId: "allowed@example.com",
      chatType: "direct",
    });

    expect(mockTransport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "allowed@example.com",
        text: "response",
      }),
    );

    await channel.stop();
  });
});

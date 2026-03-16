import { ImapFlow } from "imapflow";
import { createTransport, type Transporter } from "nodemailer";
import { simpleParser } from "mailparser";
import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import { buildReplyHeaders, type EmailThreadInfo } from "./email-threading.js";
import { enforceOutboundRecipient, type OutboundPolicy } from "../core/outbound-policy.js";

const MAX_SOURCE_BYTES = 10 * 1024 * 1024; // 10 MB

export class GmailChannel implements ChannelAdapter {
  readonly id = "gmail";
  readonly name = "Gmail IMAP/SMTP";

  private imapClient: ImapFlow | undefined;
  private smtpTransport: Transporter | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private core: OpenWolfCore | undefined;
  private cfg: OpenWolfConfig | undefined;
  private allowFrom = new Set<string>();
  private stopping = false;
  private threadMap = new Map<string, EmailThreadInfo>();
  private outboundPolicy: OutboundPolicy | undefined;

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const { core, cfg } = params;

    if (!cfg.gmail?.enabled) {
      throw new Error("Gmail channel is not enabled in config.");
    }

    if (!cfg.gmail.allowFrom || cfg.gmail.allowFrom.length === 0) {
      throw new Error("gmail.allowFrom must be non-empty.");
    }

    this.core = core;
    this.cfg = cfg;
    this.outboundPolicy = cfg.outboundPolicy;
    this.stopping = false;

    for (const email of cfg.gmail.allowFrom) {
      this.allowFrom.add(email.toLowerCase());
    }

    this.imapClient = new ImapFlow({
      host: cfg.gmail.imap.host,
      port: cfg.gmail.imap.port,
      secure: cfg.gmail.imap.secure,
      auth: {
        user: cfg.gmail.auth.user,
        pass: cfg.gmail.auth.pass,
      },
      logger: false,
    });

    this.smtpTransport = createTransport({
      host: cfg.gmail.smtp.host,
      port: cfg.gmail.smtp.port,
      secure: cfg.gmail.smtp.secure,
      auth: {
        user: cfg.gmail.auth.user,
        pass: cfg.gmail.auth.pass,
      },
    });

    await this.imapClient.connect();

    const intervalMs = cfg.gmail.pollIntervalMs ?? 30_000;

    this.pollTimer = setInterval(() => {
      void this.pollInbox();
    }, intervalMs);

    // Immediate first poll
    void this.pollInbox();

    process.stdout.write(`Gmail channel started (polling every ${intervalMs}ms)\n`);
  }

  async pollInbox(): Promise<void> {
    if (this.stopping || !this.imapClient || !this.core || !this.cfg?.gmail) {
      return;
    }

    try {
      const mailbox = this.cfg.gmail.mailbox ?? "INBOX";
      await this.imapClient.mailboxOpen(mailbox);

      const uids = await this.imapClient.search({ seen: false }, { uid: true });
      if (!uids || uids.length === 0) {
        return;
      }

      for (const uid of uids) {
        if (this.stopping) break;

        try {
          const msg = await this.imapClient.fetchOne(String(uid), { source: true }, { uid: true });
          if (!msg || !msg.source) continue;

          // Skip oversized messages
          if (msg.source.byteLength > MAX_SOURCE_BYTES) {
            await this.imapClient.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
            continue;
          }

          const parsed = await simpleParser(msg.source);
          const senderEmail = parsed.from?.value?.[0]?.address?.toLowerCase();

          if (!senderEmail || !this.allowFrom.has(senderEmail)) {
            await this.imapClient.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
            continue;
          }

          const textBody = parsed.text ?? "";
          const sessionKey = `email:${senderEmail}`;

          // Store thread info for reply threading
          this.threadMap.set(senderEmail, {
            messageId: parsed.messageId ?? "",
            inReplyTo: parsed.inReplyTo as string | undefined,
            references: Array.isArray(parsed.references)
              ? parsed.references
              : parsed.references
                ? [parsed.references]
                : undefined,
            subject: typeof parsed.subject === "string" ? parsed.subject : "OpenWolf",
            from: senderEmail,
            to: this.cfg.gmail.auth.user,
            date: parsed.date ?? new Date(),
          });

          const result = await this.core.runPrompt({
            sessionKey,
            prompt: textBody,
            channel: "gmail",
            userId: senderEmail,
            chatType: "direct",
          });
          await this.sendMessage({ channel: "gmail", recipientId: senderEmail }, result.text);
          await this.imapClient.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        } catch (err) {
          console.error(`Gmail: error processing uid ${uid}:`, err);
        }
      }
    } catch (err) {
      console.error("Gmail: pollInbox error:", err);
    }
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    if (!this.smtpTransport || !this.cfg?.gmail) {
      throw new Error("Gmail channel is not started.");
    }

    enforceOutboundRecipient(this.outboundPolicy, "gmail", target.recipientId);

    const mailOptions: {
      from: string;
      to: string;
      text: string;
      subject: string;
      inReplyTo?: string;
      references?: string;
    } = {
      from: this.cfg.gmail.auth.user,
      to: target.recipientId,
      text,
      subject: "OpenWolf",
    };

    const threadInfo = this.threadMap.get(target.recipientId);
    if (threadInfo) {
      const replyHeaders = buildReplyHeaders(threadInfo);
      mailOptions.subject = replyHeaders.subject;
      mailOptions.inReplyTo = replyHeaders.inReplyTo;
      mailOptions.references = replyHeaders.references;
    }

    await this.smtpTransport.sendMail(mailOptions);
  }

  async stop(): Promise<void> {
    this.stopping = true;

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }

    await this.imapClient?.logout();
    this.smtpTransport?.close();
  }
}

export async function startGmailChannel(params: {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
}): Promise<GmailChannel> {
  const channel = new GmailChannel();
  await channel.start(params);
  return channel;
}

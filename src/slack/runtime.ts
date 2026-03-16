import crypto from "node:crypto";
import http from "node:http";
import process from "node:process";
import type { AgentEvent } from "@mariozechner/pi-agent-core";
import type { OpenWolfCore, OpenWolfEvent, RunChatType } from "../core/agent-runner.js";
import type { ChannelTarget } from "../core/channel.js";
import type {
  SlackAccountConfig,
  SlackReplyToMode,
  SlackStreamMode,
  OpenWolfConfig,
} from "../core/config.js";
import { extractFileTags, stripFileTags } from "../core/file-handler.js";
import { SlackApi } from "./api.js";
import {
  applySlackStreamDelta,
  createInitialSlackDraftState,
  DEFAULT_SLACK_STATUS_TEXT,
} from "./draft-stream.js";

type SlackEventEnvelope = {
  type?: string;
  challenge?: string;
  event?: SlackMessageEvent;
  event_id?: string;
};

type SlackMessageEvent = {
  type?: string;
  subtype?: string;
  bot_id?: string;
  channel?: string;
  user?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
};

type NativeStreamHandle = {
  append: (delta: string) => Promise<void>;
  finalize: (finalText: string) => Promise<void>;
  cancel: () => Promise<void>;
};

const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_MAX_BODY_BYTES = 256_000;
const STREAM_UPDATE_THROTTLE_MS = 300;
const MAX_SLACK_MESSAGE_CHARS = 38_000;

function splitSlackMessage(text: string, maxLen = 3500): string[] {
  const out: string[] = [];
  let buf = text.trim();
  while (buf.length > maxLen) {
    const slice = buf.slice(0, maxLen);
    const cut = Math.max(
      slice.lastIndexOf("\n\n"),
      slice.lastIndexOf("\n"),
      slice.lastIndexOf(". "),
    );
    const idx = cut > 500 ? cut : maxLen;
    out.push(buf.slice(0, idx).trim());
    buf = buf.slice(idx).trim();
  }
  if (buf) out.push(buf);
  return out.length > 0 ? out : ["(empty)"];
}

function clampSlackMessage(text: string): string {
  const trimmed = text.trim();
  const normalized = trimmed || "(empty)";
  if (normalized.length <= MAX_SLACK_MESSAGE_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_SLACK_MESSAGE_CHARS - 3)}...`;
}

function readBody(req: http.IncomingMessage, maxBodyBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBodyBytes) {
        rejected = true;
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!rejected) {
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    });
    req.on("error", (err) => {
      if (!rejected) {
        reject(err);
      }
    });
  });
}

function parsePath(url: string): string {
  return url.split("?")[0] ?? "/";
}

function extractTextDelta(event: AgentEvent | OpenWolfEvent): string | undefined {
  if (event.type !== "message_update") return undefined;
  const payload = (event as unknown as { assistantMessageEvent?: { type?: string; delta?: string } }).assistantMessageEvent;
  if (!payload || payload.type !== "text_delta" || typeof payload.delta !== "string") {
    return undefined;
  }
  return payload.delta;
}

function resolveChatType(channelId: string, threadTs?: string): RunChatType {
  if (threadTs) return "thread";
  return channelId.startsWith("D") ? "direct" : "group";
}

function normalizePromptText(text: string): string {
  const strippedMentions = text.replace(/<@[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return strippedMentions || text.trim();
}

function shouldHandleChannelMessage(event: SlackMessageEvent): boolean {
  const text = event.text?.trim() ?? "";
  const channelId = event.channel ?? "";
  if (!text || !channelId) return false;
  if (channelId.startsWith("D")) return true;
  if (event.thread_ts?.trim()) return true;
  return /<@[^>]+>/.test(text);
}

export function verifySlackSignature(params: {
  rawBody: string;
  signature: string | undefined;
  timestamp: string | undefined;
  signingSecret: string;
  nowMs?: number;
}): boolean {
  const signature = params.signature?.trim();
  const timestamp = params.timestamp?.trim();
  if (!signature || !timestamp) return false;
  if (!signature.startsWith("v0=")) return false;

  const requestTs = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(requestTs) || requestTs <= 0) return false;
  const now = params.nowMs ?? Date.now();
  if (Math.abs(now - requestTs * 1000) > SIGNATURE_WINDOW_MS) {
    return false;
  }

  const base = `v0:${timestamp}:${params.rawBody}`;
  const expected = `v0=${crypto.createHmac("sha256", params.signingSecret).update(base).digest("hex")}`;
  if (expected.length !== signature.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected, "utf8"),
      Buffer.from(signature, "utf8"),
    );
  } catch {
    return false;
  }
}

export function resolveSlackReplyThreadTs(params: {
  messageTs?: string;
  threadTs?: string;
  replyToMode?: SlackReplyToMode;
}): string | undefined {
  const mode = params.replyToMode ?? "auto";
  if (mode === "never_thread") return undefined;
  if (mode === "always_thread") {
    return params.threadTs?.trim() || params.messageTs?.trim() || undefined;
  }
  return params.threadTs?.trim() || undefined;
}

export function buildSlackSessionKey(params: {
  accountId: string;
  channelId: string;
  senderId: string;
  threadTs?: string;
}): string {
  if (params.threadTs?.trim()) {
    return `slack:${params.accountId}:${params.channelId}:thread:${params.threadTs.trim()}`;
  }
  if (params.channelId.startsWith("D")) {
    return `slack:${params.accountId}:dm:${params.senderId}`;
  }
  return `slack:${params.accountId}:${params.channelId}:user:${params.senderId}`;
}

export class SlackRuntime {
  readonly accountId: string;
  readonly account: SlackAccountConfig;

  private readonly api: SlackApi;
  private server: http.Server | null = null;
  private core: OpenWolfCore | null = null;
  private cfg: OpenWolfConfig | null = null;
  private replayKeys = new Map<string, number>();
  private replayPruneTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: { accountId: string; account: SlackAccountConfig }) {
    this.accountId = options.accountId;
    this.account = options.account;
    this.api = new SlackApi(options.account.botToken);
  }

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    this.core = params.core;
    this.cfg = params.cfg;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        process.stderr.write(`Slack runtime error: ${err instanceof Error ? err.message : String(err)}\n`);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal_error" }));
        }
      });
    });
    const port = this.account.webhookPort ?? 3050;
    this.replayPruneTimer = setInterval(() => this.pruneReplayKeys(), 60_000);
    await new Promise<void>((resolve) => {
      this.server!.listen(port, () => resolve());
    });
    process.stdout.write(`Slack webhook listening on port ${port} (${this.accountId})\n`);
  }

  async stop(): Promise<void> {
    if (this.replayPruneTimer) {
      clearInterval(this.replayPruneTimer);
      this.replayPruneTimer = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
      });
      this.server = null;
    }
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    const chunks = splitSlackMessage(text);
    const threadTs = target.threadId?.trim() || undefined;
    for (const chunk of chunks) {
      await this.api.postMessage({
        channel: target.recipientId,
        text: chunk,
        threadTs,
      });
    }
  }

  async editMessage(target: ChannelTarget, messageTs: string, text: string): Promise<void> {
    await this.api.updateMessage({
      channel: target.recipientId,
      ts: messageTs,
      text: clampSlackMessage(text),
    });
  }

  async deleteMessage(target: ChannelTarget, messageTs: string): Promise<void> {
    await this.api.deleteMessage({ channel: target.recipientId, ts: messageTs });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const path = parsePath(req.url ?? "/");
    const webhookPath = this.account.webhookPath?.trim() || "/slack/events";
    if (path !== webhookPath) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readBody(req, DEFAULT_MAX_BODY_BYTES);
    } catch (err) {
      if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "payload_too_large" }));
        return;
      }
      throw err;
    }

    const signature = req.headers["x-slack-signature"];
    const timestamp = req.headers["x-slack-request-timestamp"];
    if (
      !verifySlackSignature({
        rawBody,
        signature: Array.isArray(signature) ? signature[0] : signature,
        timestamp: Array.isArray(timestamp) ? timestamp[0] : timestamp,
        signingSecret: this.account.signingSecret,
      })
    ) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_signature" }));
      return;
    }

    let payload: SlackEventEnvelope;
    try {
      payload = JSON.parse(rawBody) as SlackEventEnvelope;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_json" }));
      return;
    }

    if (payload.type === "url_verification") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ challenge: payload.challenge ?? "" }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));

    if (payload.event_id) {
      const seenAt = this.replayKeys.get(payload.event_id);
      const now = Date.now();
      if (seenAt !== undefined && now - seenAt < SIGNATURE_WINDOW_MS) {
        return;
      }
      this.replayKeys.set(payload.event_id, now);
    }

    void this.dispatchEvent(payload).catch((err) => {
      process.stderr.write(`Slack dispatch error: ${err instanceof Error ? err.message : String(err)}\n`);
    });
  }

  private async dispatchEvent(payload: SlackEventEnvelope): Promise<void> {
    if (!this.core || !this.cfg) return;
    if (payload.type !== "event_callback") return;
    const event = payload.event;
    if (!event || event.type !== "message") return;
    if (event.subtype || event.bot_id) return;
    if (!event.channel || !event.user || !event.ts || !event.text?.trim()) return;
    if (!shouldHandleChannelMessage(event)) return;

    if (this.account.allowUserIds?.length && !this.account.allowUserIds.includes(event.user)) {
      return;
    }
    if (this.account.allowChannelIds?.length && !this.account.allowChannelIds.includes(event.channel)) {
      return;
    }

    const channelId = event.channel;
    const senderId = event.user;
    const threadHint = resolveSlackReplyThreadTs({
      messageTs: event.ts,
      threadTs: event.thread_ts,
      replyToMode: this.account.replyToMode,
    });
    const sessionThreadTs =
      event.thread_ts?.trim() ||
      (this.account.replyToMode === "always_thread" ? event.ts?.trim() : undefined);
    const sessionKey = buildSlackSessionKey({
      accountId: this.accountId,
      channelId,
      senderId,
      threadTs: sessionThreadTs,
    });
    const target: ChannelTarget = {
      channel: "slack",
      recipientId: channelId,
      threadId: threadHint,
      accountId: this.accountId,
    };

    const streamingEnabled =
      (this.cfg.features?.slackStreaming ?? true) && (this.account.streaming ?? true);
    const streamMode = (this.account.streamMode ?? "replace") as SlackStreamMode;

    let draftMessageTs: string | undefined;
    let nativeStream: NativeStreamHandle | undefined;
    let triedNative = false;
    let streamState = createInitialSlackDraftState({
      mode: streamMode,
      statusText: DEFAULT_SLACK_STATUS_TEXT,
    });
    let lastPreviewText = streamState.previewText;
    let lastPreviewAt = 0;
    let streamSync = Promise.resolve();

    const ensureDraft = async (): Promise<void> => {
      if (draftMessageTs) return;
      const seedText = clampSlackMessage(lastPreviewText || DEFAULT_SLACK_STATUS_TEXT);
      const posted = await this.api.postMessage({
        channel: channelId,
        text: seedText,
        threadTs: threadHint,
      });
      draftMessageTs = posted.ts;
    };

    const applyStreamingDelta = (delta: string): void => {
      if (!delta || !streamingEnabled) return;
      streamSync = streamSync
        .then(async () => {
          streamState = applySlackStreamDelta(streamState, delta, {
            mode: streamMode,
            statusText: DEFAULT_SLACK_STATUS_TEXT,
          });

          if (threadHint && !triedNative) {
            triedNative = true;
            nativeStream = await this.tryStartNativeStream(channelId, threadHint);
          }

          if (nativeStream) {
            try {
              await nativeStream.append(delta);
              lastPreviewText = streamState.previewText;
              return;
            } catch {
              await nativeStream.cancel().catch(() => undefined);
              nativeStream = undefined;
            }
          }

          if (!streamState.previewText) return;
          const now = Date.now();
          if (now - lastPreviewAt < STREAM_UPDATE_THROTTLE_MS) {
            return;
          }
          await ensureDraft();
          if (!draftMessageTs) return;
          const nextPreview = clampSlackMessage(streamState.previewText);
          if (nextPreview === lastPreviewText) return;
          await this.api.updateMessage({
            channel: channelId,
            ts: draftMessageTs,
            text: nextPreview,
          });
          lastPreviewText = nextPreview;
          lastPreviewAt = now;
        })
        .catch(() => undefined);
    };

    try {
      const result = await this.core.runPrompt({
        sessionKey,
        prompt: normalizePromptText(event.text),
        channel: "slack",
        accountId: this.accountId,
        userId: senderId,
        chatType: resolveChatType(channelId, sessionThreadTs),
        onEvent: (evt) => {
          const delta = extractTextDelta(evt);
          if (delta) {
            applyStreamingDelta(delta);
          }
        },
      });

      await streamSync;
      const finalText = result.text?.trim() ?? "";
      const fileTags = extractFileTags(finalText);
      const bodyText = fileTags.length > 0 ? stripFileTags(finalText).trim() : finalText;
      const fileLines = fileTags.map((tag) => `- ${tag.path}`).join("\n");
      const finalBody = fileTags.length > 0
        ? [bodyText, `Generated files:\n${fileLines}`].filter(Boolean).join("\n\n")
        : bodyText;
      const finalReason = fileTags.length > 0 ? "media" : "final";

      if (result.stopReason === "aborted" || !finalBody) {
        await this.cleanupStreamArtifacts({
          channelId,
          draftMessageTs,
          nativeStream,
          reason: "no-reply",
        });
        return;
      }

      const finalRenderable = clampSlackMessage(finalBody);

      if (nativeStream) {
        const finalized = await nativeStream
          .finalize(finalRenderable)
          .then(() => true)
          .catch(() => false);
        if (finalized) {
          await this.cleanupStreamArtifacts({
            channelId,
            draftMessageTs,
            nativeStream,
            reason: finalReason,
          });
          return;
        }
      }

      if (draftMessageTs) {
        await this.api.updateMessage({
          channel: channelId,
          ts: draftMessageTs,
          text: finalRenderable,
        });
        await this.cleanupStreamArtifacts({
          channelId,
          draftMessageTs,
          nativeStream,
          reason: finalReason,
        });
        return;
      }

      await this.sendMessage(target, finalRenderable);
      await this.cleanupStreamArtifacts({
        channelId,
        draftMessageTs,
        nativeStream,
        reason: finalReason,
      });
    } catch (err) {
      await this.cleanupStreamArtifacts({
        channelId,
        draftMessageTs,
        nativeStream,
        reason: "error",
      });
      await this.sendMessage(
        target,
        `Error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async tryStartNativeStream(
    channelId: string,
    threadTs: string,
  ): Promise<NativeStreamHandle | undefined> {
    // Native Slack stream APIs are not universally available for all apps/scopes.
    // If unavailable, callers gracefully fall back to draft edit streaming.
    try {
      const started = await this.api.startNativeStream({
        channel: channelId,
        threadTs,
        text: DEFAULT_SLACK_STATUS_TEXT,
      });
      if (!started.ts) {
        return undefined;
      }
      return {
        append: async (delta: string) => {
          await this.api.appendNativeStream({
            channel: channelId,
            ts: started.ts,
            text: delta,
          });
        },
        finalize: async (finalText: string) => {
          await this.api.stopNativeStream({
            channel: channelId,
            ts: started.ts,
            text: finalText,
          });
        },
        cancel: async () => {
          await this.api.stopNativeStream({
            channel: channelId,
            ts: started.ts,
          });
        },
      };
    } catch {
      return undefined;
    }
  }

  private async cleanupStreamArtifacts(params: {
    channelId: string;
    draftMessageTs?: string;
    nativeStream?: NativeStreamHandle;
    reason: "final" | "media" | "error" | "no-reply";
  }): Promise<void> {
    if (params.nativeStream && (params.reason === "error" || params.reason === "no-reply")) {
      await params.nativeStream.cancel().catch(() => undefined);
    }
    if (params.draftMessageTs && (params.reason === "error" || params.reason === "no-reply")) {
      await this.api.deleteMessage({
        channel: params.channelId,
        ts: params.draftMessageTs,
      }).catch(() => undefined);
    }
  }

  private pruneReplayKeys(): void {
    const cutoff = Date.now() - SIGNATURE_WINDOW_MS;
    for (const [key, ts] of this.replayKeys.entries()) {
      if (ts < cutoff) {
        this.replayKeys.delete(key);
      }
    }
  }
}

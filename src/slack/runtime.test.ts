import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSlackSessionKey,
  resolveSlackReplyThreadTs,
  verifySlackSignature,
} from "./runtime.js";

describe("slack runtime helpers", () => {
  it("verifies valid Slack signatures", () => {
    const rawBody = JSON.stringify({ type: "event_callback" });
    const signingSecret = "test-secret";
    const nowMs = Date.now();
    const timestamp = String(Math.floor(nowMs / 1000));
    const base = `v0:${timestamp}:${rawBody}`;
    const signature = `v0=${crypto.createHmac("sha256", signingSecret).update(base).digest("hex")}`;

    expect(
      verifySlackSignature({
        rawBody,
        signature,
        timestamp,
        signingSecret,
        nowMs,
      }),
    ).toBe(true);
  });

  it("rejects bad Slack signatures", () => {
    expect(
      verifySlackSignature({
        rawBody: "{}",
        signature: "v0=deadbeef",
        timestamp: String(Math.floor(Date.now() / 1000)),
        signingSecret: "secret",
      }),
    ).toBe(false);
  });

  it("builds per-thread and per-dm session keys", () => {
    expect(
      buildSlackSessionKey({
        accountId: "main",
        channelId: "C123",
        senderId: "U123",
        threadTs: "1700000000.1",
      }),
    ).toBe("slack:main:C123:thread:1700000000.1");

    expect(
      buildSlackSessionKey({
        accountId: "main",
        channelId: "D123",
        senderId: "U123",
      }),
    ).toBe("slack:main:dm:U123");
  });

  it("resolves reply thread behavior by replyToMode", () => {
    expect(
      resolveSlackReplyThreadTs({
        messageTs: "1700.1",
        threadTs: "1700.0",
        replyToMode: "auto",
      }),
    ).toBe("1700.0");
    expect(
      resolveSlackReplyThreadTs({
        messageTs: "1700.1",
        replyToMode: "always_thread",
      }),
    ).toBe("1700.1");
    expect(
      resolveSlackReplyThreadTs({
        messageTs: "1700.1",
        threadTs: "1700.0",
        replyToMode: "never_thread",
      }),
    ).toBeUndefined();
  });
});

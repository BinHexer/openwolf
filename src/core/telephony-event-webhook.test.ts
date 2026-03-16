import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TelephonyEventWebhookServer,
  parseTelephonyEventPayload,
  verifyTelephonyWebhookSignature,
  type TelephonyEventWebhookHandler,
} from "./telephony-event-webhook.js";

const SECRET = "telephony-secret";

function sign(body: string): string {
  return crypto.createHmac("sha256", SECRET).update(body).digest("hex");
}

function makePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event: "call.completed",
    conversation_id: "conv-1",
    agent_id: "agent-voice",
    direction: "outbound",
    from_number: "+15555550000",
    to_number: "+15555559999",
    transcript_summary: "customer confirmed appointment",
    ...overrides,
  };
}

describe("telephony event webhook", () => {
  let server: TelephonyEventWebhookServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it("accepts valid signed event", async () => {
    const handler = vi.fn<TelephonyEventWebhookHandler>(async () => ({ ok: true }));
    server = new TelephonyEventWebhookServer({
      providerId: "voice-api",
      port: 0,
      path: "/telephony/inbound",
      secret: SECRET,
      signatureHeader: "X-Phone-Agent-Webhook-Signature",
      triggerEvents: ["call.completed", "call.failed"],
    }, handler);
    await server.start();

    const body = JSON.stringify(makePayload());
    const res = await fetch(`http://127.0.0.1:${server.getPort()}/telephony/inbound`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Phone-Agent-Webhook-Signature": sign(body),
      },
      body,
    });

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]?.[0]).toMatchObject({
      providerId: "voice-api",
      event: "call.completed",
      conversationId: "conv-1",
      agentId: "agent-voice",
      direction: "outbound",
      fromNumber: "+15555550000",
      toNumber: "+15555559999",
      transcriptSummary: "customer confirmed appointment",
    });
  });

  it("rejects missing or invalid signatures", async () => {
    const handler = vi.fn<TelephonyEventWebhookHandler>(async () => ({ ok: true }));
    server = new TelephonyEventWebhookServer({
      providerId: "voice-api",
      port: 0,
      secret: SECRET,
      signatureHeader: "X-Phone-Agent-Webhook-Signature",
    }, handler);
    await server.start();

    const body = JSON.stringify(makePayload());

    const missing = await fetch(`http://127.0.0.1:${server.getPort()}/telephony/inbound`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(missing.status).toBe(401);

    const invalid = await fetch(`http://127.0.0.1:${server.getPort()}/telephony/inbound`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Phone-Agent-Webhook-Signature": "deadbeef",
      },
      body,
    });
    expect(invalid.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("rejects replayed events", async () => {
    const handler = vi.fn<TelephonyEventWebhookHandler>(async () => ({ ok: true }));
    server = new TelephonyEventWebhookServer({
      providerId: "voice-api",
      port: 0,
      secret: SECRET,
      triggerEvents: ["call.completed"],
    }, handler);
    await server.start();

    const body = JSON.stringify(makePayload());
    const headers = {
      "Content-Type": "application/json",
      "x-phone-agent-webhook-signature": sign(body),
      "x-idempotency-key": "idem-1",
    };

    const first = await fetch(`http://127.0.0.1:${server.getPort()}/telephony/inbound`, {
      method: "POST",
      headers,
      body,
    });
    const second = await fetch(`http://127.0.0.1:${server.getPort()}/telephony/inbound`, {
      method: "POST",
      headers,
      body,
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("filters out events not in triggerEvents", async () => {
    const handler = vi.fn<TelephonyEventWebhookHandler>(async () => ({ ok: true }));
    server = new TelephonyEventWebhookServer({
      providerId: "voice-api",
      port: 0,
      secret: SECRET,
      triggerEvents: ["call.failed"],
    }, handler);
    await server.start();

    const body = JSON.stringify(makePayload({ event: "call.completed" }));
    const res = await fetch(`http://127.0.0.1:${server.getPort()}/telephony/inbound`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-phone-agent-webhook-signature": sign(body),
      },
      body,
    });

    expect(res.status).toBe(202);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("telephony payload parsing helpers", () => {
  it("verifies HMAC signatures from hex header values", () => {
    const body = Buffer.from(JSON.stringify(makePayload()));
    expect(verifyTelephonyWebhookSignature(body, SECRET, sign(body.toString("utf8")))).toBe(true);
    expect(verifyTelephonyWebhookSignature(body, SECRET, "sha256=bad")).toBe(false);
  });

  it("parses expected aliases", () => {
    const parsed = parseTelephonyEventPayload({
      event_type: "call.failed",
      callId: "conv-22",
      agentId: "agent-two",
      from: "+15550001111",
      to: "+15559990000",
      summary: "short summary",
      failureReason: "timeout",
    }, "voice-api");

    expect(parsed).toMatchObject({
      providerId: "voice-api",
      event: "call.failed",
      conversationId: "conv-22",
      agentId: "agent-two",
      fromNumber: "+15550001111",
      toNumber: "+15559990000",
      transcriptSummary: "short summary",
      failureReason: "timeout",
    });
  });

  it("rejects invalid payloads", () => {
    expect(() => parseTelephonyEventPayload(null, "voice-api")).toThrow("Payload must be a JSON object");
    expect(() => parseTelephonyEventPayload({ from_number: "+1" }, "voice-api")).toThrow(
      "Missing required field: event",
    );
  });
});

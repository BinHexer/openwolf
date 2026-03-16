import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InboundWebhookServer,
  verifySignature,
  parseWebhookPayload,
  type WebhookHandler,
  type WebhookPayload,
} from "./inbound-webhook.js";

function makePayload(overrides: Partial<WebhookPayload> = {}): WebhookPayload {
  return {
    channel: "test",
    eventType: "message",
    sender: "user-1",
    text: "hello world",
    ...overrides,
  };
}

function sign(body: string, secret: string): string {
  const hmac = crypto.createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("hex");
  return `sha256=${hmac}`;
}

describe("InboundWebhookServer", () => {
  let server: InboundWebhookServer;
  let handler: ReturnType<typeof vi.fn<WebhookHandler>>;
  let baseUrl: string;

  beforeEach(async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0 }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;
  });

  afterEach(async () => {
    await server.stop();
  });

  it("rejects non-POST methods", async () => {
    const res = await fetch(`${baseUrl}/webhook`, { method: "GET" });
    expect(res.status).toBe(405);
    const body = await res.json();
    expect(body.code).toBe("METHOD_NOT_ALLOWED");
  });

  it("rejects unknown paths", async () => {
    const res = await fetch(`${baseUrl}/wrong`, { method: "POST" });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.code).toBe("NOT_FOUND");
  });

  it("accepts valid POST to configured path", async () => {
    const payload = makePayload();
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });

  it("rejects invalid JSON", async () => {
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json {{{",
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("INVALID_JSON");
  });

  it("rejects missing required fields", async () => {
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "test" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("INVALID_PAYLOAD");
    expect(body.error).toMatch(/Missing required field/);
  });

  it("calls handler with parsed payload", async () => {
    const payload = makePayload({ metadata: { key: "value" } });
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();

    const received = handler.mock.calls[0][0];
    expect(received.channel).toBe("test");
    expect(received.eventType).toBe("message");
    expect(received.sender).toBe("user-1");
    expect(received.text).toBe("hello world");
    expect(received.metadata).toEqual({ key: "value" });
  });

  it("returns 500 on handler error", async () => {
    handler.mockRejectedValueOnce(new Error("boom"));

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload()),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("HANDLER_ERROR");
    expect(body.error).toBe("boom");
  });
});

describe("InboundWebhookServer (with secret)", () => {
  const SECRET = "test-secret-key";
  let server: InboundWebhookServer;
  let handler: ReturnType<typeof vi.fn<WebhookHandler>>;
  let baseUrl: string;

  beforeEach(async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0, secret: SECRET }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;
  });

  afterEach(async () => {
    await server.stop();
  });

  it("verifies HMAC signature - correct signature accepted", async () => {
    const payload = JSON.stringify(makePayload());
    const signature = sign(payload, SECRET);

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": signature,
      },
      body: payload,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });

  it("verifies HMAC signature - wrong signature gets 401", async () => {
    const payload = JSON.stringify(makePayload());
    const wrongSignature = sign(payload, "wrong-secret");

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": wrongSignature,
      },
      body: payload,
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("INVALID_SIGNATURE");
  });

  it("rejects requests with no signature when secret is configured", async () => {
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload()),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("INVALID_SIGNATURE");
  });
});

describe("InboundWebhookServer (no secret)", () => {
  let server: InboundWebhookServer;
  let handler: ReturnType<typeof vi.fn<WebhookHandler>>;
  let baseUrl: string;

  beforeEach(async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0 }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;
  });

  afterEach(async () => {
    await server.stop();
  });

  it("skips signature check when no secret is configured", async () => {
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload()),
    });
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("InboundWebhookServer (body size limit)", () => {
  let server: InboundWebhookServer;
  let handler: ReturnType<typeof vi.fn<WebhookHandler>>;
  let baseUrl: string;

  beforeEach(async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0, maxBodyBytes: 128 }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;
  });

  afterEach(async () => {
    await server.stop();
  });

  it("rejects oversized body", async () => {
    const bigBody = "x".repeat(256);
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigBody,
    });
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.code).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("InboundWebhookServer (replay detection)", () => {
  let server: InboundWebhookServer;
  let handler: ReturnType<typeof vi.fn<WebhookHandler>>;
  let baseUrl: string;

  beforeEach(async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0, replayTtlMs: 60_000 }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;
  });

  afterEach(async () => {
    await server.stop();
  });

  it("detects replay - same idempotency key twice gets 409", async () => {
    const payload = JSON.stringify(makePayload());
    const idempotencyKey = "unique-key-123";

    const res1 = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": idempotencyKey,
      },
      body: payload,
    });
    expect(res1.status).toBe(200);

    const res2 = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": idempotencyKey,
      },
      body: payload,
    });
    expect(res2.status).toBe(409);
    const body = await res2.json();
    expect(body.code).toBe("REPLAY_DETECTED");

    // Handler should only have been called once.
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("InboundWebhookServer (metadata policy scoping)", () => {
  let server: InboundWebhookServer | null = null;
  let handler: ReturnType<typeof vi.fn<WebhookHandler>>;
  let baseUrl: string;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("preserves behavior for plain payloads without metadata fields", async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer(
      { port: 0, allowedAgentIds: ["agent-1"], allowedSessionKeyPrefixes: ["sess:"] },
      handler,
    );
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload()),
    });

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("rejects metadata.agentId not in allowlist", async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0, allowedAgentIds: ["agent-1"] }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload({ metadata: { agentId: "agent-2" } })),
    });

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("AGENT_NOT_ALLOWED");
    expect(handler).not.toHaveBeenCalled();
  });

  it("accepts metadata.agentId in allowlist", async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0, allowedAgentIds: ["agent-1"] }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload({ metadata: { agentId: "agent-1" } })),
    });

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("defaults to denying metadata.sessionKey override", async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer({ port: 0, allowedSessionKeyPrefixes: ["sess:"] }, handler);
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload({ metadata: { sessionKey: "sess:abc" } })),
    });

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("SESSION_KEY_OVERRIDE_NOT_ALLOWED");
    expect(handler).not.toHaveBeenCalled();
  });

  it("allows metadata.sessionKey override when explicitly enabled and prefix matches", async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer(
      { port: 0, allowSessionKeyOverride: true, allowedSessionKeyPrefixes: ["sess:"] },
      handler,
    );
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload({ metadata: { sessionKey: "sess:abc" } })),
    });

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("rejects metadata.sessionKey with non-allowed prefix", async () => {
    handler = vi.fn<WebhookHandler>(async () => ({ ok: true }));
    server = new InboundWebhookServer(
      { port: 0, allowSessionKeyOverride: true, allowedSessionKeyPrefixes: ["sess:"] },
      handler,
    );
    await server.start();
    baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload({ metadata: { sessionKey: "thread:abc" } })),
    });

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("SESSION_KEY_PREFIX_NOT_ALLOWED");
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("verifySignature", () => {
  const SECRET = "my-secret";

  it("returns true for correct signature", () => {
    const body = Buffer.from("hello world");
    const hmac = crypto.createHmac("sha256", SECRET).update(body).digest("hex");
    expect(verifySignature(body, SECRET, `sha256=${hmac}`)).toBe(true);
  });

  it("returns false for incorrect signature", () => {
    const body = Buffer.from("hello world");
    const wrongHmac = crypto.createHmac("sha256", "wrong-secret").update(body).digest("hex");
    expect(verifySignature(body, SECRET, `sha256=${wrongHmac}`)).toBe(false);
  });

  it("returns false for missing sha256= prefix", () => {
    const body = Buffer.from("hello world");
    const hmac = crypto.createHmac("sha256", SECRET).update(body).digest("hex");
    expect(verifySignature(body, SECRET, hmac)).toBe(false);
  });

  it("returns false for empty signature", () => {
    const body = Buffer.from("hello world");
    expect(verifySignature(body, SECRET, "")).toBe(false);
  });

  it("returns false for signature with wrong length", () => {
    const body = Buffer.from("hello world");
    expect(verifySignature(body, SECRET, "sha256=abc")).toBe(false);
  });
});

describe("parseWebhookPayload", () => {
  it("parses valid payload", () => {
    const result = parseWebhookPayload({
      channel: "telegram",
      eventType: "message",
      sender: "user-42",
      text: "hi there",
      metadata: { threadId: "t-1" },
    });

    expect(result.channel).toBe("telegram");
    expect(result.eventType).toBe("message");
    expect(result.sender).toBe("user-42");
    expect(result.text).toBe("hi there");
    expect(result.metadata).toEqual({ threadId: "t-1" });
  });

  it("parses payload without metadata", () => {
    const result = parseWebhookPayload({
      channel: "discord",
      eventType: "reaction",
      sender: "user-1",
      text: "thumbs up",
    });

    expect(result.channel).toBe("discord");
    expect(result.metadata).toBeUndefined();
  });

  it("throws on null input", () => {
    expect(() => parseWebhookPayload(null)).toThrow("Payload must be a JSON object");
  });

  it("throws on array input", () => {
    expect(() => parseWebhookPayload([1, 2, 3])).toThrow("Payload must be a JSON object");
  });

  it("throws on missing channel", () => {
    expect(() =>
      parseWebhookPayload({ eventType: "msg", sender: "u", text: "t" }),
    ).toThrow("Missing required field: channel");
  });

  it("throws on missing eventType", () => {
    expect(() =>
      parseWebhookPayload({ channel: "c", sender: "u", text: "t" }),
    ).toThrow("Missing required field: eventType");
  });

  it("throws on missing sender", () => {
    expect(() =>
      parseWebhookPayload({ channel: "c", eventType: "e", text: "t" }),
    ).toThrow("Missing required field: sender");
  });

  it("throws on missing text", () => {
    expect(() =>
      parseWebhookPayload({ channel: "c", eventType: "e", sender: "s" }),
    ).toThrow("Missing required field: text");
  });

  it("throws when required field is a number instead of string", () => {
    expect(() =>
      parseWebhookPayload({ channel: 42, eventType: "e", sender: "s", text: "t" }),
    ).toThrow("Missing required field: channel");
  });
});

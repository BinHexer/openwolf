import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import { TeamsChannel } from "./teams-channel.js";

const BOTFRAMEWORK_OPENID_CONFIG_URL =
  "https://login.botframework.com/v1/.well-known/openidconfiguration";
const BOTFRAMEWORK_JWKS_URL = "https://login.botframework.com/v1/.well-known/keys";
const TEST_JWT_KID = "teams-test-kid";
const TEST_KEY_PAIR = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const TEST_PUBLIC_JWK = TEST_KEY_PAIR.publicKey.export({
  format: "jwk",
}) as Record<string, unknown>;

/**
 * Helper: Send an HTTP request to a local server and return the response.
 */
async function sendRequest(
  port: number,
  method: string,
  path: string,
  body?: string,
  headers?: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const url = `http://127.0.0.1:${port}${path}`;
  const resp = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: body ?? undefined,
  });
  const text = await resp.text();
  return { status: resp.status, body: text };
}

function signJwt(
  payload: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
): string {
  const header = {
    alg: "RS256",
    typ: "JWT",
    kid: TEST_JWT_KID,
    ...headerOverrides,
  };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), TEST_KEY_PAIR.privateKey)
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

function installBotFrameworkFetchMocks(): () => void {
  const originalFetch = globalThis.fetch;
  const wrapped = vi.fn(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (url === BOTFRAMEWORK_OPENID_CONFIG_URL) {
        return new Response(
          JSON.stringify({ jwks_uri: BOTFRAMEWORK_JWKS_URL }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=300",
            },
          },
        );
      }

      if (url === BOTFRAMEWORK_JWKS_URL) {
        return new Response(
          JSON.stringify({
            keys: [
              {
                ...TEST_PUBLIC_JWK,
                kty: "RSA",
                use: "sig",
                alg: "RS256",
                kid: TEST_JWT_KID,
              },
            ],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=300",
            },
          },
        );
      }

      return originalFetch(input as any, init);
    },
  );

  globalThis.fetch = wrapped as typeof globalThis.fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function makeActivity(overrides: Record<string, unknown> = {}) {
  return {
    type: "message",
    id: "act-1",
    text: "Hello bot",
    from: { id: "user-1", name: "Test User" },
    recipient: { id: "bot-1", name: "OpenWolf" },
    conversation: { id: "conv-123", conversationType: "personal", tenantId: "test-tenant-id" },
    serviceUrl: "https://smba.trafficmanager.net/teams/",
    channelId: "msteams",
    ...overrides,
  };
}

function makeCfg(
  teamsOverrides: Record<string, unknown> = {},
  portOverride?: number,
) {
  return {
    workspaceRoot: "/tmp/openwolf-test",
    llm: { provider: "anthropic" as const, model: "test" },
    profiles: {},
    channels: {
      teams: {
        enabled: true,
        botToken: "test-bot-token",
        appId: "test-app-id",
        tenantId: "test-tenant-id",
        secret: "test-secret",
        webhookPort: portOverride ?? 0,
        webhookPath: "/api/messages",
        ...teamsOverrides,
      },
    },
  } as any;
}

function makeCore() {
  return {
    runPrompt: vi.fn().mockResolvedValue({ text: "", stopReason: "aborted" }),
    registerApprovalAdapter: vi.fn(),
  } as any;
}

function validAuthHeader(appId = "test-app-id"): string {
  const token = signJwt({
    aud: appId,
    iss: "https://api.botframework.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return `Bearer ${token}`;
}

describe("TeamsChannel", () => {
  let channel: TeamsChannel;
  let port: number;
  let core: ReturnType<typeof makeCore>;
  let restoreFetch: (() => void) | undefined;

  beforeEach(async () => {
    restoreFetch = installBotFrameworkFetchMocks();
    channel = new TeamsChannel();
    core = makeCore();
    const cfg = makeCfg({}, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;
  });

  afterEach(async () => {
    await channel.stop();
    restoreFetch?.();
    restoreFetch = undefined;
  });

  it("starts and stops HTTP server", async () => {
    expect(port).toBeGreaterThan(0);

    await channel.stop();

    await expect(
      sendRequest(port, "GET", "/"),
    ).rejects.toThrow();
  });

  it("returns 404 for wrong path", async () => {
    const resp = await sendRequest(port, "GET", "/");
    expect(resp.status).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "not_found" });
  });

  it("returns 404 for non-POST to webhook path", async () => {
    const resp = await sendRequest(port, "GET", "/api/messages");
    expect(resp.status).toBe(404);
  });

  it("returns 401 for missing auth header", async () => {
    const activity = makeActivity();
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
    );
    expect(resp.status).toBe(401);
    expect(JSON.parse(resp.body)).toEqual({ error: "unauthorized" });
  });

  it("returns 401 for invalid JWT claims", async () => {
    const badToken = signJwt({
      aud: "wrong-app-id",
      iss: "https://api.botframework.com",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const activity = makeActivity();
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: `Bearer ${badToken}` },
    );
    expect(resp.status).toBe(401);
  });

  it("returns 401 for invalid JWT signature", async () => {
    const token = signJwt({
      aud: "test-app-id",
      iss: "https://api.botframework.com",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const [header, payload, signature] = token.split(".");
    const tamperedPayload = `${payload?.slice(0, -1)}${payload?.endsWith("a") ? "b" : "a"}`;
    const tampered = `${header}.${tamperedPayload}.${signature}`;
    const activity = makeActivity();
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: `Bearer ${tampered}` },
    );
    expect(resp.status).toBe(401);
  });

  it("returns 403 when inbound tenant mismatches configured tenant", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-123",
        conversationType: "personal",
        tenantId: "different-tenant",
      },
    });
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(403);
    expect(JSON.parse(resp.body)).toEqual({ error: "forbidden_tenant" });
    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("returns 403 when inbound tenant is missing", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-123",
        conversationType: "personal",
      },
      channelData: {},
    });
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(403);
    expect(JSON.parse(resp.body)).toEqual({ error: "forbidden_tenant" });
    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("returns 403 when conversation and channelData tenant ids disagree", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-123",
        conversationType: "personal",
        tenantId: "test-tenant-id",
      },
      channelData: {
        tenant: {
          id: "other-tenant-id",
        },
      },
    });
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(403);
    expect(JSON.parse(resp.body)).toEqual({ error: "forbidden_tenant" });
    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("processes personal activity and sets chatType=direct", async () => {
    const activity = makeActivity();
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(200);

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledWith({
      sessionKey: "teams:conv-123",
      prompt: "Hello bot",
      channel: "teams",
      userId: "user-1",
      chatType: "direct",
    });
  });

  it("uses conversation_user session mode when configured", async () => {
    await channel.stop();
    const cfg = makeCfg({ sessionKeyMode: "conversation_user" }, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const activity = makeActivity();
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: "teams:conv-123:user:user-1" }),
    );
  });

  it("normalizes conversation ids before building session keys", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-123;messageid=abc123",
        conversationType: "personal",
        tenantId: "test-tenant-id",
      },
    });
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(200);

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: "teams:conv-123" }),
    );
  });

  it("ignores non-message activities", async () => {
    const activity = makeActivity({ type: "typing" });
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(200);

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("ignores activities with empty text", async () => {
    const activity = makeActivity({ text: "" });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("ignores activities with no text field", async () => {
    const activity = makeActivity();
    delete (activity as any).text;
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("requires mention in channel conversations by default", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-channel-1",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "hello everyone",
      entities: [],
      channelData: {
        membershipType: "standard",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("processes channel conversation when bot mention is present", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-channel-2",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> please help",
      entities: [
        {
          type: "mention",
          mentioned: { id: "bot-1", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "standard",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: "teams:conv-channel-2",
        chatType: "group",
      }),
    );
  });

  it("does not treat spoofed mention text as bot mention", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-channel-spoof",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> please help",
      entities: [
        {
          type: "mention",
          mentioned: { id: "user-999", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "standard",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("can disable mention requirement in channel conversations", async () => {
    await channel.stop();
    const cfg = makeCfg({ requireMentionInChannels: false }, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const activity = makeActivity({
      conversation: {
        id: "conv-channel-3",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "no mention needed",
      entities: [],
      channelData: {
        membershipType: "standard",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalled();
  });

  it("enforces allowUserIds and allowConversationIds", async () => {
    await channel.stop();
    const cfg = makeCfg(
      {
        allowUserIds: ["allowed-user"],
        allowConversationIds: ["allowed-conv"],
      },
      0,
    );
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const denied = makeActivity({
      from: { id: "user-1" },
      conversation: {
        id: "conv-123",
        conversationType: "personal",
        tenantId: "test-tenant-id",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(denied),
      { Authorization: validAuthHeader() },
    );

    const allowed = makeActivity({
      from: { id: "allowed-user" },
      conversation: {
        id: "allowed-conv",
        conversationType: "personal",
        tenantId: "test-tenant-id",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(allowed),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledTimes(1);
    expect(core.runPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: "teams:allowed-conv",
        userId: "allowed-user",
      }),
    );
  });

  it("matches allowConversationIds against normalized conversation ids", async () => {
    await channel.stop();
    const cfg = makeCfg(
      {
        allowConversationIds: ["allowed-conv"],
      },
      0,
    );
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const activity = makeActivity({
      conversation: {
        id: "allowed-conv;messageid=abc123",
        conversationType: "personal",
        tenantId: "test-tenant-id",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: "teams:allowed-conv",
      }),
    );
  });

  it("blocks private/shared channels by default policy", async () => {
    const activity = makeActivity({
      conversation: {
        id: "conv-private",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> hi",
      entities: [
        {
          type: "mention",
          mentioned: { id: "bot-1", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "private",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("blocks all channel conversations when privateChannelPolicy=block_all_channels", async () => {
    await channel.stop();
    const cfg = makeCfg({ privateChannelPolicy: "block_all_channels" }, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const activity = makeActivity({
      conversation: {
        id: "conv-channel-4",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> hi",
      entities: [
        {
          type: "mention",
          mentioned: { id: "bot-1", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "standard",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).not.toHaveBeenCalled();
  });

  it("allows private/shared channels when privateChannelPolicy=best_effort", async () => {
    await channel.stop();
    const cfg = makeCfg({ privateChannelPolicy: "best_effort" }, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const activity = makeActivity({
      conversation: {
        id: "conv-private-best-effort",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> hi",
      entities: [
        {
          type: "mention",
          mentioned: { id: "bot-1", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "private",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(core.runPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: "teams:conv-private-best-effort",
        chatType: "group",
      }),
    );
  });

  it("processes audio attachment when media inbound is enabled", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (url === BOTFRAMEWORK_OPENID_CONFIG_URL) {
        return new Response(JSON.stringify({ jwks_uri: BOTFRAMEWORK_JWKS_URL }), { status: 200 });
      }
      if (url === BOTFRAMEWORK_JWKS_URL) {
        return new Response(
          JSON.stringify({
            keys: [
              {
                ...TEST_PUBLIC_JWK,
                kty: "RSA",
                use: "sig",
                alg: "RS256",
                kid: TEST_JWT_KID,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/oauth2/v2.0/token")) {
        return new Response(JSON.stringify({ access_token: "teams-token", expires_in: 3600 }), { status: 200 });
      }
      if (url === "https://cdn.example.com/voice.ogg") {
        return new Response(Buffer.from("voice-bytes"), { status: 200 });
      }
      return originalFetch(input as any, init);
    }) as any;

    try {
      const activity = makeActivity({
        text: "",
        attachments: [
          {
            contentType: "audio/ogg",
            contentUrl: "https://cdn.example.com/voice.ogg",
            name: "voice.ogg",
          },
        ],
      });
      await sendRequest(
        port,
        "POST",
        "/api/messages",
        JSON.stringify(activity),
        { Authorization: validAuthHeader() },
      );

      await new Promise((r) => setTimeout(r, 100));
      expect(core.runPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: "teams:conv-123",
          channel: "teams",
          prompt: expect.stringContaining("User sent [audio]:"),
        }),
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("returns 400 for invalid JSON body", async () => {
    const resp = await sendRequest(
      port,
      "POST",
      "/api/messages",
      "not-json{{{",
      { Authorization: validAuthHeader() },
    );
    expect(resp.status).toBe(400);
    expect(JSON.parse(resp.body)).toEqual({ error: "invalid_json" });
  });
});

describe("TeamsChannel.sendMessage", () => {
  let channel: TeamsChannel;
  let core: ReturnType<typeof makeCore>;
  let port: number;
  let restoreFetch: (() => void) | undefined;

  beforeEach(async () => {
    restoreFetch = installBotFrameworkFetchMocks();
    channel = new TeamsChannel();
    core = makeCore();
    const cfg = makeCfg({}, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;
  });

  afterEach(async () => {
    await channel.stop();
    restoreFetch?.();
    restoreFetch = undefined;
  });

  it("sendMessage makes API call with correct URL and body", async () => {
    // Prime conversation reference cache via inbound message.
    const activity = makeActivity();
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(activity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockImplementation(async (url: string, opts?: any) => {
      const urlStr = typeof url === "string" ? url : (url as URL).toString();
      if (urlStr.includes("oauth2/v2.0/token")) {
        return new Response(
          JSON.stringify({ access_token: "test-token-123", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (urlStr.includes("/v3/conversations/")) {
        return new Response(JSON.stringify({ id: "msg-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(url, opts);
    });
    globalThis.fetch = fetchMock;

    try {
      channel.clearTokenCache();
      await channel.sendMessage(
        { channel: "teams", recipientId: "conv-123" },
        "Hello from bot",
      );

      const convCall = fetchMock.mock.calls.find(
        (c: any[]) => typeof c[0] === "string" && c[0].includes("/v3/conversations/"),
      );
      expect(convCall).toBeDefined();
      expect(convCall![0]).toContain("conv-123");
      expect(convCall![0]).toContain("/activities");

      const callBody = JSON.parse(convCall![1].body);
      expect(callBody).toEqual({ type: "message", text: "Hello from bot" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws when no conversation reference is cached", async () => {
    await expect(
      channel.sendMessage(
        { channel: "teams", recipientId: "unknown-conv" },
        "test",
      ),
    ).rejects.toThrow(/No conversation reference cached/);
  });

  it("rejects proactive sends outside allowConversationIds", async () => {
    await channel.stop();
    const cfg = makeCfg({ allowConversationIds: ["allowed-conv"] }, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const denied = makeActivity({
      from: { id: "allowed-user" },
      conversation: {
        id: "denied-conv",
        conversationType: "personal",
        tenantId: "test-tenant-id",
      },
    });
    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(denied),
      { Authorization: validAuthHeader() },
    );

    await expect(
      channel.sendMessage(
        { channel: "teams", recipientId: "denied-conv" },
        "test",
      ),
    ).rejects.toThrow(/not allowed by channels\.teams\.allowConversationIds/i);
  });

  it("throws explicit error for private channel conversations under unsupported policy", async () => {
    const privateActivity = makeActivity({
      conversation: {
        id: "conv-private",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> hi",
      entities: [
        {
          type: "mention",
          mentioned: { id: "bot-1", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "private",
      },
    });

    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(privateActivity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    await expect(
      channel.sendMessage(
        { channel: "teams", recipientId: "conv-private" },
        "test",
      ),
    ).rejects.toThrow(/private\/shared channel conversations are unsupported/i);
  });

  it("allows private/shared proactive sends when privateChannelPolicy=best_effort", async () => {
    await channel.stop();
    const cfg = makeCfg({ privateChannelPolicy: "best_effort" }, 0);
    await channel.start({ core, cfg });
    const addr = (channel as any).server?.address();
    port = typeof addr === "object" ? addr.port : 0;

    const privateActivity = makeActivity({
      conversation: {
        id: "conv-private-best-effort",
        conversationType: "channel",
        tenantId: "test-tenant-id",
      },
      text: "<at>OpenWolf</at> hi",
      entities: [
        {
          type: "mention",
          mentioned: { id: "bot-1", name: "OpenWolf" },
          text: "<at>OpenWolf</at>",
        },
      ],
      channelData: {
        membershipType: "private",
      },
    });

    await sendRequest(
      port,
      "POST",
      "/api/messages",
      JSON.stringify(privateActivity),
      { Authorization: validAuthHeader() },
    );

    await new Promise((r) => setTimeout(r, 100));

    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockImplementation(async (url: string, opts?: any) => {
      const urlStr = typeof url === "string" ? url : (url as URL).toString();
      if (urlStr.includes("oauth2/v2.0/token")) {
        return new Response(
          JSON.stringify({ access_token: "best-effort-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (urlStr.includes("/v3/conversations/")) {
        return new Response(JSON.stringify({ id: "msg-best-effort" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(url, opts);
    });
    globalThis.fetch = fetchMock;

    try {
      channel.clearTokenCache();
      await expect(
        channel.sendMessage(
          { channel: "teams", recipientId: "conv-private-best-effort" },
          "test",
        ),
      ).resolves.toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("TeamsChannel auth token caching", () => {
  let channel: TeamsChannel;
  let core: ReturnType<typeof makeCore>;
  let restoreFetch: (() => void) | undefined;

  beforeEach(async () => {
    restoreFetch = installBotFrameworkFetchMocks();
    channel = new TeamsChannel();
    core = makeCore();
    const cfg = makeCfg({}, 0);
    await channel.start({ core, cfg });
  });

  afterEach(async () => {
    await channel.stop();
    restoreFetch?.();
    restoreFetch = undefined;
  });

  it("caches auth token and reuses it on second call", async () => {
    const originalFetch = globalThis.fetch;
    let tokenCallCount = 0;
    const fetchMock = vi.fn().mockImplementation(async (url: string, opts?: any) => {
      const urlStr = typeof url === "string" ? url : (url as URL).toString();
      if (urlStr.includes("oauth2/v2.0/token")) {
        tokenCallCount++;
        return new Response(
          JSON.stringify({ access_token: `token-${tokenCallCount}`, expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return originalFetch(url, opts);
    });
    globalThis.fetch = fetchMock;

    try {
      channel.clearTokenCache();

      const token1 = await channel.getAuthToken();
      expect(token1).toBe("token-1");
      expect(tokenCallCount).toBe(1);

      const token2 = await channel.getAuthToken();
      expect(token2).toBe("token-1");
      expect(tokenCallCount).toBe(1);

      channel.clearTokenCache();
      const token3 = await channel.getAuthToken();
      expect(token3).toBe("token-2");
      expect(tokenCallCount).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

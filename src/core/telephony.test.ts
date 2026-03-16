import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SenderStore } from "./sender-pairing.js";
import {
  callActive,
  callHangup,
  callLive,
  callOutbound,
  callRequestEnd,
  callRequestEndAll,
  callStatus,
  callTranscriptToken,
} from "./telephony.js";

const originalFetch = globalThis.fetch;
const originalSenderStoreEnv = process.env.OPENWOLF_SENDER_STORE_PATH;
const tempDirs: string[] = [];

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalSenderStoreEnv === undefined) {
    delete process.env.OPENWOLF_SENDER_STORE_PATH;
  } else {
    process.env.OPENWOLF_SENDER_STORE_PATH = originalSenderStoreEnv;
  }
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function makeCfg(overrides: Record<string, unknown> = {}) {
  return {
    security: {
      outbound: {
        allowedHostnames: ["voice.example.com"],
      },
    },
    telephony: {
      enabled: true,
      defaultProviderId: "voice-api",
      providers: [
        {
          id: "voice-api",
          type: "custom_http",
          baseUrl: "https://voice.example.com",
          endpoints: {
            outbound: "/calls/outbound",
            hangup: "/calls/{callId}/hangup",
            status: "/calls/{callId}",
            monitoringLive: "/monitoring/live",
            monitoringActive: "/monitoring/active-calls",
            requestEnd: "/calls/{conversationId}/request-end",
            requestEndAll: "/calls/request-end-all",
            transcriptToken: "/monitoring/transcript-token",
          },
        },
      ],
      ...overrides,
    },
  } as any;
}

async function createTempSenderStore(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-telephony-senders-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, "senders.json");
  process.env.OPENWOLF_SENDER_STORE_PATH = filePath;
  return filePath;
}

describe("telephony runtime", () => {
  it("rejects outbound call when telephony is disabled", async () => {
    await expect(callOutbound({ telephony: { enabled: false } } as any, { to: "+4912345" }))
      .rejects.toThrow("Telephony is disabled");
  });

  it("uses configured X-API-Key auth header", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ callId: "c1", status: "queued" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as any;

    await callOutbound(makeCfg({
      requireVerifiedNumbers: true,
      adminNumbers: ["+15550001111"],
      providers: [
        {
          id: "voice-api",
          type: "custom_http",
          baseUrl: "https://voice.example.com",
          apiKey: "secret-123",
          apiKeyHeader: "X-API-Key",
          apiKeyPrefix: "",
          endpoints: {
            outbound: "/calls/outbound",
          },
        },
      ],
    }), { to: "+15550001111" });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://voice.example.com/calls/outbound",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-API-Key": "secret-123" }),
      }),
    );
  });

  it("calls core monitoring/request-end/transcript-token endpoints", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/monitoring/transcript-token")) {
        return new Response(JSON.stringify({ token: "tok-1", expiresAt: "2026-01-01T00:00:00Z" }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }) as any;

    await callLive(makeCfg(), {});
    await callActive(makeCfg(), {});
    await callRequestEnd(makeCfg(), { conversationId: "conv-1", reason: "done" });
    await callRequestEndAll(makeCfg(), { reason: "incident-ended" });
    const token = await callTranscriptToken(makeCfg(), { conversationId: "conv-1", ttl: 120 });

    const urls = (globalThis.fetch as any).mock.calls.map((call: any[]) => {
      const input = call[0];
      return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    });

    expect(urls).toContain("https://voice.example.com/monitoring/live");
    expect(urls).toContain("https://voice.example.com/monitoring/active-calls");
    expect(urls).toContain("https://voice.example.com/calls/conv-1/request-end");
    expect(urls).toContain("https://voice.example.com/calls/request-end-all");
    expect(urls).toContain("https://voice.example.com/monitoring/transcript-token");
    expect(token.token).toBe("tok-1");
  });

  it("surfaces API failures with status and body", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }) as any;

    await expect(callStatus(makeCfg(), { callId: "abc" })).rejects.toThrow("403");
    await expect(callHangup(makeCfg(), { callId: "abc" })).rejects.toThrow("forbidden");
  });

  it("blocks outbound calls to non-verified numbers when strict policy is enabled", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ callId: "c2" }), { status: 200 })) as any;

    await expect(
      callOutbound(makeCfg({ requireVerifiedNumbers: true, allowPairedNumbers: false, adminNumbers: [] }), {
        to: "+15551112222",
      }),
    ).rejects.toThrow("unverified");

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("allows outbound calls to admin allowlisted numbers", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ callId: "allow-1", status: "queued" }), { status: 200 })) as any;

    const result = await callOutbound(makeCfg({
      requireVerifiedNumbers: true,
      adminNumbers: ["+15551112222"],
    }), {
      to: "+15551112222",
    });

    expect(result.callId).toBe("allow-1");
  });

  it("allows outbound calls to approved paired numbers when enabled", async () => {
    const senderStorePath = await createTempSenderStore();
    const store = new SenderStore(senderStorePath);
    await fs.mkdir(path.dirname(senderStorePath), { recursive: true });
    const pending = await store.addPendingSender("telephony", "+15553334444");
    await store.approveSender(pending.pairingCode);

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ callId: "pair-1", status: "queued" }), { status: 200 })) as any;

    const result = await callOutbound(makeCfg({
      requireVerifiedNumbers: true,
      allowPairedNumbers: true,
      adminNumbers: [],
    }), {
      to: "+15553334444",
    });

    expect(result.callId).toBe("pair-1");
  });
});

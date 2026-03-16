import http from "node:http";
import crypto from "node:crypto";

export type InboundWebhookConfig = {
  path?: string;          // default: "/webhook"
  port?: number;          // default: 9090
  secret?: string;        // HMAC secret; if not set, signature verification is skipped
  maxBodyBytes?: number;  // default: 65536 (64KB)
  replayTtlMs?: number;  // default: 300_000 (5 min)
  allowedAgentIds?: string[]; // optional metadata.agentId allowlist
  allowedSessionKeyPrefixes?: string[]; // optional metadata.sessionKey prefixes
  allowSessionKeyOverride?: boolean; // default false
};

export type WebhookPayload = {
  channel: string;
  eventType: string;
  sender: string;
  text: string;
  metadata?: Record<string, unknown>;
};

export type WebhookHandler = (payload: WebhookPayload) => Promise<{ ok: boolean; error?: string }>;

const REQUIRED_FIELDS = ["channel", "eventType", "sender", "text"] as const;

/**
 * Verify an HMAC-SHA256 signature against a raw body.
 * Expected signature format: `sha256=<hex>`.
 * Uses timing-safe comparison to prevent timing attacks.
 */
export function verifySignature(body: Buffer, secret: string, signature: string): boolean {
  if (!signature.startsWith("sha256=")) {
    return false;
  }

  const received = signature.slice(7);
  const expected = crypto.createHmac("sha256", secret).update(body).digest("hex");

  if (received.length !== expected.length) {
    return false;
  }

  try {
    return crypto.timingSafeEqual(
      Buffer.from(received, "utf8"),
      Buffer.from(expected, "utf8"),
    );
  } catch {
    return false;
  }
}

/**
 * Parse and validate a raw webhook payload.
 * Throws on missing or invalid required fields.
 */
export function parseWebhookPayload(raw: unknown): WebhookPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Payload must be a JSON object");
  }

  const obj = raw as Record<string, unknown>;

  for (const field of REQUIRED_FIELDS) {
    if (typeof obj[field] !== "string") {
      throw new Error(`Missing required field: ${field}`);
    }
  }

  return {
    channel: obj.channel as string,
    eventType: obj.eventType as string,
    sender: obj.sender as string,
    text: obj.text as string,
    metadata: obj.metadata !== undefined && typeof obj.metadata === "object" && !Array.isArray(obj.metadata)
      ? obj.metadata as Record<string, unknown>
      : undefined,
  };
}

export class InboundWebhookServer {
  private server: http.Server | null = null;
  private pruneInterval: ReturnType<typeof setInterval> | null = null;
  private seenKeys = new Map<string, number>();

  private readonly webhookPath: string;
  private readonly port: number;
  private readonly secret: string | undefined;
  private readonly maxBodyBytes: number;
  private readonly replayTtlMs: number;
  private readonly allowedAgentIds: Set<string>;
  private readonly allowedSessionKeyPrefixes: string[];
  private readonly allowSessionKeyOverride: boolean;
  private readonly handler: WebhookHandler;

  constructor(config: InboundWebhookConfig, handler: WebhookHandler) {
    this.webhookPath = config.path ?? "/webhook";
    this.port = config.port ?? 9090;
    this.secret = config.secret;
    this.maxBodyBytes = config.maxBodyBytes ?? 65_536;
    this.replayTtlMs = config.replayTtlMs ?? 300_000;
    this.allowedAgentIds = new Set(
      (config.allowedAgentIds ?? [])
        .map((value) => value.trim())
        .filter(Boolean),
    );
    this.allowedSessionKeyPrefixes = (config.allowedSessionKeyPrefixes ?? [])
      .map((value) => value.trim())
      .filter(Boolean);
    this.allowSessionKeyOverride = config.allowSessionKeyOverride === true;
    this.handler = handler;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Internal server error", code: "INTERNAL_ERROR" }));
        }
        process.stderr.write(
          `InboundWebhook error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      });
    });

    // Periodically prune expired replay keys (every 60s).
    this.pruneInterval = setInterval(() => this.pruneReplayKeys(), 60_000);

    return new Promise<void>((resolve) => {
      this.server!.listen(this.port, () => {
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.pruneInterval) {
      clearInterval(this.pruneInterval);
      this.pruneInterval = null;
    }

    if (this.server) {
      return new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
        this.server = null;
      });
    }
  }

  getPort(): number {
    const addr = this.server?.address();
    if (addr && typeof addr === "object") {
      return addr.port;
    }
    return this.port;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    // Strip query string for path matching.
    const pathname = url.split("?")[0];

    // Only accept the configured webhook path.
    if (pathname !== this.webhookPath) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found", code: "NOT_FOUND" }));
      return;
    }

    // Only POST is allowed on the webhook path.
    if (method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }));
      return;
    }

    // Read body with size limit.
    let body: Buffer;
    try {
      body = await this.readBody(req);
    } catch (err) {
      if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Payload too large", code: "PAYLOAD_TOO_LARGE" }));
        return;
      }
      throw err;
    }

    // HMAC signature verification (when secret is configured).
    if (this.secret) {
      const signature = req.headers["x-webhook-signature"] as string | undefined;
      if (!signature || !verifySignature(body, this.secret, signature)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid signature", code: "INVALID_SIGNATURE" }));
        return;
      }
    }

    // Replay detection via idempotency key.
    const idempotencyKey = req.headers["x-idempotency-key"] as string | undefined;
    if (idempotencyKey) {
      const now = Date.now();
      const seen = this.seenKeys.get(idempotencyKey);
      if (seen !== undefined && now - seen < this.replayTtlMs) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Duplicate request", code: "REPLAY_DETECTED" }));
        return;
      }
      this.seenKeys.set(idempotencyKey, now);
    }

    // Parse JSON body.
    let raw: unknown;
    try {
      raw = JSON.parse(body.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON", code: "INVALID_JSON" }));
      return;
    }

    // Validate required fields.
    let payload: WebhookPayload;
    try {
      payload = parseWebhookPayload(raw);
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        error: err instanceof Error ? err.message : "Invalid payload",
        code: "INVALID_PAYLOAD",
      }));
      return;
    }

    const policyResult = this.enforceMetadataPolicy(payload);
    if (!policyResult.ok) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        error: policyResult.error,
        code: policyResult.code,
      }));
      return;
    }

    // Dispatch to handler.
    try {
      const result = await this.handler(payload);
      if (result.ok) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: result.error ?? "Handler failed", code: "HANDLER_ERROR" }));
      }
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
        code: "HANDLER_ERROR",
      }));
    }
  }

  private readBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let rejected = false;

      req.on("data", (chunk: Buffer) => {
        if (rejected) return;
        size += chunk.length;
        if (size > this.maxBodyBytes) {
          rejected = true;
          // Resume the stream so it drains, but don't accumulate further.
          // We reject immediately so the caller can send 413 before the socket closes.
          reject(new Error("BODY_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      });

      req.on("end", () => {
        if (!rejected) {
          resolve(Buffer.concat(chunks));
        }
      });
      req.on("error", (err) => {
        if (!rejected) {
          reject(err);
        }
      });
    });
  }

  private enforceMetadataPolicy(payload: WebhookPayload): { ok: true } | { ok: false; code: string; error: string } {
    const metadata = payload.metadata;
    if (!metadata) return { ok: true };

    const agentId = metadata.agentId;
    if (agentId !== undefined && this.allowedAgentIds.size > 0) {
      if (typeof agentId !== "string" || !this.allowedAgentIds.has(agentId)) {
        return {
          ok: false,
          code: "AGENT_NOT_ALLOWED",
          error: "metadata.agentId is not allowed",
        };
      }
    }

    const sessionKey = metadata.sessionKey;
    if (sessionKey !== undefined) {
      if (typeof sessionKey !== "string" || sessionKey.length === 0) {
        return {
          ok: false,
          code: "SESSION_KEY_INVALID",
          error: "metadata.sessionKey must be a non-empty string",
        };
      }

      if (!this.allowSessionKeyOverride) {
        return {
          ok: false,
          code: "SESSION_KEY_OVERRIDE_NOT_ALLOWED",
          error: "metadata.sessionKey override is not allowed",
        };
      }

      if (this.allowedSessionKeyPrefixes.length > 0) {
        const prefixMatch = this.allowedSessionKeyPrefixes.some((prefix) => sessionKey.startsWith(prefix));
        if (!prefixMatch) {
          return {
            ok: false,
            code: "SESSION_KEY_PREFIX_NOT_ALLOWED",
            error: "metadata.sessionKey prefix is not allowed",
          };
        }
      }
    }

    return { ok: true };
  }

  private pruneReplayKeys(): void {
    const cutoff = Date.now() - this.replayTtlMs;
    for (const [key, ts] of this.seenKeys) {
      if (ts < cutoff) {
        this.seenKeys.delete(key);
      }
    }
  }
}

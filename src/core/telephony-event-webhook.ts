import crypto from "node:crypto";
import http from "node:http";

export type TelephonyEventWebhookConfig = {
  providerId: string;
  path?: string;
  port?: number;
  secret?: string;
  secretEnv?: string;
  signatureHeader?: string;
  maxBodyBytes?: number;
  replayTtlMs?: number;
  triggerEvents?: string[];
};

export type TelephonyEventPayload = {
  providerId: string;
  event: string;
  conversationId?: string;
  agentId?: string;
  direction?: string;
  fromNumber?: string;
  toNumber?: string;
  transcriptSummary?: string;
  failureReason?: string;
  raw: Record<string, unknown>;
};

export type TelephonyEventWebhookHandler = (
  payload: TelephonyEventPayload,
) => Promise<{ ok: boolean; error?: string }>;

type JsonObject = Record<string, unknown>;

const DEFAULT_PATH = "/telephony/inbound";
const DEFAULT_PORT = 9780;
const DEFAULT_MAX_BODY_BYTES = 131_072;
const DEFAULT_REPLAY_TTL_MS = 300_000;
const DEFAULT_SIGNATURE_HEADER = "x-phone-agent-webhook-signature";
const DEFAULT_TRIGGER_EVENTS = ["call.completed", "call.failed"];

function pickString(obj: JsonObject, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function normalizeHeaderName(input: string | undefined): string {
  const trimmed = input?.trim().toLowerCase();
  return trimmed || DEFAULT_SIGNATURE_HEADER;
}

function normalizeHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return normalizeHeaderValue(value[0]);
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function verifyTelephonyWebhookSignature(
  body: Buffer,
  secret: string,
  providedSignature: string,
): boolean {
  const expected = crypto.createHmac("sha256", secret).update(body).digest("hex");
  const normalized = providedSignature.startsWith("sha256=")
    ? providedSignature.slice("sha256=".length)
    : providedSignature;

  if (!normalized || normalized.length !== expected.length) {
    return false;
  }

  try {
    return crypto.timingSafeEqual(Buffer.from(normalized, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}

export function parseTelephonyEventPayload(
  raw: unknown,
  providerId: string,
): TelephonyEventPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Payload must be a JSON object");
  }

  const obj = raw as JsonObject;
  const event = pickString(obj, ["event", "event_type", "type"]);
  if (!event) {
    throw new Error("Missing required field: event");
  }

  const conversationId = pickString(obj, ["conversation_id", "conversationId", "call_id", "callId"]);
  const agentId = pickString(obj, ["agent_id", "agentId"]);
  const direction = pickString(obj, ["direction"]);
  const fromNumber = pickString(obj, ["from_number", "fromNumber", "from", "caller", "caller_number"]);
  const toNumber = pickString(obj, ["to_number", "toNumber", "to", "callee", "callee_number"]);
  const transcriptSummary = pickString(obj, [
    "transcript_summary",
    "transcriptSummary",
    "summary",
    "transcript",
  ]);
  const failureReason = pickString(obj, ["failure_reason", "failureReason", "error", "reason"]);

  return {
    providerId,
    event,
    conversationId,
    agentId,
    direction,
    fromNumber,
    toNumber,
    transcriptSummary,
    failureReason,
    raw: obj,
  };
}

function resolveSecret(config: TelephonyEventWebhookConfig): string | undefined {
  const inline = config.secret?.trim();
  if (inline) return inline;

  const envKey = config.secretEnv?.trim();
  if (!envKey) return undefined;

  const fromEnv = process.env[envKey]?.trim();
  return fromEnv || undefined;
}

function computeBodyHash(body: Buffer): string {
  return crypto.createHash("sha256").update(body).digest("hex");
}

export class TelephonyEventWebhookServer {
  private server: http.Server | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private readonly replayCache = new Map<string, number>();

  private readonly providerId: string;
  private readonly webhookPath: string;
  private readonly port: number;
  private readonly secret?: string;
  private readonly signatureHeader: string;
  private readonly maxBodyBytes: number;
  private readonly replayTtlMs: number;
  private readonly triggerEvents: Set<string>;
  private readonly onAcceptedEvent: TelephonyEventWebhookHandler;

  constructor(config: TelephonyEventWebhookConfig, onAcceptedEvent: TelephonyEventWebhookHandler) {
    this.providerId = config.providerId;
    this.webhookPath = config.path?.trim() || DEFAULT_PATH;
    this.port = config.port ?? DEFAULT_PORT;
    this.secret = resolveSecret(config);
    this.signatureHeader = normalizeHeaderName(config.signatureHeader);
    this.maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.replayTtlMs = config.replayTtlMs ?? DEFAULT_REPLAY_TTL_MS;
    const resolvedTriggers = (config.triggerEvents?.length ? config.triggerEvents : DEFAULT_TRIGGER_EVENTS)
      .map((entry) => entry.trim())
      .filter(Boolean);
    this.triggerEvents = new Set(resolvedTriggers);
    this.onAcceptedEvent = onAcceptedEvent;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Internal server error", code: "INTERNAL_ERROR" }));
        }
        process.stderr.write(
          `TelephonyEventWebhook error (${this.providerId}): ${
            err instanceof Error ? err.message : String(err)
          }\n`,
        );
      });
    });

    this.pruneTimer = setInterval(() => this.pruneReplayCache(), 60_000);
    await new Promise<void>((resolve) => {
      this.server!.listen(this.port, () => resolve());
    });
  }

  async stop(): Promise<void> {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }

    if (!this.server) {
      return;
    }

    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
      this.server = null;
    });
  }

  getPort(): number {
    const address = this.server?.address();
    if (address && typeof address === "object") {
      return address.port;
    }
    return this.port;
  }

  getPath(): string {
    return this.webhookPath;
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0];

    if (pathname !== this.webhookPath) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found", code: "NOT_FOUND" }));
      return;
    }

    if (method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }));
      return;
    }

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

    if (this.secret) {
      const signature = normalizeHeaderValue(req.headers[this.signatureHeader]);
      if (!signature || !verifyTelephonyWebhookSignature(body, this.secret, signature)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid signature", code: "INVALID_SIGNATURE" }));
        return;
      }
    }

    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(body.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON", code: "INVALID_JSON" }));
      return;
    }

    let payload: TelephonyEventPayload;
    try {
      payload = parseTelephonyEventPayload(parsedRaw, this.providerId);
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : "Invalid payload",
          code: "INVALID_PAYLOAD",
        }),
      );
      return;
    }

    const replayKey = this.resolveReplayKey(req, body);
    if (replayKey) {
      const now = Date.now();
      const seenAt = this.replayCache.get(replayKey);
      if (seenAt !== undefined && now - seenAt < this.replayTtlMs) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Duplicate request", code: "REPLAY_DETECTED" }));
        return;
      }
      this.replayCache.set(replayKey, now);
    }

    if (!this.triggerEvents.has(payload.event)) {
      process.stdout.write(
        `TelephonyEventWebhook (${this.providerId}): ignored non-trigger event ${payload.event}\n`,
      );
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, accepted: false, code: "EVENT_FILTERED" }));
      return;
    }

    const result = await this.onAcceptedEvent(payload);
    if (!result.ok) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: result.error ?? "Handler failed", code: "HANDLER_ERROR" }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, accepted: true }));
  }

  private resolveReplayKey(req: http.IncomingMessage, body: Buffer): string {
    const idempotencyKey = normalizeHeaderValue(req.headers["x-idempotency-key"])
      ?? normalizeHeaderValue(req.headers["idempotency-key"])
      ?? normalizeHeaderValue(req.headers["x-event-id"]);

    if (idempotencyKey) {
      return `${this.providerId}:idempotency:${idempotencyKey}`;
    }

    return `${this.providerId}:body:${computeBodyHash(body)}`;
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

  private pruneReplayCache(): void {
    const cutoff = Date.now() - this.replayTtlMs;
    for (const [key, ts] of this.replayCache) {
      if (ts < cutoff) {
        this.replayCache.delete(key);
      }
    }
  }
}

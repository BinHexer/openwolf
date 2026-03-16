import http from "node:http";
import process from "node:process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RunChatType, OpenWolfCore } from "../core/agent-runner.js";
import type {
  TeamsPrivateChannelPolicy,
  TeamsSessionKeyMode,
  OpenWolfConfig,
} from "../core/config.js";
import type { ChannelAdapter, ChannelTarget } from "../core/channel.js";

type TeamsConfig = NonNullable<OpenWolfConfig["channels"]>["teams"] & {};

/**
 * Bot Framework Activity — subset of fields we care about.
 * See https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference
 */
type BotFrameworkActivity = {
  type: string;
  id?: string;
  text?: string;
  attachments?: Array<{
    contentType?: string;
    contentUrl?: string;
    name?: string;
  }>;
  entities?: Array<{
    type?: string;
    text?: string;
    mentioned?: { id?: string; name?: string };
  }>;
  from?: { id: string; name?: string };
  conversation?: {
    id: string;
    name?: string;
    tenantId?: string;
    conversationType?: string;
  };
  recipient?: { id?: string; name?: string };
  serviceUrl?: string;
  channelId?: string;
  timestamp?: string;
  channelData?: {
    tenant?: { id?: string };
    team?: { id?: string; name?: string; membershipType?: string };
    channel?: { id?: string; name?: string; membershipType?: string };
    membershipType?: string;
    [key: string]: unknown;
  };
};

type ConversationReference = {
  serviceUrl: string;
  tenantId?: string;
  conversationType: string;
  isPrivate: boolean;
  lastSeenAt: number;
};

type TokenCache = {
  token: string;
  expiresAt: number;
};

type DecodedJwt = {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Buffer;
};

type BotFrameworkJwk = Record<string, unknown> & {
  kid?: string;
  kty?: string;
};

const BOTFRAMEWORK_OPENID_CONFIG_URL =
  "https://login.botframework.com/v1/.well-known/openidconfiguration";
const BOTFRAMEWORK_DEFAULT_JWKS_URI =
  "https://login.botframework.com/v1/.well-known/keys";
const BOTFRAMEWORK_DEFAULT_CACHE_MS = 10 * 60 * 1000;
const BOTFRAMEWORK_MAX_CACHE_MS = 24 * 60 * 60 * 1000;

let botFrameworkKeyCache:
  | { expiresAt: number; keys: Map<string, BotFrameworkJwk> }
  | null = null;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Split long messages at ~4000 chars (Teams has a ~28KB limit for cards,
 * but plain text is better kept shorter for readability).
 */
function splitTeams(text: string, maxLen = 4000): string[] {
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

/**
 * Decode a JWT into header/payload/signature components.
 */
function decodeJwt(token: string): DecodedJwt | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;

    if (
      !header
      || typeof header !== "object"
      || !payload
      || typeof payload !== "object"
    ) {
      return null;
    }

    return {
      header,
      payload,
      signingInput: `${encodedHeader}.${encodedPayload}`,
      signature: Buffer.from(encodedSignature, "base64url"),
    };
  } catch {
    return null;
  }
}

function parseCacheMaxAgeMs(cacheControl: string | null): number | null {
  if (!cacheControl) return null;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return null;
  const seconds = Number.parseInt(match[1]!, 10);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds * 1000;
}

function isTrustedBotFrameworkIssuer(issuer: unknown): boolean {
  if (typeof issuer !== "string") return false;
  return (
    issuer.includes("login.microsoftonline.com")
    || issuer === "https://api.botframework.com"
    || issuer === "https://api.botframework.com/"
  );
}

function normalizeConversationType(activity: BotFrameworkActivity): string {
  const direct = activity.conversation?.conversationType?.trim().toLowerCase();
  if (direct) return direct;
  if (activity.channelData?.team?.id || activity.channelData?.channel?.id) {
    return "channel";
  }
  return "unknown";
}

function resolveChatType(conversationType: string): RunChatType {
  if (conversationType === "personal") return "direct";
  if (conversationType === "groupchat" || conversationType === "channel") return "group";
  return "unknown";
}

function resolveMembershipType(activity: BotFrameworkActivity): string | undefined {
  const candidates = [
    activity.channelData?.membershipType,
    activity.channelData?.channel?.membershipType,
    activity.channelData?.team?.membershipType,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim().toLowerCase();
    }
  }

  return undefined;
}

function isPrivateChannelConversation(params: {
  conversationType: string;
  membershipType?: string;
}): boolean {
  if (params.conversationType !== "channel") return false;
  const membership = params.membershipType?.toLowerCase() ?? "";
  return membership.includes("private") || membership.includes("shared");
}

function hasBotMention(activity: BotFrameworkActivity): boolean {
  const entities = Array.isArray(activity.entities) ? activity.entities : [];
  const recipientId = activity.recipient?.id?.trim();
  const recipientName = activity.recipient?.name?.trim().toLowerCase();

  for (const entity of entities) {
    if (entity.type?.toLowerCase() !== "mention") continue;
    const mentionedId = entity.mentioned?.id?.trim();
    if (recipientId) {
      if (mentionedId === recipientId) {
        return true;
      }
      continue;
    }
    const mentionedName = entity.mentioned?.name?.trim().toLowerCase();
    if (recipientName && mentionedName === recipientName) {
      return true;
    }
  }

  return false;
}

function normalizeConversationId(conversationId: string | undefined): string | undefined {
  const trimmed = conversationId?.trim();
  if (!trimmed) return undefined;
  const suffixIndex = trimmed.indexOf(";");
  const normalized = suffixIndex >= 0 ? trimmed.slice(0, suffixIndex).trim() : trimmed;
  return normalized || undefined;
}

function normalizeIdSet(
  values: string[] | undefined,
  normalizer: (value: string) => string | undefined = (value) => value.trim(),
): Set<string> {
  const out = new Set<string>();
  for (const value of values ?? []) {
    const normalized = normalizer(value);
    if (normalized && normalized.trim()) {
      out.add(normalized.trim());
    }
  }
  return out;
}

async function getBotFrameworkSigningKeys(): Promise<Map<string, BotFrameworkJwk>> {
  const now = Date.now();
  if (botFrameworkKeyCache && now < botFrameworkKeyCache.expiresAt) {
    return botFrameworkKeyCache.keys;
  }

  let jwksUri = BOTFRAMEWORK_DEFAULT_JWKS_URI;
  let cacheMs: number | null = null;

  try {
    const openIdResp = await fetch(BOTFRAMEWORK_OPENID_CONFIG_URL);
    if (openIdResp.ok) {
      const openIdData = (await openIdResp.json()) as { jwks_uri?: unknown };
      if (typeof openIdData?.jwks_uri === "string" && openIdData.jwks_uri.trim()) {
        jwksUri = openIdData.jwks_uri;
      }
      cacheMs = parseCacheMaxAgeMs(openIdResp.headers.get("cache-control"));
    }
  } catch {
    // Fall back to the default JWKS URI if OpenID metadata cannot be fetched.
  }

  const keysResp = await fetch(jwksUri);
  if (!keysResp.ok) {
    throw new Error(`Teams signing key fetch failed (${keysResp.status})`);
  }

  const data = (await keysResp.json()) as { keys?: unknown };
  const rawKeys = Array.isArray(data?.keys) ? data.keys : [];
  const keys = new Map<string, BotFrameworkJwk>();
  for (const rawKey of rawKeys) {
    if (!rawKey || typeof rawKey !== "object") continue;
    const key = rawKey as BotFrameworkJwk;
    if (typeof key.kid !== "string" || !key.kid.trim()) continue;
    keys.set(key.kid, key);
  }

  if (keys.size === 0) {
    throw new Error("Teams signing key set is empty");
  }

  const jwksCacheMs = parseCacheMaxAgeMs(keysResp.headers.get("cache-control"));
  const resolvedCacheMs = Math.min(
    BOTFRAMEWORK_MAX_CACHE_MS,
    Math.max(60_000, jwksCacheMs ?? cacheMs ?? BOTFRAMEWORK_DEFAULT_CACHE_MS),
  );

  botFrameworkKeyCache = {
    keys,
    expiresAt: now + resolvedCacheMs,
  };

  return keys;
}

/**
 * Validate inbound Bot Framework JWT:
 * - Bearer format
 * - expected claims (`aud`, `iss`, `exp`, optional `nbf`)
 * - RS256 signature against the Bot Framework JWKS
 */
async function validateBotFrameworkToken(
  authHeader: string | undefined,
  appId: string,
): Promise<boolean> {
  if (!authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;

  const decoded = decodeJwt(match[1]!);
  if (!decoded) return false;

  if (decoded.header.alg !== "RS256") return false;
  const kid = typeof decoded.header.kid === "string" ? decoded.header.kid : "";
  if (!kid) return false;

  if (decoded.payload.aud !== appId) return false;
  if (!isTrustedBotFrameworkIssuer(decoded.payload.iss)) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(decoded.payload.exp);
  if (!Number.isFinite(exp) || exp <= nowSec) return false;
  if (decoded.payload.nbf !== undefined) {
    const nbf = Number(decoded.payload.nbf);
    if (!Number.isFinite(nbf) || nbf > nowSec + 60) {
      return false;
    }
  }

  try {
    const keys = await getBotFrameworkSigningKeys();
    const jwk = keys.get(kid);
    if (!jwk) return false;
    if (typeof jwk.kty !== "string" || jwk.kty.toUpperCase() !== "RSA") {
      return false;
    }

    const keyObject = crypto.createPublicKey({
      key: jwk as any,
      format: "jwk",
    });
    return crypto.verify(
      "RSA-SHA256",
      Buffer.from(decoded.signingInput, "utf8"),
      keyObject,
      decoded.signature,
    );
  } catch {
    return false;
  }
}

export class TeamsChannel implements ChannelAdapter {
  readonly id = "teams";
  readonly name = "Microsoft Teams";

  private server: http.Server | null = null;
  private config: TeamsConfig | null = null;
  private core: OpenWolfCore | null = null;
  private tokenCache: TokenCache | null = null;
  private conversationRefs = new Map<string, ConversationReference>();

  private get mediaInboundEnabled(): boolean {
    return this.config?.mediaInbound !== false;
  }

  private get requireMentionInChannels(): boolean {
    return this.config?.requireMentionInChannels !== false;
  }

  private get privateChannelPolicy(): TeamsPrivateChannelPolicy {
    return this.config?.privateChannelPolicy ?? "unsupported";
  }

  private get sessionKeyMode(): TeamsSessionKeyMode {
    return this.config?.sessionKeyMode ?? "legacy_conversation";
  }

  private get allowUserIds(): Set<string> {
    return normalizeIdSet(this.config?.allowUserIds);
  }

  private get allowConversationIds(): Set<string> {
    return normalizeIdSet(this.config?.allowConversationIds, (value) => normalizeConversationId(value));
  }

  private classifyAttachment(attachment: {
    contentType?: string;
    name?: string;
  }): "audio" | "image" | "video" | "document" | null {
    const contentType = attachment.contentType?.toLowerCase() ?? "";
    const name = attachment.name?.toLowerCase() ?? "";

    if (contentType.startsWith("audio/")) return "audio";
    if (contentType.startsWith("image/")) return "image";
    if (contentType.startsWith("video/")) return "video";
    if (contentType.startsWith("application/")) return "document";

    if (/\.(ogg|oga|mp3|wav|m4a|aac|flac)$/i.test(name)) return "audio";
    if (/\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(name)) return "image";
    if (/\.(mp4|mov|webm|mkv)$/i.test(name)) return "video";
    if (name) return "document";
    return null;
  }

  private extensionForAttachment(attachment: { contentType?: string; name?: string }): string {
    const fromName = path.extname(attachment.name ?? "").trim();
    if (fromName) return fromName;
    const contentType = attachment.contentType?.toLowerCase() ?? "";
    if (contentType === "audio/ogg") return ".ogg";
    if (contentType === "audio/mpeg") return ".mp3";
    if (contentType === "audio/wav") return ".wav";
    if (contentType === "audio/mp4") return ".m4a";
    if (contentType === "image/jpeg") return ".jpg";
    if (contentType === "image/png") return ".png";
    if (contentType === "video/mp4") return ".mp4";
    return ".bin";
  }

  private async downloadAttachmentToMediaDir(
    attachment: { contentUrl?: string; contentType?: string; name?: string },
    kind: "audio" | "image" | "video" | "document",
  ): Promise<string> {
    if (!attachment.contentUrl?.trim()) {
      throw new Error("attachment contentUrl is missing");
    }
    const mediaDir = path.join(os.homedir(), ".openwolf", "media");
    await fs.mkdir(mediaDir, { recursive: true });

    const token = await this.getAuthToken();
    let response = await fetch(attachment.contentUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok) {
      response = await fetch(attachment.contentUrl);
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while downloading attachment`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    const ext = this.extensionForAttachment(attachment);
    const safeStem = (attachment.name ?? "attachment")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .slice(0, 80)
      .replace(/\.[^.]+$/, "");
    const filePath = path.join(mediaDir, `teams_${kind}_${Date.now()}_${safeStem}${ext}`);
    await fs.writeFile(filePath, buffer);
    return filePath;
  }

  private async buildInboundPrompt(activity: BotFrameworkActivity): Promise<string> {
    const text = activity.text?.trim();
    if (text) {
      return text;
    }
    if (!this.mediaInboundEnabled) {
      return "";
    }

    const attachments = Array.isArray(activity.attachments) ? activity.attachments : [];
    const picked = attachments.find((attachment) => this.classifyAttachment(attachment) !== null);
    if (!picked) {
      return "";
    }

    const kind = this.classifyAttachment(picked)!;
    try {
      const filePath = await this.downloadAttachmentToMediaDir(picked, kind);
      return `User sent [${kind}]: ${filePath}`;
    } catch (err) {
      return `User sent [${kind}] (download failed: ${err instanceof Error ? err.message : String(err)})`;
    }
  }

  private resolveSessionKey(conversationId: string, senderId: string): string {
    if (this.sessionKeyMode === "conversation_user") {
      return `teams:${conversationId}:user:${senderId}`;
    }
    return `teams:${conversationId}`;
  }

  private resolveInboundTenantId(activity: BotFrameworkActivity): string | undefined {
    const conversationTenantId = activity.conversation?.tenantId?.trim();
    const channelTenantId = activity.channelData?.tenant?.id?.trim();
    if (conversationTenantId && channelTenantId && conversationTenantId !== channelTenantId) {
      return undefined;
    }
    return conversationTenantId || channelTenantId;
  }

  private cacheConversationReference(params: {
    conversationId: string;
    serviceUrl: string;
    tenantId?: string;
    conversationType: string;
    isPrivate: boolean;
  }): void {
    const normalizedServiceUrl = params.serviceUrl.endsWith("/")
      ? params.serviceUrl
      : `${params.serviceUrl}/`;
    this.conversationRefs.set(params.conversationId, {
      serviceUrl: normalizedServiceUrl,
      tenantId: params.tenantId,
      conversationType: params.conversationType,
      isPrivate: params.isPrivate,
      lastSeenAt: Date.now(),
    });
  }

  private canSendToConversation(ref: ConversationReference): { ok: boolean; error?: string } {
    if (ref.conversationType === "channel" && this.privateChannelPolicy === "block_all_channels") {
      return {
        ok: false,
        error: "Teams channel conversations are disabled by channels.teams.privateChannelPolicy=block_all_channels.",
      };
    }
    if (ref.isPrivate && this.privateChannelPolicy === "unsupported") {
      return {
        ok: false,
        error: "Teams private/shared channel conversations are unsupported by channels.teams.privateChannelPolicy=unsupported.",
      };
    }
    return { ok: true };
  }

  private async postConversationMessage(params: {
    conversationId: string;
    serviceUrl: string;
    text: string;
  }): Promise<void> {
    const token = await this.getAuthToken();
    const chunks = splitTeams(params.text);
    for (const chunk of chunks) {
      const url = `${params.serviceUrl}v3/conversations/${encodeURIComponent(params.conversationId)}/activities`;
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          type: "message",
          text: chunk,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        process.stderr.write(`Teams message send failed (${resp.status}): ${body}\n`);
      }
    }
  }

  async start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void> {
    const config = params.cfg.channels?.teams;
    if (!config) {
      throw new Error("Teams config missing. Add channels.teams to config.");
    }
    if (!config.botToken || !config.appId || !config.tenantId || !config.secret) {
      throw new Error(
        "Teams config incomplete. Required: botToken, appId, tenantId, secret.",
      );
    }

    this.config = config;
    this.core = params.core;

    const port = config.webhookPort ?? 3978;
    const webhookPath = config.webhookPath ?? "/api/messages";

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res, webhookPath).catch((err) => {
        process.stderr.write(
          `Teams webhook error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal_error" }));
        }
      });
    });

    return new Promise<void>((resolve) => {
      this.server!.listen(port, () => {
        process.stdout.write(`Teams webhook listening on port ${port}\n`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.server) {
      return new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
        this.server = null;
      });
    }
  }

  async sendMessage(target: ChannelTarget, text: string): Promise<void> {
    if (!this.config) {
      throw new Error("TeamsChannel not started");
    }

    const conversationId = normalizeConversationId(target.recipientId);
    if (!conversationId) {
      throw new Error("Teams target.recipientId is required.");
    }

    const allowedConversations = this.allowConversationIds;
    if (allowedConversations.size > 0 && !allowedConversations.has(conversationId)) {
      throw new Error(
        `Teams conversation ${conversationId} is not allowed by channels.teams.allowConversationIds.`,
      );
    }

    const reference = this.conversationRefs.get(conversationId);
    if (!reference) {
      throw new Error(
        `No conversation reference cached for ${conversationId}. `
        + "Cannot send proactive messages to conversations the bot has not seen.",
      );
    }

    const sendAllowed = this.canSendToConversation(reference);
    if (!sendAllowed.ok) {
      throw new Error(sendAllowed.error);
    }

    await this.postConversationMessage({
      conversationId,
      serviceUrl: reference.serviceUrl,
      text,
    });
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    webhookPath: string,
  ): Promise<void> {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    // Only accept POST on the webhook path
    if (method !== "POST" || url !== webhookPath) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    // Validate Authorization header
    const authHeader = req.headers.authorization as string | undefined;
    if (!(await validateBotFrameworkToken(authHeader, this.config!.appId))) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    const body = await readBody(req);
    let activity: BotFrameworkActivity;
    try {
      activity = JSON.parse(body) as BotFrameworkActivity;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_json" }));
      return;
    }

    const inboundConversationTenantId = activity.conversation?.tenantId?.trim();
    const inboundChannelTenantId = activity.channelData?.tenant?.id?.trim();
    const inboundTenantId = this.resolveInboundTenantId(activity);
    const configuredTenantId = this.config?.tenantId?.trim();
    if (configuredTenantId) {
      if (
        !inboundTenantId
        || inboundTenantId !== configuredTenantId
        || (inboundConversationTenantId && inboundChannelTenantId && inboundConversationTenantId !== inboundChannelTenantId)
      ) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "forbidden_tenant" }));
        return;
      }
    }

    // Respond 200 immediately — Bot Framework expects quick acknowledgment
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));

    // Only process "message" type activities
    if (activity.type !== "message") {
      return;
    }

    const conversationId = normalizeConversationId(activity.conversation?.id);
    const senderId = activity.from?.id?.trim();
    const serviceUrl = activity.serviceUrl?.trim();
    if (!conversationId || !senderId) {
      return;
    }

    const conversationType = normalizeConversationType(activity);
    const membershipType = resolveMembershipType(activity);
    const isPrivate = isPrivateChannelConversation({ conversationType, membershipType });

    const allowedUsers = this.allowUserIds;
    if (allowedUsers.size > 0 && !allowedUsers.has(senderId)) {
      return;
    }

    const allowedConversations = this.allowConversationIds;
    if (allowedConversations.size > 0 && !allowedConversations.has(conversationId)) {
      return;
    }

    if (conversationType === "channel" && this.privateChannelPolicy === "block_all_channels") {
      if (serviceUrl) {
        this.cacheConversationReference({
          conversationId,
          serviceUrl,
          tenantId: inboundTenantId,
          conversationType,
          isPrivate,
        });
      }
      process.stderr.write(
        `Teams policy: blocked channel conversation ${conversationId} (privateChannelPolicy=block_all_channels).\n`,
      );
      return;
    }

    if (isPrivate && this.privateChannelPolicy === "unsupported") {
      if (serviceUrl) {
        this.cacheConversationReference({
          conversationId,
          serviceUrl,
          tenantId: inboundTenantId,
          conversationType,
          isPrivate,
        });
      }
      process.stderr.write(
        `Teams policy: blocked private/shared channel conversation ${conversationId} (unsupported).\n`,
      );
      return;
    }

    if (conversationType === "channel" && this.requireMentionInChannels && !hasBotMention(activity)) {
      return;
    }

    const prompt = await this.buildInboundPrompt(activity);
    if (!prompt) return;

    if (serviceUrl) {
      this.cacheConversationReference({
        conversationId,
        serviceUrl,
        tenantId: inboundTenantId,
        conversationType,
        isPrivate,
      });
    }

    const sessionKey = this.resolveSessionKey(conversationId, senderId);
    const chatType = resolveChatType(conversationType);

    void this.processMessage({
      prompt,
      conversationId,
      senderId,
      sessionKey,
      chatType,
      conversationType,
      isPrivate,
      fallbackServiceUrl: serviceUrl,
    }).catch((err) => {
      process.stderr.write(
        `Teams message handler error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    });
  }

  private async processMessage(params: {
    prompt: string;
    conversationId: string;
    senderId: string;
    sessionKey: string;
    chatType: RunChatType;
    conversationType: string;
    isPrivate: boolean;
    fallbackServiceUrl?: string;
  }): Promise<void> {
    if (!this.core || !this.config) return;

    try {
      const result = await this.core.runPrompt({
        sessionKey: params.sessionKey,
        prompt: params.prompt,
        channel: "teams",
        userId: params.senderId,
        chatType: params.chatType,
      });

      if (result.stopReason === "aborted") return;

      const responseText = result.text || "(empty)";
      const reference = this.conversationRefs.get(params.conversationId);

      const serviceUrl = reference?.serviceUrl
        || (params.fallbackServiceUrl
          ? (params.fallbackServiceUrl.endsWith("/") ? params.fallbackServiceUrl : `${params.fallbackServiceUrl}/`)
          : undefined);

      if (!serviceUrl) {
        process.stderr.write(
          `Teams: no serviceUrl for conversation ${params.conversationId}, cannot reply\n`,
        );
        return;
      }

      const sendAllowed = this.canSendToConversation(reference ?? {
        serviceUrl,
        tenantId: this.config.tenantId,
        conversationType: params.conversationType,
        isPrivate: params.isPrivate,
        lastSeenAt: Date.now(),
      });
      if (!sendAllowed.ok) {
        process.stderr.write(`Teams policy: cannot send reply: ${sendAllowed.error}\n`);
        return;
      }

      await this.postConversationMessage({
        conversationId: params.conversationId,
        serviceUrl,
        text: responseText,
      });
    } catch (err) {
      process.stderr.write(
        `Teams error processing message: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }

  /**
   * Get a Bot Framework auth token via OAuth2 client credentials flow.
   * Caches the token in memory until 60 seconds before expiry.
   */
  async getAuthToken(): Promise<string> {
    if (!this.config) {
      throw new Error("TeamsChannel not started");
    }

    // Return cached token if still valid (with 60s buffer)
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAt - 60_000) {
      return this.tokenCache.token;
    }

    const tokenUrl = `https://login.microsoftonline.com/${this.config.tenantId}/oauth2/v2.0/token`;
    const params = new URLSearchParams({
      client_id: this.config.appId,
      client_secret: this.config.secret,
      scope: "https://api.botframework.com/.default",
      grant_type: "client_credentials",
    });

    const resp = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });

    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`Teams auth token request failed (${resp.status}): ${body}`);
    }

    const data = (await resp.json()) as { access_token: string; expires_in: number };

    this.tokenCache = {
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    };

    return this.tokenCache.token;
  }

  /**
   * Exposed for testing — clear token cache.
   */
  clearTokenCache(): void {
    this.tokenCache = null;
  }
}

export async function startTeamsChannel(params: {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
}): Promise<TeamsChannel> {
  const channel = new TeamsChannel();
  await channel.start(params);
  return channel;
}

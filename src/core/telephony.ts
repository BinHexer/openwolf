import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OpenWolfConfig, TelephonyProviderConfig } from "./config.js";
import { SenderStore, type SenderRecord } from "./sender-pairing.js";

export type OutboundCallSmartContext = {
  sessionKey?: string;
  agentId?: string;
  sessionSummary?: string;
  memorySnippets?: string[];
  context?: string;
  [key: string]: unknown;
};

export type OutboundCallRequest = {
  to: string;
  from?: string;
  agentId?: string;
  sessionKey?: string;
  context?: string;
  compactContext?: boolean;
  smartContext?: OutboundCallSmartContext | false;
  metadata?: Record<string, unknown>;
  providerId?: string;
  requireVerifiedTo?: boolean;
  requireVerifiedFrom?: boolean;
  verifiedNumberHooks?: VerifiedNumberGateHooks;
  goal?: string;
  phoneNumberId?: string;
  opening?: string;
  openingMessage?: string;
  promptOverride?: string;
  dynamicVariables?: Record<string, unknown>;
  extra?: Record<string, unknown>;
};

export type OutboundCallResult = {
  providerId: string;
  callId?: string;
  status?: string;
  raw: unknown;
};

export type CallStatusResult = {
  providerId: string;
  callId: string;
  status?: string;
  raw: unknown;
};

export type CallLiveResult = {
  providerId: string;
  raw: unknown;
};

export type CallActiveResult = {
  providerId: string;
  raw: unknown;
};

export type CallRequestEndResult = {
  providerId: string;
  conversationId: string;
  status?: string;
  raw: unknown;
};

export type CallTranscriptTokenResult = {
  providerId: string;
  conversationId: string;
  token?: string;
  expiresAt?: string;
  raw: unknown;
};

export type VerifiedNumbersResult = {
  providerId: string;
  numbers: string[];
  raw: unknown;
};

export type VerifyNumberResult = {
  providerId: string;
  number: string;
  verified: boolean;
  source: "admin_numbers" | "paired_sender" | "policy_disabled" | "unknown";
  raw: unknown;
};

export type VerifiedNumberGateEvent = {
  providerId: string;
  role: "to" | "from";
  number: string;
  normalizedNumber: string;
  verified: boolean;
  source: VerifyNumberResult["source"];
};

export type VerifiedNumberGateHooks = {
  onChecked?: (event: VerifiedNumberGateEvent) => void | Promise<void>;
};

export type VerifiedNumberGateInput = {
  to?: string;
  from?: string;
  providerId?: string;
  requireTo?: boolean;
  requireFrom?: boolean;
  hooks?: VerifiedNumberGateHooks;
  senderStore?: SenderStore;
};

export type InboundNumberVerificationInput = {
  number: string;
  senderStore?: SenderStore;
  displayName?: string;
};

export type InboundNumberVerificationResult = {
  verified: boolean;
  normalizedNumber: string;
  source: VerifyNumberResult["source"];
  pendingCreated: boolean;
  pairingCode?: string;
};

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type EndpointKey =
  | "outbound"
  | "hangup"
  | "status"
  | "monitoringLive"
  | "monitoringActive"
  | "requestEnd"
  | "requestEndAll"
  | "transcriptToken"
  | "verifyNumber"
  | "verifiedNumbers";

type ResolvedProvider = {
  id: string;
  config: TelephonyProviderConfig;
};

type NumberVerificationOutcome = {
  verified: boolean;
  normalizedNumber: string;
  source: VerifyNumberResult["source"];
  pendingCreated: boolean;
  pairingCode?: string;
  raw: unknown;
};

const HTTP_METHODS = new Set<HttpMethod>(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const SMART_CONTEXT_MAX_CHARS = 280;
const DEFAULT_SENDER_STORE_PATH = path.join(os.homedir(), ".openwolf", "senders.json");
const DEFAULT_ENDPOINTS: Partial<Record<EndpointKey, { path: string; method: HttpMethod }>> = {
  outbound: { path: "/calls/outbound", method: "POST" },
  hangup: { path: "/calls/{callId}/hangup", method: "POST" },
  status: { path: "/calls/{callId}", method: "GET" },
  monitoringLive: { path: "/monitoring/live", method: "GET" },
  monitoringActive: { path: "/monitoring/active-calls", method: "GET" },
  requestEnd: { path: "/calls/{conversationId}/request-end", method: "POST" },
  requestEndAll: { path: "/calls/request-end-all", method: "POST" },
  transcriptToken: { path: "/monitoring/transcript-token", method: "POST" },
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertTelephonyEnabled(cfg: OpenWolfConfig): void {
  if (!cfg.telephony?.enabled) {
    throw new Error("Telephony is disabled");
  }
}

function resolveProvider(cfg: OpenWolfConfig, providerId?: string): ResolvedProvider {
  const providers = cfg.telephony?.providers ?? [];
  if (providers.length === 0) {
    throw new Error("No telephony providers configured");
  }
  const defaultId = providerId?.trim() || cfg.telephony?.defaultProviderId?.trim() || providers[0]!.id;
  const provider = providers.find((entry) => entry.id === defaultId);
  if (!provider) {
    throw new Error(`Unknown telephony provider: ${defaultId}`);
  }
  return { id: defaultId, config: provider };
}

function resolveApiKey(provider: TelephonyProviderConfig): string | undefined {
  if (provider.apiKey?.trim()) {
    return provider.apiKey.trim();
  }
  if (provider.apiKeyEnv?.trim()) {
    const value = process.env[provider.apiKeyEnv.trim()]?.trim();
    if (value) return value;
  }
  return undefined;
}

function resolveSenderStorePath(): string {
  const override = process.env.OPENWOLF_SENDER_STORE_PATH?.trim();
  return override || DEFAULT_SENDER_STORE_PATH;
}

async function ensureSenderStoreDir(senderStorePath: string): Promise<void> {
  await fs.mkdir(path.dirname(senderStorePath), { recursive: true });
}

function resolveRequireVerifiedNumbers(cfg: OpenWolfConfig): boolean {
  return cfg.telephony?.requireVerifiedNumbers !== false;
}

function resolveAllowPairedNumbers(cfg: OpenWolfConfig): boolean {
  return cfg.telephony?.allowPairedNumbers !== false;
}

function normalizeHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const unwrapped = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  return unwrapped.replace(/\.+$/, "");
}

function applyEndpointTemplate(template: string, values: Record<string, string>): string {
  let output = template;
  for (const [key, value] of Object.entries(values)) {
    output = output.replaceAll(`{${key}}`, encodeURIComponent(value));
  }
  return output;
}

function resolveMethod(raw: string | undefined, fallback: HttpMethod): HttpMethod {
  const method = (raw?.trim().toUpperCase() || fallback) as HttpMethod;
  if (!HTTP_METHODS.has(method)) {
    throw new Error(`Unsupported telephony HTTP method: ${raw}`);
  }
  return method;
}

function resolveEndpoint(
  provider: ResolvedProvider,
  key: EndpointKey,
): { path: string; method: HttpMethod } {
  const raw = provider.config.endpoints?.[key] as
    | string
    | { path: string; method?: string }
    | undefined;
  const methodOverride = provider.config.endpointMethods?.[key];
  const defaults = DEFAULT_ENDPOINTS[key];

  let endpointPath: string | undefined;
  let inlineMethod: string | undefined;

  if (typeof raw === "string") {
    endpointPath = raw.trim();
  } else if (raw && typeof raw === "object") {
    if (typeof raw.path === "string") {
      endpointPath = raw.path.trim();
    }
    if (typeof raw.method === "string") {
      inlineMethod = raw.method;
    }
  }

  if (!endpointPath) {
    if (!defaults) {
      throw new Error(`Telephony provider ${provider.id} does not define endpoints.${key}`);
    }
    endpointPath = defaults.path;
  }

  return {
    path: endpointPath,
    method: resolveMethod(inlineMethod ?? methodOverride, defaults?.method ?? "GET"),
  };
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
}

function resolveAllowedHostnamePatterns(cfg: OpenWolfConfig, provider: TelephonyProviderConfig): string[] {
  const merged = [
    ...(cfg.security?.outbound?.allowedHostnames ?? []),
    ...(cfg.telephony?.allowedHostnames ?? []),
    ...(provider.allowedHostnames ?? []),
  ];
  return Array.from(new Set(merged.map((entry) => normalizeHost(entry)).filter(Boolean)));
}

function hostMatchesPattern(hostname: string, pattern: string): boolean {
  if (hostname === pattern) return true;
  if (!pattern.startsWith("*.") || pattern.length <= 2) return false;
  const suffix = pattern.slice(1);
  return hostname.endsWith(suffix) && hostname.length > suffix.length;
}

function assertHostnameAllowed(url: string, allowedPatterns: string[], providerId: string): void {
  if (allowedPatterns.length === 0) return;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Telephony provider ${providerId} resolved an invalid request URL: ${url}`);
  }

  const hostname = normalizeHost(parsed.hostname);
  if (!hostname) {
    throw new Error(`Telephony provider ${providerId} resolved an invalid hostname`);
  }
  if (!allowedPatterns.some((pattern) => hostMatchesPattern(hostname, pattern))) {
    throw new Error(`Telephony provider ${providerId} hostname "${hostname}" is not allowlisted`);
  }
}

function resolveApiKeyHeader(provider: TelephonyProviderConfig): string {
  return provider.apiKeyHeader?.trim() || provider.authHeader?.trim() || "Authorization";
}

function resolveApiKeyPrefix(provider: TelephonyProviderConfig, headerName: string): string {
  if (provider.apiKeyPrefix !== undefined) {
    return provider.apiKeyPrefix;
  }
  if (provider.authPrefix !== undefined) {
    return provider.authPrefix;
  }
  return headerName.toLowerCase() === "authorization" ? "Bearer " : "";
}

function buildAuthHeaderValue(prefix: string, apiKey: string): string {
  if (!prefix) return apiKey;
  return prefix.endsWith(" ") ? `${prefix}${apiKey}` : `${prefix} ${apiKey}`;
}

function buildHeaders(provider: TelephonyProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const apiKey = resolveApiKey(provider);
  if (apiKey) {
    const headerName = resolveApiKeyHeader(provider);
    const prefix = resolveApiKeyPrefix(provider, headerName);
    headers[headerName] = buildAuthHeaderValue(prefix, apiKey);
  }
  for (const [key, value] of Object.entries(provider.headers ?? {})) {
    headers[key] = value;
  }
  return headers;
}

function parseResponseBody(text: string): unknown {
  if (!text) return "";
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function formatResponseErrorBody(body: unknown): string {
  if (typeof body === "string") {
    return body || "no response body";
  }
  try {
    return JSON.stringify(body);
  } catch {
    return "[unserializable body]";
  }
}

async function providerRequest(
  cfg: OpenWolfConfig,
  provider: ResolvedProvider,
  method: HttpMethod,
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const baseUrl = normalizeBaseUrl(provider.config.baseUrl);
  const url = endpoint.startsWith("http://") || endpoint.startsWith("https://")
    ? endpoint
    : `${baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
  const allowedPatterns = resolveAllowedHostnamePatterns(cfg, provider.config);
  assertHostnameAllowed(url, allowedPatterns, provider.id);

  const response = await fetch(url, {
    method,
    headers: buildHeaders(provider.config),
    body: method === "GET" || method === "DELETE" || !body ? undefined : JSON.stringify(body),
  });

  const text = await response.text().catch(() => "");
  const parsedBody = parseResponseBody(text);

  if (!response.ok) {
    throw new Error(
      `Telephony provider ${provider.id} request failed (${response.status}): ${formatResponseErrorBody(parsedBody)}`,
    );
  }

  return parsedBody;
}

function pickString(raw: unknown, keys: string[]): string | undefined {
  if (!isObject(raw)) return undefined;
  for (const key of keys) {
    const value = raw[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function normalizeMemorySnippets(raw: unknown, maxChars: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const compacted = compactSmartContext(entry, maxChars);
    if (compacted) out.push(compacted);
    if (out.length >= 4) break;
  }
  return out.length > 0 ? out : undefined;
}

function buildCompactSmartContext(
  request: OutboundCallRequest,
  maxChars = SMART_CONTEXT_MAX_CHARS,
): OutboundCallSmartContext | undefined {
  if (request.smartContext === false) {
    return undefined;
  }

  const base = isObject(request.smartContext) ? { ...request.smartContext } : {};
  const sessionKey = request.sessionKey?.trim() || (typeof base.sessionKey === "string" ? base.sessionKey.trim() : "");
  const agentId = request.agentId?.trim() || (typeof base.agentId === "string" ? base.agentId.trim() : "");

  const compactedContext = request.context?.trim()
    ? compactSmartContext(request.context, maxChars)
    : typeof base.context === "string"
      ? compactSmartContext(base.context, maxChars)
      : undefined;

  const sessionSummary = typeof base.sessionSummary === "string"
    ? compactSmartContext(base.sessionSummary, Math.min(420, maxChars + 140))
    : undefined;

  const memorySnippets = normalizeMemorySnippets(base.memorySnippets, Math.min(180, maxChars));

  const merged: OutboundCallSmartContext = {
    ...base,
    ...(sessionKey ? { sessionKey } : {}),
    ...(agentId ? { agentId } : {}),
    ...(sessionSummary ? { sessionSummary } : {}),
    ...(memorySnippets ? { memorySnippets } : {}),
    ...(compactedContext ? { context: compactedContext } : {}),
  };

  return Object.keys(merged).length > 0 ? merged : undefined;
}

function buildOutboundDynamicVariables(request: OutboundCallRequest): Record<string, unknown> | undefined {
  const compacted = request.compactContext !== false;
  const smartContext = compacted ? buildCompactSmartContext(request) : buildCompactSmartContext({ ...request, context: request.context });
  const base = smartContext ? { openwolf_context: smartContext } : {};
  const explicit = isObject(request.dynamicVariables) ? request.dynamicVariables : {};
  const merged = { ...base, ...explicit };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function buildOutboundMetadata(request: OutboundCallRequest): Record<string, unknown> | undefined {
  const metadata = isObject(request.metadata) ? { ...request.metadata } : {};
  const compacted = request.compactContext !== false;
  const smartContext = buildCompactSmartContext(request);

  if (compacted && smartContext) {
    metadata.smartContext = {
      ...(isObject(metadata.smartContext) ? metadata.smartContext : {}),
      ...smartContext,
      compacted: true,
    };
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function resolveAdminNumberSet(cfg: OpenWolfConfig): Set<string> {
  const adminNumbers = cfg.telephony?.adminNumbers ?? [];
  const normalized = adminNumbers
    .map((entry) => normalizeTelephonyNumber(entry))
    .filter(Boolean);
  return new Set(normalized);
}

function resolveSenderStore(inputStore?: SenderStore): { store: SenderStore; path: string } {
  if (inputStore) {
    return { store: inputStore, path: resolveSenderStorePath() };
  }
  const senderStorePath = resolveSenderStorePath();
  return {
    store: new SenderStore(senderStorePath),
    path: senderStorePath,
  };
}

async function lookupApprovedPairing(
  cfg: OpenWolfConfig,
  normalizedNumber: string,
  senderStore?: SenderStore,
): Promise<{ approved: boolean; record?: SenderRecord }> {
  if (!resolveAllowPairedNumbers(cfg)) {
    return { approved: false };
  }
  const { store } = resolveSenderStore(senderStore);
  const record = await store.getSenderStatus("telephony", normalizedNumber);
  return {
    approved: record?.status === "approved",
    record,
  };
}

async function verifyNumberAgainstPolicy(
  cfg: OpenWolfConfig,
  number: string,
  options?: {
    senderStore?: SenderStore;
    createPendingIfUnknown?: boolean;
    displayName?: string;
  },
): Promise<NumberVerificationOutcome> {
  const normalizedNumber = normalizeTelephonyNumber(number);
  if (!normalizedNumber) {
    return {
      verified: false,
      normalizedNumber: "",
      source: "unknown",
      pendingCreated: false,
      raw: { reason: "invalid_number" },
    };
  }

  if (!resolveRequireVerifiedNumbers(cfg)) {
    return {
      verified: true,
      normalizedNumber,
      source: "policy_disabled",
      pendingCreated: false,
      raw: { requireVerifiedNumbers: false },
    };
  }

  const adminSet = resolveAdminNumberSet(cfg);
  if (adminSet.has(normalizedNumber)) {
    return {
      verified: true,
      normalizedNumber,
      source: "admin_numbers",
      pendingCreated: false,
      raw: { admin: true },
    };
  }

  const paired = await lookupApprovedPairing(cfg, normalizedNumber, options?.senderStore);
  if (paired.approved) {
    return {
      verified: true,
      normalizedNumber,
      source: "paired_sender",
      pendingCreated: false,
      raw: { paired: true },
    };
  }

  if (options?.createPendingIfUnknown && resolveAllowPairedNumbers(cfg)) {
    const { store, path: senderStorePath } = resolveSenderStore(options.senderStore);
    if (!paired.record) {
      await ensureSenderStoreDir(senderStorePath);
      const pending = await store.addPendingSender("telephony", normalizedNumber, options.displayName);
      return {
        verified: false,
        normalizedNumber,
        source: "unknown",
        pendingCreated: true,
        pairingCode: pending.pairingCode,
        raw: { pendingPairingCode: pending.pairingCode },
      };
    }
  }

  return {
    verified: false,
    normalizedNumber,
    source: "unknown",
    pendingCreated: false,
    raw: { reason: "not_verified" },
  };
}

async function enforceVerifiedNumberGateWithProvider(
  cfg: OpenWolfConfig,
  provider: ResolvedProvider,
  input: Omit<VerifiedNumberGateInput, "providerId">,
): Promise<void> {
  const requireTo = input.requireTo ?? resolveRequireVerifiedNumbers(cfg);
  const requireFrom = input.requireFrom ?? false;
  if (!requireTo && !requireFrom) return;

  const checks: Array<{ role: "to" | "from"; value: string | undefined }> = [];
  if (requireTo) checks.push({ role: "to", value: input.to });
  if (requireFrom) checks.push({ role: "from", value: input.from });

  const cache = new Map<string, NumberVerificationOutcome>();
  for (const check of checks) {
    const rawValue = check.value?.trim();
    if (!rawValue) {
      throw new Error(`'${check.role}' is required for verified-number gating`);
    }

    const normalized = normalizeTelephonyNumber(rawValue);
    if (!normalized) {
      throw new Error(`'${check.role}' must include a valid phone number`);
    }

    let verification = cache.get(normalized);
    if (!verification) {
      verification = await verifyNumberAgainstPolicy(cfg, normalized, {
        senderStore: input.senderStore,
      });
      cache.set(normalized, verification);
    }

    if (input.hooks?.onChecked) {
      await input.hooks.onChecked({
        providerId: provider.id,
        role: check.role,
        number: rawValue,
        normalizedNumber: normalized,
        verified: verification.verified,
        source: verification.source,
      });
    }

    if (!verification.verified) {
      throw new Error(
        `Telephony provider ${provider.id} rejected unverified ${check.role} number: ${normalized}`,
      );
    }
  }
}

function normalizeConversationId(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized || "";
}

function resolveStatus(raw: unknown): string | undefined {
  return pickString(raw, ["status", "state"]);
}

export function normalizeTelephonyNumber(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";

  return hasPlus ? `+${digits}` : `+${digits}`;
}

export function compactSmartContext(input: string, maxChars = SMART_CONTEXT_MAX_CHARS): string {
  const normalized = input.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  if (maxChars < 4) {
    return normalized.slice(0, maxChars);
  }
  return `${normalized.slice(0, maxChars - 3)}...`;
}

export async function callOutbound(
  cfg: OpenWolfConfig,
  request: OutboundCallRequest,
): Promise<OutboundCallResult> {
  assertTelephonyEnabled(cfg);
  if (!request.to?.trim()) {
    throw new Error("'to' is required");
  }

  const provider = resolveProvider(cfg, request.providerId);
  const from = request.from?.trim() || provider.config.outboundCallerId?.trim();

  const requireVerifiedTo = request.requireVerifiedTo ?? resolveRequireVerifiedNumbers(cfg);
  const requireVerifiedFrom = request.requireVerifiedFrom ?? (resolveRequireVerifiedNumbers(cfg) && Boolean(from));

  await enforceVerifiedNumberGateWithProvider(cfg, provider, {
    to: request.to,
    from,
    requireTo: requireVerifiedTo,
    requireFrom: requireVerifiedFrom,
    hooks: request.verifiedNumberHooks,
  });

  const endpoint = resolveEndpoint(provider, "outbound");
  const openingMessage = request.openingMessage?.trim() || request.opening?.trim();
  const dynamicVariables = buildOutboundDynamicVariables(request);
  const metadata = buildOutboundMetadata(request);

  const body: Record<string, unknown> = {
    to: request.to.trim(),
    from,
    agentId: request.agentId,
    sessionKey: request.sessionKey,
    goal: request.goal,
    phone_number_id: request.phoneNumberId,
    opening_message: openingMessage,
    prompt_override: request.promptOverride,
    dynamic_variables: dynamicVariables,
    metadata,
    ...request.extra,
  };

  if (!("contextual_opening" in body)) {
    body.contextual_opening = openingMessage ? false : true;
  }

  const raw = await providerRequest(cfg, provider, endpoint.method, endpoint.path, body) as Record<string, unknown>;

  return {
    providerId: provider.id,
    callId: pickString(raw, ["callId", "call_id", "conversationId", "conversation_id"]),
    status: resolveStatus(raw),
    raw,
  };
}

export async function callHangup(
  cfg: OpenWolfConfig,
  input: { callId: string; providerId?: string },
): Promise<CallStatusResult> {
  assertTelephonyEnabled(cfg);
  const callId = normalizeConversationId(input.callId);
  if (!callId) {
    throw new Error("'callId' is required");
  }
  const provider = resolveProvider(cfg, input.providerId);
  const endpoint = resolveEndpoint(provider, "hangup");
  const endpointPath = applyEndpointTemplate(endpoint.path, { callId });
  const raw = await providerRequest(cfg, provider, endpoint.method, endpointPath, { callId }) as Record<string, unknown>;
  return {
    providerId: provider.id,
    callId,
    status: resolveStatus(raw),
    raw,
  };
}

export async function callStatus(
  cfg: OpenWolfConfig,
  input: { callId: string; providerId?: string },
): Promise<CallStatusResult> {
  assertTelephonyEnabled(cfg);
  const callId = normalizeConversationId(input.callId);
  if (!callId) {
    throw new Error("'callId' is required");
  }
  const provider = resolveProvider(cfg, input.providerId);
  const endpoint = resolveEndpoint(provider, "status");
  const endpointPath = applyEndpointTemplate(endpoint.path, { callId });
  const raw = await providerRequest(cfg, provider, endpoint.method, endpointPath) as Record<string, unknown>;
  return {
    providerId: provider.id,
    callId,
    status: resolveStatus(raw),
    raw,
  };
}

export async function callLive(
  cfg: OpenWolfConfig,
  input?: { providerId?: string },
): Promise<CallLiveResult> {
  assertTelephonyEnabled(cfg);
  const provider = resolveProvider(cfg, input?.providerId);
  const endpoint = resolveEndpoint(provider, "monitoringLive");
  const raw = await providerRequest(cfg, provider, endpoint.method, endpoint.path);
  return { providerId: provider.id, raw };
}

export async function callActive(
  cfg: OpenWolfConfig,
  input?: { providerId?: string },
): Promise<CallActiveResult> {
  assertTelephonyEnabled(cfg);
  const provider = resolveProvider(cfg, input?.providerId);
  const endpoint = resolveEndpoint(provider, "monitoringActive");
  const raw = await providerRequest(cfg, provider, endpoint.method, endpoint.path);
  return { providerId: provider.id, raw };
}

export async function callRequestEnd(
  cfg: OpenWolfConfig,
  input: { conversationId: string; reason?: string; providerId?: string },
): Promise<CallRequestEndResult> {
  assertTelephonyEnabled(cfg);
  const conversationId = normalizeConversationId(input.conversationId);
  if (!conversationId) {
    throw new Error("'conversationId' is required");
  }
  const provider = resolveProvider(cfg, input.providerId);
  const endpoint = resolveEndpoint(provider, "requestEnd");
  const endpointPath = applyEndpointTemplate(endpoint.path, { conversationId });
  const body = input.reason?.trim()
    ? { conversationId, reason: input.reason.trim() }
    : { conversationId };
  const raw = await providerRequest(cfg, provider, endpoint.method, endpointPath, body) as Record<string, unknown>;
  return {
    providerId: provider.id,
    conversationId,
    status: resolveStatus(raw),
    raw,
  };
}

export async function callRequestEndAll(
  cfg: OpenWolfConfig,
  input?: { reason?: string; providerId?: string },
): Promise<{ providerId: string; status?: string; raw: unknown }> {
  assertTelephonyEnabled(cfg);
  const provider = resolveProvider(cfg, input?.providerId);
  const endpoint = resolveEndpoint(provider, "requestEndAll");
  const body = input?.reason?.trim() ? { reason: input.reason.trim() } : undefined;
  const raw = await providerRequest(cfg, provider, endpoint.method, endpoint.path, body) as Record<string, unknown>;
  return {
    providerId: provider.id,
    status: resolveStatus(raw),
    raw,
  };
}

export async function callTranscriptToken(
  cfg: OpenWolfConfig,
  input: { conversationId: string; ttl?: number; providerId?: string },
): Promise<CallTranscriptTokenResult> {
  assertTelephonyEnabled(cfg);
  const conversationId = normalizeConversationId(input.conversationId);
  if (!conversationId) {
    throw new Error("'conversationId' is required");
  }
  const provider = resolveProvider(cfg, input.providerId);
  const endpoint = resolveEndpoint(provider, "transcriptToken");
  const endpointPath = applyEndpointTemplate(endpoint.path, { conversationId });
  const ttl = typeof input.ttl === "number" && Number.isFinite(input.ttl) ? Math.max(1, Math.floor(input.ttl)) : undefined;
  const body: Record<string, unknown> = { conversationId };
  if (ttl !== undefined) {
    body.ttl = ttl;
  }
  const raw = await providerRequest(cfg, provider, endpoint.method, endpointPath, body) as Record<string, unknown>;
  return {
    providerId: provider.id,
    conversationId,
    token: pickString(raw, ["token", "transcriptToken", "transcript_token"]),
    expiresAt: pickString(raw, ["expiresAt", "expires_at", "expiry"]),
    raw,
  };
}

export async function listVerifiedNumbers(
  cfg: OpenWolfConfig,
  input?: { providerId?: string; senderStore?: SenderStore },
): Promise<VerifiedNumbersResult> {
  assertTelephonyEnabled(cfg);
  const provider = resolveProvider(cfg, input?.providerId);

  const numbers = new Set<string>(resolveAdminNumberSet(cfg));
  if (resolveAllowPairedNumbers(cfg)) {
    const { store } = resolveSenderStore(input?.senderStore);
    const paired = await store.listSenders({ status: "approved", channel: "telephony" });
    for (const entry of paired) {
      const normalized = normalizeTelephonyNumber(entry.senderId);
      if (normalized) numbers.add(normalized);
    }
  }

  return {
    providerId: provider.id,
    numbers: Array.from(numbers).sort(),
    raw: {
      adminNumbers: cfg.telephony?.adminNumbers ?? [],
      allowPairedNumbers: resolveAllowPairedNumbers(cfg),
    },
  };
}

export async function verifyNumber(
  cfg: OpenWolfConfig,
  input: { number: string; providerId?: string; senderStore?: SenderStore },
): Promise<VerifyNumberResult> {
  assertTelephonyEnabled(cfg);
  const provider = resolveProvider(cfg, input.providerId);
  const checked = await verifyNumberAgainstPolicy(cfg, input.number, {
    senderStore: input.senderStore,
  });
  return {
    providerId: provider.id,
    number: checked.normalizedNumber,
    verified: checked.verified,
    source: checked.source,
    raw: checked.raw,
  };
}

export async function enforceVerifiedNumberGate(
  cfg: OpenWolfConfig,
  input: VerifiedNumberGateInput,
): Promise<void> {
  assertTelephonyEnabled(cfg);
  const provider = resolveProvider(cfg, input.providerId);
  await enforceVerifiedNumberGateWithProvider(cfg, provider, {
    to: input.to,
    from: input.from,
    requireTo: input.requireTo,
    requireFrom: input.requireFrom,
    hooks: input.hooks,
    senderStore: input.senderStore,
  });
}

export function createVerifiedNumberGate(
  cfg: OpenWolfConfig,
  defaults?: Omit<VerifiedNumberGateInput, "to" | "from">,
): (input: { to?: string; from?: string; providerId?: string }) => Promise<void> {
  return async (input) => {
    await enforceVerifiedNumberGate(cfg, {
      ...defaults,
      providerId: input.providerId ?? defaults?.providerId,
      to: input.to,
      from: input.from,
    });
  };
}

export async function verifyInboundTelephonyNumber(
  cfg: OpenWolfConfig,
  input: InboundNumberVerificationInput,
): Promise<InboundNumberVerificationResult> {
  const checked = await verifyNumberAgainstPolicy(cfg, input.number, {
    senderStore: input.senderStore,
    createPendingIfUnknown: true,
    displayName: input.displayName,
  });
  return {
    verified: checked.verified,
    normalizedNumber: checked.normalizedNumber,
    source: checked.source,
    pendingCreated: checked.pendingCreated,
    pairingCode: checked.pairingCode,
  };
}

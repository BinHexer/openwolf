import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { AuthConfig } from "./auth-rotation.js";
import type { CronEvent } from "./cron.js";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type AgentDefinition = {
  name: string;
  profile: string;
  workspaceRoot?: string;
  llm?: Partial<OpenWolfConfig["llm"]>;
  soulPath?: string;
};

export type TeamDefinition = {
  name: string;
  agents: string[];
  leader: string;
  mode?: "chain" | "fanout" | "hierarchical";
  maxChainDepth?: number;
  /** OpenClaw-compatible alias for maxChainDepth. */
  maxSpawnDepth?: number;
  maxFanoutWidth?: number;
  /** OpenClaw-compatible alias for maxFanoutWidth. */
  maxChildrenPerAgent?: number;
};

export type AgentSubagentDefaults = {
  /** Maximum nested sessions_spawn depth. */
  maxSpawnDepth?: number;
  /** Maximum concurrent children a single session can spawn. */
  maxChildrenPerAgent?: number;
};

export type AgentDefaults = {
  subagents?: AgentSubagentDefaults;
};

export type TelegramStreamingMode = "off" | "partial" | "block";

export type LanguagePresetMode = "auto" | "fixed";

export type LanguagePresetConfig = {
  mode?: LanguagePresetMode;
  fixed?: string;
};

export type TelegramStreamingConfig = {
  /** Master switch (defaults to true). */
  enabled?: boolean;
  /** Stream update style (defaults to "partial"). */
  mode?: TelegramStreamingMode;
  /** Minimum pause between draft edits in milliseconds. */
  throttleMs?: number;
  /** Minimum growth (characters) between block-stream flushes. */
  blockMinChars?: number;
  /** Maximum growth (characters) per block-stream draft flush. */
  blockMaxChars?: number;
};

export type TelegramWebhookConfig = {
  enabled?: boolean;
  url?: string;
  path?: string;
  port?: number;
  secretToken?: string;
  dropPendingUpdates?: boolean;
};

export type ReactionEmojiConfig = {
  enabled?: boolean;
  emoji?: string;
};

export type LifecycleReactionState = "queued" | "thinking" | "tool" | "done" | "error";

export type LifecycleReactionsConfig = {
  enabled?: boolean;
  minIntervalMs?: number;
  emojis?: Partial<Record<LifecycleReactionState, string>>;
  /** Compatibility alias for emojis. */
  emoji?: Partial<Record<LifecycleReactionState, string>>;
};

export type TelegramReactionsConfig = {
  ack?: ReactionEmojiConfig;
  lifecycle?: LifecycleReactionsConfig;
};

export type TelegramAccountConfig = {
  token: string;
  allowUserIds: number[];
  /** F3: Acknowledge received messages with a reaction emoji before processing. */
  ack?: { enabled?: boolean; emoji?: string };
  reactions?: TelegramReactionsConfig;
  streaming?: boolean | TelegramStreamingConfig;
  webhook?: TelegramWebhookConfig;
  language?: LanguagePresetConfig;
};

export type DiscordReactionsConfig = {
  ack?: ReactionEmojiConfig;
  success?: ReactionEmojiConfig;
  error?: ReactionEmojiConfig;
  lifecycle?: LifecycleReactionsConfig;
};

export type DiscordStreamingMode = "off" | "partial" | "block";
export type DiscordStreamingReplyToMode = "first" | "always";

export type DiscordStreamingConfig = {
  enabled?: boolean;
  mode?: DiscordStreamingMode;
  chunkChars?: number;
  flushMs?: number;
  replyToMode?: DiscordStreamingReplyToMode;
};

export type DiscordTrustedMetadataConfig = {
  includeTopicOnNewSession?: boolean;
  [key: string]: string | number | boolean | undefined;
};

export type DiscordBaseConfig = {
  token: string;
  applicationId: string;
  streaming?: boolean | DiscordStreamingConfig;
  /** F3: Acknowledge received messages with a reaction emoji before processing. */
  ack?: { enabled?: boolean; emoji?: string };
  reactions?: DiscordReactionsConfig;
  /** Preferred slash interaction default visibility. */
  ephemeralDefault?: boolean;
  /** Compatibility alias for legacy interaction defaults. */
  interactions?: {
    defaultEphemeral?: boolean;
  };
  trustedMetadata?: DiscordTrustedMetadataConfig;
  guildId?: string;
  allowUserIds?: string[];
  allowRoleIds?: string[];
  defaultProfile?: string;
  defaultAgentId?: string;
  threading?: "auto" | "manual" | "disabled";
  threadAutoArchiveMinutes?: 60 | 1440 | 4320 | 10080;
  dashboard?: {
    guildId: string;
    statusChannelId?: string;
    agentChannelMap?: Record<string, string>;
    voiceStatus?: {
      enabled: boolean;
      channelIds: {
        model?: string;
        context?: string;
        status?: string;
      };
      updateIntervalMs?: number;
    };
  };
  /** Whether inbound attachment/media ingestion is enabled. Default: true. */
  mediaInbound?: boolean;
  language?: LanguagePresetConfig;
};

export type DiscordAccountConfig = DiscordBaseConfig & {
  enabled?: boolean;
};

export type WhatsAppAccountConfig = {
  phoneNumberId: string;
  verifyToken: string;
  appSecret: string;
  accessToken: string;
  webhookPort?: number;
  /** F3: Acknowledge received messages with a reaction emoji before processing. */
  ack?: { enabled?: boolean; emoji?: string };
  language?: LanguagePresetConfig;
};

export type SlackStreamMode = "replace" | "status_final" | "append";
export type SlackReplyToMode = "auto" | "always_thread" | "never_thread";
export type TeamsSessionKeyMode = "legacy_conversation" | "conversation_user";
export type TeamsPrivateChannelPolicy = "unsupported" | "best_effort" | "block_all_channels";

export type SlackAccountConfig = {
  botToken: string;
  signingSecret: string;
  webhookPort?: number;
  webhookPath?: string;
  streaming?: boolean;
  streamMode?: SlackStreamMode;
  /** Thread reply hint behavior for inbound channel messages. */
  replyToMode?: SlackReplyToMode;
  allowUserIds?: string[];
  allowChannelIds?: string[];
  language?: LanguagePresetConfig;
};

export type SlackProviderConfig = SlackAccountConfig & {
  accounts?: Record<string, SlackAccountConfig>;
  defaultAccountId?: string;
};

export type FalMediaDefaultsConfig = {
  imageModel?: string;
  videoTextModel?: string;
  videoImageModel?: string;
};

export type FalMediaConfig = {
  outputDir?: string;
  timeoutMs?: number;
  defaults?: FalMediaDefaultsConfig;
};

export type MediaConfig = {
  fal?: FalMediaConfig;
};

export type HeartbeatConfig = {
  enabled: boolean;
  intervalMs: number;
  agents?: string[];
  defaultPrompt?: string;
};

export type MemoryBackend = "builtin" | "qmd";
export type MemoryCitationsMode = "auto" | "on" | "off";
export type MemoryScopeChatType = "direct" | "group" | "thread" | "unknown";

export type MemoryScopeRule = {
  action: "allow" | "deny";
  channel?: string;
  chatType?: MemoryScopeChatType;
};

export type MemoryScopeConfig = {
  default?: "allow" | "deny";
  rules?: MemoryScopeRule[];
};

export type MemoryQmdUpdateConfig = {
  onBoot?: boolean;
  intervalMs?: number;
  debounceMs?: number;
  waitForBootSync?: boolean;
  commandTimeoutMs?: number;
};

export type MemoryQmdLimitsConfig = {
  maxResults?: number;
  maxSnippetChars?: number;
  maxInjectedChars?: number;
  timeoutMs?: number;
};

export type MemoryQmdConfig = {
  command?: string;
  includeDefaultMemory?: boolean;
  paths?: Array<{
    path: string;
    name?: string;
    pattern?: string;
  }>;
  sessions?: {
    enabled?: boolean;
    exportDir?: string;
    retentionDays?: number;
  };
  update?: MemoryQmdUpdateConfig;
  limits?: MemoryQmdLimitsConfig;
};

export type MemoryInjectionConfig = {
  enabled?: boolean;
  maxResults?: number;
  maxInjectedChars?: number;
};

export type RuntimeInsightsIpMode = "masked_public" | "private_only" | "none";
export type RuntimeInsightsDiskMode = "summary" | "none";

export type RuntimeInsightsConfig = {
  enabled?: boolean;
  expose?: {
    ip?: RuntimeInsightsIpMode;
    hostname?: boolean;
    disk?: RuntimeInsightsDiskMode;
  };
};

export type DelegatePermissionMode = "always-ask" | "auto-edit" | "plan" | "dangerous";
export type DelegateProviderConfig = {
  mode?: DelegatePermissionMode;
  args?: string[];
  resumeArgs?: string[];
  extraArgs?: string[];
};

export type OpenWolfSecurityConfig = {
  ownerDisplaySecret?: string;
  exec?: {
    safeBinTrustedRoots?: string[];
  };
  outbound?: {
    allowedHostnames?: string[];
  };
  webhooks?: {
    allowedAgentIds?: string[];
    allowedSessionKeyPrefixes?: string[];
    allowSessionKeyOverride?: boolean;
  };
};

export type WorkspaceBootstrapProfile = "node-pnpm" | "python-uv" | "polyglot";

export type OpenWolfWorkspaceConfig = {
  bootstrapProfiles?: WorkspaceBootstrapProfile[];
};

export type TelephonyProviderConfig = {
  id: string;
  type: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  /** Preferred auth header field for API key auth (e.g. X-API-Key). */
  apiKeyHeader?: string;
  /** Preferred API key prefix. Use empty string for raw key value. */
  apiKeyPrefix?: string;
  /** Backward-compatible alias for apiKeyHeader. */
  authHeader?: string;
  /** Backward-compatible alias for apiKeyPrefix. */
  authPrefix?: string;
  outboundCallerId?: string;
  allowedHostnames?: string[];
  verifiedNumberGate?: {
    enabled?: boolean;
    requireTo?: boolean;
    requireFrom?: boolean;
    allowlist?: string[];
  };
  inboundWebhook?: {
    enabled?: boolean;
    path?: string;
    port?: number;
    secret?: string;
    secretEnv?: string;
    signatureHeader?: string;
    triggerEvents?: string[];
  };
  endpointMethods?: {
    outbound?: string;
    hangup?: string;
    status?: string;
    monitoringLive?: string;
    monitoringActive?: string;
    requestEnd?: string;
    requestEndAll?: string;
    transcriptToken?: string;
    verifyNumber?: string;
    verifiedNumbers?: string;
  };
  endpoints?: {
    outbound?: string | { path: string; method?: string };
    hangup?: string | { path: string; method?: string };
    status?: string | { path: string; method?: string };
    monitoringLive?: string | { path: string; method?: string };
    monitoringActive?: string | { path: string; method?: string };
    requestEnd?: string | { path: string; method?: string };
    requestEndAll?: string | { path: string; method?: string };
    transcriptToken?: string | { path: string; method?: string };
    verifyNumber?: string | { path: string; method?: string };
    verifiedNumbers?: string | { path: string; method?: string };
  };
  headers?: Record<string, string>;
};

export type OpenWolfTelephonyConfig = {
  enabled?: boolean;
  defaultProviderId?: string;
  requireVerifiedNumbers?: boolean;
  adminNumbers?: string[];
  allowPairedNumbers?: boolean;
  allowedHostnames?: string[];
  providers?: TelephonyProviderConfig[];
};

export type OpenWolfMemoryConfig = {
  backend?: MemoryBackend;
  citations?: MemoryCitationsMode;
  scope?: MemoryScopeConfig;
  qmd?: MemoryQmdConfig;
  injection?: MemoryInjectionConfig;
};

export type ChannelModelOverrideConfig = string | {
  provider?: string;
  model: string;
};

export type OpenWolfConfig = {
  workspaceRoot: string;

  llm: {
    provider: string;
    model: string;
    thinkingLevel?: ThinkingLevel;
  };

  sessions: {
    rootDir?: string;
    idleResetMinutes?: number;
    pruning: {
      reserveTokens: number;
      keepLastTurns: number;
      maxSummaryChars: number;
      summaryChunkChars: number;
      tokenSafetyMultiplier?: number;
    };
    maintenance?: {
      mode?: "warn" | "enforce";
      /** Duration literal like "30d", "12h", "90m". */
      pruneAfter?: string;
      maxEntries?: number;
      maxDiskBytes?: number;
      highWaterBytes?: number;
    };
  };

  profiles: {
    default: string;
    items: Record<
      string,
      {
        systemPrompt: string;
        tools: {
          read: boolean;
          write: boolean;
          edit: boolean;
          bash: boolean;
          grep: boolean;
          ls: boolean;
          email: boolean;
          web_search: boolean;
          web_fetch: boolean;
          memory: boolean;
          tts: boolean;
          health_check?: boolean;
          transcribe?: boolean;
          openrouter_balance?: boolean;
          telephony?: boolean;
          sessions_spawn?: boolean;
        };
        bashPolicy: {
          allowDangerous: boolean;
        };
        approval?: {
          tools?: string[];
          security?: "deny" | "allowlist" | "full";
          ask?: "off" | "on-miss" | "always";
          timeoutMs?: number;
        };
        llm?: Partial<OpenWolfConfig["llm"]>;
        skills?: string[];
        channels?: string[];
        /** F2: Auto-transcribe voice/audio messages before sending to LLM. */
        autoTranscribe?: boolean;
      }
    >;
  };

  agents?: {
    items: Record<string, AgentDefinition>;
    defaults?: AgentDefaults;
  };

  teams?: {
    items: Record<string, TeamDefinition>;
  };

  heartbeat?: HeartbeatConfig;

  delegate?: {
    maxTurns?: number;
    maxBudgetUsd?: number;
    allowedTools?: string[];
    streaming?: boolean;
    continueSession?: boolean;
    claude?: DelegateProviderConfig;
    codex?: DelegateProviderConfig;
  };

  security?: OpenWolfSecurityConfig;

  features?: {
    slackStreaming?: boolean;
  };

  providers?: {
    slack?: SlackProviderConfig;
  };

  customModels?: Record<
    string,
    {
      api: "openai-completions" | "anthropic-messages";
      baseUrl: string;
      contextWindow: number;
      maxTokens: number;
      reasoning?: boolean;
      input?: ("text" | "image")[];
      compat?: Record<string, unknown>;
      cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
    }
  >;

  auth?: AuthConfig;

  memory?: OpenWolfMemoryConfig;

  runtimeInsights?: RuntimeInsightsConfig;

  telegram?: TelegramAccountConfig & {
    accounts?: Record<string, TelegramAccountConfig>;
    defaultAccountId?: string;
  };

  channels?: {
    modelByChannel?: Record<string, ChannelModelOverrideConfig>;
    defaultTo?: Record<string, string>;
    whatsapp?: WhatsAppAccountConfig & {
      accounts?: Record<string, WhatsAppAccountConfig>;
      defaultAccountId?: string;
    };
    teams?: {
      enabled: boolean;
      botToken: string;
      appId: string;
      tenantId: string;
      secret: string;
      /** Whether inbound attachment/media ingestion is enabled. Default: true. */
      mediaInbound?: boolean;
      /** Optional sender allowlist. When set, only matching Teams sender IDs are processed. */
      allowUserIds?: string[];
      /** Optional conversation allowlist. When set, only matching conversation IDs are processed. */
      allowConversationIds?: string[];
      /** Require explicit bot mention in channel conversations. Default: true. */
      requireMentionInChannels?: boolean;
      /** Session key strategy for Teams message handling. Default: legacy_conversation. */
      sessionKeyMode?: TeamsSessionKeyMode;
      /** Private-channel handling policy. Default: unsupported. */
      privateChannelPolicy?: TeamsPrivateChannelPolicy;
      tenantDomain?: string;
      webhookPort?: number;
      webhookPath?: string;
      webhookSecret?: string;
    };
  };

  inboundWebhook?: {
    enabled?: boolean;
    path?: string;
    port?: number;
    secret?: string;
    maxBodyBytes?: number;
    replayTtlMs?: number;
    /** Backward-compatible alias for security.webhooks.allowedAgentIds */
    allowedAgentIds?: string[];
    /** Backward-compatible alias for security.webhooks.allowedSessionKeyPrefixes */
    allowedSessionKeyPrefixes?: string[];
    /** Backward-compatible alias for security.webhooks.allowSessionKeyOverride */
    allowSessionKeyOverride?: boolean;
  };

  gmail?: {
    enabled: boolean;
    imap: {
      host: string;
      port: number;
      secure: boolean;
    };
    smtp: {
      host: string;
      port: number;
      secure: boolean;
    };
    auth: {
      user: string;
      pass: string;
    };
    pollIntervalMs?: number;
    allowFrom: string[];
    mailbox?: string;
    profile?: string;
  };

  lettermint?: {
    enabled: boolean;
    apiToken: string;
    fromAddress: string;
    apiBaseUrl?: string;
  };

  skills?: {
    root?: string;
    enabled?: string[];
  };

  senderPairing?: {
    enabled: boolean;
    requireApproval: boolean;
  };

  outboundPolicy?: {
    enabled?: boolean;
    channels?: Record<string, string[]>;
  };

  daemon?: {
    logDir?: string;
    pidFile?: string;
    channels?: string[];
  };

  discord?: DiscordBaseConfig & {
    enabled: boolean;
    accounts?: Record<string, DiscordAccountConfig>;
    defaultAccountId?: string;
  };

  media?: MediaConfig;

  cron?: {
    schedules: Array<{
      id: string;
      agentId: string;
      prompt: string;
      enabled: boolean;
      description?: string;
      expression?: string;
      intervalMinutes?: number;
      runAt?: string;
      timezone?: string;
    }>;
    /** URL to POST cron event payloads to after job completion. */
    webhookUrl?: string;
    /** HMAC secret for signing webhook payloads (X-Cron-Signature header). */
    webhookToken?: string;
    /** Which cron events to deliver. Defaults to ["cron_done", "cron_error"]. */
    notify?: Array<CronEvent["type"]>;
  };

  rateLimit?: {
    perUser?: {
      maxRequests: number;
      windowMs: number;
    };
    perChannel?: Record<string, {
      maxRequests: number;
      windowMs: number;
    }>;
  };

  projects?: Record<string, {
    name: string;
    agents: string[];
    defaultAgent: string;
    channels: Array<{
      channel: string;
      channelId: string;
      agentId?: string;
    }>;
  }>;

  metrics?: {
    enabled?: boolean;
    httpPort?: number;
    flushIntervalMs?: number;
    flushPath?: string;
  };

  controlServer?: {
    enabled?: boolean;
    /** Host/interface bind for control server. Default: 127.0.0.1. */
    host?: string;
    /** Port for the control HTTP server. Default: 9100. */
    port?: number;
    /** Legacy write token alias for control API requests. */
    token?: string;
    /** Read-only token for non-mutating control RPC methods. */
    readToken?: string;
    /** Write token for mutating control RPC methods. */
    writeToken?: string;
    /** Optional client CIDR allowlist for /rpc requests (e.g. ["127.0.0.1/32"]). */
    allowCidrs?: string[];
    /** Optional file path for persisting team run state across restarts. */
    runStatePath?: string;
    /** Stable instance identity for fleet management. Defaults to sha256(hostname:configHash).slice(0,12). */
    instanceId?: string;
    /** Optional instance name for dashboards. */
    name?: string;
    /** Optional environment label for dashboards. */
    environment?: string;
    /** Enable CORS headers for dashboard access. Default: false. */
    cors?: boolean;
    /** Enable baseline security response headers on control endpoints. Default: true. */
    securityHeaders?: boolean;
    /**
     * Optional Strict-Transport-Security header value for control responses.
     * Set to false to explicitly disable. Default: false.
     */
    strictTransportSecurity?: string | false;
    /** Legacy dashboard query-string token auth toggle (?token=...). Default: false. */
    allowLegacyDashboardQueryToken?: boolean;
    /** Dashboard signed session lifetime in seconds. Default: 900. */
    dashboardSessionTtlSec?: number;
    events?: {
      /** Enable SSE event stream endpoint. Default: true. */
      enabled?: boolean;
    };
    dashboard?: {
      /** Enable built-in read-only dashboard. Default: false. */
      enabled?: boolean;
      /** Dashboard base path. Default: /dashboard */
      basePath?: string;
    };
  };

  observability?: {
    otel?: {
      enabled?: boolean;
      serviceName?: string;
      serviceVersion?: string;
      environment?: string;
      endpoint?: string;
      headers?: Record<string, string>;
      tracesSampleRatio?: number;
      metricsIntervalMs?: number;
      includePii?: boolean;
    };
  };

  updates?: {
    channel?: "stable" | "beta" | "dev";
    allowPrerelease?: boolean;
    npmPrefix?: string;
    registry?: string;
    auto?: {
      enabled?: boolean;
      schedule?: string;
      backup?: boolean;
    };
  };

  workspace?: OpenWolfWorkspaceConfig;
  telephony?: OpenWolfTelephonyConfig;

  /** SHA-256 hash of the raw config file, computed at load time for integrity detection. */
  configHash?: string;
};

export function expandHome(inputPath: string): string {
  if (inputPath === "~") {
    return os.homedir();
  }
  if (inputPath.startsWith(`~${path.sep}`)) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function resolveDefaultConfigPath(): string {
  return path.join(os.homedir(), ".openwolf", "config.json");
}

export function resolveConfigPath(explicitPath?: string): string {
  const env = process.env.OPENWOLF_CONFIG_PATH?.trim();
  const picked = explicitPath?.trim() || env || resolveDefaultConfigPath();
  return expandHome(picked);
}

export function defaultConfig(): OpenWolfConfig {
  return {
    workspaceRoot: path.join(os.homedir(), "openwolf-workspace"),
    llm: {
      provider: "openai",
      model: "gpt-4o-mini",
      thinkingLevel: "off",
    },
    sessions: {
      rootDir: path.join(os.homedir(), ".openwolf", "sessions"),
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
      maintenance: {
        mode: "warn",
        pruneAfter: "30d",
        maxEntries: 500,
      },
    },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a helpful coding assistant.",
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: true,
            grep: true,
            ls: true,
            email: false,
            web_search: true,
            web_fetch: true,
            memory: true,
            tts: false,
            telephony: false,
            sessions_spawn: false,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    outboundPolicy: {
      enabled: false,
    },
    memory: {
      backend: "builtin",
      citations: "auto",
      scope: {
        default: "deny",
        rules: [{ action: "allow", chatType: "direct" }],
      },
      injection: {
        enabled: true,
        maxResults: 3,
        maxInjectedChars: 1200,
      },
      qmd: {
        command: "qmd",
        includeDefaultMemory: true,
        sessions: { enabled: false },
        update: {
          onBoot: true,
          intervalMs: 300_000,
          debounceMs: 15_000,
          waitForBootSync: false,
          commandTimeoutMs: 4_000,
        },
        limits: {
          maxResults: 6,
          maxSnippetChars: 600,
          maxInjectedChars: 1500,
          timeoutMs: 4_000,
        },
      },
    },
    runtimeInsights: {
      enabled: true,
      expose: {
        ip: "masked_public",
        hostname: true,
        disk: "summary",
      },
    },
    channels: {
      modelByChannel: {},
      defaultTo: {},
    },
    features: {
      slackStreaming: true,
    },
    workspace: {
      bootstrapProfiles: ["polyglot"],
    },
    controlServer: {
      enabled: false,
      host: "127.0.0.1",
      securityHeaders: true,
      strictTransportSecurity: false,
      allowLegacyDashboardQueryToken: false,
      dashboardSessionTtlSec: 900,
    },
    updates: {
      channel: "stable",
      allowPrerelease: false,
      auto: {
        enabled: false,
      },
    },
    security: {
      webhooks: {
        allowSessionKeyOverride: false,
      },
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function mergeDefaults<T extends Record<string, unknown>>(base: T, override: unknown): T {
  if (!isObject(override)) {
    return { ...base };
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const prior = out[key];
    if (isObject(prior) && isObject(value)) {
      out[key] = mergeDefaults(prior, value);
      continue;
    }
    out[key] = value;
  }
  return out as T;
}

function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Config validation failed: ${label} must be a non-empty string`);
  }
  return value.trim();
}

function assertStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Config validation failed: ${label} must be an array of strings`);
  }
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string") {
      throw new Error(`Config validation failed: ${label}[${index}] must be a string`);
    }
  }
  return value;
}

function assertE164(value: unknown, label: string): string {
  const normalized = assertString(value, label);
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new Error(`Config validation failed: ${label} must be an E.164 phone number (e.g. +15551234567)`);
  }
  return normalized;
}

function assertBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Config validation failed: ${label} must be true/false`);
  }
  return value;
}

function assertPositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Config validation failed: ${label} must be a positive integer`);
  }
  return value;
}

const DURATION_LITERAL_RE = /^(\d+)\s*(ms|s|m|h|d|w)$/i;

function assertDurationLiteral(value: unknown, label: string): string {
  const literal = assertString(value, label);
  if (!DURATION_LITERAL_RE.test(literal)) {
    throw new Error(
      `Config validation failed: ${label} must be a duration literal like 30d, 12h, 90m, 15s, or 500ms`,
    );
  }
  return literal;
}

function assertHttpMethod(value: unknown, label: string): string {
  const method = assertString(value, label).toUpperCase();
  const valid = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
  if (!valid.has(method)) {
    throw new Error(`Config validation failed: ${label} must be one of GET, POST, PUT, PATCH, DELETE`);
  }
  return method;
}

function validateProfileTools(tools: unknown, profileId: string): void {
  const profileTools = isObject(tools) ? tools : null;
  if (!profileTools) {
    throw new Error(`Config validation failed: profiles.items.${profileId}.tools must be an object`);
  }

  const booleanToolKeys = [
    "read",
    "write",
    "edit",
    "bash",
    "grep",
    "ls",
    "email",
    "web_search",
    "web_fetch",
    "memory",
    "tts",
    "health_check",
    "transcribe",
    "openrouter_balance",
    "telephony",
    "sessions_spawn",
  ];
  for (const [key, value] of Object.entries(profileTools)) {
    if (!booleanToolKeys.includes(key)) {
      continue;
    }
    assertBoolean(value, `profiles.items.${profileId}.tools.${key}`);
  }
  for (const required of ["read", "write", "edit", "bash", "grep", "ls", "web_search", "web_fetch", "memory"] as const) {
    assertBoolean(profileTools[required], `profiles.items.${profileId}.tools.${required}`);
  }
  const optional = profileTools as Record<string, unknown>;
  if (optional.health_check !== undefined) {
    assertBoolean(optional.health_check, `profiles.items.${profileId}.tools.health_check`);
  }
  if (optional.tts !== undefined) {
    assertBoolean(optional.tts, `profiles.items.${profileId}.tools.tts`);
  }
  if (optional.transcribe !== undefined) {
    assertBoolean(optional.transcribe, `profiles.items.${profileId}.tools.transcribe`);
  }
  if (optional.openrouter_balance !== undefined) {
    assertBoolean(optional.openrouter_balance, `profiles.items.${profileId}.tools.openrouter_balance`);
  }
  if (optional.telephony !== undefined) {
    assertBoolean(optional.telephony, `profiles.items.${profileId}.tools.telephony`);
  }
  if (optional.sessions_spawn !== undefined) {
    assertBoolean(optional.sessions_spawn, `profiles.items.${profileId}.tools.sessions_spawn`);
  }
}

function validateRateLimit(label: string, value: unknown): void {
  const bucket = isObject(value) ? value : null;
  if (!bucket) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }
  if ("maxRequests" in bucket) {
    assertPositiveInteger(bucket.maxRequests, `${label}.maxRequests`);
  }
  if ("windowMs" in bucket) {
    assertPositiveInteger(bucket.windowMs, `${label}.windowMs`);
  }
}

function validateDelegateProviderConfig(
  provider: DelegateProviderConfig | undefined,
  label: string,
): void {
  if (provider === undefined) {
    return;
  }
  if (!isObject(provider)) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }
  if (provider.mode !== undefined) {
    const valid = ["always-ask", "auto-edit", "plan", "dangerous"];
    if (!valid.includes(provider.mode)) {
      throw new Error(`Config validation failed: ${label}.mode must be one of ${valid.join(", ")}`);
    }
  }
  if (provider.args !== undefined) {
    assertStringArray(provider.args, `${label}.args`);
  }
  if (provider.resumeArgs !== undefined) {
    assertStringArray(provider.resumeArgs, `${label}.resumeArgs`);
  }
  if (provider.extraArgs !== undefined) {
    assertStringArray(provider.extraArgs, `${label}.extraArgs`);
  }
}

function validateDelegateConfig(delegate: OpenWolfConfig["delegate"]): void {
  if (delegate === undefined) {
    return;
  }
  if (!isObject(delegate)) {
    throw new Error("Config validation failed: delegate must be an object");
  }
  if (delegate.maxTurns !== undefined) {
    assertPositiveInteger(delegate.maxTurns, "delegate.maxTurns");
  }
  if (delegate.maxBudgetUsd !== undefined) {
    if (typeof delegate.maxBudgetUsd !== "number" || Number.isNaN(delegate.maxBudgetUsd) || delegate.maxBudgetUsd <= 0) {
      throw new Error("Config validation failed: delegate.maxBudgetUsd must be a positive number");
    }
  }
  if (delegate.allowedTools !== undefined) {
    assertStringArray(delegate.allowedTools, "delegate.allowedTools");
  }
  if (delegate.streaming !== undefined) {
    assertBoolean(delegate.streaming, "delegate.streaming");
  }
  if (delegate.continueSession !== undefined) {
    assertBoolean(delegate.continueSession, "delegate.continueSession");
  }
  validateDelegateProviderConfig(delegate.claude, "delegate.claude");
  validateDelegateProviderConfig(delegate.codex, "delegate.codex");
}

function validateLanguagePreset(
  language: LanguagePresetConfig | undefined,
  label: string,
): void {
  if (language === undefined) return;
  if (!isObject(language)) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }
  if (language.mode !== undefined) {
    const valid = ["auto", "fixed"];
    if (!valid.includes(language.mode)) {
      throw new Error(
        `Config validation failed: ${label}.mode must be one of ${valid.join(", ")}`,
      );
    }
  }
  if (language.fixed !== undefined) {
    assertString(language.fixed, `${label}.fixed`);
  }
  if (language.mode === "fixed" && !language.fixed?.trim()) {
    throw new Error(`Config validation failed: ${label}.fixed is required when mode=fixed`);
  }
}

function validateTelegramStreaming(
  cfg: { streaming?: boolean | TelegramStreamingConfig } | undefined,
  label = "telegram",
) {
  if (!cfg?.streaming) {
    return;
  }

  if (typeof cfg.streaming === "boolean") {
    return;
  }

  const stream = isObject(cfg.streaming) ? cfg.streaming : null;
  if (!stream) {
    throw new Error(`Config validation failed: ${label}.streaming must be a boolean or object`);
  }

  if (stream.enabled !== undefined) {
    assertBoolean(stream.enabled, `${label}.streaming.enabled`);
  }

  if (stream.mode !== undefined) {
    const validModes = ["off", "partial", "block"];
    if (!validModes.includes(stream.mode as string)) {
      throw new Error(`Config validation failed: ${label}.streaming.mode must be off, partial, or block`);
    }
  }

  if (stream.throttleMs !== undefined) {
    assertPositiveInteger(stream.throttleMs, `${label}.streaming.throttleMs`);
  }

  if (stream.blockMinChars !== undefined) {
    assertPositiveInteger(stream.blockMinChars, `${label}.streaming.blockMinChars`);
  }

  if (stream.blockMaxChars !== undefined) {
    assertPositiveInteger(stream.blockMaxChars, `${label}.streaming.blockMaxChars`);
  }

  if (stream.blockMaxChars !== undefined && stream.blockMinChars !== undefined && stream.blockMaxChars < stream.blockMinChars) {
    throw new Error(`Config validation failed: ${label}.streaming.blockMaxChars must be >= blockMinChars`);
  }
}

function validateReactionEmoji(
  reaction: ReactionEmojiConfig | undefined,
  label: string,
): void {
  if (reaction === undefined) return;
  if (!isObject(reaction)) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }
  if (reaction.enabled !== undefined) {
    assertBoolean(reaction.enabled, `${label}.enabled`);
  }
  if (reaction.emoji !== undefined) {
    assertString(reaction.emoji, `${label}.emoji`);
  }
}

function validateLifecycleReactions(
  reactions: LifecycleReactionsConfig | undefined,
  label: string,
): void {
  if (reactions === undefined) return;
  if (!isObject(reactions)) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }
  if (reactions.enabled !== undefined) {
    assertBoolean(reactions.enabled, `${label}.enabled`);
  }
  if (reactions.minIntervalMs !== undefined) {
    assertPositiveInteger(reactions.minIntervalMs, `${label}.minIntervalMs`);
  }
  if (reactions.emojis !== undefined && reactions.emoji !== undefined) {
    throw new Error(`Config validation failed: ${label}.emojis and ${label}.emoji cannot both be set`);
  }
  const rawEmojiMap = reactions.emojis ?? reactions.emoji;
  if (rawEmojiMap === undefined) {
    return;
  }
  if (!isObject(rawEmojiMap)) {
    throw new Error(`Config validation failed: ${label}.emojis must be an object`);
  }
  const allowed = new Set<LifecycleReactionState>(["queued", "thinking", "tool", "done", "error"]);
  for (const [key, value] of Object.entries(rawEmojiMap)) {
    if (!allowed.has(key as LifecycleReactionState)) {
      throw new Error(
        `Config validation failed: ${label}.emojis.${key} is unsupported (allowed: queued, thinking, tool, done, error)`,
      );
    }
    assertString(value, `${label}.emojis.${key}`);
  }
}

function validateDiscordStreaming(
  cfg: { streaming?: boolean | DiscordStreamingConfig } | undefined,
  label = "discord",
): void {
  const stream = cfg?.streaming;
  if (stream === undefined) {
    return;
  }
  if (typeof stream === "boolean") {
    return;
  }
  if (!isObject(stream)) {
    throw new Error(`Config validation failed: ${label}.streaming must be a boolean or object`);
  }
  if (stream.enabled !== undefined) {
    assertBoolean(stream.enabled, `${label}.streaming.enabled`);
  }
  if (stream.mode !== undefined) {
    const validModes = ["off", "partial", "block"];
    if (!validModes.includes(stream.mode as string)) {
      throw new Error(`Config validation failed: ${label}.streaming.mode must be off, partial, or block`);
    }
  }
  if (stream.chunkChars !== undefined) {
    assertPositiveInteger(stream.chunkChars, `${label}.streaming.chunkChars`);
  }
  if (stream.flushMs !== undefined) {
    assertPositiveInteger(stream.flushMs, `${label}.streaming.flushMs`);
  }
  if (stream.replyToMode !== undefined) {
    const validReplyToModes = ["first", "always"];
    if (!validReplyToModes.includes(stream.replyToMode as string)) {
      throw new Error(`Config validation failed: ${label}.streaming.replyToMode must be first or always`);
    }
  }
}

function validateDiscordTrustedMetadata(
  trustedMetadata: DiscordTrustedMetadataConfig | undefined,
  label: string,
): void {
  if (trustedMetadata === undefined) return;
  if (!isObject(trustedMetadata)) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }
  for (const [key, value] of Object.entries(trustedMetadata)) {
    if (!key.trim()) {
      throw new Error(`Config validation failed: ${label} keys must be non-empty`);
    }
    if (key === "includeTopicOnNewSession") {
      assertBoolean(value, `${label}.includeTopicOnNewSession`);
      continue;
    }
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new Error(`Config validation failed: ${label}.${key} must be a string, number, or boolean`);
    }
  }
}

function validateTelegramReactions(
  reactions: TelegramReactionsConfig | undefined,
  label: string,
): void {
  if (reactions === undefined) return;
  if (!isObject(reactions)) {
    throw new Error(`Config validation failed: ${label}.reactions must be an object`);
  }
  validateReactionEmoji(reactions.ack, `${label}.reactions.ack`);
  validateLifecycleReactions(reactions.lifecycle, `${label}.reactions.lifecycle`);
}

function validateDiscordReactions(
  reactions: DiscordReactionsConfig | undefined,
  label: string,
): void {
  if (reactions === undefined) return;
  if (!isObject(reactions)) {
    throw new Error(`Config validation failed: ${label}.reactions must be an object`);
  }
  validateReactionEmoji(reactions.ack, `${label}.reactions.ack`);
  validateReactionEmoji(reactions.success, `${label}.reactions.success`);
  validateReactionEmoji(reactions.error, `${label}.reactions.error`);
  validateLifecycleReactions(reactions.lifecycle, `${label}.reactions.lifecycle`);
}

const DEFAULT_SLACK_WEBHOOK_PORT = 3050;

function validateSlackAccount(account: SlackAccountConfig, label: string): void {
  assertString(account.botToken, `${label}.botToken`);
  assertString(account.signingSecret, `${label}.signingSecret`);
  if (account.webhookPort !== undefined) {
    assertPositiveInteger(account.webhookPort, `${label}.webhookPort`);
    if (account.webhookPort > 65_535) {
      throw new Error(`Config validation failed: ${label}.webhookPort must be <= 65535`);
    }
  }
  if (account.webhookPath !== undefined) {
    const webhookPath = assertString(account.webhookPath, `${label}.webhookPath`);
    if (!webhookPath.startsWith("/")) {
      throw new Error(`Config validation failed: ${label}.webhookPath must start with "/"`);
    }
  }
  if (account.streaming !== undefined) {
    assertBoolean(account.streaming, `${label}.streaming`);
  }
  if (account.streamMode !== undefined) {
    const valid = ["replace", "status_final", "append"];
    if (!valid.includes(account.streamMode)) {
      throw new Error(`Config validation failed: ${label}.streamMode must be one of ${valid.join(", ")}`);
    }
  }
  if (account.replyToMode !== undefined) {
    const valid = ["auto", "always_thread", "never_thread"];
    if (!valid.includes(account.replyToMode)) {
      throw new Error(`Config validation failed: ${label}.replyToMode must be one of ${valid.join(", ")}`);
    }
  }
  if (account.allowUserIds !== undefined) {
    assertStringArray(account.allowUserIds, `${label}.allowUserIds`);
  }
  if (account.allowChannelIds !== undefined) {
    assertStringArray(account.allowChannelIds, `${label}.allowChannelIds`);
  }
  validateLanguagePreset(account.language, `${label}.language`);
}

function validateTeamMode(team: TeamDefinition, teamId: string): void {
  const valid = ["chain", "fanout", "hierarchical"];
  if (!team.mode) {
    return;
  }
  if (!valid.includes(team.mode)) {
    throw new Error(`Config validation failed: teams.items.${teamId}.mode must be one of ${valid.join(", ")}`);
  }
}

function validateTeamLimits(team: TeamDefinition, teamId: string): void {
  if (team.maxChainDepth !== undefined) {
    assertPositiveInteger(team.maxChainDepth, `teams.items.${teamId}.maxChainDepth`);
  }
  if (team.maxSpawnDepth !== undefined) {
    assertPositiveInteger(team.maxSpawnDepth, `teams.items.${teamId}.maxSpawnDepth`);
  }
  if (team.maxFanoutWidth !== undefined) {
    assertPositiveInteger(team.maxFanoutWidth, `teams.items.${teamId}.maxFanoutWidth`);
  }
  if (team.maxChildrenPerAgent !== undefined) {
    assertPositiveInteger(team.maxChildrenPerAgent, `teams.items.${teamId}.maxChildrenPerAgent`);
  }
}

function validateAgentDefaults(agentDefaults: AgentDefaults | undefined, label: string): void {
  if (!agentDefaults) {
    return;
  }
  if (!isObject(agentDefaults)) {
    throw new Error(`Config validation failed: ${label} must be an object`);
  }

  if (agentDefaults.subagents !== undefined) {
    if (!isObject(agentDefaults.subagents)) {
      throw new Error(`Config validation failed: ${label}.subagents must be an object`);
    }

    if (agentDefaults.subagents.maxSpawnDepth !== undefined) {
      assertPositiveInteger(agentDefaults.subagents.maxSpawnDepth, `${label}.subagents.maxSpawnDepth`);
    }
    if (agentDefaults.subagents.maxChildrenPerAgent !== undefined) {
      assertPositiveInteger(
        agentDefaults.subagents.maxChildrenPerAgent,
        `${label}.subagents.maxChildrenPerAgent`,
      );
    }
  }
}

function validateMemoryConfig(memory: OpenWolfConfig["memory"]): void {
  if (memory === undefined) return;
  if (!isObject(memory)) {
    throw new Error("Config validation failed: memory must be an object");
  }

  if (memory.backend !== undefined) {
    const valid = ["builtin", "qmd"];
    if (!valid.includes(memory.backend)) {
      throw new Error(`Config validation failed: memory.backend must be one of ${valid.join(", ")}`);
    }
  }

  if (memory.citations !== undefined) {
    const valid = ["auto", "on", "off"];
    if (!valid.includes(memory.citations)) {
      throw new Error(`Config validation failed: memory.citations must be one of ${valid.join(", ")}`);
    }
  }

  if (memory.scope !== undefined) {
    if (!isObject(memory.scope)) {
      throw new Error("Config validation failed: memory.scope must be an object");
    }
    if (memory.scope.default !== undefined) {
      const valid = ["allow", "deny"];
      if (!valid.includes(memory.scope.default)) {
        throw new Error(`Config validation failed: memory.scope.default must be one of ${valid.join(", ")}`);
      }
    }
    if (memory.scope.rules !== undefined) {
      if (!Array.isArray(memory.scope.rules)) {
        throw new Error("Config validation failed: memory.scope.rules must be an array");
      }
      for (const [idx, rule] of memory.scope.rules.entries()) {
        if (!isObject(rule)) {
          throw new Error(`Config validation failed: memory.scope.rules[${idx}] must be an object`);
        }
        if (!rule.action || (rule.action !== "allow" && rule.action !== "deny")) {
          throw new Error(`Config validation failed: memory.scope.rules[${idx}].action must be allow|deny`);
        }
        if (rule.channel !== undefined) {
          assertString(rule.channel, `memory.scope.rules[${idx}].channel`);
        }
        if (rule.chatType !== undefined) {
          const valid = ["direct", "group", "thread", "unknown"];
          if (!valid.includes(rule.chatType)) {
            throw new Error(`Config validation failed: memory.scope.rules[${idx}].chatType must be one of ${valid.join(", ")}`);
          }
        }
      }
    }
  }

  if (memory.injection !== undefined) {
    if (!isObject(memory.injection)) {
      throw new Error("Config validation failed: memory.injection must be an object");
    }
    if (memory.injection.enabled !== undefined) {
      assertBoolean(memory.injection.enabled, "memory.injection.enabled");
    }
    if (memory.injection.maxResults !== undefined) {
      assertPositiveInteger(memory.injection.maxResults, "memory.injection.maxResults");
    }
    if (memory.injection.maxInjectedChars !== undefined) {
      assertPositiveInteger(memory.injection.maxInjectedChars, "memory.injection.maxInjectedChars");
    }
  }

  if (memory.qmd !== undefined) {
    if (!isObject(memory.qmd)) {
      throw new Error("Config validation failed: memory.qmd must be an object");
    }
    if (memory.qmd.command !== undefined) {
      assertString(memory.qmd.command, "memory.qmd.command");
    }
    if (memory.qmd.includeDefaultMemory !== undefined) {
      assertBoolean(memory.qmd.includeDefaultMemory, "memory.qmd.includeDefaultMemory");
    }
    if (memory.qmd.paths !== undefined) {
      if (!Array.isArray(memory.qmd.paths)) {
        throw new Error("Config validation failed: memory.qmd.paths must be an array");
      }
      for (const [idx, item] of memory.qmd.paths.entries()) {
        if (!isObject(item)) {
          throw new Error(`Config validation failed: memory.qmd.paths[${idx}] must be an object`);
        }
        assertString(item.path, `memory.qmd.paths[${idx}].path`);
        if (item.name !== undefined) {
          assertString(item.name, `memory.qmd.paths[${idx}].name`);
        }
        if (item.pattern !== undefined) {
          assertString(item.pattern, `memory.qmd.paths[${idx}].pattern`);
        }
      }
    }
    if (memory.qmd.sessions !== undefined) {
      if (!isObject(memory.qmd.sessions)) {
        throw new Error("Config validation failed: memory.qmd.sessions must be an object");
      }
      if (memory.qmd.sessions.enabled !== undefined) {
        assertBoolean(memory.qmd.sessions.enabled, "memory.qmd.sessions.enabled");
      }
      if (memory.qmd.sessions.exportDir !== undefined) {
        assertString(memory.qmd.sessions.exportDir, "memory.qmd.sessions.exportDir");
      }
      if (memory.qmd.sessions.retentionDays !== undefined) {
        assertPositiveInteger(memory.qmd.sessions.retentionDays, "memory.qmd.sessions.retentionDays");
      }
    }
    if (memory.qmd.update !== undefined) {
      if (!isObject(memory.qmd.update)) {
        throw new Error("Config validation failed: memory.qmd.update must be an object");
      }
      if (memory.qmd.update.onBoot !== undefined) {
        assertBoolean(memory.qmd.update.onBoot, "memory.qmd.update.onBoot");
      }
      if (memory.qmd.update.waitForBootSync !== undefined) {
        assertBoolean(memory.qmd.update.waitForBootSync, "memory.qmd.update.waitForBootSync");
      }
      if (memory.qmd.update.intervalMs !== undefined) {
        assertPositiveInteger(memory.qmd.update.intervalMs, "memory.qmd.update.intervalMs");
      }
      if (memory.qmd.update.debounceMs !== undefined) {
        assertPositiveInteger(memory.qmd.update.debounceMs, "memory.qmd.update.debounceMs");
      }
      if (memory.qmd.update.commandTimeoutMs !== undefined) {
        assertPositiveInteger(memory.qmd.update.commandTimeoutMs, "memory.qmd.update.commandTimeoutMs");
      }
    }
    if (memory.qmd.limits !== undefined) {
      if (!isObject(memory.qmd.limits)) {
        throw new Error("Config validation failed: memory.qmd.limits must be an object");
      }
      if (memory.qmd.limits.maxResults !== undefined) {
        assertPositiveInteger(memory.qmd.limits.maxResults, "memory.qmd.limits.maxResults");
      }
      if (memory.qmd.limits.maxSnippetChars !== undefined) {
        assertPositiveInteger(memory.qmd.limits.maxSnippetChars, "memory.qmd.limits.maxSnippetChars");
      }
      if (memory.qmd.limits.maxInjectedChars !== undefined) {
        assertPositiveInteger(memory.qmd.limits.maxInjectedChars, "memory.qmd.limits.maxInjectedChars");
      }
      if (memory.qmd.limits.timeoutMs !== undefined) {
        assertPositiveInteger(memory.qmd.limits.timeoutMs, "memory.qmd.limits.timeoutMs");
      }
    }
  }
}

function validateRuntimeInsightsConfig(runtimeInsights: OpenWolfConfig["runtimeInsights"]): void {
  if (runtimeInsights === undefined) return;
  if (!isObject(runtimeInsights)) {
    throw new Error("Config validation failed: runtimeInsights must be an object");
  }

  if (runtimeInsights.enabled !== undefined) {
    assertBoolean(runtimeInsights.enabled, "runtimeInsights.enabled");
  }

  if (runtimeInsights.expose !== undefined) {
    if (!isObject(runtimeInsights.expose)) {
      throw new Error("Config validation failed: runtimeInsights.expose must be an object");
    }
    const expose = runtimeInsights.expose;
    if (expose.hostname !== undefined) {
      assertBoolean(expose.hostname, "runtimeInsights.expose.hostname");
    }
    if (expose.ip !== undefined) {
      const valid = ["masked_public", "private_only", "none"];
      if (!valid.includes(expose.ip)) {
        throw new Error(
          `Config validation failed: runtimeInsights.expose.ip must be one of ${valid.join(", ")}`,
        );
      }
    }
    if (expose.disk !== undefined) {
      const valid = ["summary", "none"];
      if (!valid.includes(expose.disk)) {
        throw new Error(
          `Config validation failed: runtimeInsights.expose.disk must be one of ${valid.join(", ")}`,
        );
      }
    }
  }
}

function validateMediaConfig(media: OpenWolfConfig["media"]): void {
  if (media === undefined) return;
  if (!isObject(media)) {
    throw new Error("Config validation failed: media must be an object");
  }
  const fal = media.fal;
  if (fal === undefined) return;
  if (!isObject(fal)) {
    throw new Error("Config validation failed: media.fal must be an object");
  }
  if (fal.outputDir !== undefined) {
    assertString(fal.outputDir, "media.fal.outputDir");
  }
  if (fal.timeoutMs !== undefined) {
    assertPositiveInteger(fal.timeoutMs, "media.fal.timeoutMs");
  }
  if (fal.defaults !== undefined) {
    if (!isObject(fal.defaults)) {
      throw new Error("Config validation failed: media.fal.defaults must be an object");
    }
    if (fal.defaults.imageModel !== undefined) {
      assertString(fal.defaults.imageModel, "media.fal.defaults.imageModel");
    }
    if (fal.defaults.videoTextModel !== undefined) {
      assertString(fal.defaults.videoTextModel, "media.fal.defaults.videoTextModel");
    }
    if (fal.defaults.videoImageModel !== undefined) {
      assertString(fal.defaults.videoImageModel, "media.fal.defaults.videoImageModel");
    }
  }
}

function validateUpdatesConfig(updates: OpenWolfConfig["updates"]): void {
  if (updates === undefined) return;
  if (!isObject(updates)) {
    throw new Error("Config validation failed: updates must be an object");
  }

  if (updates.channel !== undefined) {
    const valid = ["stable", "beta", "dev"];
    if (!valid.includes(updates.channel)) {
      throw new Error(`Config validation failed: updates.channel must be one of ${valid.join(", ")}`);
    }
  }

  if (updates.allowPrerelease !== undefined) {
    assertBoolean(updates.allowPrerelease, "updates.allowPrerelease");
  }

  if (updates.npmPrefix !== undefined) {
    assertString(updates.npmPrefix, "updates.npmPrefix");
  }

  if (updates.registry !== undefined) {
    assertString(updates.registry, "updates.registry");
  }

  if (updates.auto !== undefined) {
    if (!isObject(updates.auto)) {
      throw new Error("Config validation failed: updates.auto must be an object");
    }
    if (updates.auto.enabled !== undefined) {
      assertBoolean(updates.auto.enabled, "updates.auto.enabled");
    }
    if (updates.auto.schedule !== undefined) {
      assertString(updates.auto.schedule, "updates.auto.schedule");
    }
    if (updates.auto.backup !== undefined) {
      assertBoolean(updates.auto.backup, "updates.auto.backup");
    }
  }
}

function validateObservabilityConfig(observability: OpenWolfConfig["observability"]): void {
  if (observability === undefined) return;
  if (!isObject(observability)) {
    throw new Error("Config validation failed: observability must be an object");
  }

  const otel = observability.otel;
  if (otel === undefined) return;
  if (!isObject(otel)) {
    throw new Error("Config validation failed: observability.otel must be an object");
  }

  if (otel.enabled !== undefined) {
    assertBoolean(otel.enabled, "observability.otel.enabled");
  }
  if (otel.serviceName !== undefined) {
    assertString(otel.serviceName, "observability.otel.serviceName");
  }
  if (otel.serviceVersion !== undefined) {
    assertString(otel.serviceVersion, "observability.otel.serviceVersion");
  }
  if (otel.environment !== undefined) {
    assertString(otel.environment, "observability.otel.environment");
  }
  if (otel.endpoint !== undefined) {
    assertString(otel.endpoint, "observability.otel.endpoint");
  }
  if (otel.headers !== undefined) {
    if (!isObject(otel.headers)) {
      throw new Error("Config validation failed: observability.otel.headers must be an object");
    }
    for (const [key, value] of Object.entries(otel.headers)) {
      if (!key.trim()) {
        throw new Error("Config validation failed: observability.otel.headers keys must be non-empty");
      }
      assertString(value, `observability.otel.headers.${key}`);
    }
  }
  if (otel.tracesSampleRatio !== undefined) {
    if (typeof otel.tracesSampleRatio !== "number" || Number.isNaN(otel.tracesSampleRatio)) {
      throw new Error("Config validation failed: observability.otel.tracesSampleRatio must be a number");
    }
    if (otel.tracesSampleRatio < 0 || otel.tracesSampleRatio > 1) {
      throw new Error("Config validation failed: observability.otel.tracesSampleRatio must be between 0 and 1");
    }
  }
  if (otel.metricsIntervalMs !== undefined) {
    assertPositiveInteger(otel.metricsIntervalMs, "observability.otel.metricsIntervalMs");
  }
  if (otel.includePii !== undefined) {
    assertBoolean(otel.includePii, "observability.otel.includePii");
  }
}

function validateSecurityConfig(security: OpenWolfConfig["security"]): void {
  if (security === undefined) return;
  if (!isObject(security)) {
    throw new Error("Config validation failed: security must be an object");
  }

  if (security.ownerDisplaySecret !== undefined) {
    assertString(security.ownerDisplaySecret, "security.ownerDisplaySecret");
  }

  if (security.exec !== undefined) {
    if (!isObject(security.exec)) {
      throw new Error("Config validation failed: security.exec must be an object");
    }
    if (security.exec.safeBinTrustedRoots !== undefined) {
      assertStringArray(security.exec.safeBinTrustedRoots, "security.exec.safeBinTrustedRoots");
    }
  }

  if (security.outbound !== undefined) {
    if (!isObject(security.outbound)) {
      throw new Error("Config validation failed: security.outbound must be an object");
    }
    if (security.outbound.allowedHostnames !== undefined) {
      assertStringArray(security.outbound.allowedHostnames, "security.outbound.allowedHostnames");
    }
  }

  if (security.webhooks !== undefined) {
    if (!isObject(security.webhooks)) {
      throw new Error("Config validation failed: security.webhooks must be an object");
    }
    if (security.webhooks.allowedAgentIds !== undefined) {
      assertStringArray(security.webhooks.allowedAgentIds, "security.webhooks.allowedAgentIds");
    }
    if (security.webhooks.allowedSessionKeyPrefixes !== undefined) {
      assertStringArray(
        security.webhooks.allowedSessionKeyPrefixes,
        "security.webhooks.allowedSessionKeyPrefixes",
      );
    }
    if (security.webhooks.allowSessionKeyOverride !== undefined) {
      assertBoolean(
        security.webhooks.allowSessionKeyOverride,
        "security.webhooks.allowSessionKeyOverride",
      );
    }
  }
}

function validateWorkspaceConfig(workspace: OpenWolfConfig["workspace"]): void {
  if (workspace === undefined) return;
  if (!isObject(workspace)) {
    throw new Error("Config validation failed: workspace must be an object");
  }
  if (workspace.bootstrapProfiles !== undefined) {
    if (!Array.isArray(workspace.bootstrapProfiles)) {
      throw new Error("Config validation failed: workspace.bootstrapProfiles must be an array");
    }
    const valid = new Set(["node-pnpm", "python-uv", "polyglot"]);
    for (const [index, profile] of workspace.bootstrapProfiles.entries()) {
      if (typeof profile !== "string" || !valid.has(profile)) {
        throw new Error(
          `Config validation failed: workspace.bootstrapProfiles[${index}] must be one of node-pnpm, python-uv, polyglot`,
        );
      }
    }
  }
}

function validateTelephonyConfig(telephony: OpenWolfConfig["telephony"]): void {
  if (telephony === undefined) return;
  if (!isObject(telephony)) {
    throw new Error("Config validation failed: telephony must be an object");
  }
  if (telephony.enabled !== undefined) {
    assertBoolean(telephony.enabled, "telephony.enabled");
  }
  if (telephony.defaultProviderId !== undefined) {
    assertString(telephony.defaultProviderId, "telephony.defaultProviderId");
  }
  if (telephony.requireVerifiedNumbers !== undefined) {
    assertBoolean(telephony.requireVerifiedNumbers, "telephony.requireVerifiedNumbers");
  }
  if (telephony.allowPairedNumbers !== undefined) {
    assertBoolean(telephony.allowPairedNumbers, "telephony.allowPairedNumbers");
  }
  if (telephony.adminNumbers !== undefined) {
    if (!Array.isArray(telephony.adminNumbers)) {
      throw new Error("Config validation failed: telephony.adminNumbers must be an array of E.164 strings");
    }
    for (const [index, number] of telephony.adminNumbers.entries()) {
      assertE164(number, `telephony.adminNumbers[${index}]`);
    }
  }
  if (telephony.allowedHostnames !== undefined) {
    assertStringArray(telephony.allowedHostnames, "telephony.allowedHostnames");
  }
  if (telephony.providers !== undefined) {
    if (!Array.isArray(telephony.providers)) {
      throw new Error("Config validation failed: telephony.providers must be an array");
    }
    const seenIds = new Set<string>();
    for (const [index, rawProvider] of telephony.providers.entries()) {
      if (!isObject(rawProvider)) {
        throw new Error(`Config validation failed: telephony.providers[${index}] must be an object`);
      }
      const label = `telephony.providers[${index}]`;
      const id = assertString(rawProvider.id, `${label}.id`);
      if (seenIds.has(id)) {
        throw new Error(`Config validation failed: duplicate telephony provider id "${id}"`);
      }
      seenIds.add(id);
      assertString(rawProvider.type, `${label}.type`);
      assertString(rawProvider.baseUrl, `${label}.baseUrl`);
      if (rawProvider.apiKey !== undefined) {
        assertString(rawProvider.apiKey, `${label}.apiKey`);
      }
      if (rawProvider.apiKeyEnv !== undefined) {
        assertString(rawProvider.apiKeyEnv, `${label}.apiKeyEnv`);
      }
      if (rawProvider.apiKeyHeader !== undefined) {
        assertString(rawProvider.apiKeyHeader, `${label}.apiKeyHeader`);
      }
      if (rawProvider.apiKeyPrefix !== undefined && typeof rawProvider.apiKeyPrefix !== "string") {
        throw new Error(`Config validation failed: ${label}.apiKeyPrefix must be a string`);
      }
      if (rawProvider.authHeader !== undefined) {
        assertString(rawProvider.authHeader, `${label}.authHeader`);
      }
      if (rawProvider.authPrefix !== undefined && typeof rawProvider.authPrefix !== "string") {
        throw new Error(`Config validation failed: ${label}.authPrefix must be a string`);
      }
      if (rawProvider.outboundCallerId !== undefined) {
        assertString(rawProvider.outboundCallerId, `${label}.outboundCallerId`);
      }
      if (rawProvider.allowedHostnames !== undefined) {
        assertStringArray(rawProvider.allowedHostnames, `${label}.allowedHostnames`);
      }

      if (rawProvider.verifiedNumberGate !== undefined) {
        if (!isObject(rawProvider.verifiedNumberGate)) {
          throw new Error(`Config validation failed: ${label}.verifiedNumberGate must be an object`);
        }
        const gate = rawProvider.verifiedNumberGate;
        if (gate.enabled !== undefined) {
          assertBoolean(gate.enabled, `${label}.verifiedNumberGate.enabled`);
        }
        if (gate.requireTo !== undefined) {
          assertBoolean(gate.requireTo, `${label}.verifiedNumberGate.requireTo`);
        }
        if (gate.requireFrom !== undefined) {
          assertBoolean(gate.requireFrom, `${label}.verifiedNumberGate.requireFrom`);
        }
        if (gate.allowlist !== undefined) {
          assertStringArray(gate.allowlist, `${label}.verifiedNumberGate.allowlist`);
        }
      }

      const inboundWebhook = rawProvider.inboundWebhook;
      if (inboundWebhook !== undefined) {
        if (!isObject(inboundWebhook)) {
          throw new Error(`Config validation failed: ${label}.inboundWebhook must be an object`);
        }
        if (inboundWebhook.enabled !== undefined) {
          assertBoolean(inboundWebhook.enabled, `${label}.inboundWebhook.enabled`);
        }
        if (inboundWebhook.path !== undefined) {
          const webhookPath = assertString(inboundWebhook.path, `${label}.inboundWebhook.path`);
          if (!webhookPath.startsWith("/")) {
            throw new Error(`Config validation failed: ${label}.inboundWebhook.path must start with "/"`);
          }
        }
        if (inboundWebhook.port !== undefined) {
          assertPositiveInteger(inboundWebhook.port, `${label}.inboundWebhook.port`);
          if (inboundWebhook.port > 65_535) {
            throw new Error(`Config validation failed: ${label}.inboundWebhook.port must be <= 65535`);
          }
        }
        if (inboundWebhook.secret !== undefined) {
          assertString(inboundWebhook.secret, `${label}.inboundWebhook.secret`);
        }
        if (inboundWebhook.secretEnv !== undefined) {
          assertString(inboundWebhook.secretEnv, `${label}.inboundWebhook.secretEnv`);
        }
        if (inboundWebhook.signatureHeader !== undefined) {
          assertString(inboundWebhook.signatureHeader, `${label}.inboundWebhook.signatureHeader`);
        }
        if (inboundWebhook.triggerEvents !== undefined) {
          if (!Array.isArray(inboundWebhook.triggerEvents)) {
            throw new Error(
              `Config validation failed: ${label}.inboundWebhook.triggerEvents must be an array of strings`,
            );
          }
          if (inboundWebhook.triggerEvents.length === 0) {
            throw new Error(
              `Config validation failed: ${label}.inboundWebhook.triggerEvents must include at least one event`,
            );
          }
          for (const [eventIndex, event] of inboundWebhook.triggerEvents.entries()) {
            assertString(event, `${label}.inboundWebhook.triggerEvents[${eventIndex}]`);
          }
        }
      }

      const endpoints = rawProvider.endpoints;
      if (endpoints !== undefined) {
        if (!isObject(endpoints)) {
          throw new Error(`Config validation failed: ${label}.endpoints must be an object`);
        }
        const validateEndpoint = (entry: unknown, entryLabel: string): void => {
          if (typeof entry === "string") {
            assertString(entry, entryLabel);
            return;
          }
          if (!isObject(entry)) {
            throw new Error(`Config validation failed: ${entryLabel} must be a string or object`);
          }
          assertString(entry.path, `${entryLabel}.path`);
          if (entry.method !== undefined) {
            assertHttpMethod(entry.method, `${entryLabel}.method`);
          }
        };
        if (endpoints.outbound !== undefined) {
          validateEndpoint(endpoints.outbound, `${label}.endpoints.outbound`);
        }
        if (endpoints.hangup !== undefined) {
          validateEndpoint(endpoints.hangup, `${label}.endpoints.hangup`);
        }
        if (endpoints.status !== undefined) {
          validateEndpoint(endpoints.status, `${label}.endpoints.status`);
        }
        if (endpoints.monitoringLive !== undefined) {
          validateEndpoint(endpoints.monitoringLive, `${label}.endpoints.monitoringLive`);
        }
        if (endpoints.monitoringActive !== undefined) {
          validateEndpoint(endpoints.monitoringActive, `${label}.endpoints.monitoringActive`);
        }
        if (endpoints.requestEnd !== undefined) {
          validateEndpoint(endpoints.requestEnd, `${label}.endpoints.requestEnd`);
        }
        if (endpoints.requestEndAll !== undefined) {
          validateEndpoint(endpoints.requestEndAll, `${label}.endpoints.requestEndAll`);
        }
        if (endpoints.transcriptToken !== undefined) {
          validateEndpoint(endpoints.transcriptToken, `${label}.endpoints.transcriptToken`);
        }
        if (endpoints.verifyNumber !== undefined) {
          validateEndpoint(endpoints.verifyNumber, `${label}.endpoints.verifyNumber`);
        }
        if (endpoints.verifiedNumbers !== undefined) {
          validateEndpoint(endpoints.verifiedNumbers, `${label}.endpoints.verifiedNumbers`);
        }
      }

      const endpointMethods = rawProvider.endpointMethods;
      if (endpointMethods !== undefined) {
        if (!isObject(endpointMethods)) {
          throw new Error(`Config validation failed: ${label}.endpointMethods must be an object`);
        }
        if (endpointMethods.outbound !== undefined) {
          assertHttpMethod(endpointMethods.outbound, `${label}.endpointMethods.outbound`);
        }
        if (endpointMethods.hangup !== undefined) {
          assertHttpMethod(endpointMethods.hangup, `${label}.endpointMethods.hangup`);
        }
        if (endpointMethods.status !== undefined) {
          assertHttpMethod(endpointMethods.status, `${label}.endpointMethods.status`);
        }
        if (endpointMethods.monitoringLive !== undefined) {
          assertHttpMethod(endpointMethods.monitoringLive, `${label}.endpointMethods.monitoringLive`);
        }
        if (endpointMethods.monitoringActive !== undefined) {
          assertHttpMethod(endpointMethods.monitoringActive, `${label}.endpointMethods.monitoringActive`);
        }
        if (endpointMethods.requestEnd !== undefined) {
          assertHttpMethod(endpointMethods.requestEnd, `${label}.endpointMethods.requestEnd`);
        }
        if (endpointMethods.requestEndAll !== undefined) {
          assertHttpMethod(endpointMethods.requestEndAll, `${label}.endpointMethods.requestEndAll`);
        }
        if (endpointMethods.transcriptToken !== undefined) {
          assertHttpMethod(endpointMethods.transcriptToken, `${label}.endpointMethods.transcriptToken`);
        }
        if (endpointMethods.verifyNumber !== undefined) {
          assertHttpMethod(endpointMethods.verifyNumber, `${label}.endpointMethods.verifyNumber`);
        }
        if (endpointMethods.verifiedNumbers !== undefined) {
          assertHttpMethod(endpointMethods.verifiedNumbers, `${label}.endpointMethods.verifiedNumbers`);
        }
      }

      if (rawProvider.headers !== undefined) {
        if (!isObject(rawProvider.headers)) {
          throw new Error(`Config validation failed: ${label}.headers must be an object`);
        }
        for (const [key, value] of Object.entries(rawProvider.headers)) {
          assertString(value, `${label}.headers.${key}`);
        }
      }
    }

    if (telephony.defaultProviderId !== undefined) {
      const defaultId = telephony.defaultProviderId.trim();
      const hasDefault = telephony.providers.some((provider) => provider.id.trim() === defaultId);
      if (!hasDefault) {
        throw new Error(
          `Config validation failed: telephony.defaultProviderId "${defaultId}" is not defined in telephony.providers`,
        );
      }
    }
  }
}

export type TeamSubagentLimits = {
  maxChainDepth: number;
  maxFanoutWidth: number;
};

export function resolveTeamSubagentLimits(cfg: OpenWolfConfig, team: TeamDefinition): TeamSubagentLimits {
  const defaults = cfg.agents?.defaults?.subagents;

  const maxChainDepth = team.maxChainDepth ?? team.maxSpawnDepth ?? defaults?.maxSpawnDepth ?? 5;
  const maxFanoutWidth =
    team.maxFanoutWidth ?? team.maxChildrenPerAgent ?? defaults?.maxChildrenPerAgent ?? 5;

  return {
    maxChainDepth,
    maxFanoutWidth,
  };
}

function validateConfig(raw: unknown): OpenWolfConfig {
  if (!isObject(raw)) {
    throw new Error("Config validation failed: config root must be an object");
  }
  const cfg = raw as OpenWolfConfig;

  cfg.workspaceRoot = path.resolve(expandHome(assertString(cfg.workspaceRoot, "workspaceRoot")));

  const llm = isObject(cfg.llm) ? cfg.llm : null;
  if (!llm) {
    throw new Error("Config validation failed: llm must be an object");
  }
  llm.provider = assertString(llm.provider, "llm.provider");
  llm.model = assertString(llm.model, "llm.model");

  const sessions = isObject(cfg.sessions) ? cfg.sessions : null;
  if (!sessions) {
    throw new Error("Config validation failed: sessions must be an object");
  }
  if (!isObject(sessions.pruning)) {
    throw new Error("Config validation failed: sessions.pruning must be an object");
  }
  sessions.pruning.reserveTokens = assertPositiveInteger(sessions.pruning.reserveTokens, "sessions.pruning.reserveTokens");
  sessions.pruning.keepLastTurns = assertPositiveInteger(sessions.pruning.keepLastTurns, "sessions.pruning.keepLastTurns");
  sessions.pruning.maxSummaryChars = assertPositiveInteger(sessions.pruning.maxSummaryChars, "sessions.pruning.maxSummaryChars");
  sessions.pruning.summaryChunkChars = assertPositiveInteger(
    sessions.pruning.summaryChunkChars,
    "sessions.pruning.summaryChunkChars",
  );
  if (sessions.maintenance !== undefined) {
    if (!isObject(sessions.maintenance)) {
      throw new Error("Config validation failed: sessions.maintenance must be an object");
    }
    if (sessions.maintenance.mode !== undefined) {
      const mode = assertString(sessions.maintenance.mode, "sessions.maintenance.mode");
      if (mode !== "warn" && mode !== "enforce") {
        throw new Error('Config validation failed: sessions.maintenance.mode must be "warn" or "enforce"');
      }
      sessions.maintenance.mode = mode;
    }
    if (sessions.maintenance.pruneAfter !== undefined) {
      sessions.maintenance.pruneAfter = assertDurationLiteral(
        sessions.maintenance.pruneAfter,
        "sessions.maintenance.pruneAfter",
      );
    }
    if (sessions.maintenance.maxEntries !== undefined) {
      sessions.maintenance.maxEntries = assertPositiveInteger(
        sessions.maintenance.maxEntries,
        "sessions.maintenance.maxEntries",
      );
    }
    if (sessions.maintenance.maxDiskBytes !== undefined) {
      sessions.maintenance.maxDiskBytes = assertPositiveInteger(
        sessions.maintenance.maxDiskBytes,
        "sessions.maintenance.maxDiskBytes",
      );
    }
    if (sessions.maintenance.highWaterBytes !== undefined) {
      sessions.maintenance.highWaterBytes = assertPositiveInteger(
        sessions.maintenance.highWaterBytes,
        "sessions.maintenance.highWaterBytes",
      );
      if (sessions.maintenance.maxDiskBytes === undefined) {
        throw new Error(
          "Config validation failed: sessions.maintenance.highWaterBytes requires sessions.maintenance.maxDiskBytes",
        );
      }
      if (sessions.maintenance.highWaterBytes > sessions.maintenance.maxDiskBytes) {
        throw new Error(
          "Config validation failed: sessions.maintenance.highWaterBytes must be <= sessions.maintenance.maxDiskBytes",
        );
      }
    }
  }

  const profiles = isObject(cfg.profiles) ? cfg.profiles : null;
  if (!profiles) {
    throw new Error("Config validation failed: profiles must be an object");
  }
  profiles.default = assertString(profiles.default, "profiles.default");
  if (!isObject(profiles.items) || Object.keys(profiles.items).length === 0) {
    throw new Error("Config validation failed: profiles.items must be a non-empty object");
  }
  if (!(profiles.default in profiles.items)) {
    throw new Error(`Config validation failed: default profile "${profiles.default}" is not defined`);
  }

  for (const [profileId, profileValue] of Object.entries(profiles.items)) {
    const profile = isObject(profileValue) ? profileValue : null;
    if (!profile) {
      throw new Error(`Config validation failed: profiles.items.${profileId} must be an object`);
    }
    assertString(profile.systemPrompt, `profiles.items.${profileId}.systemPrompt`);
    validateProfileTools(profile.tools, profileId);
    const policy = isObject(profile.bashPolicy) ? profile.bashPolicy : null;
    if (!policy) {
      throw new Error(`Config validation failed: profiles.items.${profileId}.bashPolicy must be an object`);
    }
    assertBoolean(policy.allowDangerous, `profiles.items.${profileId}.bashPolicy.allowDangerous`);

    // Validate optional approval config.
    if (profile.approval !== undefined) {
      if (!isObject(profile.approval)) {
        throw new Error(`Config validation failed: profiles.items.${profileId}.approval must be an object`);
      }
      const approval = profile.approval as Record<string, unknown>;
      if (approval.tools !== undefined) {
        if (!Array.isArray(approval.tools)) {
          throw new Error(`Config validation failed: profiles.items.${profileId}.approval.tools must be an array`);
        }
        for (const t of approval.tools) {
          assertString(t, `profiles.items.${profileId}.approval.tools[]`);
        }
      }
      if (approval.security !== undefined) {
        const valid = ["deny", "allowlist", "full"];
        if (!valid.includes(approval.security as string)) {
          throw new Error(`Config validation failed: profiles.items.${profileId}.approval.security must be one of ${valid.join(", ")}`);
        }
      }
      if (approval.ask !== undefined) {
        const valid = ["off", "on-miss", "always"];
        if (!valid.includes(approval.ask as string)) {
          throw new Error(`Config validation failed: profiles.items.${profileId}.approval.ask must be one of ${valid.join(", ")}`);
        }
      }
      if (approval.timeoutMs !== undefined) {
        assertPositiveInteger(approval.timeoutMs, `profiles.items.${profileId}.approval.timeoutMs`);
      }
    }
  }

  if (cfg.rateLimit) {
    if (cfg.rateLimit.perUser) {
      validateRateLimit("rateLimit.perUser", cfg.rateLimit.perUser);
    }
    if (cfg.rateLimit.perChannel) {
      if (!isObject(cfg.rateLimit.perChannel)) {
        throw new Error("Config validation failed: rateLimit.perChannel must be an object");
      }
      for (const [channel, bucket] of Object.entries(cfg.rateLimit.perChannel)) {
        validateRateLimit(`rateLimit.perChannel.${channel}`, bucket);
      }
    }
  }

  if (cfg.features !== undefined) {
    if (!isObject(cfg.features)) {
      throw new Error("Config validation failed: features must be an object");
    }
    if (cfg.features.slackStreaming !== undefined) {
      assertBoolean(cfg.features.slackStreaming, "features.slackStreaming");
    }
  }

  if (cfg.providers !== undefined) {
    if (!isObject(cfg.providers)) {
      throw new Error("Config validation failed: providers must be an object");
    }

    const slack = cfg.providers.slack;
    if (slack !== undefined) {
      if (!isObject(slack)) {
        throw new Error("Config validation failed: providers.slack must be an object");
      }

      const hasLegacySlackConfig = [
        slack.botToken,
        slack.signingSecret,
      ].some((value) => typeof value === "string" && value.trim().length > 0);

      if (hasLegacySlackConfig || slack.accounts === undefined) {
        validateSlackAccount(slack, "providers.slack");
      }

      if (slack.accounts !== undefined) {
        if (!isObject(slack.accounts)) {
          throw new Error("Config validation failed: providers.slack.accounts must be an object");
        }
        const seenTokens = new Set<string>();
        const seenPorts = new Set<number>();
        const accountIds = Object.keys(slack.accounts);
        for (const accountId of accountIds) {
          const trimmedAccountId = accountId.trim();
          if (!trimmedAccountId) {
            throw new Error("Config validation failed: providers.slack.accounts has an empty account id");
          }
          const raw = slack.accounts[accountId];
          if (!isObject(raw)) {
            throw new Error(
              `Config validation failed: providers.slack.accounts.${trimmedAccountId} must be an object`,
            );
          }
          const account = raw as SlackAccountConfig;
          const label = `providers.slack.accounts.${trimmedAccountId}`;
          validateSlackAccount(account, label);

          const token = account.botToken.trim();
          if (seenTokens.has(token)) {
            throw new Error(`Config validation failed: duplicate slack account token in ${label}.botToken`);
          }
          seenTokens.add(token);

          const port = account.webhookPort ?? DEFAULT_SLACK_WEBHOOK_PORT;
          if (seenPorts.has(port)) {
            throw new Error(
              `Config validation failed: duplicate webhookPort in ${label}.webhookPort`,
            );
          }
          seenPorts.add(port);
        }

        if (slack.defaultAccountId !== undefined) {
          const defaultAccountId = assertString(
            slack.defaultAccountId,
            "providers.slack.defaultAccountId",
          );
          if (!(defaultAccountId in slack.accounts)) {
            throw new Error(
              `Config validation failed: providers.slack.defaultAccountId "${defaultAccountId}" is not defined in providers.slack.accounts`,
            );
          }
        }
      }
    }
  }

  if (cfg.inboundWebhook) {
    const inbound = cfg.inboundWebhook;
    if (inbound.path !== undefined && typeof inbound.path !== "string") {
      throw new Error("Config validation failed: inboundWebhook.path must be a string");
    }
    if (inbound.port !== undefined) {
      assertPositiveInteger(inbound.port, "inboundWebhook.port");
      if (inbound.port > 65_535) {
        throw new Error("Config validation failed: inboundWebhook.port must be <= 65535");
      }
    }
    if (inbound.secret !== undefined && typeof inbound.secret !== "string") {
      throw new Error("Config validation failed: inboundWebhook.secret must be a string");
    }
    if (inbound.maxBodyBytes !== undefined) {
      assertPositiveInteger(inbound.maxBodyBytes, "inboundWebhook.maxBodyBytes");
    }
    if (inbound.replayTtlMs !== undefined) {
      assertPositiveInteger(inbound.replayTtlMs, "inboundWebhook.replayTtlMs");
    }
    if (inbound.allowedAgentIds !== undefined) {
      assertStringArray(inbound.allowedAgentIds, "inboundWebhook.allowedAgentIds");
    }
    if (inbound.allowedSessionKeyPrefixes !== undefined) {
      assertStringArray(
        inbound.allowedSessionKeyPrefixes,
        "inboundWebhook.allowedSessionKeyPrefixes",
      );
    }
    if (inbound.allowSessionKeyOverride !== undefined) {
      assertBoolean(inbound.allowSessionKeyOverride, "inboundWebhook.allowSessionKeyOverride");
    }
  }

  if (cfg.telegram !== undefined) {
    const telegram = cfg.telegram;
    if (!isObject(telegram)) {
      throw new Error("Config validation failed: telegram must be an object");
    }
    if (telegram.token !== undefined) {
      assertString(telegram.token, "telegram.token");
    }
    if (telegram.allowUserIds !== undefined) {
      if (!Array.isArray(telegram.allowUserIds)) {
        throw new Error("Config validation failed: telegram.allowUserIds must be an array");
      }
      for (const [index, id] of telegram.allowUserIds.entries()) {
        if (!Number.isInteger(id)) {
          throw new Error(`Config validation failed: telegram.allowUserIds[${index}] must be an integer`);
        }
      }
    }
    validateLanguagePreset(telegram.language, "telegram.language");
    validateTelegramStreaming(telegram, "telegram");
    validateTelegramReactions(telegram.reactions, "telegram");

    if (telegram.accounts !== undefined) {
      if (!isObject(telegram.accounts)) {
        throw new Error("Config validation failed: telegram.accounts must be an object");
      }
      const seenTokens = new Set<string>();
      const accountIds = Object.keys(telegram.accounts);
      for (const accountId of accountIds) {
        const trimmedAccountId = accountId.trim();
        if (!trimmedAccountId) {
          throw new Error("Config validation failed: telegram.accounts has an empty account id");
        }
        const raw = telegram.accounts[accountId];
        if (!isObject(raw)) {
          throw new Error(
            `Config validation failed: telegram.accounts.${trimmedAccountId} must be an object`,
          );
        }
        const account = raw as TelegramAccountConfig;
        const label = `telegram.accounts.${trimmedAccountId}`;
        assertString(account.token, `${label}.token`);
        if (!Array.isArray(account.allowUserIds)) {
          throw new Error(`Config validation failed: ${label}.allowUserIds must be an array`);
        }
        for (const [index, id] of account.allowUserIds.entries()) {
          if (!Number.isInteger(id)) {
            throw new Error(`Config validation failed: ${label}.allowUserIds[${index}] must be an integer`);
          }
        }
        const token = account.token.trim();
        if (seenTokens.has(token)) {
          throw new Error(`Config validation failed: duplicate telegram account token in ${label}.token`);
        }
        seenTokens.add(token);
        validateLanguagePreset(account.language, `${label}.language`);
        validateTelegramStreaming(account, label);
        validateTelegramReactions(account.reactions, label);
      }
      if (telegram.defaultAccountId !== undefined) {
        const defaultAccountId = assertString(telegram.defaultAccountId, "telegram.defaultAccountId");
        if (!(defaultAccountId in telegram.accounts)) {
          throw new Error(
            `Config validation failed: telegram.defaultAccountId "${defaultAccountId}" is not defined in telegram.accounts`,
          );
        }
      }
    }
  }

  if (cfg.discord !== undefined) {
    const discord = cfg.discord;
    if (!isObject(discord)) {
      throw new Error("Config validation failed: discord must be an object");
    }
    if (discord.enabled !== undefined) {
      assertBoolean(discord.enabled, "discord.enabled");
    }
    if (discord.enabled) {
      assertString(discord.token, "discord.token");
      assertString(discord.applicationId, "discord.applicationId");
    }
    validateDiscordStreaming(discord, "discord");
    if (discord.ephemeralDefault !== undefined) {
      assertBoolean(discord.ephemeralDefault, "discord.ephemeralDefault");
    }
    if (discord.interactions !== undefined) {
      if (!isObject(discord.interactions)) {
        throw new Error("Config validation failed: discord.interactions must be an object");
      }
      if (discord.interactions.defaultEphemeral !== undefined) {
        assertBoolean(discord.interactions.defaultEphemeral, "discord.interactions.defaultEphemeral");
      }
    }
    if (
      discord.ephemeralDefault !== undefined &&
      discord.interactions?.defaultEphemeral !== undefined &&
      discord.ephemeralDefault !== discord.interactions.defaultEphemeral
    ) {
      throw new Error(
        "Config validation failed: discord.ephemeralDefault and discord.interactions.defaultEphemeral must match when both are set",
      );
    }
    validateDiscordTrustedMetadata(discord.trustedMetadata, "discord.trustedMetadata");
    if (discord.mediaInbound !== undefined) {
      assertBoolean(discord.mediaInbound, "discord.mediaInbound");
    }
    validateLanguagePreset(discord.language, "discord.language");
    validateDiscordReactions(discord.reactions, "discord");

    if (discord.accounts !== undefined) {
      if (!isObject(discord.accounts)) {
        throw new Error("Config validation failed: discord.accounts must be an object");
      }
      const seenTokens = new Set<string>();
      const accountIds = Object.keys(discord.accounts);
      for (const accountId of accountIds) {
        const trimmedAccountId = accountId.trim();
        if (!trimmedAccountId) {
          throw new Error("Config validation failed: discord.accounts has an empty account id");
        }
        const raw = discord.accounts[accountId];
        if (!isObject(raw)) {
          throw new Error(
            `Config validation failed: discord.accounts.${trimmedAccountId} must be an object`,
          );
        }
        const account = raw as DiscordAccountConfig;
        const label = `discord.accounts.${trimmedAccountId}`;
        if (account.enabled !== undefined) {
          assertBoolean(account.enabled, `${label}.enabled`);
        }
        validateDiscordStreaming(account, label);
        if (account.ephemeralDefault !== undefined) {
          assertBoolean(account.ephemeralDefault, `${label}.ephemeralDefault`);
        }
        if (account.interactions !== undefined) {
          if (!isObject(account.interactions)) {
            throw new Error(`Config validation failed: ${label}.interactions must be an object`);
          }
          if (account.interactions.defaultEphemeral !== undefined) {
            assertBoolean(account.interactions.defaultEphemeral, `${label}.interactions.defaultEphemeral`);
          }
        }
        if (
          account.ephemeralDefault !== undefined &&
          account.interactions?.defaultEphemeral !== undefined &&
          account.ephemeralDefault !== account.interactions.defaultEphemeral
        ) {
          throw new Error(
            `Config validation failed: ${label}.ephemeralDefault and ${label}.interactions.defaultEphemeral must match when both are set`,
          );
        }
        validateDiscordTrustedMetadata(account.trustedMetadata, `${label}.trustedMetadata`);
        if (account.enabled !== false) {
          assertString(account.token, `${label}.token`);
          assertString(account.applicationId, `${label}.applicationId`);
          const token = account.token.trim();
          if (seenTokens.has(token)) {
            throw new Error(`Config validation failed: duplicate discord account token in ${label}.token`);
          }
          seenTokens.add(token);
        }
        if (account.mediaInbound !== undefined) {
          assertBoolean(account.mediaInbound, `${label}.mediaInbound`);
        }
        validateLanguagePreset(account.language, `${label}.language`);
        validateDiscordReactions(account.reactions, label);
      }
      if (discord.defaultAccountId !== undefined) {
        const defaultAccountId = assertString(discord.defaultAccountId, "discord.defaultAccountId");
        if (!(defaultAccountId in discord.accounts)) {
          throw new Error(
            `Config validation failed: discord.defaultAccountId "${defaultAccountId}" is not defined in discord.accounts`,
          );
        }
      }
    }
  }

  const modelByChannel = cfg.channels?.modelByChannel;
  if (modelByChannel !== undefined) {
    if (!isObject(modelByChannel)) {
      throw new Error("Config validation failed: channels.modelByChannel must be an object");
    }
    for (const [rawKey, rawValue] of Object.entries(modelByChannel)) {
      const key = rawKey.trim();
      if (!key) {
        throw new Error("Config validation failed: channels.modelByChannel keys must be non-empty");
      }
      const label = `channels.modelByChannel.${key}`;
      if (typeof rawValue === "string") {
        assertString(rawValue, label);
        continue;
      }
      if (!isObject(rawValue)) {
        throw new Error(`Config validation failed: ${label} must be a string or an object`);
      }
      assertString(rawValue.model, `${label}.model`);
      if (rawValue.provider !== undefined) {
        assertString(rawValue.provider, `${label}.provider`);
      }
    }
  }

  const defaultTo = cfg.channels?.defaultTo;
  if (defaultTo !== undefined) {
    if (!isObject(defaultTo)) {
      throw new Error("Config validation failed: channels.defaultTo must be an object");
    }
    for (const [rawKey, rawValue] of Object.entries(defaultTo)) {
      const key = rawKey.trim();
      if (!key) {
        throw new Error("Config validation failed: channels.defaultTo keys must be non-empty");
      }
      assertString(rawValue, `channels.defaultTo.${key}`);
    }
  }

  const whatsapp = cfg.channels?.whatsapp;
  if (whatsapp !== undefined) {
    if (!isObject(whatsapp)) {
      throw new Error("Config validation failed: channels.whatsapp must be an object");
    }
    const validateWhatsappAccount = (account: WhatsAppAccountConfig, label: string): void => {
      assertString(account.phoneNumberId, `${label}.phoneNumberId`);
      assertString(account.verifyToken, `${label}.verifyToken`);
      assertString(account.appSecret, `${label}.appSecret`);
      assertString(account.accessToken, `${label}.accessToken`);
      if (account.webhookPort !== undefined) {
        assertPositiveInteger(account.webhookPort, `${label}.webhookPort`);
        if (account.webhookPort > 65_535) {
          throw new Error(`Config validation failed: ${label}.webhookPort must be <= 65535`);
        }
      }
      validateLanguagePreset(account.language, `${label}.language`);
    };

    const hasLegacyWhatsAppConfig = [
      whatsapp.phoneNumberId,
      whatsapp.verifyToken,
      whatsapp.appSecret,
      whatsapp.accessToken,
    ].some((value) => typeof value === "string" && value.trim().length > 0);

    if (hasLegacyWhatsAppConfig || whatsapp.accounts === undefined) {
      validateWhatsappAccount(whatsapp, "channels.whatsapp");
    }

    if (whatsapp.accounts !== undefined) {
      if (!isObject(whatsapp.accounts)) {
        throw new Error("Config validation failed: channels.whatsapp.accounts must be an object");
      }
      const seenPorts = new Set<number>();
      const accountIds = Object.keys(whatsapp.accounts);
      for (const accountId of accountIds) {
        const trimmedAccountId = accountId.trim();
        if (!trimmedAccountId) {
          throw new Error("Config validation failed: channels.whatsapp.accounts has an empty account id");
        }
        const raw = whatsapp.accounts[accountId];
        if (!isObject(raw)) {
          throw new Error(
            `Config validation failed: channels.whatsapp.accounts.${trimmedAccountId} must be an object`,
          );
        }
        const account = raw as WhatsAppAccountConfig;
        const label = `channels.whatsapp.accounts.${trimmedAccountId}`;
        validateWhatsappAccount(account, label);
        if (account.webhookPort !== undefined) {
          if (seenPorts.has(account.webhookPort)) {
            throw new Error(
              `Config validation failed: duplicate webhookPort in ${label}.webhookPort`,
            );
          }
          seenPorts.add(account.webhookPort);
        }
      }
      if (whatsapp.defaultAccountId !== undefined) {
        const defaultAccountId = assertString(
          whatsapp.defaultAccountId,
          "channels.whatsapp.defaultAccountId",
        );
        if (!(defaultAccountId in whatsapp.accounts)) {
          throw new Error(
            `Config validation failed: channels.whatsapp.defaultAccountId "${defaultAccountId}" is not defined in channels.whatsapp.accounts`,
          );
        }
      }
    }
  }

  const teams = cfg.channels?.teams;
  if (teams?.enabled) {
    if (!teams.botToken?.trim()) {
      throw new Error("Config validation failed: channels.teams.botToken is required when enabled");
    }
    if (!teams.appId?.trim()) {
      throw new Error("Config validation failed: channels.teams.appId is required when enabled");
    }
    if (!teams.tenantId?.trim()) {
      throw new Error("Config validation failed: channels.teams.tenantId is required when enabled");
    }
    if (!teams.secret?.trim()) {
      throw new Error("Config validation failed: channels.teams.secret is required when enabled");
    }
  }
  if (teams?.mediaInbound !== undefined) {
    assertBoolean(teams.mediaInbound, "channels.teams.mediaInbound");
  }
  if (teams?.allowUserIds !== undefined) {
    const values = assertStringArray(teams.allowUserIds, "channels.teams.allowUserIds");
    for (let i = 0; i < values.length; i += 1) {
      assertString(values[i], `channels.teams.allowUserIds[${i}]`);
    }
  }
  if (teams?.allowConversationIds !== undefined) {
    const values = assertStringArray(teams.allowConversationIds, "channels.teams.allowConversationIds");
    for (let i = 0; i < values.length; i += 1) {
      assertString(values[i], `channels.teams.allowConversationIds[${i}]`);
    }
  }
  if (teams?.requireMentionInChannels !== undefined) {
    assertBoolean(teams.requireMentionInChannels, "channels.teams.requireMentionInChannels");
  }
  if (teams?.sessionKeyMode !== undefined) {
    const mode = assertString(teams.sessionKeyMode, "channels.teams.sessionKeyMode");
    if (mode !== "legacy_conversation" && mode !== "conversation_user") {
      throw new Error(
        "Config validation failed: channels.teams.sessionKeyMode must be one of legacy_conversation, conversation_user",
      );
    }
  }
  if (teams?.privateChannelPolicy !== undefined) {
    const policy = assertString(teams.privateChannelPolicy, "channels.teams.privateChannelPolicy");
    if (policy !== "unsupported" && policy !== "best_effort" && policy !== "block_all_channels") {
      throw new Error(
        "Config validation failed: channels.teams.privateChannelPolicy must be one of unsupported, best_effort, block_all_channels",
      );
    }
  }

  if (cfg.outboundPolicy) {
    if (cfg.outboundPolicy.enabled !== undefined) {
      assertBoolean(cfg.outboundPolicy.enabled, "outboundPolicy.enabled");
    }

    const channelRules = cfg.outboundPolicy.channels;
    if (channelRules !== undefined) {
      if (!isObject(channelRules)) {
        throw new Error("Config validation failed: outboundPolicy.channels must be an object");
      }

      for (const [channelName, channelRecipients] of Object.entries(channelRules)) {
        if (!Array.isArray(channelRecipients)) {
          throw new Error(`Config validation failed: outboundPolicy.channels.${channelName} must be an array of strings`);
        }
        for (const recipient of channelRecipients) {
          assertString(recipient, `outboundPolicy.channels.${channelName}`);
        }
      }
    }
  }

  if (cfg.controlServer) {
    const cs = cfg.controlServer;
    if (cs.enabled !== undefined) {
      assertBoolean(cs.enabled, "controlServer.enabled");
    }
    if (cs.host !== undefined) {
      assertString(cs.host, "controlServer.host");
    }
    const legacyToken = cs.token?.trim();
    const readToken = cs.readToken?.trim();
    const writeToken = cs.writeToken?.trim();
    if (cs.enabled && !legacyToken && !writeToken && !readToken) {
      throw new Error("Config validation failed: controlServer.readToken or controlServer.writeToken/token is required when controlServer is enabled");
    }
    if (legacyToken !== undefined && legacyToken !== "") {
      assertString(legacyToken, "controlServer.token");
    }
    if (readToken !== undefined && readToken !== "") {
      assertString(readToken, "controlServer.readToken");
    }
    if (writeToken !== undefined && writeToken !== "") {
      assertString(writeToken, "controlServer.writeToken");
    }
    if (cs.port !== undefined) {
      assertPositiveInteger(cs.port, "controlServer.port");
      if (cs.port > 65_535) {
        throw new Error("Config validation failed: controlServer.port must be <= 65535");
      }
    }
    if (cs.allowCidrs !== undefined) {
      if (!Array.isArray(cs.allowCidrs)) {
        throw new Error("Config validation failed: controlServer.allowCidrs must be an array of strings");
      }
      for (const entry of cs.allowCidrs) {
        assertString(entry, "controlServer.allowCidrs[]");
      }
    }
    if (cs.runStatePath !== undefined) {
      assertString(cs.runStatePath, "controlServer.runStatePath");
    }
    if (cs.instanceId !== undefined && cs.instanceId !== "") {
      assertString(cs.instanceId, "controlServer.instanceId");
    }
    if (cs.name !== undefined && cs.name !== "") {
      assertString(cs.name, "controlServer.name");
    }
    if (cs.environment !== undefined && cs.environment !== "") {
      assertString(cs.environment, "controlServer.environment");
    }
    if (cs.cors !== undefined) {
      assertBoolean(cs.cors, "controlServer.cors");
    }
    if (cs.securityHeaders !== undefined) {
      assertBoolean(cs.securityHeaders, "controlServer.securityHeaders");
    }
    if (cs.strictTransportSecurity !== undefined) {
      if (cs.strictTransportSecurity !== false) {
        cs.strictTransportSecurity = assertString(
          cs.strictTransportSecurity,
          "controlServer.strictTransportSecurity",
        );
      }
    }
    if (cs.allowLegacyDashboardQueryToken !== undefined) {
      assertBoolean(
        cs.allowLegacyDashboardQueryToken,
        "controlServer.allowLegacyDashboardQueryToken",
      );
    }
    if (cs.dashboardSessionTtlSec !== undefined) {
      assertPositiveInteger(cs.dashboardSessionTtlSec, "controlServer.dashboardSessionTtlSec");
    }
    if (cs.events !== undefined) {
      if (!isObject(cs.events)) {
        throw new Error("Config validation failed: controlServer.events must be an object");
      }
      if (cs.events.enabled !== undefined) {
        assertBoolean(cs.events.enabled, "controlServer.events.enabled");
      }
    }
    if (cs.dashboard !== undefined) {
      if (!isObject(cs.dashboard)) {
        throw new Error("Config validation failed: controlServer.dashboard must be an object");
      }
      if (cs.dashboard.enabled !== undefined) {
        assertBoolean(cs.dashboard.enabled, "controlServer.dashboard.enabled");
      }
      if (cs.dashboard.basePath !== undefined) {
        const basePath = assertString(cs.dashboard.basePath, "controlServer.dashboard.basePath");
        if (!basePath.startsWith("/")) {
          throw new Error("Config validation failed: controlServer.dashboard.basePath must start with \"/\"");
        }
      }
    }
  }

  if (cfg.agents) {
    validateAgentDefaults(cfg.agents.defaults, "agents.defaults");
  }

  validateDelegateConfig(cfg.delegate);
  validateSecurityConfig(cfg.security);
  validateWorkspaceConfig(cfg.workspace);
  validateTelephonyConfig(cfg.telephony);
  validateMemoryConfig(cfg.memory);
  validateRuntimeInsightsConfig(cfg.runtimeInsights);
  validateMediaConfig(cfg.media);
  validateUpdatesConfig(cfg.updates);
  validateObservabilityConfig(cfg.observability);

  return cfg;
}

export async function loadConfig(configPath?: string): Promise<OpenWolfConfig> {
  const resolved = resolveConfigPath(configPath);
  const raw = await fs.readFile(resolved, "utf8").catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `OpenWolf config not found/readable at ${resolved}. Set OPENWOLF_CONFIG_PATH or create the file. (${message})`,
    );
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in config at ${resolved}: ${message}`);
  }

  const merged = mergeDefaults(defaultConfig() as unknown as Record<string, unknown>, parsed);
  const cfg = validateConfig(merged);
  cfg.configHash = crypto.createHash("sha256").update(raw).digest("hex");
  return cfg;
}

export function getProfile(cfg: OpenWolfConfig, profileId?: string) {
  const id = (profileId?.trim() || cfg.profiles.default).trim();
  const profile = cfg.profiles.items[id];
  if (!profile) {
    const known = Object.keys(cfg.profiles.items).sort().join(", ");
    throw new Error(`Unknown profile: ${id}. Known profiles: ${known || "(none)"}`);
  }
  return { id, profile };
}

export function getAgent(cfg: OpenWolfConfig, agentId: string): { id: string; agent: AgentDefinition } {
  const id = agentId.trim();
  const agent = cfg.agents?.items[id];
  if (!agent) {
    const known = Object.keys(cfg.agents?.items ?? {}).sort().join(", ");
    throw new Error(`Unknown agent: ${id}. Known agents: ${known || "(none)"}`);
  }
  return { id, agent };
}

export function getTeam(cfg: OpenWolfConfig, teamId: string): { id: string; team: TeamDefinition } {
  const id = teamId.trim();
  const team = cfg.teams?.items[id];
  if (!team) {
    const known = Object.keys(cfg.teams?.items ?? {}).sort().join(", ");
    throw new Error(`Unknown team: ${id}. Known teams: ${known || "(none)"}`);
  }
  // Validate leader is in agent list
  if (!team.agents.includes(team.leader)) {
    throw new Error(`Team "${id}": leader "${team.leader}" is not in agents list [${team.agents.join(", ")}]`);
  }
  if (!team.mode) {
    team.mode = "chain";
  }
  validateTeamMode(team, id);
  validateTeamLimits(team, id);
  // Validate all agents exist
  for (const a of team.agents) {
    getAgent(cfg, a);
  }
  return { id, team };
}

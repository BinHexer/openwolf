import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import net from "node:net";
import crypto from "node:crypto";

import type { OpenWolfConfig } from "./config.js";
import { getProfile } from "./config.js";
import { MemoryManager } from "./memory/manager.js";
import { resolveSlackAccounts } from "./channel-accounts.js";

const ALL_TOOL_KEYS = [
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
] as const;

export const DIAGNOSTIC_SCHEMA_VERSION = 2;
export const DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS = [1, DIAGNOSTIC_SCHEMA_VERSION] as const;
export const DIAGNOSTIC_GENERATED_BY = "openwolf";

export type DiagnosticSchemaOptions = {
  schemaVersion?: unknown;
  schema?: unknown;
};

export type DiagnosticCompatibility = {
  requestedVersion: number;
  resolvedVersion: number;
  supportedVersions: readonly number[];
  warning: string | null;
};

export function describeDiagnosticSchemaCompatibility(requestedVersion?: unknown): DiagnosticCompatibility {
  const resolved = resolveDiagnosticSchemaVersion(requestedVersion);
  return {
    requestedVersion: resolved.requestedVersion,
    resolvedVersion: resolved.version,
    supportedVersions: DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS,
    warning: resolved.warning,
  };
}

export function resolveDiagnosticSchemaVersion(requested?: unknown): {
  version: number;
  requestedVersion: number;
  warning: string | null;
} {
  if (requested === undefined || requested === null || requested === "") {
    return {
      version: DIAGNOSTIC_SCHEMA_VERSION,
      requestedVersion: DIAGNOSTIC_SCHEMA_VERSION,
      warning: null,
    };
  }

  const parsed = Number(requested);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return {
      version: DIAGNOSTIC_SCHEMA_VERSION,
      requestedVersion: DIAGNOSTIC_SCHEMA_VERSION,
      warning: `Requested schema version ${String(requested)} is invalid; using ${DIAGNOSTIC_SCHEMA_VERSION}.`,
    };
  }

  const resolvedRequested = Math.trunc(parsed);
  if (DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS.includes(resolvedRequested as (typeof DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS)[number])) {
    return { version: resolvedRequested, requestedVersion: resolvedRequested, warning: null };
  }

  return {
    version: DIAGNOSTIC_SCHEMA_VERSION,
    requestedVersion: resolvedRequested,
    warning: `Requested schema version ${resolvedRequested} is unsupported; using ${DIAGNOSTIC_SCHEMA_VERSION}.`,
  };
}

export function getDiagnosticSchemaCompatibility(requested?: unknown): DiagnosticCompatibility {
  const resolved = resolveDiagnosticSchemaVersion(requested);
  return {
    requestedVersion: resolved.requestedVersion,
    resolvedVersion: resolved.version,
    supportedVersions: DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS,
    warning: resolved.warning,
  };
}

export type DiagnosticReportMeta = {
  schemaVersion: number;
  generatedBy: string;
};

export type DiagnosticReportMetaWithCompatibility = DiagnosticReportMeta & {
  compatibility: DiagnosticCompatibility;
};

export const CAPABILITY_REPORT_REQUIRED_KEYS = [
  "schemaVersion",
  "generatedBy",
  "compatibility",
  "generatedAt",
  "profile",
  "channels",
  "tools",
  "memory",
  "can",
  "cannot",
] as const;

export const HEALTH_REPORT_REQUIRED_KEYS = [
  "schemaVersion",
  "generatedBy",
  "compatibility",
  "generatedAt",
  "status",
  "riskScore",
  "lastChecked",
  "daemon",
  "workspace",
  "channels",
  "channelDiagnostics",
  "filesystem",
  "memory",
  "controlPosture",
  "otelRuntime",
  "summary",
  "deepChecks",
] as const;

export const SECURITY_REPORT_REQUIRED_KEYS = [
  "schemaVersion",
  "generatedBy",
  "compatibility",
  "generatedAt",
  "summary",
  "impactSummary",
  "findings",
  "deepProbeMetadata",
] as const;

export const DOCTOR_REPORT_REQUIRED_KEYS = [
  "schemaVersion",
  "generatedBy",
  "generatedAt",
  "compatibility",
  "health",
  "capability",
  "security",
  "remediation",
] as const;

export type DoctorDiagnosticReport = DiagnosticReportMetaWithCompatibility & {
  generatedAt: string;
  health: HealthCheckReport;
  capability: CapabilityReport;
  security: SecurityAuditReport;
  remediation?: DoctorRemediationPlan;
};

type Severity = "critical" | "warn" | "info";
type HealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";
type RemediationImpact = "safe" | "manual-review";
type ChannelStatus = "ok" | "warn" | "off";
type ChannelRisk = "none" | "low" | "medium" | "high";
type RemediationPriority = "high" | "medium" | "low";
type ProbeTransport = "https" | "tcp" | "internal";

type ChannelCapability = {
  id: string;
  name: string;
  enabled: boolean;
  checks: string[];
  warnings: string[];
};

type PathState = {
  exists: boolean;
  readable: boolean;
  writable: boolean;
  isDirectory: boolean;
  isFile: boolean;
  isSymlink: boolean;
  worldWritable: boolean;
  worldReadable: boolean;
  groupWritable: boolean;
  groupReadable: boolean;
};

export type SecurityFinding = {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  impact: RemediationImpact;
  recommendation?: string;
};

export type DeepProbeMetadata = {
  attempted: boolean;
  success: boolean;
  transport: ProbeTransport;
  timeoutMs?: number;
  endpoint?: string;
  method?: string;
  responseStatus?: number;
  responseStatusText?: string;
  failureReason?: string;
  error?: {
    name?: string;
    message: string;
  };
};

export type HealthDeepCheck = {
  id: string;
  name: string;
  status: ChannelStatus;
  detail: string;
  latencyMs?: number;
  failureReason?: string;
  probe?: DeepProbeMetadata;
};

export type HealthChannelDiagnostic = {
  id: string;
  name: string;
  status: ChannelStatus;
  risk: ChannelRisk;
  summary: string;
  checks: string[];
  warnings: string[];
  remediationHints: string[];
  failureReasons: string[];
  probes: Array<{
    id: string;
    status: ChannelStatus;
    latencyMs?: number;
    failureReason?: string;
    attempted: boolean;
    success: boolean;
  }>;
};

export type SecurityAuditProbeCheck = {
  id: string;
  attempted: boolean;
  success: boolean;
  context: Record<string, unknown>;
  error?: {
    message: string;
    code?: string;
  };
};

export type SecurityAuditDeepProbeMetadata = {
  includeFilesystem: boolean;
  checks: SecurityAuditProbeCheck[];
  summary: {
    attempted: number;
    succeeded: number;
    failed: number;
    skipped: number;
  };
};

export type DoctorRemediationStep = {
  id: string;
  source: "health" | "security" | "memory";
  priority: RemediationPriority;
  title: string;
  reason: string;
  actions: string[];
};

export type DoctorRemediationPlan = {
  status: "none" | "action-required";
  steps: DoctorRemediationStep[];
};

export type SecurityAuditReport = DiagnosticReportMetaWithCompatibility & {
  generatedAt: string;
  summary: Record<Severity, number>;
  impactSummary: Record<RemediationImpact, number>;
  findings: SecurityFinding[];
  deepProbeMetadata?: SecurityAuditDeepProbeMetadata;
};

export type SecurityAuditFixResult = {
  report: SecurityAuditReport;
  fixed: string[];
  skipped: string[];
  errors: string[];
};

export type HealthControlPosture = {
  enabled: boolean;
  status: ChannelStatus;
  host: string;
  hostSource: "config" | "runtime-default";
  remotelyExposed: boolean;
  legacyQueryTokenAuth: {
    enabled: boolean;
    source: "config" | "runtime-default";
  };
  securityHeaders: {
    enabled: boolean;
    source: "config" | "runtime-default";
  };
  auth: {
    readTokenConfigured: boolean;
    writeTokenConfigured: boolean;
    legacyTokenConfigured: boolean;
    tokensReused: boolean;
  };
  allowCidrsCount: number;
  summary: string[];
};

export type HealthOtelRuntime = {
  configured: boolean;
  enabled: boolean;
  source: "config" | "env" | "none";
  endpoint?: string;
  protocol?: string;
  serviceName?: string;
  tracesExporter?: string;
  metricsExporter?: string;
  logsExporter?: string;
  sdkDisabled: boolean;
  runtimeStatus: "enabled" | "disabled" | "unknown";
  placeholder: true;
  summary: string[];
};

export type HealthCheckReport = DiagnosticReportMetaWithCompatibility & {
  generatedAt: string;
  status: HealthStatus;
  riskScore: number;
  lastChecked: string;
  daemon: {
    running: boolean;
    pid?: number;
    logDir: string;
    uptime?: string;
  };
  workspace: {
    path: string;
    readable: boolean;
    writable: boolean;
    exists: boolean;
    note: string;
  };
  channels: Array<{ id: string; name: string; status: ChannelStatus; checks: string[] }>;
  channelDiagnostics?: HealthChannelDiagnostic[];
  filesystem: {
    configPath: {
      path: string;
      exists: boolean;
      readable: boolean;
      writable: boolean;
      worldWritable: boolean;
      groupWritable: boolean;
      warnings: string[];
    };
    logDir: {
      path: string;
      exists: boolean;
      readable: boolean;
      writable: boolean;
      warnings: string[];
    };
    dependencies: Array<{ name: string; ok: boolean; path?: string }>;
  };
  memory: {
    configuredBackend: "builtin" | "qmd";
    activeBackend: "builtin" | "qmd";
    fallbackActive: boolean;
    fallbackReason?: string;
    qmdCommand?: string;
    qmdCommandAvailable?: boolean;
    remediationHint?: string;
    readAllowedInDirectChat: boolean;
    memoryRoot: string;
    memoryPath: string;
  };
  controlPosture?: HealthControlPosture;
  otelRuntime?: HealthOtelRuntime;
  summary: string[];
  deepChecks: HealthDeepCheck[];
};

export type CapabilityReport = DiagnosticReportMetaWithCompatibility & {
  generatedAt: string;
  profile: string;
  channels: Array<{ id: string; name: string; enabled: boolean; checks: string[]; warnings: string[] }>;
  tools: {
    enabled: string[];
    disabled: string[];
  };
  memory: {
    backend: "builtin" | "qmd";
    citations: "auto" | "on" | "off";
    scopeDefault: "allow" | "deny";
  };
  can: string[];
  cannot: string[];
};

type ControlSecuritySnapshot = {
  enabled: boolean;
  host: string;
  hostSource: "config" | "runtime-default";
  remotelyExposed: boolean;
  legacyQueryTokenAuthEnabled: boolean;
  legacyQueryTokenAuthSource: "config" | "runtime-default";
  securityHeadersEnabled: boolean;
  securityHeadersSource: "config" | "runtime-default";
  readTokenConfigured: boolean;
  writeTokenConfigured: boolean;
  legacyTokenConfigured: boolean;
  readTokenEffective: string | null;
  writeTokenEffective: string | null;
  tokensReused: boolean;
  allowCidrsCount: number;
};

type OtelRuntimeSnapshot = {
  configured: boolean;
  enabled: boolean;
  source: "config" | "env" | "none";
  endpoint?: string;
  protocol?: string;
  serviceName?: string;
  tracesExporter?: string;
  metricsExporter?: string;
  logsExporter?: string;
  sdkDisabled: boolean;
  runtimeStatus: "enabled" | "disabled" | "unknown";
};

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function readOptionalString(node: Record<string, unknown> | null, key: string): string | undefined {
  const value = node?.[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readOptionalBoolean(node: Record<string, unknown> | null, key: string): boolean | undefined {
  const value = node?.[key];
  return typeof value === "boolean" ? value : undefined;
}

function readBooleanLike(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") return false;
  return null;
}

function normalizeHostLiteral(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) {
    return value.slice(1, -1);
  }
  return value;
}

function isLoopbackHost(host: string): boolean {
  const normalized = normalizeHostLiteral(host);
  return normalized === "localhost"
    || normalized === "loopback"
    || normalized === "::1"
    || normalized === "::ffff:127.0.0.1"
    || normalized === "127.0.0.1"
    || normalized.startsWith("127.")
    || normalized.startsWith("::ffff:127.");
}

function deriveDeterministicControlToken(seed: string, role: "read" | "write"): string {
  const digest = crypto.createHash("sha256").update(`${seed}|${CONTROL_TOKEN_SEED_LABEL}|${role}`).digest("hex");
  return `tc-${role}-${digest.slice(0, 40)}`;
}

function resolveControlSecuritySnapshot(cfg: OpenWolfConfig): ControlSecuritySnapshot {
  const controlServer = cfg.controlServer;
  const controlRecord = controlServer
    ? (controlServer as unknown as Record<string, unknown>)
    : null;
  const configuredHost = readOptionalString(controlRecord, "host");
  const legacyQueryTokenAuth =
    readOptionalBoolean(controlRecord, "allowLegacyDashboardQueryToken")
    ?? readOptionalBoolean(controlRecord, "legacyQueryTokenAuth");
  const securityHeaders = readOptionalBoolean(controlRecord, "securityHeaders");

  const legacyToken = controlServer?.token?.trim() || "";
  const writeToken = controlServer?.writeToken?.trim() || legacyToken;
  const readToken = controlServer?.readToken?.trim() || "";
  const readTokenEffective = (readToken || writeToken).trim() || null;
  const writeTokenEffective = writeToken.trim() || null;
  const host = (configuredHost || CONTROL_DEFAULT_BIND_HOST).trim();

  return {
    enabled: controlServer?.enabled === true,
    host,
    hostSource: configuredHost ? "config" : "runtime-default",
    remotelyExposed: !isLoopbackHost(host),
    legacyQueryTokenAuthEnabled: legacyQueryTokenAuth ?? false,
    legacyQueryTokenAuthSource: legacyQueryTokenAuth === undefined ? "runtime-default" : "config",
    securityHeadersEnabled: securityHeaders ?? true,
    securityHeadersSource: securityHeaders === undefined ? "runtime-default" : "config",
    readTokenConfigured: hasText(controlServer?.readToken),
    writeTokenConfigured: hasText(controlServer?.writeToken) || hasText(controlServer?.token),
    legacyTokenConfigured: hasText(controlServer?.token),
    readTokenEffective,
    writeTokenEffective,
    tokensReused: Boolean(readTokenEffective && writeTokenEffective && readTokenEffective === writeTokenEffective),
    allowCidrsCount: Array.isArray(controlServer?.allowCidrs)
      ? controlServer.allowCidrs.filter((entry) => hasText(entry)).length
      : 0,
  };
}

function buildControlPostureReport(snapshot: ControlSecuritySnapshot): HealthControlPosture {
  if (!snapshot.enabled) {
    return {
      enabled: false,
      status: "off",
      host: snapshot.host,
      hostSource: snapshot.hostSource,
      remotelyExposed: snapshot.remotelyExposed,
      legacyQueryTokenAuth: {
        enabled: snapshot.legacyQueryTokenAuthEnabled,
        source: snapshot.legacyQueryTokenAuthSource,
      },
      securityHeaders: {
        enabled: snapshot.securityHeadersEnabled,
        source: snapshot.securityHeadersSource,
      },
      auth: {
        readTokenConfigured: snapshot.readTokenConfigured,
        writeTokenConfigured: snapshot.writeTokenConfigured,
        legacyTokenConfigured: snapshot.legacyTokenConfigured,
        tokensReused: snapshot.tokensReused,
      },
      allowCidrsCount: snapshot.allowCidrsCount,
      summary: ["Control server is disabled."],
    };
  }

  const summary: string[] = [];
  if (snapshot.remotelyExposed) {
    summary.push(`Control server host "${snapshot.host}" is not loopback-bound.`);
  }
  if (snapshot.legacyQueryTokenAuthEnabled) {
    summary.push("Legacy query-string token auth is enabled.");
  }
  if (!snapshot.securityHeadersEnabled) {
    summary.push("Control security headers are disabled.");
  }
  if (snapshot.tokensReused) {
    summary.push("Read and write control auth collapse to one token.");
  }

  return {
    enabled: true,
    status: summary.length > 0 ? "warn" : "ok",
    host: snapshot.host,
    hostSource: snapshot.hostSource,
    remotelyExposed: snapshot.remotelyExposed,
    legacyQueryTokenAuth: {
      enabled: snapshot.legacyQueryTokenAuthEnabled,
      source: snapshot.legacyQueryTokenAuthSource,
    },
    securityHeaders: {
      enabled: snapshot.securityHeadersEnabled,
      source: snapshot.securityHeadersSource,
    },
    auth: {
      readTokenConfigured: snapshot.readTokenConfigured,
      writeTokenConfigured: snapshot.writeTokenConfigured,
      legacyTokenConfigured: snapshot.legacyTokenConfigured,
      tokensReused: snapshot.tokensReused,
    },
    allowCidrsCount: snapshot.allowCidrsCount,
    summary,
  };
}

function resolveOtelConfigNode(cfg: OpenWolfConfig): Record<string, unknown> | null {
  const root = cfg as unknown as Record<string, unknown>;
  const observability = isPlainObject(root.observability) ? (root.observability as Record<string, unknown>) : null;
  const observabilityOtel = isPlainObject(observability?.otel) ? (observability.otel as Record<string, unknown>) : null;
  if (observabilityOtel) return observabilityOtel;
  const diagnostics = isPlainObject(root.diagnostics) ? (root.diagnostics as Record<string, unknown>) : null;
  const diagnosticsOtel = isPlainObject(diagnostics?.otel) ? (diagnostics.otel as Record<string, unknown>) : null;
  if (diagnosticsOtel) return diagnosticsOtel;
  const rootOtel = isPlainObject(root.otel) ? (root.otel as Record<string, unknown>) : null;
  return rootOtel;
}

function resolveOtelRuntimeSnapshot(cfg: OpenWolfConfig): OtelRuntimeSnapshot {
  const otelNode = resolveOtelConfigNode(cfg);
  const cfgEnabled = readOptionalBoolean(otelNode, "enabled");
  const cfgEndpoint = readOptionalString(otelNode, "endpoint");
  const cfgProtocol = readOptionalString(otelNode, "protocol");
  const cfgServiceName = readOptionalString(otelNode, "serviceName");
  const cfgTraces = readOptionalString(otelNode, "tracesExporter");
  const cfgMetrics = readOptionalString(otelNode, "metricsExporter");
  const cfgLogs = readOptionalString(otelNode, "logsExporter");

  const envEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()
    || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim()
    || process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT?.trim();
  const envProtocol = process.env.OTEL_EXPORTER_OTLP_PROTOCOL?.trim();
  const envServiceName = process.env.OTEL_SERVICE_NAME?.trim();
  const envTraces = process.env.OTEL_TRACES_EXPORTER?.trim();
  const envMetrics = process.env.OTEL_METRICS_EXPORTER?.trim();
  const envLogs = process.env.OTEL_LOGS_EXPORTER?.trim();
  const envSdkDisabled = readBooleanLike(process.env.OTEL_SDK_DISABLED ?? null);

  const configPresent = cfgEnabled !== undefined
    || hasText(cfgEndpoint)
    || hasText(cfgProtocol)
    || hasText(cfgServiceName)
    || hasText(cfgTraces)
    || hasText(cfgMetrics)
    || hasText(cfgLogs);
  const envPresent = hasText(envEndpoint)
    || hasText(envProtocol)
    || hasText(envServiceName)
    || hasText(envTraces)
    || hasText(envMetrics)
    || hasText(envLogs)
    || envSdkDisabled !== null;

  let enabled = false;
  if (cfgEnabled !== undefined) {
    enabled = cfgEnabled;
  } else if (configPresent || envPresent) {
    enabled = true;
  }
  if (envSdkDisabled === true) {
    enabled = false;
  }

  return {
    configured: configPresent || envPresent,
    enabled,
    source: configPresent ? "config" : envPresent ? "env" : "none",
    endpoint: cfgEndpoint || envEndpoint || undefined,
    protocol: cfgProtocol || envProtocol || undefined,
    serviceName: cfgServiceName || envServiceName || undefined,
    tracesExporter: cfgTraces || envTraces || undefined,
    metricsExporter: cfgMetrics || envMetrics || undefined,
    logsExporter: cfgLogs || envLogs || undefined,
    sdkDisabled: envSdkDisabled === true,
    runtimeStatus: enabled ? "unknown" : "disabled",
  };
}

function buildOtelRuntimeReport(snapshot: OtelRuntimeSnapshot): HealthOtelRuntime {
  const summary: string[] = [];
  if (!snapshot.configured) {
    summary.push("No OTEL configuration or environment settings were detected.");
  } else if (snapshot.sdkDisabled) {
    summary.push("OTEL SDK is explicitly disabled by OTEL_SDK_DISABLED.");
  } else if (snapshot.enabled) {
    summary.push("OTEL appears configured; runtime exporter state is reported as a placeholder.");
  } else {
    summary.push("OTEL configuration is present but disabled.");
  }

  return {
    configured: snapshot.configured,
    enabled: snapshot.enabled,
    source: snapshot.source,
    endpoint: snapshot.endpoint,
    protocol: snapshot.protocol,
    serviceName: snapshot.serviceName,
    tracesExporter: snapshot.tracesExporter,
    metricsExporter: snapshot.metricsExporter,
    logsExporter: snapshot.logsExporter,
    sdkDisabled: snapshot.sdkDisabled,
    runtimeStatus: snapshot.runtimeStatus,
    placeholder: true,
    summary,
  };
}

function addFinding(target: SecurityFinding[], finding: SecurityFinding): void {
  target.push({
    ...finding,
  });
}

function collectOpenGroupChannelSurfaces(cfg: OpenWolfConfig): string[] {
  const surfaces: string[] = [];

  const discord = cfg.discord;
  const isDiscordAccountOpen = (account: {
    enabled?: boolean;
    token?: string;
    applicationId?: string;
    allowUserIds?: string[];
    allowRoleIds?: string[];
  }): boolean => {
    if (account.enabled === false) return false;
    if (!account.token?.trim() || !account.applicationId?.trim()) return false;
    const allowUsers = account.allowUserIds?.filter((id) => id.trim()).length ?? 0;
    const allowRoles = account.allowRoleIds?.filter((id) => id.trim()).length ?? 0;
    return allowUsers === 0 && allowRoles === 0;
  };

  if (discord?.enabled && isDiscordAccountOpen(discord)) {
    surfaces.push("discord");
  }
  for (const [accountId, account] of Object.entries(discord?.accounts ?? {})) {
    if (isDiscordAccountOpen(account)) {
      surfaces.push(`discord.accounts.${accountId}`);
    }
  }

  const slack = cfg.providers?.slack;
  const isSlackAccountOpen = (account: {
    botToken?: string;
    signingSecret?: string;
    allowUserIds?: string[];
    allowChannelIds?: string[];
  }): boolean => {
    if (!account.botToken?.trim() || !account.signingSecret?.trim()) return false;
    const allowUsers = account.allowUserIds?.filter((id) => id.trim()).length ?? 0;
    const allowChannels = account.allowChannelIds?.filter((id) => id.trim()).length ?? 0;
    return allowUsers === 0 && allowChannels === 0;
  };

  if (slack && isSlackAccountOpen(slack)) {
    surfaces.push("providers.slack");
  }
  for (const [accountId, account] of Object.entries(slack?.accounts ?? {})) {
    if (isSlackAccountOpen(account)) {
      surfaces.push(`providers.slack.accounts.${accountId}`);
    }
  }

  if (cfg.channels?.teams?.enabled) {
    surfaces.push("channels.teams");
  }

  return surfaces;
}

function collectRuntimeFsProfileIds(cfg: OpenWolfConfig): string[] {
  const ids: string[] = [];
  for (const [profileId, profile] of Object.entries(cfg.profiles.items)) {
    if (
      profile.tools.read
      || profile.tools.write
      || profile.tools.edit
      || profile.tools.bash
      || profile.tools.grep
      || profile.tools.ls
    ) {
      ids.push(profileId);
    }
  }
  return ids;
}

function hasWeakSandboxPosture(cfg: OpenWolfConfig, profileIds: string[]): boolean {
  if (profileIds.length === 0) return false;

  const trustedRootsConfigured = (cfg.security?.exec?.safeBinTrustedRoots?.length ?? 0) > 0;
  if (!trustedRootsConfigured) {
    return true;
  }

  for (const profileId of profileIds) {
    const profile = cfg.profiles.items[profileId];
    if (!profile) continue;
    if (profile.tools.bash && profile.bashPolicy.allowDangerous) {
      return true;
    }
    if (profile.tools.bash && profile.approval?.security !== "allowlist") {
      return true;
    }
  }

  return false;
}

function computeHealthRisk(
  summary: string[],
  options: { deepWarns: number; dependencyMissing: number; missingWorkspace: boolean; missingLogDir: boolean },
): { status: HealthStatus; riskScore: number } {
  let score = 100;
  score -= summary.length * 6;
  score -= options.deepWarns * 8;
  score -= options.dependencyMissing * 10;
  if (options.missingWorkspace) score -= 14;
  if (options.missingLogDir) score -= 8;

  score = Math.max(0, Math.min(100, Math.round(score)));
  const status: HealthStatus =
    score >= 80 ? "healthy" : score >= 55 ? "degraded" : score > 0 ? "unhealthy" : "unhealthy";
  return { status, riskScore: score };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const SECURE_CONFIG_MODE = 0o600;
const SECURE_WORKSPACE_MODE = 0o700;
const FIXED_RATE_LIMIT = { perUser: { maxRequests: 60, windowMs: 60_000 } };
const DEEP_HEALTH_TIMEOUT_MS = 4000;
const URL_PROTOCOL = { HTTPS: "https:", HTTP: "http:" };
const TELEGRAM_WEBHOOK_DEFAULT_PATH = "/openwolf/telegram/webhook";
const CONTROL_DEFAULT_BIND_HOST = "127.0.0.1";
const CONTROL_LOOPBACK_HOST = "127.0.0.1";
const CONTROL_TOKEN_SEED_LABEL = "openwolf-control-token";
const DEFAULT_DASHBOARD_SESSION_TTL_SEC = 900;

type DeepProbeResult = {
  status: ChannelStatus;
  detail: string;
  latencyMs?: number;
  failureReason?: string;
  probe: DeepProbeMetadata;
};

const CHANNEL_PROBE_IDS: Record<string, string[]> = {
  telegram: ["telegram-api", "telegram-webhook"],
  discord: ["discord-api"],
  slack: ["slack-api"],
  whatsapp: ["whatsapp-api"],
  gmail: ["gmail-probe", "gmail-imap", "gmail-smtp"],
  lettermint: ["lettermint-api"],
  teams: [],
  telephony: [],
};

const CHANNEL_REMEDIATION_HINTS: Record<string, string[]> = {
  telegram: [
    "Set telegram.token and configure allowUserIds or senderPairing.requireApproval for inbound safety.",
    "When webhook mode is enabled, verify an externally reachable HTTPS URL and matching webhook secret token.",
  ],
  discord: [
    "Set discord.token when discord.enabled=true.",
    "Re-run health with --deep to validate bot authentication and API reachability.",
  ],
  slack: [
    "Set providers.slack.botToken and providers.slack.signingSecret (or providers.slack.accounts.* equivalents).",
    "Re-run health with --deep to validate Slack auth (`auth.test`) and webhook signature handling.",
  ],
  whatsapp: [
    "Set phoneNumberId, verifyToken, appSecret, and accessToken together for a valid WhatsApp setup.",
    "Confirm Graph API token validity and webhook verification settings.",
  ],
  gmail: [
    "Set gmail.auth.user/pass and both IMAP/SMTP host+port values before enabling mail workflows.",
    "Verify network egress to configured IMAP/SMTP hosts from this runtime environment.",
  ],
  lettermint: [
    "Set lettermint.apiToken, apiBaseUrl, and fromAddress before enabling channel usage.",
    "Validate TLS/network reachability to the configured apiBaseUrl host.",
  ],
  teams: [
    "Set channels.teams.botToken, appId, tenantId, and secret for full Teams channel operation.",
    "Set channels.teams.allowUserIds/allowConversationIds (or sender pairing) to narrow inbound access.",
    "Pick channels.teams.privateChannelPolicy deliberately; default `unsupported` blocks private/shared channel conversations.",
  ],
  telephony: [
    "Set telephony.enabled=true and configure at least one telephony.providers[] entry.",
    "For each provider, set apiKey or apiKeyEnv and validate baseUrl + endpoint paths.",
  ],
};

function parseProbeTimeout(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(parsed) && parsed > 0 && Number.isInteger(parsed)) {
    return parsed;
  }
  return DEEP_HEALTH_TIMEOUT_MS;
}

function normalizeWebhookPath(input: string | undefined): string {
  const value = input?.trim() || TELEGRAM_WEBHOOK_DEFAULT_PATH;
  return value.startsWith("/") ? value : `/${value}`;
}

function buildWebhookSecret(token: string, label: string): string {
  return crypto.createHash("sha256").update(`${token}|${label}`).digest("hex");
}

function resolveTelegramWebhookPublicUrl(rawBase: string, pathInput?: string): string | null {
  try {
    const url = new URL(rawBase);
    const path = normalizeWebhookPath(pathInput);
    url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`;
    return url.toString();
  } catch {
    return null;
  }
}

function resolveHostPortFromUrl(rawUrl: string, defaultPort: number): { host: string; port: number } | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== URL_PROTOCOL.HTTPS && url.protocol !== URL_PROTOCOL.HTTP) {
      return null;
    }
    const port = Number.parseInt(url.port || String(defaultPort), 10);
    if (!url.hostname || Number.isNaN(port)) {
      return null;
    }
    return { host: url.hostname, port };
  } catch {
    return null;
  }
}

function appendDeepCheck(
  checks: HealthCheckReport["deepChecks"],
  check: HealthCheckReport["deepChecks"][number],
): void {
  checks.push(check);
}

async function collectDeepChecks(
  cfg: OpenWolfConfig,
  timeoutMs: unknown,
): Promise<HealthCheckReport["deepChecks"]> {
  const checks: HealthCheckReport["deepChecks"] = [];
  const resolvedTimeout = parseProbeTimeout(timeoutMs);
  const skippedProbe = (
    transport: ProbeTransport,
    timeoutValue: number,
    endpoint: string,
    method: string,
    failureReason: string,
  ): DeepProbeMetadata => ({
    attempted: false,
    success: false,
    transport,
    timeoutMs: timeoutValue,
    endpoint,
    method,
    failureReason,
  });

  const telegramToken = cfg.telegram?.token?.trim();
  if (telegramToken) {
    const result = await probeTelegramBot(telegramToken, resolvedTimeout);
    appendDeepCheck(checks, {
      id: "telegram-api",
      name: "Telegram API",
      status: result.status,
      detail: result.detail,
      latencyMs: result.latencyMs,
      failureReason: result.failureReason,
      probe: result.probe,
    });

    const webhook = cfg.telegram?.webhook;
    const webhookEnabled = webhook?.enabled === true || Boolean(webhook?.url?.trim());
    if (webhookEnabled) {
      const publicUrl = resolveTelegramWebhookPublicUrl(webhook!.url?.trim() ?? "", webhook?.path);
      if (!publicUrl) {
        appendDeepCheck(checks, {
          id: "telegram-webhook",
          name: "Telegram webhook",
          status: "warn",
          detail: "Telegram webhook URL is invalid.",
          failureReason: "invalid-url",
          probe: skippedProbe("https", resolvedTimeout, webhook?.url?.trim() ?? "", "POST", "invalid-url"),
        });
      } else {
        const secretToken = hasText(webhook!.secretToken)
          ? webhook!.secretToken!.trim()
          : buildWebhookSecret(telegramToken, normalizeWebhookPath(webhook?.path));
        const webhookResult = await probeTelegramWebhook(publicUrl, secretToken, resolvedTimeout);
        appendDeepCheck(checks, {
          id: "telegram-webhook",
          name: "Telegram webhook",
          status: webhookResult.status,
          detail: webhookResult.detail,
          latencyMs: webhookResult.latencyMs,
          failureReason: webhookResult.failureReason,
          probe: webhookResult.probe,
        });
      }
    } else {
      appendDeepCheck(checks, {
        id: "telegram-webhook",
        name: "Telegram webhook",
        status: "off",
        detail: "Telegram webhook is disabled.",
        failureReason: "disabled",
        probe: skippedProbe("internal", resolvedTimeout, "telegram-webhook", "POST", "disabled"),
      });
    }
  } else {
    appendDeepCheck(checks, {
      id: "telegram-api",
      name: "Telegram API",
      status: "off",
      detail: "Telegram token not configured.",
      failureReason: "not-configured",
      probe: skippedProbe("internal", resolvedTimeout, "telegram-api", "GET", "not-configured"),
    });
    appendDeepCheck(checks, {
      id: "telegram-webhook",
      name: "Telegram webhook",
      status: "off",
      detail: "Telegram not configured, webhook check skipped.",
      failureReason: "not-configured",
      probe: skippedProbe("internal", resolvedTimeout, "telegram-webhook", "POST", "not-configured"),
    });
  }

  const discordToken = cfg.discord?.token?.trim();
  if (cfg.discord?.enabled && discordToken) {
    const result = await probeDiscordUser(discordToken, resolvedTimeout);
    appendDeepCheck(checks, {
      id: "discord-api",
      name: "Discord API",
      status: result.status,
      detail: result.detail,
      latencyMs: result.latencyMs,
      failureReason: result.failureReason,
      probe: result.probe,
    });
  } else if (cfg.discord?.enabled) {
    appendDeepCheck(checks, {
      id: "discord-api",
      name: "Discord API",
      status: "warn",
      detail: "Discord is enabled but token is missing.",
      failureReason: "config-incomplete",
      probe: skippedProbe("internal", resolvedTimeout, "discord-api", "GET", "config-incomplete"),
    });
  } else {
    appendDeepCheck(checks, {
      id: "discord-api",
      name: "Discord API",
      status: "off",
      detail: "Discord is disabled.",
      failureReason: "disabled",
      probe: skippedProbe("internal", resolvedTimeout, "discord-api", "GET", "disabled"),
    });
  }

  const slackAccounts = resolveSlackAccounts(cfg, { strict: false });
  const defaultSlackAccount = slackAccounts.find((entry) => entry.isDefault)?.account ?? slackAccounts[0]?.account;
  if (defaultSlackAccount?.botToken?.trim()) {
    const result = await probeSlackAuth(defaultSlackAccount.botToken.trim(), resolvedTimeout);
    appendDeepCheck(checks, {
      id: "slack-api",
      name: "Slack API",
      status: result.status,
      detail: result.detail,
      latencyMs: result.latencyMs,
      failureReason: result.failureReason,
      probe: result.probe,
    });
  } else if (cfg.providers?.slack) {
    appendDeepCheck(checks, {
      id: "slack-api",
      name: "Slack API",
      status: "warn",
      detail: "Slack is configured but botToken/signingSecret are incomplete.",
      failureReason: "config-incomplete",
      probe: skippedProbe("internal", resolvedTimeout, "slack-api", "POST", "config-incomplete"),
    });
  } else {
    appendDeepCheck(checks, {
      id: "slack-api",
      name: "Slack API",
      status: "off",
      detail: "Slack is disabled.",
      failureReason: "disabled",
      probe: skippedProbe("internal", resolvedTimeout, "slack-api", "POST", "disabled"),
    });
  }

  const whatsappConfig = cfg.channels?.whatsapp;
  if (
    hasText(whatsappConfig?.phoneNumberId) &&
    hasText(whatsappConfig?.accessToken) &&
    hasText(whatsappConfig?.verifyToken) &&
    hasText(whatsappConfig?.appSecret)
  ) {
    const result = await probeWhatsApp(
      whatsappConfig.phoneNumberId,
      whatsappConfig.accessToken,
      resolvedTimeout,
    );
    appendDeepCheck(checks, {
      id: "whatsapp-api",
      name: "WhatsApp API",
      status: result.status,
      detail: result.detail,
      latencyMs: result.latencyMs,
      failureReason: result.failureReason,
      probe: result.probe,
    });
  } else if (Boolean(cfg.channels?.whatsapp)) {
    appendDeepCheck(checks, {
      id: "whatsapp-api",
      name: "WhatsApp API",
      status: "warn",
      detail: "WhatsApp config is incomplete (phoneNumberId, verifyToken, appSecret, and accessToken required).",
      failureReason: "config-incomplete",
      probe: skippedProbe("internal", resolvedTimeout, "whatsapp-api", "GET", "config-incomplete"),
    });
  } else {
    appendDeepCheck(checks, {
      id: "whatsapp-api",
      name: "WhatsApp API",
      status: "off",
      detail: "WhatsApp is not configured.",
      failureReason: "not-configured",
      probe: skippedProbe("internal", resolvedTimeout, "whatsapp-api", "GET", "not-configured"),
    });
  }

  const gmail = cfg.gmail;
  if (gmail?.enabled && hasText(gmail.auth?.user) && hasText(gmail.auth?.pass)) {
    if (!hasText(gmail.imap?.host) && !hasText(gmail.smtp?.host)) {
      appendDeepCheck(checks, {
        id: "gmail-probe",
        name: "Gmail",
        status: "warn",
        detail: "Gmail credentials are set but host configuration is incomplete.",
        failureReason: "config-incomplete",
        probe: skippedProbe("internal", resolvedTimeout, "gmail", "TCP", "config-incomplete"),
      });
    } else {
      if (gmail.imap?.host && gmail.imap.port) {
        const probe = await probeTcp(gmail.imap.host, gmail.imap.port, resolvedTimeout);
        appendDeepCheck(checks, {
          id: "gmail-imap",
          name: "Gmail IMAP",
          status: probe.status,
          detail: probe.detail,
          latencyMs: probe.latencyMs,
          failureReason: probe.failureReason,
          probe: probe.probe,
        });
      } else {
        appendDeepCheck(checks, {
          id: "gmail-imap",
          name: "Gmail IMAP",
          status: "warn",
          detail: "Gmail IMAP host/port not configured.",
          failureReason: "config-incomplete",
          probe: skippedProbe("internal", resolvedTimeout, "gmail-imap", "TCP", "config-incomplete"),
        });
      }

      if (gmail.smtp?.host && gmail.smtp.port) {
        const probe = await probeTcp(gmail.smtp.host, gmail.smtp.port, resolvedTimeout);
        appendDeepCheck(checks, {
          id: "gmail-smtp",
          name: "Gmail SMTP",
          status: probe.status,
          detail: probe.detail,
          latencyMs: probe.latencyMs,
          failureReason: probe.failureReason,
          probe: probe.probe,
        });
      } else {
        appendDeepCheck(checks, {
          id: "gmail-smtp",
          name: "Gmail SMTP",
          status: "warn",
          detail: "Gmail SMTP host/port not configured.",
          failureReason: "config-incomplete",
          probe: skippedProbe("internal", resolvedTimeout, "gmail-smtp", "TCP", "config-incomplete"),
        });
      }
    }
  } else if (gmail?.enabled) {
    appendDeepCheck(checks, {
      id: "gmail-probe",
      name: "Gmail",
      status: "warn",
      detail: "Gmail is enabled but auth settings are incomplete.",
      failureReason: "config-incomplete",
      probe: skippedProbe("internal", resolvedTimeout, "gmail", "TCP", "config-incomplete"),
    });
  } else {
    appendDeepCheck(checks, {
      id: "gmail-probe",
      name: "Gmail",
      status: "off",
      detail: "Gmail is disabled.",
      failureReason: "disabled",
      probe: skippedProbe("internal", resolvedTimeout, "gmail", "TCP", "disabled"),
    });
  }

  const lettermint = cfg.lettermint;
  if (lettermint?.enabled && hasText(lettermint?.apiToken) && hasText(lettermint?.apiBaseUrl)) {
    const apiUrl = lettermint.apiBaseUrl.trim();
    const endpoint = resolveHostPortFromUrl(apiUrl, 443);
    if (endpoint) {
      const probe = await probeTcp(endpoint.host, endpoint.port, resolvedTimeout);
      appendDeepCheck(checks, {
        id: "lettermint-api",
        name: "Lettermint API",
        status: probe.status,
        detail: probe.detail,
        latencyMs: probe.latencyMs,
        failureReason: probe.failureReason,
        probe: probe.probe,
      });
    } else {
      appendDeepCheck(checks, {
        id: "lettermint-api",
        name: "Lettermint API",
        status: "warn",
        detail: `Lettermint apiBaseUrl is invalid: ${apiUrl}`,
        failureReason: "invalid-url",
        probe: skippedProbe("internal", resolvedTimeout, "lettermint-api", "TCP", "invalid-url"),
      });
    }
  } else if (lettermint?.enabled) {
    appendDeepCheck(checks, {
      id: "lettermint-api",
      name: "Lettermint API",
      status: "warn",
      detail: "Lettermint is enabled but apiToken or apiBaseUrl is missing.",
      failureReason: "config-incomplete",
      probe: skippedProbe("internal", resolvedTimeout, "lettermint-api", "TCP", "config-incomplete"),
    });
  } else {
    appendDeepCheck(checks, {
      id: "lettermint-api",
      name: "Lettermint API",
      status: "off",
      detail: "Lettermint is disabled.",
      failureReason: "disabled",
      probe: skippedProbe("internal", resolvedTimeout, "lettermint-api", "TCP", "disabled"),
    });
  }

  return checks;
}

async function probeTelegramBot(token: string, timeoutMs: number): Promise<DeepProbeResult> {
  const start = Date.now();
  const url = `https://api.telegram.org/bot${token}/getMe`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      return {
        status: "warn",
        detail: `Telegram API returned ${response.status} ${response.statusText}`,
        latencyMs,
        failureReason: "http-status",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: url,
          method: "GET",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "http-status",
        },
      };
    }

    const payload = (await response.json().catch(() => null)) as
      | { ok?: unknown; result?: { username?: unknown } | null }
      | null;
    if (!payload || payload.ok !== true) {
      return {
        status: "warn",
        detail: "Telegram API response shape is unexpected",
        latencyMs,
        failureReason: "invalid-response",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: url,
          method: "GET",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "invalid-response",
        },
      };
    }

    const username = typeof payload.result === "object" && payload.result !== null && typeof payload.result.username === "string"
      ? payload.result.username
      : undefined;
    return {
      status: "ok",
      detail: username ? `Telegram bot auth OK (${username}).` : "Telegram bot auth OK.",
      latencyMs,
      probe: {
        attempted: true,
        success: true,
        transport: "https",
        timeoutMs,
        endpoint: url,
        method: "GET",
        responseStatus: response.status,
        responseStatusText: response.statusText,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        status: "warn",
        detail: `Telegram probe timed out after ${timeoutMs}ms`,
        latencyMs,
        failureReason: "timeout",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: url,
          method: "GET",
          failureReason: "timeout",
          error: { name: err.name, message: err.message },
        },
      };
    }
    return {
      status: "warn",
      detail: `Telegram probe failed: ${parseErrorMessage(err)}`,
      latencyMs,
      failureReason: "network-error",
      probe: {
        attempted: true,
        success: false,
        transport: "https",
        timeoutMs,
        endpoint: url,
        method: "GET",
        failureReason: "network-error",
        error: {
          name: err instanceof Error ? err.name : undefined,
          message: parseErrorMessage(err),
        },
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeTelegramWebhook(url: string, secretToken: string, timeoutMs: number): Promise<DeepProbeResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const payload = JSON.stringify({ update_id: 1 });
  const headers = {
    "Content-Type": "application/json",
    "X-Telegram-Bot-Api-Secret-Token": secretToken,
  };
  const invalidToken = `${secretToken}-invalid`;

  const readBodySnippet = async (res: Response): Promise<string> => {
    try {
      return (await res.text()).slice(0, 200);
    } catch {
      return "";
    }
  };

  try {
    const goodResponse = await fetch(url, {
      method: "POST",
      headers,
      body: payload,
      signal: controller.signal,
    });
    if (goodResponse.status !== 200) {
      const snippet = await readBodySnippet(goodResponse);
      return {
        status: "warn",
        detail: `Telegram webhook probe failed: expected 200 with valid secret token, got ${goodResponse.status}. ${
          snippet ? `Body: ${snippet}` : ""
        }`.trim(),
        latencyMs: Date.now() - start,
        failureReason: "unexpected-status",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: url,
          method: "POST",
          responseStatus: goodResponse.status,
          responseStatusText: goodResponse.statusText,
          failureReason: "unexpected-status",
        },
      };
    }

    const badResponse = await fetch(url, {
      method: "POST",
      headers: {
        ...headers,
        "X-Telegram-Bot-Api-Secret-Token": invalidToken,
      },
      body: payload,
      signal: controller.signal,
    });
    if (badResponse.status !== 401) {
      const snippet = await readBodySnippet(badResponse);
      return {
        status: "warn",
        detail: `Telegram webhook probe failed: invalid token was not rejected (status ${badResponse.status}). ${
          snippet ? `Body: ${snippet}` : ""
        }`.trim(),
        latencyMs: Date.now() - start,
        failureReason: "signature-not-enforced",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: url,
          method: "POST",
          responseStatus: badResponse.status,
          responseStatusText: badResponse.statusText,
          failureReason: "signature-not-enforced",
        },
      };
    }

    return {
      status: "ok",
      detail: "Telegram webhook probe passed and signature enforcement is working.",
      latencyMs: Date.now() - start,
      probe: {
        attempted: true,
        success: true,
        transport: "https",
        timeoutMs,
        endpoint: url,
        method: "POST",
        responseStatus: badResponse.status,
        responseStatusText: badResponse.statusText,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        status: "warn",
        detail: `Telegram webhook probe timed out after ${timeoutMs}ms`,
        latencyMs,
        failureReason: "timeout",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: url,
          method: "POST",
          failureReason: "timeout",
          error: { name: err.name, message: err.message },
        },
      };
    }
    return {
      status: "warn",
      detail: `Telegram webhook probe failed: ${parseErrorMessage(err)}`,
      latencyMs,
      failureReason: "network-error",
      probe: {
        attempted: true,
        success: false,
        transport: "https",
        timeoutMs,
        endpoint: url,
        method: "POST",
        failureReason: "network-error",
        error: {
          name: err instanceof Error ? err.name : undefined,
          message: parseErrorMessage(err),
        },
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeDiscordUser(token: string, timeoutMs: number): Promise<DeepProbeResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bot ${token}` },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      return {
        status: "warn",
        detail: `Discord API returned ${response.status} ${response.statusText}`,
        latencyMs,
        failureReason: "http-status",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: "https://discord.com/api/v10/users/@me",
          method: "GET",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "http-status",
        },
      };
    }

    const payload = (await response.json().catch(() => null)) as { username?: unknown } | null;
    if (!payload || typeof payload.username !== "string") {
      return {
        status: "warn",
        detail: "Discord API response shape is unexpected",
        latencyMs,
        failureReason: "invalid-response",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: "https://discord.com/api/v10/users/@me",
          method: "GET",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "invalid-response",
        },
      };
    }

    return {
      status: "ok",
      detail: `Discord auth OK (${payload.username}).`,
      latencyMs,
      probe: {
        attempted: true,
        success: true,
        transport: "https",
        timeoutMs,
        endpoint: "https://discord.com/api/v10/users/@me",
        method: "GET",
        responseStatus: response.status,
        responseStatusText: response.statusText,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        status: "warn",
        detail: `Discord probe timed out after ${timeoutMs}ms`,
        latencyMs,
        failureReason: "timeout",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint: "https://discord.com/api/v10/users/@me",
          method: "GET",
          failureReason: "timeout",
          error: { name: err.name, message: err.message },
        },
      };
    }
    return {
      status: "warn",
      detail: `Discord probe failed: ${parseErrorMessage(err)}`,
      latencyMs,
      failureReason: "network-error",
      probe: {
        attempted: true,
        success: false,
        transport: "https",
        timeoutMs,
        endpoint: "https://discord.com/api/v10/users/@me",
        method: "GET",
        failureReason: "network-error",
        error: {
          name: err instanceof Error ? err.name : undefined,
          message: parseErrorMessage(err),
        },
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeSlackAuth(token: string, timeoutMs: number): Promise<DeepProbeResult> {
  const start = Date.now();
  const endpoint = "https://slack.com/api/auth.test";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "pretty=1",
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    const payload = (await response.json().catch(() => null)) as
      | { ok?: unknown; error?: unknown; user?: unknown; team?: unknown }
      | null;

    if (!response.ok) {
      return {
        status: "warn",
        detail: `Slack API returned ${response.status} ${response.statusText}`,
        latencyMs,
        failureReason: "http-status",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint,
          method: "POST",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "http-status",
        },
      };
    }

    if (!payload || payload.ok !== true) {
      const reason = typeof payload?.error === "string" ? payload.error : "invalid-response";
      return {
        status: "warn",
        detail: `Slack auth check failed: ${reason}`,
        latencyMs,
        failureReason: "invalid-response",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint,
          method: "POST",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "invalid-response",
        },
      };
    }

    const user = typeof payload.user === "string" ? payload.user : undefined;
    const team = typeof payload.team === "string" ? payload.team : undefined;
    return {
      status: "ok",
      detail: `Slack auth OK${team ? ` (${team}` : ""}${user ? `${team ? ", " : " ("}${user}` : ""}${team || user ? ")" : ""}.`,
      latencyMs,
      probe: {
        attempted: true,
        success: true,
        transport: "https",
        timeoutMs,
        endpoint,
        method: "POST",
        responseStatus: response.status,
        responseStatusText: response.statusText,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        status: "warn",
        detail: `Slack probe timed out after ${timeoutMs}ms`,
        latencyMs,
        failureReason: "timeout",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint,
          method: "POST",
          failureReason: "timeout",
          error: { name: err.name, message: err.message },
        },
      };
    }
    return {
      status: "warn",
      detail: `Slack probe failed: ${parseErrorMessage(err)}`,
      latencyMs,
      failureReason: "network-error",
      probe: {
        attempted: true,
        success: false,
        transport: "https",
        timeoutMs,
        endpoint,
        method: "POST",
        failureReason: "network-error",
        error: {
          name: err instanceof Error ? err.name : undefined,
          message: parseErrorMessage(err),
        },
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeWhatsApp(phoneNumberId: string, accessToken: string, timeoutMs: number): Promise<DeepProbeResult> {
  const start = Date.now();
  const endpoint = `https://graph.facebook.com/v22.0/${encodeURIComponent(phoneNumberId)}`;
  const url = new URL(endpoint);
  url.searchParams.set("access_token", accessToken);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url.toString(), { signal: controller.signal });
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return {
        status: "warn",
        detail: `WhatsApp probe returned ${response.status} ${response.statusText} ${body ? `(${body.slice(0, 140)})` : ""}`.trim(),
        latencyMs,
        failureReason: "http-status",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint,
          method: "GET",
          responseStatus: response.status,
          responseStatusText: response.statusText,
          failureReason: "http-status",
        },
      };
    }

    return {
      status: "ok",
      detail: "WhatsApp endpoint authenticated.",
      latencyMs,
      probe: {
        attempted: true,
        success: true,
        transport: "https",
        timeoutMs,
        endpoint,
        method: "GET",
        responseStatus: response.status,
        responseStatusText: response.statusText,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        status: "warn",
        detail: `WhatsApp probe timed out after ${timeoutMs}ms`,
        latencyMs,
        failureReason: "timeout",
        probe: {
          attempted: true,
          success: false,
          transport: "https",
          timeoutMs,
          endpoint,
          method: "GET",
          failureReason: "timeout",
          error: { name: err.name, message: err.message },
        },
      };
    }
    return {
      status: "warn",
      detail: `WhatsApp probe failed: ${parseErrorMessage(err)}`,
      latencyMs,
      failureReason: "network-error",
      probe: {
        attempted: true,
        success: false,
        transport: "https",
        timeoutMs,
        endpoint,
        method: "GET",
        failureReason: "network-error",
        error: {
          name: err instanceof Error ? err.name : undefined,
          message: parseErrorMessage(err),
        },
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeTcp(host: string, port: number, timeoutMs: number): Promise<DeepProbeResult> {
  const started = Date.now();
  const endpoint = `${host}:${port}`;

  return await new Promise<DeepProbeResult>((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (status: "ok" | "warn", detail: string, failureReason?: string, error?: string) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({
        status,
        detail,
        latencyMs: Date.now() - started,
        failureReason,
        probe: {
          attempted: true,
          success: status === "ok",
          transport: "tcp",
          timeoutMs,
          endpoint,
          method: "CONNECT",
          failureReason,
          ...(error ? { error: { message: error } } : {}),
        },
      });
    };

    const timer = setTimeout(() => {
      if (done) return;
      finish("warn", `TCP probe timed out after ${timeoutMs}ms`, "timeout");
    }, timeoutMs);

    socket.once("error", (err) => {
      clearTimeout(timer);
      finish("warn", parseErrorMessage(err), "socket-error", parseErrorMessage(err));
    });

    socket.once("connect", () => {
      clearTimeout(timer);
      finish("ok", "TCP connection succeeded.");
    });

    socket.connect({ host, port });
  });
}

function appendUnique(entries: string[], entry: string, seen: Set<string>): void {
  if (seen.has(entry)) return;
  seen.add(entry);
  entries.push(entry);
}

function summarizePathMode(mode: number): {
  worldWritable: boolean;
  worldReadable: boolean;
  groupWritable: boolean;
  groupReadable: boolean;
} {
  const groupReadable = (mode & 0o040) !== 0;
  const groupWritable = (mode & 0o020) !== 0;
  const worldReadable = (mode & 0o004) !== 0;
  const worldWritable = (mode & 0o002) !== 0;
  return { worldWritable, worldReadable, groupWritable, groupReadable };
}

type DiagnosticReportInput = {
  health: HealthCheckReport;
  capability: CapabilityReport;
  security: SecurityAuditReport;
};

function buildDoctorRemediationPlan(health: HealthCheckReport, security: SecurityAuditReport): DoctorRemediationPlan {
  const steps: DoctorRemediationStep[] = [];
  const seen = new Set<string>();

  const pushStep = (step: DoctorRemediationStep): void => {
    if (seen.has(step.id)) return;
    seen.add(step.id);
    steps.push(step);
  };

  for (const channel of health.channelDiagnostics ?? []) {
    if (channel.risk === "none" || channel.risk === "low") continue;
    const priority: RemediationPriority = channel.risk === "high" ? "high" : "medium";
    pushStep({
      id: `health.channel.${channel.id}`,
      source: "health",
      priority,
      title: `${channel.name} channel needs remediation`,
      reason: channel.summary,
      actions: channel.remediationHints.length > 0
        ? channel.remediationHints
        : ["Review channel credentials and safety settings, then rerun `openwolf health --deep`."],
    });
  }

  if (health.memory.remediationHint?.trim()) {
    pushStep({
      id: "memory.backend",
      source: "memory",
      priority: "medium",
      title: "Memory backend degraded",
      reason: health.memory.remediationHint,
      actions: [health.memory.remediationHint],
    });
  }

  for (const finding of security.findings) {
    if (!finding.recommendation?.trim()) continue;
    const priority: RemediationPriority = finding.severity === "critical"
      ? "high"
      : finding.severity === "warn"
        ? "medium"
        : "low";
    pushStep({
      id: `security.${finding.id}`,
      source: "security",
      priority,
      title: finding.title,
      reason: finding.detail,
      actions: [finding.recommendation.trim()],
    });
  }

  return {
    status: steps.length > 0 ? "action-required" : "none",
    steps,
  };
}

function makeDoctorReport({ health, capability, security }: DiagnosticReportInput): DoctorDiagnosticReport {
  const requestedVersion = health.compatibility.requestedVersion;
  const compatibility = describeDiagnosticSchemaCompatibility(requestedVersion);
  const generatedAt = new Date().toISOString();
  const remediation = buildDoctorRemediationPlan(health, security);

  return {
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
    generatedAt,
    health: {
      ...health,
      generatedAt,
      compatibility,
      schemaVersion: compatibility.resolvedVersion,
      generatedBy: DIAGNOSTIC_GENERATED_BY,
    },
    capability: {
      ...capability,
      generatedAt,
      compatibility,
      schemaVersion: compatibility.resolvedVersion,
      generatedBy: DIAGNOSTIC_GENERATED_BY,
    },
    security: {
      ...security,
      generatedAt,
      compatibility,
      schemaVersion: compatibility.resolvedVersion,
      generatedBy: DIAGNOSTIC_GENERATED_BY,
    },
    remediation: compatibility.resolvedVersion >= 2 ? remediation : undefined,
  };
}

function withSafeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function applyProfileFixes(
  cfg: OpenWolfConfig,
  rawConfig: Record<string, unknown>,
  fixed: string[],
  skipped: string[],
  seen: Set<string>,
): boolean {
  let changed = false;

  const profilesNode = isPlainObject(rawConfig.profiles) ? rawConfig.profiles : null;
  const profileItems = isPlainObject(profilesNode?.items) ? (profilesNode.items as Record<string, unknown>) : null;
  if (!profileItems) {
    skipped.push("profiles missing or invalid; skipping profile hardening fixes.");
    return false;
  }

  for (const [profileId, profile] of Object.entries(cfg.profiles.items)) {
    const rawProfile = isPlainObject(profileItems[profileId]) ? (profileItems[profileId] as Record<string, unknown>) : null;
    if (!rawProfile) {
      skipped.push(`Profile "${profileId}" is missing in config file; skipping hardening.`);
      continue;
    }

    const tools = isPlainObject(rawProfile.tools) ? (rawProfile.tools as Record<string, unknown>) : null;
    const bashPolicy = isPlainObject(rawProfile.bashPolicy) ? (rawProfile.bashPolicy as Record<string, unknown>) : null;

    if (profile.tools.bash && profile.bashPolicy.allowDangerous) {
      if (!bashPolicy) {
        skipped.push(`Profile "${profileId}" missing bashPolicy; skipping dangerous-bash hardening.`);
      } else if (bashPolicy.allowDangerous === true) {
        bashPolicy.allowDangerous = false;
        appendUnique(fixed, `profiles.${profileId}.bashPolicy.allowDangerous=false`, seen);
        changed = true;
      }
    }

    if (profile.tools.write === true && tools && tools.read !== true) {
      tools.read = true;
      appendUnique(fixed, `profiles.${profileId}.tools.read=true`, seen);
      changed = true;
    }
  }

  const needsRateLimit = !cfg.rateLimit?.perUser && !cfg.rateLimit?.perChannel;
  if (needsRateLimit) {
    const rawRateLimit = isPlainObject(rawConfig.rateLimit) ? (rawConfig.rateLimit as Record<string, unknown>) : null;
    if (!rawRateLimit) {
      rawConfig.rateLimit = { ...FIXED_RATE_LIMIT };
      appendUnique(fixed, "Added default rateLimit.perUser (60 req/min).", seen);
      return true;
    }

    const hasPerChannelLimits =
      isPlainObject(rawRateLimit.perChannel) && Object.keys(rawRateLimit.perChannel as Record<string, unknown>).length > 0;
    if (!rawRateLimit.perUser && !hasPerChannelLimits) {
      rawRateLimit.perUser = { ...(FIXED_RATE_LIMIT.perUser as Record<string, unknown>) };
      appendUnique(fixed, "Added default rateLimit.perUser (60 req/min).", seen);
      changed = true;
    }
  }

  return changed;
}

function applyProfileFixesToConfig(
  cfg: OpenWolfConfig,
  fixed: string[],
  seen: Set<string>,
): boolean {
  let changed = false;
  for (const [profileId, profile] of Object.entries(cfg.profiles.items)) {
    if (profile.tools.bash && profile.bashPolicy.allowDangerous) {
      profile.bashPolicy.allowDangerous = false;
      appendUnique(fixed, `profiles.${profileId}.bashPolicy.allowDangerous=false`, seen);
      changed = true;
    }

    if (profile.tools.write && !profile.tools.read) {
      profile.tools.read = true;
      appendUnique(fixed, `profiles.${profileId}.tools.read=true`, seen);
      changed = true;
    }
  }

  const needsRateLimit =
    !cfg.rateLimit?.perUser && (!cfg.rateLimit?.perChannel || Object.keys(cfg.rateLimit.perChannel).length === 0);
  if (needsRateLimit) {
    const perChannel = cfg.rateLimit?.perChannel;
    if (!perChannel || Object.keys(perChannel).length === 0) {
      cfg.rateLimit = {
        ...(cfg.rateLimit ?? {}),
        perUser: { maxRequests: 60, windowMs: 60_000 },
      };
      appendUnique(fixed, "Added default rateLimit.perUser (60 req/min).", seen);
      changed = true;
    }
  }

  return changed;
}

function ensureObjectNode(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const existing = parent[key];
  if (isPlainObject(existing)) {
    return existing as Record<string, unknown>;
  }
  const next: Record<string, unknown> = {};
  parent[key] = next;
  return next;
}

function applyControlServerFixes(
  cfg: OpenWolfConfig,
  repairedCfg: OpenWolfConfig,
  rawConfig: Record<string, unknown>,
  fixed: string[],
  seen: Set<string>,
): boolean {
  const controlCfg = cfg.controlServer;
  if (!controlCfg?.enabled) {
    return false;
  }

  const snapshot = resolveControlSecuritySnapshot(cfg);
  const rawControl = ensureObjectNode(rawConfig, "controlServer");
  const mutableControlCfg = repairedCfg.controlServer ?? (repairedCfg.controlServer = {});
  let changed = false;

  if (snapshot.remotelyExposed) {
    rawControl.host = CONTROL_LOOPBACK_HOST;
    mutableControlCfg.host = CONTROL_LOOPBACK_HOST;
    appendUnique(fixed, `controlServer.host="${CONTROL_LOOPBACK_HOST}"`, seen);
    changed = true;
  }

  if (snapshot.legacyQueryTokenAuthEnabled) {
    rawControl.allowLegacyDashboardQueryToken = false;
    mutableControlCfg.allowLegacyDashboardQueryToken = false;
    appendUnique(fixed, "controlServer.allowLegacyDashboardQueryToken=false", seen);
    changed = true;
  }

  if (!snapshot.securityHeadersEnabled) {
    rawControl.securityHeaders = true;
    mutableControlCfg.securityHeaders = true;
    appendUnique(fixed, "controlServer.securityHeaders=true", seen);
    changed = true;
  }

  if (snapshot.tokensReused) {
    const seed = [
      cfg.configHash ?? "",
      cfg.workspaceRoot ?? "",
      snapshot.writeTokenEffective ?? "",
      snapshot.readTokenEffective ?? "",
    ].join(":");
    const replacementReadToken = deriveDeterministicControlToken(seed || "openwolf", "read");
    rawControl.readToken = replacementReadToken;
    mutableControlCfg.readToken = replacementReadToken;
    appendUnique(fixed, "controlServer.readToken=<rotated deterministic value>", seen);
    changed = true;
  }

  if (mutableControlCfg.dashboardSessionTtlSec === undefined) {
    rawControl.dashboardSessionTtlSec = DEFAULT_DASHBOARD_SESSION_TTL_SEC;
    mutableControlCfg.dashboardSessionTtlSec = DEFAULT_DASHBOARD_SESSION_TTL_SEC;
    appendUnique(
      fixed,
      `controlServer.dashboardSessionTtlSec=${DEFAULT_DASHBOARD_SESSION_TTL_SEC}`,
      seen,
    );
    changed = true;
  }

  return changed;
}

async function applyFilesystemFixes(
  cfg: OpenWolfConfig,
  configPath: string,
  fixed: string[],
  skipped: string[],
  errors: string[],
): Promise<boolean> {
  let changed = false;

  if (process.platform === "win32") {
    skipped.push("Filesystem permission hardening is skipped on Windows.");
    return false;
  }

  const cfgState = await inspectPath(configPath);
  if (!cfgState.exists) {
    skipped.push(`Config file not found, cannot harden permissions: ${configPath}`);
    return false;
  }

  if (cfgState.isSymlink) {
    skipped.push(`Config path is a symlink, skipping chmod on ${configPath}`);
  } else if (cfgState.worldWritable || cfgState.worldReadable || cfgState.groupWritable || cfgState.groupReadable) {
    try {
      await fs.chmod(configPath, SECURE_CONFIG_MODE);
      fixed.push(`chmod 600 "${configPath}"`);
      changed = true;
    } catch (err) {
      errors.push(`Failed to chmod config file ${configPath}: ${parseErrorMessage(err)}`);
    }
  }

  const workspacePath = path.resolve(cfg.workspaceRoot);
  const wsState = await inspectPath(workspacePath);
  if (!wsState.exists) {
    skipped.push(`Workspace root does not exist yet: ${workspacePath}`);
    return changed;
  }

  if (wsState.isSymlink) {
    skipped.push(`Workspace is a symlink, skipping chmod on ${workspacePath}`);
    return changed;
  }

  if (!wsState.isDirectory) {
    skipped.push(`Workspace path is not a directory: ${workspacePath}`);
    return changed;
  }

  if (wsState.worldWritable || wsState.worldReadable || wsState.groupWritable || wsState.groupReadable) {
    try {
      await fs.chmod(workspacePath, SECURE_WORKSPACE_MODE);
      fixed.push(`chmod 700 "${workspacePath}"`);
      changed = true;
    } catch (err) {
      errors.push(`Failed to chmod workspace directory ${workspacePath}: ${parseErrorMessage(err)}`);
    }
  }

  return changed;
}

async function inspectPath(filePath: string): Promise<PathState> {
  try {
    const stat = await fs.lstat(filePath);
    const mode = typeof stat.mode === "number" ? stat.mode : null;
    const perms = mode === null ? null : summarizePathMode(mode);
    const readable = await fs.access(filePath, constants.R_OK).then(() => true).catch(() => false);
    const writable = await fs.access(filePath, constants.W_OK).then(() => true).catch(() => false);

    return {
      exists: true,
      readable,
      writable,
      isDirectory: stat.isDirectory(),
      isFile: stat.isFile(),
      isSymlink: stat.isSymbolicLink(),
      worldWritable: perms?.worldWritable ?? false,
      worldReadable: perms?.worldReadable ?? false,
      groupWritable: perms?.groupWritable ?? false,
      groupReadable: perms?.groupReadable ?? false,
    };
  } catch {
    return {
      exists: false,
      readable: false,
      writable: false,
      isDirectory: false,
      isFile: false,
      isSymlink: false,
      worldWritable: false,
      worldReadable: false,
      groupWritable: false,
      groupReadable: false,
    };
  }
}

function resolveChannelHealth(cfg: OpenWolfConfig): ChannelCapability[] {
  const channels: ChannelCapability[] = [];

  const telegramChecks: string[] = [];
  const telegramWarnings: string[] = [];
  const telegramEnabled = hasText(cfg.telegram?.token);
  telegramChecks.push(telegramEnabled ? "Telegram token configured" : "Telegram token missing");
  if (telegramEnabled) {
    if ((cfg.telegram?.allowUserIds ?? []).length === 0) {
      telegramWarnings.push("No allowUserIds configured; pairings will be required for new senders");
    }
  }
  channels.push({
    id: "telegram",
    name: "Telegram",
    enabled: telegramEnabled,
    checks: telegramChecks,
    warnings: telegramWarnings,
  });

  const discordChecks: string[] = [];
  const discordWarnings: string[] = [];
  const discordEnabled = Boolean(cfg.discord?.enabled);
  discordChecks.push(discordEnabled ? "discord.enabled=true" : "discord.enabled=false");
  if (discordEnabled) {
    discordChecks.push(hasText(cfg.discord?.token) ? "Discord token configured" : "Discord token missing");
    if (!hasText(cfg.discord?.token)) {
      discordWarnings.push("Discord token is required for startup");
    }
  }
  channels.push({
    id: "discord",
    name: "Discord",
    enabled: discordEnabled && hasText(cfg.discord?.token),
    checks: discordChecks,
    warnings: discordWarnings,
  });

  const slackChecks: string[] = [];
  const slackWarnings: string[] = [];
  const slackAccounts = resolveSlackAccounts(cfg, { strict: false });
  const slackEnabled = slackAccounts.length > 0;
  slackChecks.push(
    slackEnabled
      ? `providers.slack configured (${slackAccounts.length} account${slackAccounts.length === 1 ? "" : "s"})`
      : "providers.slack not configured",
  );
  if (cfg.providers?.slack && !slackEnabled) {
    slackWarnings.push("Slack provider is present but account credentials are incomplete.");
  }
  if (slackEnabled) {
    const hasAnyAllowList = slackAccounts.some(
      (entry) => (entry.account.allowUserIds?.length ?? 0) > 0 || (entry.account.allowChannelIds?.length ?? 0) > 0,
    );
    if (!hasAnyAllowList) {
      slackWarnings.push("No Slack allowUserIds/allowChannelIds set; rely on sender pairing and channel mention gating.");
    }
  }
  channels.push({
    id: "slack",
    name: "Slack",
    enabled: slackEnabled,
    checks: slackChecks,
    warnings: slackWarnings,
  });

  const gmailChecks: string[] = [];
  const gmailWarnings: string[] = [];
  const gmailEnabled = Boolean(cfg.gmail?.enabled);
  gmailChecks.push(gmailEnabled ? "gmail.enabled=true" : "gmail.enabled=false");
  if (gmailEnabled) {
    const authUser = hasText(cfg.gmail?.auth?.user);
    const authPass = hasText(cfg.gmail?.auth?.pass);
    const imapHost = hasText(cfg.gmail?.imap?.host);
    const smtpHost = hasText(cfg.gmail?.smtp?.host);
    gmailChecks.push(authUser ? "Gmail auth user set" : "Gmail auth user missing");
    gmailChecks.push(authPass ? "Gmail auth pass set" : "Gmail auth pass missing");
    gmailChecks.push(imapHost ? "IMAP host set" : "IMAP host missing");
    gmailChecks.push(smtpHost ? "SMTP host set" : "SMTP host missing");
    if (!authUser || !authPass || !imapHost || !smtpHost) {
      gmailWarnings.push("Gmail configuration is incomplete; this channel will fail at startup");
    }
  }
  channels.push({
    id: "gmail",
    name: "Gmail",
    enabled: gmailEnabled && hasText(cfg.gmail?.auth?.user) && hasText(cfg.gmail?.auth?.pass),
    checks: gmailChecks,
    warnings: gmailWarnings,
  });

  const whatsappChecks: string[] = [];
  const whatsappWarnings: string[] = [];
  const whatsappEnabled = Boolean(cfg.channels?.whatsapp);
  whatsappChecks.push(whatsappEnabled ? "channels.whatsapp configured" : "channels.whatsapp missing");
  if (whatsappEnabled) {
    const hasPhone = hasText(cfg.channels?.whatsapp?.phoneNumberId);
    const hasVerify = hasText(cfg.channels?.whatsapp?.verifyToken);
    const hasAppSecret = hasText(cfg.channels?.whatsapp?.appSecret);
    const hasToken = hasText(cfg.channels?.whatsapp?.accessToken);
    whatsappChecks.push(hasPhone ? "WhatsApp phoneNumberId set" : "WhatsApp phoneNumberId missing");
    whatsappChecks.push(hasVerify ? "WhatsApp verifyToken set" : "WhatsApp verifyToken missing");
    whatsappChecks.push(hasAppSecret ? "WhatsApp appSecret set" : "WhatsApp appSecret missing");
    whatsappChecks.push(hasToken ? "WhatsApp accessToken set" : "WhatsApp accessToken missing");
    if (!hasPhone || !hasVerify || !hasAppSecret || !hasToken) {
      whatsappWarnings.push("WhatsApp config is partial; webhook auth checks and messaging may fail");
    }
  }
  channels.push({
    id: "whatsapp",
    name: "WhatsApp",
    enabled: whatsappEnabled && hasText(cfg.channels?.whatsapp?.accessToken),
    checks: whatsappChecks,
    warnings: whatsappWarnings,
  });

  const lmChecks: string[] = [];
  const lmWarnings: string[] = [];
  const lmEnabled = Boolean(cfg.lettermint?.enabled);
  lmChecks.push(lmEnabled ? "lettermint.enabled=true" : "lettermint.enabled=false");
  if (lmEnabled) {
    const hasToken = hasText(cfg.lettermint?.apiToken);
    const hasFrom = hasText(cfg.lettermint?.fromAddress);
    lmChecks.push(hasToken ? "Lettermint apiToken set" : "Lettermint apiToken missing");
    lmChecks.push(hasFrom ? "Lettermint fromAddress set" : "Lettermint fromAddress missing");
    if (!hasToken || !hasFrom) {
      lmWarnings.push("Lettermint is enabled but incomplete");
    }
  }
  channels.push({
    id: "lettermint",
    name: "Lettermint",
    enabled: lmEnabled && hasText(cfg.lettermint?.apiToken),
    warnings: lmWarnings,
    checks: lmChecks,
  });

  const teams = cfg.channels?.teams;
  const teamsChecks: string[] = [];
  const teamsWarnings: string[] = [];
  const teamsEnabled = Boolean(teams?.enabled);
  teamsChecks.push(teamsEnabled ? "channels.teams enabled" : "channels.teams disabled");
  if (teamsEnabled) {
    const hasToken = hasText(teams?.botToken);
    const hasAppId = hasText(teams?.appId);
    const hasTenant = hasText(teams?.tenantId);
    const hasSecret = hasText(teams?.secret);
    teamsChecks.push(hasToken ? "Teams botToken set" : "Teams botToken missing");
    teamsChecks.push(hasAppId ? "Teams appId set" : "Teams appId missing");
    teamsChecks.push(hasTenant ? "Teams tenantId set" : "Teams tenantId missing");
    teamsChecks.push(hasSecret ? "Teams secret set" : "Teams secret missing");
    if (!hasToken || !hasAppId || !hasTenant || !hasSecret) {
      teamsWarnings.push("Teams config is incomplete; inbound and outbound features will be limited.");
    }
    const hasUserAllowList = (teams?.allowUserIds?.length ?? 0) > 0;
    const hasConversationAllowList = (teams?.allowConversationIds?.length ?? 0) > 0;
    if (!hasUserAllowList && !hasConversationAllowList) {
      if (teams?.requireMentionInChannels === false) {
        teamsWarnings.push(
          "No Teams allowUserIds/allowConversationIds set and requireMentionInChannels=false; inbound access control depends on tenant/app install scope only.",
        );
      } else {
        teamsWarnings.push(
          "No Teams allowUserIds/allowConversationIds set; channel access relies on mention gating and direct chat access relies on Teams app install scope.",
        );
      }
    }
    const privatePolicy = teams?.privateChannelPolicy ?? "unsupported";
    if (privatePolicy === "unsupported") {
      teamsWarnings.push("Teams private/shared channel conversations are explicitly unsupported by policy.");
    }
    if (privatePolicy === "block_all_channels") {
      teamsWarnings.push("Teams channel conversations are disabled by privateChannelPolicy=block_all_channels.");
    }
  }
  channels.push({
    id: "teams",
    name: "Microsoft Teams",
    enabled: teamsEnabled && hasText(teams?.botToken) && hasText(teams?.appId) && hasText(teams?.tenantId) && hasText(teams?.secret),
    checks: teamsChecks,
    warnings: teamsWarnings,
  });

  const telephonyChecks: string[] = [];
  const telephonyWarnings: string[] = [];
  const telephonyEnabled = cfg.telephony?.enabled === true;
  const telephonyProviders = cfg.telephony?.providers ?? [];
  telephonyChecks.push(telephonyEnabled ? "telephony.enabled=true" : "telephony.enabled=false");
  telephonyChecks.push(
    telephonyProviders.length > 0
      ? `telephony.providers configured (${telephonyProviders.length})`
      : "telephony.providers missing",
  );
  if (telephonyEnabled) {
    const requireVerifiedNumbers = cfg.telephony?.requireVerifiedNumbers !== false;
    telephonyChecks.push(
      requireVerifiedNumbers
        ? "telephony.requireVerifiedNumbers=true"
        : "telephony.requireVerifiedNumbers=false",
    );
    if (!requireVerifiedNumbers) {
      telephonyWarnings.push("Telephony verified-number enforcement is disabled.");
    }

    if (telephonyProviders.length === 0) {
      telephonyWarnings.push("Telephony is enabled but no providers are configured.");
    }

    for (const provider of telephonyProviders) {
      const authSet = hasText(provider.apiKey) || hasText(provider.apiKeyEnv);
      telephonyChecks.push(
        authSet
          ? `telephony provider ${provider.id} auth configured`
          : `telephony provider ${provider.id} auth missing`,
      );
      if (!authSet) {
        telephonyWarnings.push(
          `Telephony provider ${provider.id} has no apiKey/apiKeyEnv configured.`,
        );
      }

      try {
        const url = new URL(provider.baseUrl);
        if (url.protocol !== "https:" && url.protocol !== "http:") {
          telephonyWarnings.push(
            `Telephony provider ${provider.id} baseUrl must use http/https.`,
          );
        }
      } catch {
        telephonyWarnings.push(`Telephony provider ${provider.id} has invalid baseUrl.`);
      }

      const inbound = provider.inboundWebhook;
      if (inbound?.enabled) {
        const hasSecret = hasText(inbound.secret) || hasText(inbound.secretEnv);
        telephonyChecks.push(
          hasSecret
            ? `telephony provider ${provider.id} inbound webhook secret configured`
            : `telephony provider ${provider.id} inbound webhook secret missing`,
        );
        if (!hasSecret) {
          telephonyWarnings.push(
            `Telephony provider ${provider.id} inbound webhook is enabled without a secret/secretEnv.`,
          );
        }

        const triggerEvents = inbound.triggerEvents?.length
          ? inbound.triggerEvents
          : ["call.completed", "call.failed"];
        const knownEvents = new Set([
          "call.completed",
          "call.failed",
          "call.started",
          "call.ringing",
          "call.answered",
          "call.in_progress",
        ]);
        const unknown = triggerEvents.filter((event) => !knownEvents.has(event.trim()));
        if (unknown.length > 0) {
          telephonyWarnings.push(
            `Telephony provider ${provider.id} inbound webhook has unknown trigger events: ${unknown.join(", ")}.`,
          );
        }
      }
    }
  }
  channels.push({
    id: "telephony",
    name: "Telephony",
    enabled: telephonyEnabled && telephonyProviders.length > 0,
    checks: telephonyChecks,
    warnings: telephonyWarnings,
  });

  // v0.1 OSS surface is intentionally limited to Telegram + WhatsApp.
  return channels.filter((channel) => channel.id === "telegram" || channel.id === "whatsapp");
}

function buildHealthChannelDiagnostics(
  channels: Array<{
    id: string;
    name: string;
    status: ChannelStatus;
    checks: string[];
    warnings: string[];
  }>,
  deepChecks: HealthDeepCheck[],
): HealthChannelDiagnostic[] {
  return channels.map((channel) => {
    const probeIds = CHANNEL_PROBE_IDS[channel.id] ?? [];
    const probes = deepChecks.filter((check) => probeIds.includes(check.id));
    const probeWarnCount = probes.filter((probe) => probe.status === "warn").length;
    const warnings = [...channel.warnings];
    const failureReasons = probes
      .map((probe) => probe.failureReason)
      .filter((reason): reason is string => typeof reason === "string" && reason.length > 0);
    const warningCount = warnings.length + probeWarnCount;

    let risk: ChannelRisk = "none";
    if (channel.status === "off" && warningCount === 0) {
      risk = "none";
    } else if (warningCount === 0) {
      risk = "low";
    } else if (warningCount === 1) {
      risk = "medium";
    } else {
      risk = "high";
    }

    const remediationHints = warningCount > 0 || channel.status === "warn"
      ? [...(CHANNEL_REMEDIATION_HINTS[channel.id] ?? ["Review channel configuration and credentials."])]
      : [];

    const summary = channel.status === "off"
      ? `${channel.name} is disabled.`
      : warningCount > 0
        ? `${channel.name} has ${warningCount} warning signal(s).`
        : `${channel.name} is configured and passing checks.`;

    return {
      id: channel.id,
      name: channel.name,
      status: channel.status,
      risk,
      summary,
      checks: channel.checks,
      warnings,
      remediationHints,
      failureReasons,
      probes: probes.map((probe) => ({
        id: probe.id,
        status: probe.status,
        latencyMs: probe.latencyMs,
        failureReason: probe.failureReason,
        attempted: probe.probe?.attempted ?? false,
        success: probe.probe?.success ?? false,
      })),
    };
  });
}

function hasAnyEnabledIncomingChannel(cfg: OpenWolfConfig): boolean {
  return resolveChannelHealth(cfg).some((entry) => entry.enabled && entry.id !== "telephony");
}

function resolveDependency(name: string): { name: string; ok: boolean; path?: string } {
  try {
    const out = execSync(`command -v ${name}`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { name, ok: out.length > 0, path: out };
  } catch {
    return { name, ok: false };
  }
}

function buildCapabilityLists(profileId: string, cfg: OpenWolfConfig): { can: string[]; cannot: string[] } {
  const can: string[] = [];
  const cannot: string[] = [];

  const profileTools = getProfile(cfg, profileId).profile.tools;
  const enabledTools = ALL_TOOL_KEYS.filter((key) => Boolean(profileTools[key]));
  const disabledTools = ALL_TOOL_KEYS.filter((key) => !Boolean(profileTools[key]));

  can.push("Run single-shot prompts via `openwolf run <prompt>`.");
  can.push("Drive configured v0.1 channels in config: Telegram and WhatsApp.");
  can.push("Use file and search tools allowed by active profile.");
  can.push("Create/list sessions, agents, and teams, and schedule heartbeat checks.");
  if (enabledTools.includes("health_check")) {
    can.push("Use the `health_check` tool from agent prompts.");
  }

  if (cfg.telegram) {
    can.push("Start Telegram bot with `openwolf telegram`.");
  }
  if (cfg.channels?.whatsapp) {
    can.push("Start WhatsApp webhook with `openwolf whatsapp`.");
  }
  if (cfg.telephony?.enabled) {
    can.push("Use `openwolf call outbound|live|active|request-end|request-end-all|transcript-token` for telephony operations.");
  }
  cannot.push("No built-in web dashboard / gateway currently.");
  cannot.push("No official OAuth flow or social OAuth token management yet.");
  cannot.push("No message tracing/history UI beyond file logs.");
  cannot.push("No built-in plugin installer UI; skills are static in repo config.");
  if (disabledTools.includes("web_fetch")) {
    cannot.push("Web-fetch tool is disabled in the selected profile.");
  }
  if (
    !cfg.channels?.whatsapp
    && !cfg.telegram?.token
  ) {
    cannot.push("No inbound messaging channel configured if Telegram/WhatsApp are disabled.");
  }
  if (enabledTools.includes("openrouter_balance")) {
    can.push("Check provider balance with `openrouter_balance` tool when toolset is enabled.");
  }
  if (enabledTools.includes("sessions_spawn")) {
    can.push("Spawn detached subagent runs with `sessions_spawn`.");
  }
  if (enabledTools.includes("telephony")) {
    can.push("Use `phone_call_outbound`, `phone_call_live`, `phone_call_active`, `phone_call_request_end`, `phone_call_request_end_all`, and `phone_call_transcript_token`.");
    if (!cfg.telephony?.enabled) {
      cannot.push("Telephony tools are enabled in profile, but telephony.enabled is false in config.");
    }
  }

  return { can, cannot };
}

export function collectCapabilityReport(
  cfg: OpenWolfConfig,
  profileId?: string,
  options?: DiagnosticSchemaOptions,
): CapabilityReport {
  const requestedVersion = options?.schemaVersion ?? options?.schema;
  const compatibility = describeDiagnosticSchemaCompatibility(requestedVersion);
  const targetProfile = profileId?.trim() || cfg.profiles.default;
  const { profile } = getProfile(cfg, targetProfile);
  const enabledTools = ALL_TOOL_KEYS.filter((key) => Boolean(profile.tools[key])).sort();
  const disabledTools = ALL_TOOL_KEYS.filter((key) => !Boolean(profile.tools[key])).sort();
  const { can, cannot } = buildCapabilityLists(targetProfile, cfg);

  const channels = resolveChannelHealth(cfg).map((channel) => ({
    ...channel,
    checks: channel.checks,
    warnings: channel.warnings,
  }));

  return {
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
    generatedAt: new Date().toISOString(),
    profile: targetProfile,
    channels,
    tools: { enabled: enabledTools, disabled: disabledTools },
    memory: {
      backend: cfg.memory?.backend ?? "builtin",
      citations: cfg.memory?.citations ?? "auto",
      scopeDefault: cfg.memory?.scope?.default ?? "deny",
    },
    can,
    cannot,
  };
}

function alignReportCompatibility<T extends Partial<DiagnosticReportMeta> & { compatibility?: DiagnosticCompatibility }>(
  report: T,
  options?: DiagnosticSchemaOptions,
): DiagnosticReportMetaWithCompatibility & T {
  const requestedVersion = options?.schemaVersion ?? options?.schema;
  const compatibility = describeDiagnosticSchemaCompatibility(requestedVersion);
  return {
    ...report,
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
  } as DiagnosticReportMetaWithCompatibility & T;
}

export async function collectHealthReport(
  cfg: OpenWolfConfig,
  configPath: string,
  options: { deep?: boolean; timeoutMs?: unknown; schemaVersion?: unknown; schema?: unknown } = {},
): Promise<HealthCheckReport> {
  const compatibility = describeDiagnosticSchemaCompatibility(
    options.schemaVersion ?? options.schema,
  );
  const workspacePath = path.resolve(cfg.workspaceRoot);
  const logDir = cfg.daemon?.logDir
    ? path.resolve(cfg.daemon.logDir)
    : path.join(os.homedir(), ".openwolf", "logs");

  const workspaceState = await inspectPath(workspacePath);
  const configState = await inspectPath(configPath);
  const logState = await inspectPath(logDir);

  const channelHealth = resolveChannelHealth(cfg);
  const channels = channelHealth.map((channel) => ({
    id: channel.id,
    name: channel.name,
    status: (channel.enabled ? "ok" : channel.warnings.length > 0 ? "warn" : "off") as ChannelStatus,
    checks: channel.checks,
  }));

  const dependencyChecks = [
    resolveDependency("tmux"),
    resolveDependency("tail"),
  ];
  const deepChecksRaw = options.deep === true ? await collectDeepChecks(cfg, options.timeoutMs) : [];
  const deepChecks = compatibility.resolvedVersion >= 2
    ? deepChecksRaw
    : deepChecksRaw.map((entry) => ({
      id: entry.id,
      name: entry.name,
      status: entry.status,
      detail: entry.detail,
      latencyMs: entry.latencyMs,
    }));
  const channelDiagnostics = compatibility.resolvedVersion >= 2
    ? buildHealthChannelDiagnostics(
      channelHealth.map((entry) => ({
        id: entry.id,
        name: entry.name,
        status: (entry.enabled ? "ok" : entry.warnings.length > 0 ? "warn" : "off") as ChannelStatus,
        checks: entry.checks,
        warnings: entry.warnings,
      })),
      deepChecksRaw,
    )
    : undefined;
  const memoryManager = new MemoryManager(cfg, { channel: "cli", chatType: "direct" });
  const memoryStatus = await memoryManager.status();
  const controlPosture = buildControlPostureReport(resolveControlSecuritySnapshot(cfg));
  const otelRuntime = buildOtelRuntimeReport(resolveOtelRuntimeSnapshot(cfg));

  const summary: string[] = [];
  if (channels.some((c) => c.status === "warn")) {
    summary.push("Some configured channels have incomplete credentials or safety config.");
  }
  if (!workspaceState.exists) {
    summary.push("Workspace root does not exist yet; it will be created on demand.");
  }
  if (!logState.exists) {
    summary.push("Daemon log directory not present; create if running in daemon mode.");
  }
  if (!dependencyChecks.every((dep) => dep.ok)) {
    const names = dependencyChecks.filter((dep) => !dep.ok).map((dep) => dep.name).join(", ");
    summary.push(`Missing dependency(s): ${names}`);
  }
  if (deepChecksRaw.some((entry) => entry.status === "warn")) {
    summary.push("Some deep channel probes failed.");
  }
  if (memoryStatus.fallbackActive) {
    summary.push(`Memory backend fallback active (${memoryStatus.configuredBackend} -> ${memoryStatus.activeBackend}).`);
  }
  if (memoryStatus.qmdCommandAvailable === false) {
    summary.push(`QMD command unavailable (${memoryStatus.qmdCommand ?? "qmd"}).`);
  }
  if (!memoryStatus.readAllowed) {
    summary.push("Memory retrieval is denied by scope policy for direct-chat diagnostics.");
  }
  if (controlPosture.enabled && controlPosture.status === "warn") {
    summary.push("Control server posture has unresolved hardening gaps.");
  }

  const healthRisk = computeHealthRisk(summary, {
    deepWarns: deepChecksRaw.filter((entry) => entry.status === "warn").length,
    dependencyMissing: dependencyChecks.filter((dep) => !dep.ok).length,
    missingWorkspace: !workspaceState.exists,
    missingLogDir: !logState.exists,
  });
  const now = new Date().toISOString();
  return {
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
    generatedAt: now,
    status: healthRisk.status,
    riskScore: healthRisk.riskScore,
    lastChecked: now,
    daemon: {
      running: false,
      logDir,
    },
    workspace: {
      path: workspacePath,
      readable: workspaceState.readable,
      writable: workspaceState.writable,
      exists: workspaceState.exists,
      note: workspaceState.exists ? "workspace directory exists" : "workspace directory will be created on first run",
    },
    channels,
    channelDiagnostics,
    filesystem: {
      configPath: {
        path: configPath,
        exists: configState.exists,
        readable: configState.readable,
        writable: configState.writable,
        worldWritable: configState.worldWritable,
        groupWritable: configState.groupWritable,
        warnings: [],
      },
      logDir: {
        path: logDir,
        exists: logState.exists,
        readable: logState.readable,
        writable: logState.writable,
        warnings: [],
      },
      dependencies: dependencyChecks,
    },
    memory: {
      configuredBackend: memoryStatus.configuredBackend,
      activeBackend: memoryStatus.activeBackend,
      fallbackActive: memoryStatus.fallbackActive,
      fallbackReason: memoryStatus.fallbackReason,
      qmdCommand: memoryStatus.qmdCommand,
      qmdCommandAvailable: memoryStatus.qmdCommandAvailable,
      remediationHint: memoryStatus.remediationHint,
      readAllowedInDirectChat: memoryStatus.readAllowed,
      memoryRoot: memoryStatus.memoryRootDir,
      memoryPath: memoryStatus.memoryPath,
    },
    ...(compatibility.resolvedVersion >= 2
      ? {
        controlPosture,
        otelRuntime,
      }
      : {}),
    deepChecks,
    summary,
  };
}

export function collectDoctorReport(
  parts: DiagnosticReportInput,
  options?: DiagnosticSchemaOptions,
): DoctorDiagnosticReport {
  const compatibility = describeDiagnosticSchemaCompatibility(options?.schemaVersion ?? options?.schema);
  const now = new Date().toISOString();

  const health = {
    ...parts.health,
    generatedAt: now,
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
  };

  const capability = {
    ...parts.capability,
    generatedAt: now,
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
  };

  const security = {
    ...parts.security,
    generatedAt: now,
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
  };

  return makeDoctorReport({ health, capability, security });
}

export async function runSecurityAudit(
  cfg: OpenWolfConfig,
  options: { configPath: string; includeFilesystem?: boolean; schemaVersion?: unknown; schema?: unknown },
): Promise<SecurityAuditReport> {
  const findings: SecurityFinding[] = [];
  const includeFilesystem = options.includeFilesystem === true;
  const deepProbeChecks: SecurityAuditProbeCheck[] = [];

  const profileEntries = Object.entries(cfg.profiles.items);
  for (const [profileId, profile] of profileEntries) {
    if (profile.tools.bash && profile.bashPolicy.allowDangerous) {
      addFinding(findings, {
        id: "profile.bash.allowDangerous",
        severity: "critical",
        impact: "safe",
        title: `Profile "${profileId}" allows dangerous bash`,
        detail:
          "Profile has bash enabled and allowDangerous=true. This allows destructive commands when the profile is used.",
        recommendation: "Set profiles.<id>.bashPolicy.allowDangerous=false unless explicitly required.",
      });
    }

    if (profile.tools.write && !profile.tools.read) {
      addFinding(findings, {
        id: "profile.tools.write-without-read",
        severity: "warn",
        impact: "safe",
        title: `Profile "${profileId}" has write/edit but no read`,
        detail: "Write/edit actions are enabled without read capability, which is usually a policy mistake.",
        recommendation:
          "Either remove write/edit from the profile, or enable read so changes can be audited from the same channel.",
      });
    }
  }

  if (!cfg.senderPairing?.enabled) {
    addFinding(findings, {
        id: "pairing.disabled",
        severity: "warn",
        impact: "manual-review",
        title: "Sender pairing is disabled",
      detail:
        "Unknown senders are not gated by explicit approval when sender pairing is disabled on a multi-user bot.",
      recommendation: "Enable sender pairing unless all channels are trusted/private users.",
    });
  } else if (cfg.senderPairing?.requireApproval === false) {
    addFinding(findings, {
        id: "pairing.requireApproval.false",
        severity: "warn",
        impact: "manual-review",
        title: "Pairing approval is optional",
      detail: "Pairs can be added without explicit approval and still send through configured channels.",
      recommendation: "Keep requireApproval=true for stricter inbound checks.",
    });
  }

  const openGroupSurfaces = collectOpenGroupChannelSurfaces(cfg);
  const runtimeFsProfiles = collectRuntimeFsProfileIds(cfg);
  const weakSandbox = hasWeakSandboxPosture(cfg, runtimeFsProfiles);

  if (
    openGroupSurfaces.length > 0
    && (!cfg.senderPairing?.enabled || cfg.senderPairing.requireApproval === false)
  ) {
    addFinding(findings, {
      id: "security.trust_model.multi_user_heuristic",
      severity: "warn",
      impact: "manual-review",
      title: "Multi-user trust model appears weak for open-channel operation",
      detail:
        `Open channel surfaces were detected (${openGroupSurfaces.join(", ")}) while sender pairing policy is not strict (disabled or approval optional).`,
      recommendation:
        "Enable senderPairing with requireApproval=true and scope channel access with allowUserIds/allowRoleIds/allowChannelIds.",
    });
  }

  if (openGroupSurfaces.length > 0 && runtimeFsProfiles.length > 0 && weakSandbox) {
    addFinding(findings, {
      id: "security.exposure.open_groups_with_runtime_or_fs",
      severity: "warn",
      impact: "manual-review",
      title: "Open-group channel exposure combined with runtime/filesystem-capable profiles",
      detail:
        `Open channel surfaces (${openGroupSurfaces.join(", ")}) can route into runtime/fs-capable profiles (${runtimeFsProfiles.join(", ")}), and sandbox posture appears weak.`,
      recommendation:
        "Restrict open group ingress, require sender approval, and harden exec sandbox controls (approval allowlist + trusted executable roots).",
    });
  }

  const rateLimitConfigured = Boolean(cfg.rateLimit?.perUser || cfg.rateLimit?.perChannel);
  if (!rateLimitConfigured) {
    addFinding(findings, {
        id: "rateLimit.missing",
        severity: "warn",
        impact: "safe",
        title: "No rate limiting configured",
      detail: "Per-user/per-channel rate limits are not configured.",
      recommendation:
        "Add rateLimit.perUser and/or rateLimit.perChannel to protect against burst abuse and runaway loops.",
    });
  }

  const controlPosture = resolveControlSecuritySnapshot(cfg);
  if (controlPosture.enabled) {
    const readToken = controlPosture.readTokenEffective;
    const writeToken = controlPosture.writeTokenEffective;
    if (!readToken || !writeToken) {
      addFinding(findings, {
        id: "control.auth.missing",
        severity: "critical",
        impact: "safe",
        title: "Control server auth tokens are missing",
        detail: "controlServer.enabled=true but read/write auth tokens are not fully configured.",
        recommendation: "Set controlServer.readToken and controlServer.writeToken (or token) to strong random values.",
      });
    } else {
      const weakValues = new Set(["changeme", "change-me", "openwolf", "test", "dev", "password"]);
      if (weakValues.has(readToken.toLowerCase()) || weakValues.has(writeToken.toLowerCase())) {
        addFinding(findings, {
          id: "control.auth.weak",
          severity: "warn",
          impact: "manual-review",
          title: "Control server token appears weak",
          detail: "Configured controlServer token matches a known weak/default value.",
          recommendation: "Use long, random tokens for both read and write roles.",
        });
      }
    }

    if (controlPosture.remotelyExposed) {
      addFinding(findings, {
        id: "CONTROL_HOST_EXPOSED",
        severity: "warn",
        impact: "safe",
        title: "Control host is exposed beyond loopback",
        detail: `controlServer host resolves to "${controlPosture.host}", which is not loopback-only.`,
        recommendation: "Set controlServer.host to 127.0.0.1 unless remote control access is required.",
      });
    }

    if (controlPosture.legacyQueryTokenAuthEnabled) {
      addFinding(findings, {
        id: "LEGACY_QUERY_TOKEN_AUTH_ENABLED",
        severity: "warn",
        impact: "safe",
        title: "Legacy query-token auth is enabled",
        detail: "Control endpoints still allow token auth in URL query strings (`?token=`).",
        recommendation: "Set controlServer.allowLegacyDashboardQueryToken=false and use dashboard login + cookies or Authorization headers.",
      });
    }

    if (controlPosture.tokensReused) {
      addFinding(findings, {
        id: "CONTROL_TOKENS_REUSED",
        severity: "warn",
        impact: "safe",
        title: "Control read/write tokens are reused",
        detail: "Read and write control auth resolve to the same token value.",
        recommendation: "Use distinct values for controlServer.readToken and controlServer.writeToken.",
      });
    }

    if (!controlPosture.securityHeadersEnabled) {
      addFinding(findings, {
        id: "CONTROL_SECURITY_HEADERS_DISABLED",
        severity: "warn",
        impact: "safe",
        title: "Control security headers are disabled",
        detail: "Control API hardening headers are disabled.",
        recommendation: "Set controlServer.securityHeaders=true.",
      });
    }
  }

  if (cfg.inboundWebhook?.enabled) {
    if (!hasText(cfg.inboundWebhook.secret)) {
      addFinding(findings, {
        id: "inboundWebhook.secret.missing",
        severity: "warn",
        impact: "manual-review",
        title: "Inbound webhook secret is missing",
        detail: "inboundWebhook.enabled=true but no HMAC secret is configured.",
        recommendation: "Set inboundWebhook.secret and rotate it regularly.",
      });
    }

    const allowOverride =
      cfg.inboundWebhook.allowSessionKeyOverride === true
      || cfg.security?.webhooks?.allowSessionKeyOverride === true;
    const allowedPrefixes =
      cfg.inboundWebhook.allowedSessionKeyPrefixes
      ?? cfg.security?.webhooks?.allowedSessionKeyPrefixes
      ?? [];
    if (allowOverride && allowedPrefixes.length === 0) {
      addFinding(findings, {
        id: "inboundWebhook.sessionOverride.unscoped",
        severity: "warn",
        impact: "manual-review",
        title: "Inbound webhook sessionKey override is unscoped",
        detail: "Session key override is enabled but no allowedSessionKeyPrefixes are configured.",
        recommendation: "Set allowedSessionKeyPrefixes to restrict webhook-triggered session routing.",
      });
    }
  }

  if (cfg.telephony?.enabled) {
    if (cfg.telephony.requireVerifiedNumbers === false) {
      addFinding(findings, {
        id: "telephony.verifiedNumbers.disabled",
        severity: "warn",
        impact: "manual-review",
        title: "Telephony verified-number enforcement is disabled",
        detail:
          "telephony.enabled=true but telephony.requireVerifiedNumbers=false allows unverified inbound/outbound numbers.",
        recommendation: "Set telephony.requireVerifiedNumbers=true and use adminNumbers + approved sender pairing records.",
      });
    }

    const knownEvents = new Set([
      "call.completed",
      "call.failed",
      "call.started",
      "call.ringing",
      "call.answered",
      "call.in_progress",
    ]);
    for (const provider of cfg.telephony.providers ?? []) {
      const inbound = provider.inboundWebhook;
      if (!inbound?.enabled) continue;

      const hasSecret = hasText(inbound.secret) || hasText(inbound.secretEnv);
      if (!hasSecret) {
        addFinding(findings, {
          id: `telephony.${provider.id}.inboundWebhook.secret.missing`,
          severity: "warn",
          impact: "manual-review",
          title: "Telephony inbound webhook secret is missing",
          detail: `telephony.providers[${provider.id}].inboundWebhook.enabled=true but no secret or secretEnv is configured.`,
          recommendation: "Set inboundWebhook.secret (or secretEnv) and rotate it regularly.",
        });
      }

      const triggerEvents = inbound.triggerEvents?.length
        ? inbound.triggerEvents
        : ["call.completed", "call.failed"];
      const unknown = triggerEvents.filter((event) => !knownEvents.has(event.trim()));
      if (unknown.length > 0) {
        addFinding(findings, {
          id: `telephony.${provider.id}.inboundWebhook.triggerEvents.unknown`,
          severity: "warn",
          impact: "manual-review",
          title: "Telephony inbound webhook has unknown trigger events",
          detail: `Provider ${provider.id} configured unknown trigger events: ${unknown.join(", ")}.`,
          recommendation: "Use supported event names or remove unknown trigger entries.",
        });
      }
    }
  }

  const enabledSkills = Array.isArray(cfg.skills?.enabled)
    ? cfg.skills.enabled.filter((entry): entry is string => hasText(entry))
    : [];
  if (enabledSkills.length > 0) {
    const skillsRoot = cfg.skills?.root
      ? path.resolve(cfg.skills.root)
      : path.resolve(cfg.workspaceRoot, "skills");
    const rootState = await inspectPath(skillsRoot);
    if (!rootState.exists) {
      addFinding(findings, {
        id: "skills.root.missing",
        severity: "warn",
        impact: "safe",
        title: "Skills root path is missing",
        detail: `Configured skills root does not exist: ${skillsRoot}`,
        recommendation: "Create the skills root path or update skills.root to the correct location.",
      });
    } else if (!rootState.isDirectory) {
      addFinding(findings, {
        id: "skills.root.not-directory",
        severity: "warn",
        impact: "safe",
        title: "Skills root path is not a directory",
        detail: `Configured skills root points to a non-directory path: ${skillsRoot}`,
        recommendation: "Set skills.root to a directory containing skill folders.",
      });
    } else {
      for (const skillId of enabledSkills.slice(0, 25)) {
        const metadataPath = path.join(skillsRoot, skillId, "SKILL.md");
        const metadataState = await inspectPath(metadataPath);
        if (!metadataState.exists) {
          addFinding(findings, {
            id: `skills.${skillId}.metadata.missing`,
            severity: "info",
            impact: "manual-review",
            title: `Skill metadata missing for "${skillId}"`,
            detail: `Expected metadata file not found: ${metadataPath}`,
            recommendation: "Add SKILL.md metadata for the enabled skill or remove it from skills.enabled.",
          });
        }
      }
    }
  }

  const channels = resolveChannelHealth(cfg);
  const configuredIncoming = hasAnyEnabledIncomingChannel(cfg);
  if (configuredIncoming && !cfg.senderPairing?.enabled) {
    addFinding(findings, {
      id: "incoming.without-pairing",
      severity: "warn",
      impact: "manual-review",
      title: "Incoming channels enabled without sender pairing",
      detail:
        "At least one inbound channel is configured, but sender pairing can still be disabled.",
      recommendation: "Enable senderPairing and require explicit approval unless this is strictly private.",
    });
  }

  for (const channel of channels) {
    if (channel.id === "telegram" && channel.enabled && channel.warnings.length > 0) {
      addFinding(findings, {
        id: "channel.telegram.partial",
        severity: "warn",
        impact: "manual-review",
        title: "Telegram has incomplete allow list controls",
        detail: channel.warnings[0] ?? "No Telegram allowList configured.",
        recommendation:
          "Restrict allowUserIds or enable senderPairing.requireApproval with a process for approvals.",
      });
    }
    if (channel.id === "gmail" && channel.enabled && channel.warnings.length > 0) {
      addFinding(findings, {
        id: "channel.gmail.partial",
        severity: "warn",
        impact: "manual-review",
        title: "Gmail config is incomplete",
        detail: channel.warnings[0] ?? "Gmail settings are incomplete.",
        recommendation: "Provide complete IMAP/SMTP host+auth details before enabling gmail channel workflows.",
      });
    }
    if (channel.id === "slack" && channel.enabled && channel.warnings.length > 0) {
      addFinding(findings, {
        id: "channel.slack.partial",
        severity: "warn",
        impact: "manual-review",
        title: "Slack config is permissive or incomplete",
        detail: channel.warnings[0] ?? "Slack settings are incomplete.",
        recommendation:
          "Set providers.slack account credentials and apply allowUserIds/allowChannelIds or strict sender pairing.",
      });
    }
    if (channel.id === "whatsapp" && channel.enabled && channel.warnings.length > 0) {
      addFinding(findings, {
        id: "channel.whatsapp.partial",
        severity: "warn",
        impact: "manual-review",
        title: "WhatsApp config is incomplete",
        detail: channel.warnings[0] ?? "WhatsApp settings are incomplete.",
        recommendation:
          "Set phoneNumberId, verifyToken, appSecret, and accessToken together with webhook hardening.",
      });
    }
  }

  if (includeFilesystem) {
    const cfgPath = options.configPath;
    const cfgState = await inspectPath(cfgPath);
    const wsState = await inspectPath(path.resolve(cfg.workspaceRoot));

    deepProbeChecks.push({
      id: "fs.config.inspect",
      attempted: true,
      success: cfgState.exists,
      context: {
        path: cfgPath,
        exists: cfgState.exists,
        readable: cfgState.readable,
        writable: cfgState.writable,
        isSymlink: cfgState.isSymlink,
        worldReadable: cfgState.worldReadable,
        worldWritable: cfgState.worldWritable,
        groupReadable: cfgState.groupReadable,
        groupWritable: cfgState.groupWritable,
      },
      ...(cfgState.exists ? {} : { error: { message: `Config path missing: ${cfgPath}`, code: "MISSING_PATH" } }),
    });
    deepProbeChecks.push({
      id: "fs.workspace.inspect",
      attempted: true,
      success: wsState.exists,
      context: {
        path: path.resolve(cfg.workspaceRoot),
        exists: wsState.exists,
        readable: wsState.readable,
        writable: wsState.writable,
        isSymlink: wsState.isSymlink,
        worldReadable: wsState.worldReadable,
        worldWritable: wsState.worldWritable,
        groupReadable: wsState.groupReadable,
        groupWritable: wsState.groupWritable,
      },
      ...(wsState.exists ? {} : { error: { message: `Workspace path missing: ${path.resolve(cfg.workspaceRoot)}`, code: "MISSING_PATH" } }),
    });

    if (!cfgState.exists) {
      addFinding(findings, {
        id: "fs.config.missing",
        severity: "critical",
        impact: "manual-review",
        title: "Config path missing",
        detail: `${cfgPath} is missing while config was expected to be loaded.`,
        recommendation: "Restore config file path and set permissions to owner-only.",
      });
    } else {
      if (cfgState.worldWritable) {
        addFinding(findings, {
          id: "fs.config.worldWritable",
          severity: "critical",
          impact: "safe",
          title: "Config file is world-writable",
          detail: `${cfgPath} is writable by others; credentials can be replaced`,
          recommendation: "Set config permissions to 600.",
        });
      } else if (cfgState.worldReadable) {
        addFinding(findings, {
          id: "fs.config.worldReadable",
          severity: "critical",
          impact: "safe",
          title: "Config file is world-readable",
          detail: `${cfgPath} may leak tokens and model provider credentials.`,
          recommendation: "Set config permissions to 600.",
        });
      } else if (cfgState.groupWritable) {
        addFinding(findings, {
          id: "fs.config.groupWritable",
          severity: "warn",
          impact: "safe",
          title: "Config file is group-writable",
          detail: `${cfgPath} is writable by the group.`,
          recommendation: "Set config permissions to 600.",
        });
      } else if (cfgState.groupReadable) {
        addFinding(findings, {
          id: "fs.config.groupReadable",
          severity: "warn",
          impact: "safe",
          title: "Config file is group-readable",
          detail: `${cfgPath} can be read by group users.`,
          recommendation: "Set config permissions to 600 or lock group read.",
        });
      }
      if (cfgState.isSymlink) {
        addFinding(findings, {
          id: "fs.config.symlink",
          severity: "info",
          impact: "manual-review",
          title: "Config is a symlink",
          detail: `${cfgPath} resolves through a symlink; verify the destination is trusted.`,
        });
      }
    }

    if (!wsState.exists) {
      findings.push({
        id: "fs.workspace.missing",
        severity: "info",
        impact: "manual-review",
        title: "Workspace root missing",
        detail: `${cfg.workspaceRoot} does not exist yet.`,
        recommendation:
          "Run a normal prompt or agent startup to let OpenWolf create it, or pre-create it with controlled permissions.",
      });
    } else if (wsState.worldWritable) {
      findings.push({
        id: "fs.workspace.worldWritable",
        severity: "warn",
        impact: "safe",
        title: "Workspace is world-writable",
        detail: `${cfg.workspaceRoot} is writable by all users.`,
        recommendation: "Restrict workspace directory permissions to at least 750.",
      });
    }
  } else {
    deepProbeChecks.push({
      id: "fs.inspect.skipped",
      attempted: false,
      success: false,
      context: {
        reason: "includeFilesystem=false",
      },
      error: {
        message: "Filesystem deep probes were skipped. Re-run with --deep to include filesystem checks.",
        code: "SKIPPED",
      },
    });
  }

  const summary: Record<Severity, number> = { critical: 0, warn: 0, info: 0 };
  const impactSummary: Record<RemediationImpact, number> = { safe: 0, "manual-review": 0 };
  for (const finding of findings) {
    summary[finding.severity] += 1;
    impactSummary[finding.impact] += 1;
  }

  const compatibility = describeDiagnosticSchemaCompatibility(options.schemaVersion ?? options.schema);
  const deepProbeMetadata: SecurityAuditDeepProbeMetadata = {
    includeFilesystem,
    checks: deepProbeChecks,
    summary: {
      attempted: deepProbeChecks.filter((entry) => entry.attempted).length,
      succeeded: deepProbeChecks.filter((entry) => entry.attempted && entry.success).length,
      failed: deepProbeChecks.filter((entry) => entry.attempted && !entry.success).length,
      skipped: deepProbeChecks.filter((entry) => !entry.attempted).length,
    },
  };
  return {
    schemaVersion: compatibility.resolvedVersion,
    generatedBy: DIAGNOSTIC_GENERATED_BY,
    compatibility,
    generatedAt: new Date().toISOString(),
    summary,
    impactSummary,
    findings,
    deepProbeMetadata: compatibility.resolvedVersion >= 2 ? deepProbeMetadata : undefined,
  };
}

export async function runSecurityAuditWithFix(
  cfg: OpenWolfConfig,
  options: { configPath: string; includeFilesystem?: boolean; schemaVersion?: unknown; schema?: unknown },
): Promise<SecurityAuditFixResult> {
  const includeFilesystem = options.includeFilesystem === true;
  const fixed: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  const fixedKeys = new Set<string>();
  const repairedCfg: OpenWolfConfig = structuredClone(cfg);

  const report = await runSecurityAudit(cfg, {
    configPath: options.configPath,
    includeFilesystem,
    schemaVersion: options.schemaVersion,
    schema: options.schema,
  });

  let rawConfig: unknown;
  try {
    const text = await fs.readFile(options.configPath, "utf8");
    rawConfig = JSON.parse(text);
  } catch (err) {
    errors.push(`Unable to read or parse config file for fix mode: ${parseErrorMessage(err)}`);
    return {
      report,
      fixed,
      skipped,
      errors,
    };
  }

  if (!isPlainObject(rawConfig)) {
    errors.push(`Config file at ${options.configPath} is not a plain JSON object.`);
    return { report, fixed, skipped, errors };
  }

  const mutableConfig = rawConfig as Record<string, unknown>;
  const fixedProfile = applyProfileFixes(cfg, mutableConfig, fixed, skipped, fixedKeys);
  const fixedProfileInCfg = applyProfileFixesToConfig(repairedCfg, fixed, fixedKeys);
  const fixedControl = applyControlServerFixes(cfg, repairedCfg, mutableConfig, fixed, fixedKeys);
  const fixedProfileCount = fixedProfile || fixedProfileInCfg;

  let fixedFilesystem = false;
  if (includeFilesystem) {
    try {
      fixedFilesystem = await applyFilesystemFixes(cfg, options.configPath, fixed, skipped, errors);
    } catch (err) {
      errors.push(`Filesystem hardening failed: ${parseErrorMessage(err)}`);
    }
  } else {
    skipped.push("Pass --deep to include filesystem permission hardening.");
  }

  let changed = fixedProfileCount || fixedControl || fixedFilesystem;
  if (changed) {
    try {
      await fs.writeFile(options.configPath, withSafeJson(mutableConfig), "utf8");
    } catch (err) {
      errors.push(`Failed to write fixed config: ${parseErrorMessage(err)}`);
      changed = false;
    }
  } else if (report.findings.length === 0) {
    skipped.push("No actionable findings requiring safe fixes.");
  }

  if (errors.length > 0) {
    return {
      report,
      fixed,
      skipped,
      errors,
    };
  }

  if (changed) {
    const refreshed = await runSecurityAudit(repairedCfg, {
      configPath: options.configPath,
      includeFilesystem,
      schemaVersion: options.schemaVersion,
      schema: options.schema,
    });
    return {
      report: refreshed,
      fixed,
      skipped,
      errors,
    };
  }

  return { report, fixed, skipped, errors };
}

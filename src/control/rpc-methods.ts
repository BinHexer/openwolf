import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import type { OpenWolfServer, ChannelHealth } from "../core/server.js";
import type { TeamOrchestrator, TeamEvent } from "../core/team-orchestrator.js";
import type { TeamActivityEventEmitter } from "../core/team-events.js";
import { getAgentWorkspacePath } from "../core/agent-workspace.js";
import {
  resolveDiscordAccounts,
  resolveSlackAccounts,
  resolveTelegramAccounts,
  resolveWhatsAppAccounts,
} from "../core/channel-accounts.js";
import { observeRpcMethod } from "../observability/otel.js";
import { getOpenWolfUpdateStatus, getOpenWolfVersionInfo } from "../core/version.js";
import type { NodeRegistry } from "./node-registry.js";
import type { TeamRunTracker } from "./run-tracker.js";
import type {
  AgentsStatusResult,
  ChannelCapabilitiesResult,
  ChannelsStatusResult,
  ControlStatusResult,
  ControlCapabilitiesResult,
  ControlInstanceResult,
  NodeInfoResult,
  NodeHealthResult,
  TeamCancelResult,
  TeamListResult,
  TeamDispatchResult,
  TeamStatusResult,
  SessionListResult,
  NodesListResult,
  NodeStatusResult,
  RpcResponse,
} from "./types.js";

// ---------------------------------------------------------------------------
// Instance identity
// ---------------------------------------------------------------------------

export function resolveInstanceId(cfg: OpenWolfConfig): string {
  if (cfg.controlServer?.instanceId?.trim()) {
    return cfg.controlServer.instanceId.trim();
  }
  const raw = `${os.hostname()}:${cfg.configHash ?? "unknown"}`;
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12);
}

// ---------------------------------------------------------------------------
// RPC handler registry
// ---------------------------------------------------------------------------

export type RpcContext = {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
  server: OpenWolfServer;
  instanceId: string;
  orchestrator?: TeamOrchestrator;
  runTracker?: TeamRunTracker;
  eventEmitter?: TeamActivityEventEmitter;
  nodeRegistry?: NodeRegistry;
};

export type RpcHandler = (params: Record<string, unknown>, ctx: RpcContext) => Promise<unknown>;

type ChannelConfigMeta = {
  id: string;
  name: string;
  enabled: boolean;
  accountCount: number;
  capabilities: ChannelCapabilitiesResult;
};

const DEFAULT_CONTROL_HOST = "127.0.0.1";
const DEFAULT_DASHBOARD_SESSION_TTL_SEC = 900;
const MAX_RPC_PARAM_ATTRIBUTES = 8;
const MAX_RPC_ATTRIBUTE_STRING_LENGTH = 96;

function parseAgentFromSessionKey(sessionKey: string): string | undefined {
  const match = sessionKey.match(/:agent:([^:]+)/);
  return match?.[1]?.trim() || undefined;
}

function resolveSessionChannel(sessionKey: string): string | undefined {
  if (sessionKey.startsWith("telegram:")) return "telegram";
  if (sessionKey.startsWith("discord:")) return "discord";
  if (sessionKey.startsWith("slack:")) return "slack";
  if (sessionKey.startsWith("whatsapp:")) return "whatsapp";
  if (sessionKey.startsWith("teams:")) return "teams";
  if (sessionKey.startsWith("email:")) return "gmail";
  if (sessionKey.startsWith("lettermint:")) return "lettermint";
  if (sessionKey.startsWith("webhook:")) return "webhook";
  return undefined;
}

function maxSessionUpdatedByChannel(
  sessions: Array<{ sessionKey: string; entry: { updatedAt: number } }>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const session of sessions) {
    const channel = resolveSessionChannel(session.sessionKey);
    if (!channel) continue;
    const prior = out[channel] ?? 0;
    if (session.entry.updatedAt > prior) {
      out[channel] = session.entry.updatedAt;
    }
  }
  return out;
}

function resolveChannelConfigMeta(cfg: OpenWolfConfig): ChannelConfigMeta[] {
  const telegramAccounts = resolveTelegramAccounts(cfg, { strict: false });
  const discordAccounts = resolveDiscordAccounts(cfg, { strict: false });
  const slackAccounts = resolveSlackAccounts(cfg, { strict: false });
  const whatsappAccounts = resolveWhatsAppAccounts(cfg, { strict: false });
  const teamsConfig = cfg.channels?.teams;
  const teamsEnabled = Boolean(
    teamsConfig?.enabled
    && teamsConfig.botToken?.trim()
    && teamsConfig.appId?.trim()
    && teamsConfig.tenantId?.trim()
    && teamsConfig.secret?.trim(),
  );
  const gmailEnabled = Boolean(cfg.gmail?.enabled);
  const lettermintEnabled = Boolean(cfg.lettermint?.enabled);
  const webhookEnabled = Boolean(cfg.inboundWebhook?.enabled);

  const discordMediaInbound =
    discordAccounts.length > 0
      ? discordAccounts.some((entry) => entry.account.mediaInbound !== false)
      : cfg.discord?.mediaInbound !== false;
  const teamsMediaInbound = teamsConfig?.mediaInbound !== false;
  const slackStreamingEnabled =
    (cfg.features?.slackStreaming ?? true)
    && slackAccounts.some((entry) => entry.account.streaming !== false);

  return [
    {
      id: "telegram",
      name: "Telegram",
      enabled: telegramAccounts.length > 0,
      accountCount: telegramAccounts.length,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: true,
        mediaInbound: true,
        voiceInbound: true,
      },
    },
    {
      id: "discord",
      name: "Discord",
      enabled: discordAccounts.length > 0,
      accountCount: discordAccounts.length,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: false,
        mediaInbound: discordMediaInbound,
        voiceInbound: discordMediaInbound,
      },
    },
    {
      id: "slack",
      name: "Slack",
      enabled: slackAccounts.length > 0,
      accountCount: slackAccounts.length,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: slackStreamingEnabled,
        mediaInbound: false,
        voiceInbound: false,
      },
    },
    {
      id: "whatsapp",
      name: "WhatsApp",
      enabled: whatsappAccounts.length > 0,
      accountCount: whatsappAccounts.length,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: false,
        mediaInbound: true,
        voiceInbound: true,
      },
    },
    {
      id: "teams",
      name: "Microsoft Teams",
      enabled: teamsEnabled,
      accountCount: teamsEnabled ? 1 : 0,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: false,
        mediaInbound: teamsMediaInbound,
        voiceInbound: teamsMediaInbound,
      },
    },
    {
      id: "gmail",
      name: "Gmail",
      enabled: gmailEnabled,
      accountCount: gmailEnabled ? 1 : 0,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: false,
        mediaInbound: false,
        voiceInbound: false,
      },
    },
    {
      id: "lettermint",
      name: "Lettermint",
      enabled: lettermintEnabled,
      accountCount: lettermintEnabled ? 1 : 0,
      capabilities: {
        inbound: false,
        outbound: true,
        streaming: false,
        mediaInbound: false,
        voiceInbound: false,
      },
    },
    {
      id: "webhook",
      name: "Inbound Webhook",
      enabled: webhookEnabled,
      accountCount: webhookEnabled ? 1 : 0,
      capabilities: {
        inbound: true,
        outbound: false,
        streaming: false,
        mediaInbound: false,
        voiceInbound: false,
      },
    },
  ];
}

function deriveRiskScore(params: {
  errorChannels: number;
  degradedChannels: number;
  failedRuns: number;
  pendingApprovals: number;
}): number {
  const score = params.errorChannels * 40
    + params.degradedChannels * 20
    + params.failedRuns * 12
    + params.pendingApprovals * 4;
  return Math.max(0, Math.min(100, score));
}

function isLoopbackHost(value: string): boolean {
  const host = value.trim().toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  if (host.startsWith("127.")) return true;
  if (host.startsWith("::ffff:127.")) return true;
  return false;
}

function normalizeAttributeString(value: unknown): string {
  const text = typeof value === "string" ? value : String(value);
  return text.length <= MAX_RPC_ATTRIBUTE_STRING_LENGTH
    ? text
    : `${text.slice(0, MAX_RPC_ATTRIBUTE_STRING_LENGTH)}...`;
}

function summarizeRpcParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    paramCount: Object.keys(params).length,
  };

  const entries = Object.entries(params).slice(0, MAX_RPC_PARAM_ATTRIBUTES);
  for (const [key, value] of entries) {
    if (value === null || value === undefined) {
      out[`param.${key}`] = "nullish";
      continue;
    }
    const valueType = Array.isArray(value) ? "array" : typeof value;
    switch (valueType) {
      case "string":
      case "number":
      case "boolean":
        out[`param.${key}`] = normalizeAttributeString(value);
        break;
      case "array":
        out[`param.${key}`] = `array(${(value as unknown[]).length})`;
        break;
      default:
        out[`param.${key}`] = valueType;
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Method implementations
// ---------------------------------------------------------------------------

async function nodeInfo(_params: Record<string, unknown>, ctx: RpcContext): Promise<NodeInfoResult> {
  const sessions = await ctx.core.listSessions();
  const uptime = Math.floor(process.uptime());
  const mem = process.memoryUsage();

  const versionInfo = await getOpenWolfVersionInfo();

  return {
    instanceId: ctx.instanceId,
    version: versionInfo.version,
    commitHash: versionInfo.commitHash,
    uptime: { minutes: Math.floor(uptime / 60), seconds: uptime % 60 },
    memoryMb: {
      heap: parseFloat((mem.heapUsed / 1024 / 1024).toFixed(1)),
      rss: parseFloat((mem.rss / 1024 / 1024).toFixed(1)),
    },
    sessionCount: sessions.length,
    provider: ctx.cfg.llm.provider,
    model: ctx.cfg.llm.model,
    configHash: ctx.cfg.configHash,
  };
}

async function nodeHealth(_params: Record<string, unknown>, ctx: RpcContext): Promise<NodeHealthResult> {
  const channels: ChannelHealth[] = ctx.server.getHealth();
  const collector = ctx.core.getMetricsCollector?.();
  const metrics = collector?.aggregate();

  return {
    instanceId: ctx.instanceId,
    channels: channels.map((ch) => ({
      channelId: ch.channelId,
      name: ch.name,
      status: ch.status,
      startedAt: ch.startedAt,
      lastMessageAt: ch.lastMessageAt,
      errorCount: ch.errorCount,
      lastError: ch.lastError,
    })),
    metrics: metrics
      ? {
        totalRequests: metrics.totalRequests,
        successCount: metrics.successCount,
        errorCount: metrics.errorCount,
        avgDurationMs: metrics.avgDurationMs,
        p95DurationMs: metrics.p95DurationMs,
        totalTokensEstimated: metrics.totalTokensEstimated,
      }
      : undefined,
  };
}

async function nodesList(_params: Record<string, unknown>, ctx: RpcContext): Promise<NodesListResult> {
  const nodes = ctx.nodeRegistry?.list() ?? [];
  return {
    nodes: nodes.map((node) => ({
      nodeId: node.nodeId,
      status: node.status,
      registeredAt: node.registeredAt,
      lastSeenAt: node.lastSeenAt,
      capabilities: node.capabilities,
      tags: node.tags,
      metadata: node.metadata,
    })),
  };
}

async function nodeStatus(params: Record<string, unknown>, ctx: RpcContext): Promise<NodeStatusResult> {
  const nodeId = params.nodeId as string | undefined;
  if (!nodeId?.trim()) {
    throw new RpcError("nodeId is required", "INVALID_PARAMS");
  }
  const node = ctx.nodeRegistry?.get(nodeId.trim());
  if (!node) {
    return { node: undefined };
  }
  return {
    node: {
      nodeId: node.nodeId,
      status: node.status,
      registeredAt: node.registeredAt,
      lastSeenAt: node.lastSeenAt,
      capabilities: node.capabilities,
      tags: node.tags,
      metadata: node.metadata,
    },
  };
}

async function controlInstance(_params: Record<string, unknown>, ctx: RpcContext): Promise<ControlInstanceResult> {
  const versionInfo = await getOpenWolfVersionInfo();

  const configuredName = ctx.cfg.controlServer?.name?.trim();
  const configuredEnvironment = ctx.cfg.controlServer?.environment?.trim();
  const derivedName = configuredName || ctx.instanceId;
  const derivedEnvironment = configuredEnvironment || "production";

  return {
    instanceId: ctx.instanceId,
    name: derivedName,
    environment: derivedEnvironment,
    transport: "http",
    version: versionInfo.version,
    commitHash: versionInfo.commitHash,
  };
}

async function controlCapabilities(_params: Record<string, unknown>, ctx: RpcContext): Promise<ControlCapabilitiesResult> {
  const readToken = ctx.cfg.controlServer?.readToken?.trim();
  const writeToken = ctx.cfg.controlServer?.writeToken?.trim() || ctx.cfg.controlServer?.token?.trim();
  const hasRead = Boolean(readToken || writeToken);
  const hasWrite = Boolean(writeToken);

  return {
    instanceId: ctx.instanceId,
    methods: listRpcMethods(),
    auth: {
      read: hasRead,
      write: hasWrite,
      cidrAllowlist: Array.isArray(ctx.cfg.controlServer?.allowCidrs) && ctx.cfg.controlServer!.allowCidrs.length > 0,
    },
    features: {
      teamDispatch: Boolean(ctx.orchestrator && ctx.runTracker),
      teamCancel: Boolean(ctx.runTracker),
      metrics: Boolean(ctx.core.getMetricsCollector?.()),
      runPersistence: Boolean(ctx.runTracker?.isPersistent?.()),
    },
  };
}

async function controlStatus(_params: Record<string, unknown>, ctx: RpcContext): Promise<ControlStatusResult> {
  const channels = ctx.server.getHealth();
  const sessions = await ctx.core.listSessions();
  const runs = ctx.runTracker?.listRuns() ?? [];
  const approvals = ctx.core.getApprovalManager?.()?.listPending() ?? [];
  const versionInfo = await getOpenWolfVersionInfo();

  const errorChannels = channels.filter((channel) => channel.status === "error").length;
  const degradedChannels = channels.filter((channel) =>
    channel.status !== "running" && channel.status !== "error",
  ).length;
  const failedRuns = runs.filter((run) => run.status === "failed").length;
  const runningRuns = runs.filter((run) => run.status === "running").length;
  const pendingRuns = runs.filter((run) => run.status === "pending").length;

  const riskScore = deriveRiskScore({
    errorChannels,
    degradedChannels,
    failedRuns,
    pendingApprovals: approvals.length,
  });
  const status = errorChannels > 0 ? "error" : riskScore > 0 ? "degraded" : "ok";
  const update = await getOpenWolfUpdateStatus({
    channel: ctx.cfg.updates?.channel,
  });
  const controlHost = ctx.cfg.controlServer?.host?.trim() || DEFAULT_CONTROL_HOST;
  const readToken = ctx.cfg.controlServer?.readToken?.trim();
  const writeToken = ctx.cfg.controlServer?.writeToken?.trim()
    || ctx.cfg.controlServer?.token?.trim();

  return {
    instanceId: ctx.instanceId,
    generatedAt: new Date().toISOString(),
    status,
    riskScore,
    version: versionInfo.version,
    commitHash: versionInfo.commitHash,
    uptimeSeconds: Math.floor(process.uptime()),
    sessions: {
      total: sessions.length,
    },
    teamRuns: {
      total: runs.length,
      running: runningRuns,
      pending: pendingRuns,
      failed: failedRuns,
    },
    approvals: {
      pending: approvals.length,
    },
    channels: {
      total: channels.length,
      running: channels.filter((channel) => channel.status === "running").length,
      degraded: degradedChannels,
      error: errorChannels,
    },
    update: {
      currentVersion: versionInfo.version,
      latestVersion: update.latestVersion,
      checkedAt: update.checkedAt,
      channel: update.channel,
      updateAvailable: update.updateAvailable,
      source: update.source,
    },
    securityPosture: {
      host: controlHost,
      hostLoopback: isLoopbackHost(controlHost),
      securityHeadersEnabled: ctx.cfg.controlServer?.securityHeaders ?? true,
      legacyDashboardQueryTokenEnabled: ctx.cfg.controlServer?.allowLegacyDashboardQueryToken ?? false,
      cidrAllowlistEnabled: Array.isArray(ctx.cfg.controlServer?.allowCidrs)
        && ctx.cfg.controlServer.allowCidrs.length > 0,
      readWriteTokenSeparated: Boolean(
        readToken
        && writeToken
        && readToken.length > 0
        && writeToken.length > 0
        && readToken !== writeToken,
      ),
      dashboardSessionTtlSec: ctx.cfg.controlServer?.dashboardSessionTtlSec
        ?? DEFAULT_DASHBOARD_SESSION_TTL_SEC,
    },
  };
}

async function channelsStatus(_params: Record<string, unknown>, ctx: RpcContext): Promise<ChannelsStatusResult> {
  const configMeta = resolveChannelConfigMeta(ctx.cfg);
  const byId = new Map(configMeta.map((meta) => [meta.id, meta] as const));
  const healthByChannel = new Map(ctx.server.getHealth().map((entry) => [entry.channelId, entry] as const));
  const sessions = await ctx.core.listSessions();
  const activityByChannel = maxSessionUpdatedByChannel(sessions);

  const channels = configMeta.map((meta) => {
    const health = healthByChannel.get(meta.id);
    const lastSeenAt = activityByChannel[meta.id];
    const status = health?.status ?? (meta.enabled ? "stopped" : "disabled");
    return {
      id: meta.id,
      name: meta.name,
      enabled: meta.enabled,
      status,
      accountCount: meta.accountCount,
      capabilities: meta.capabilities,
      lastSeenAt: lastSeenAt || undefined,
      lastInboundAt: lastSeenAt || undefined,
      lastOutboundAt: undefined,
      errorCount: health?.errorCount ?? 0,
      lastError: health?.lastError,
    };
  });

  // Include any runtime channels unknown to static config mapping.
  for (const [channelId, health] of healthByChannel.entries()) {
    if (byId.has(channelId)) continue;
    channels.push({
      id: channelId,
      name: health.name,
      enabled: true,
      status: health.status,
      accountCount: 1,
      capabilities: {
        inbound: true,
        outbound: true,
        streaming: false,
        mediaInbound: false,
        voiceInbound: false,
      },
      lastSeenAt: activityByChannel[channelId],
      lastInboundAt: activityByChannel[channelId],
      lastOutboundAt: undefined,
      errorCount: health.errorCount,
      lastError: health.lastError,
    });
  }

  channels.sort((a, b) => a.id.localeCompare(b.id));

  return {
    instanceId: ctx.instanceId,
    generatedAt: new Date().toISOString(),
    channels,
  };
}

async function agentsStatus(_params: Record<string, unknown>, ctx: RpcContext): Promise<AgentsStatusResult> {
  const sessions = await ctx.core.listSessions();
  const agents = ctx.cfg.agents?.items ?? {};
  const pendingApprovals = ctx.core.getApprovalManager?.()?.listPending() ?? [];

  const items = await Promise.all(
    Object.entries(agents).map(async ([id, agent]) => {
      const workspacePath = getAgentWorkspacePath(id, ctx.cfg);
      let workspaceExists = true;
      try {
        await fs.access(workspacePath);
      } catch {
        workspaceExists = false;
      }

      const matchingSessions = sessions.filter((session) => {
        const boundAgentId = session.entry.agentId?.trim() || parseAgentFromSessionKey(session.sessionKey);
        return boundAgentId === id;
      });
      const lastSessionAt = matchingSessions.reduce((max, session) => {
        return Math.max(max, session.entry.updatedAt);
      }, 0);
      const pendingByAgent = pendingApprovals.filter((approval) => approval.agentId?.trim() === id).length;

      const degraded = !workspaceExists;
      return {
        id,
        name: agent.name,
        profile: agent.profile,
        workspacePath,
        workspaceExists,
        activeSessions: matchingSessions.length,
        lastSessionAt: lastSessionAt || undefined,
        pendingApprovals: pendingByAgent,
        degraded,
        degradedReason: degraded ? "Workspace is missing" : undefined,
      };
    }),
  );

  items.sort((a, b) => a.id.localeCompare(b.id));
  return {
    instanceId: ctx.instanceId,
    generatedAt: new Date().toISOString(),
    agents: items,
  };
}

async function teamList(_params: Record<string, unknown>, ctx: RpcContext): Promise<TeamListResult> {
  const items = ctx.cfg.teams?.items ?? {};
  return {
    teams: Object.entries(items).map(([id, t]) => ({
      id,
      name: t.name,
      leader: t.leader,
      agents: t.agents,
      mode: t.mode ?? "chain",
    })),
  };
}

async function teamDispatch(params: Record<string, unknown>, ctx: RpcContext): Promise<TeamDispatchResult> {
  const teamId = params.teamId as string | undefined;
  const goal = params.goal as string | undefined;
  const sessionKey = (params.sessionKey as string | undefined) ?? `control:${Date.now()}`;
  const idempotencyKey = (params.idempotencyKey as string | undefined)?.trim();

  if (!teamId?.trim()) {
    throw new RpcError("teamId is required", "INVALID_PARAMS");
  }
  if (!goal?.trim()) {
    throw new RpcError("goal is required", "INVALID_PARAMS");
  }
  if (!ctx.orchestrator) {
    throw new RpcError("Team orchestration is not available (no teams configured)", "NOT_AVAILABLE");
  }
  if (!ctx.runTracker) {
    throw new RpcError("Run tracker is not available", "NOT_AVAILABLE");
  }

  if (idempotencyKey) {
    const existing = ctx.runTracker.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return {
        runId: existing.runId,
        teamId: existing.teamId,
        status: existing.status,
        reused: true,
      };
    }
  }

  // Validate team exists
  const team = ctx.cfg.teams?.items[teamId];
  if (!team) {
    const known = Object.keys(ctx.cfg.teams?.items ?? {}).sort().join(", ");
    throw new RpcError(`Unknown team: ${teamId}. Known: ${known || "(none)"}`, "NOT_FOUND");
  }

  const runId = ctx.runTracker.startRun(teamId, goal, { sessionKey, idempotencyKey });

  // Fire-and-forget: run team in background
  void (async () => {
    try {
      const result = await ctx.orchestrator!.runTeam({
        sessionKey,
        teamId,
        goal,
        onEvent: (event: TeamEvent) => {
          ctx.runTracker!.onEvent(runId, event);
          // Bridge to file-persisted events
          if (ctx.eventEmitter) {
            void ctx.eventEmitter.emit({
              type: event.type === "agent_start" ? "agent_start"
                : event.type === "agent_done" ? "agent_done"
                  : event.type === "chain_start" ? "agent_start"
                    : event.type === "chain_end" ? "chain_complete"
                      : "message_sent",
              teamId,
              agentId: "agentId" in event ? (event as { agentId: string }).agentId : undefined,
              step: "step" in event ? (event as { step: number }).step : undefined,
              timestamp: Date.now(),
              channel: "control",
            });
          }
        },
      });
      ctx.runTracker!.completeRun(runId, result.totalSteps, result.finalResponse);
    } catch (err) {
      ctx.runTracker!.failRun(runId, err instanceof Error ? err.message : String(err));
    }
  })();

  return {
    runId,
    teamId,
    status: "running",
    reused: false,
  };
}

async function teamStatus(params: Record<string, unknown>, ctx: RpcContext): Promise<TeamStatusResult> {
  const runId = params.runId as string | undefined;
  if (!runId?.trim()) {
    throw new RpcError("runId is required", "INVALID_PARAMS");
  }
  if (!ctx.runTracker) {
    throw new RpcError("Run tracker is not available", "NOT_AVAILABLE");
  }

  const run = ctx.runTracker.getStatus(runId);
  if (!run) {
    throw new RpcError(`Unknown run: ${runId}`, "NOT_FOUND");
  }

  return { run };
}

async function teamCancel(params: Record<string, unknown>, ctx: RpcContext): Promise<TeamCancelResult> {
  const runId = params.runId as string | undefined;
  const reason = (params.reason as string | undefined)?.trim() || "Canceled by operator";

  if (!runId?.trim()) {
    throw new RpcError("runId is required", "INVALID_PARAMS");
  }
  if (!ctx.runTracker) {
    throw new RpcError("Run tracker is not available", "NOT_AVAILABLE");
  }

  const run = ctx.runTracker.getStatus(runId);
  if (!run) {
    throw new RpcError(`Unknown run: ${runId}`, "NOT_FOUND");
  }

  const canceled = ctx.runTracker.cancelRun(runId, reason);
  if (canceled && run.sessionKey?.trim()) {
    const team = ctx.cfg.teams?.items[run.teamId];
    if (team) {
      const targets = [...new Set([team.leader, ...team.agents])];
      for (const agentId of targets) {
        try {
          ctx.core.abort?.(`${run.sessionKey}:team:${run.teamId}:${agentId}`);
        } catch {
          // Best-effort cancellation; status is still marked canceled.
        }
      }
    }
  }

  const latest = ctx.runTracker.getStatus(runId);
  return {
    runId,
    status: latest?.status ?? run.status,
    canceled,
  };
}

async function teamRuns(_params: Record<string, unknown>, ctx: RpcContext): Promise<{ runs: ReturnType<TeamRunTracker["listRuns"]> }> {
  if (!ctx.runTracker) {
    throw new RpcError("Run tracker is not available", "NOT_AVAILABLE");
  }

  const statusFilter = (_params.status as string | undefined) ?? undefined;
  const valid = ["pending", "running", "completed", "failed", "canceled"];
  if (statusFilter && !valid.includes(statusFilter)) {
    throw new RpcError(`Invalid status filter: ${statusFilter}`, "INVALID_PARAMS");
  }

  return {
    runs: ctx.runTracker.listRuns(statusFilter as "pending" | "running" | "completed" | "failed" | "canceled" | undefined),
  };
}

async function sessionList(_params: Record<string, unknown>, ctx: RpcContext): Promise<SessionListResult> {
  const sessions = await ctx.core.listSessions();
  return {
    sessions: sessions.map((s) => ({
      sessionKey: s.sessionKey,
      sessionId: s.entry.sessionId,
      profile: s.entry.profile,
      updatedAt: s.entry.updatedAt,
      agentId: s.entry.agentId,
      teamId: s.entry.teamId,
    })),
  };
}

async function metricsAggregate(params: Record<string, unknown>, ctx: RpcContext): Promise<unknown> {
  const collector = ctx.core.getMetricsCollector?.();
  if (!collector) {
    throw new RpcError("Metrics are not enabled", "NOT_AVAILABLE");
  }
  const windowMs = typeof params.windowMs === "number" ? params.windowMs : undefined;
  return collector.aggregate(windowMs);
}

// ---------------------------------------------------------------------------
// Error helper
// ---------------------------------------------------------------------------

export class RpcError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Method registry
// ---------------------------------------------------------------------------

const METHODS: Record<string, RpcHandler> = {
  "control.instance": controlInstance,
  "control.capabilities": controlCapabilities,
  "control.status": controlStatus,
  "channels.status": channelsStatus,
  "agents.status": agentsStatus,
  "nodes.list": nodesList,
  "nodes.status": nodeStatus,
  "node.info": nodeInfo,
  "node.health": nodeHealth,
  "team.list": teamList,
  "team.dispatch": teamDispatch,
  "team.status": teamStatus,
  "team.cancel": teamCancel,
  "team.runs": teamRuns,
  "session.list": sessionList,
  "metrics.aggregate": metricsAggregate,
};

/** Dispatch an RPC method call. Returns a response envelope. */
export async function dispatchRpc(
  method: string,
  params: Record<string, unknown>,
  ctx: RpcContext,
  requestId?: string | number,
): Promise<RpcResponse> {
  const handler = METHODS[method];
  if (!handler) {
    return { ok: false, error: `Unknown method: ${method}`, code: "METHOD_NOT_FOUND", id: requestId };
  }

  try {
    const result = await observeRpcMethod(method, summarizeRpcParams(params), () => handler(params, ctx));
    return { ok: true, result, id: requestId };
  } catch (err) {
    if (err instanceof RpcError) {
      return { ok: false, error: err.message, code: err.code, id: requestId };
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err), code: "INTERNAL_ERROR", id: requestId };
  }
}

/** List all registered RPC method names. */
export function listRpcMethods(): string[] {
  return Object.keys(METHODS);
}

import type { TeamEvent } from "../core/team-orchestrator.js";

// ---------------------------------------------------------------------------
// RPC envelope
// ---------------------------------------------------------------------------

export type RpcRequest = {
  method: string;
  params?: Record<string, unknown>;
  id?: string | number;
};

export type RpcResponse = {
  ok: boolean;
  result?: unknown;
  error?: string;
  code?: string;
  id?: string | number;
};

// ---------------------------------------------------------------------------
// Team run tracking
// ---------------------------------------------------------------------------

export type TeamRunStatus = "pending" | "running" | "completed" | "failed" | "canceled";

export type TeamRunRecord = {
  runId: string;
  teamId: string;
  goal: string;
  status: TeamRunStatus;
  startedAt: number;
  sessionKey?: string;
  idempotencyKey?: string;
  completedAt?: number;
  totalSteps?: number;
  finalResponse?: string;
  events: TeamEvent[];
  error?: string;
  cancelReason?: string;
};

// ---------------------------------------------------------------------------
// RPC method result types
// ---------------------------------------------------------------------------

export type NodeInfoResult = {
  instanceId: string;
  version: string;
  commitHash: string;
  uptime: { minutes: number; seconds: number };
  memoryMb: { heap: number; rss: number };
  sessionCount: number;
  provider: string;
  model: string;
  configHash?: string;
};

export type NodeHealthResult = {
  instanceId: string;
  channels: Array<{
    channelId: string;
    name: string;
    status: string;
    startedAt?: number;
    lastMessageAt?: number;
    errorCount: number;
    lastError?: string;
  }>;
  metrics?: {
    totalRequests: number;
    successCount: number;
    errorCount: number;
    avgDurationMs: number;
    p95DurationMs: number;
    totalTokensEstimated: number;
  };
};

export type TeamListResult = {
  teams: Array<{
    id: string;
    name: string;
    leader: string;
    agents: string[];
    mode: string;
  }>;
};

export type TeamDispatchResult = {
  runId: string;
  teamId: string;
  status: TeamRunStatus;
  reused?: boolean;
};

export type TeamStatusResult = {
  run: TeamRunRecord;
};

export type TeamCancelResult = {
  runId: string;
  status: TeamRunStatus;
  canceled: boolean;
};

export type ControlInstanceResult = {
  instanceId: string;
  name: string;
  environment: string;
  transport: "http";
  version: string;
  commitHash: string;
};

export type ControlCapabilitiesResult = {
  instanceId: string;
  methods: string[];
  auth: {
    read: boolean;
    write: boolean;
    cidrAllowlist: boolean;
  };
  features: {
    teamDispatch: boolean;
    teamCancel: boolean;
    metrics: boolean;
    runPersistence: boolean;
  };
};

export type ControlStatusResult = {
  instanceId: string;
  generatedAt: string;
  status: "ok" | "degraded" | "error";
  riskScore: number;
  version: string;
  commitHash: string;
  uptimeSeconds: number;
  sessions: {
    total: number;
  };
  teamRuns: {
    total: number;
    running: number;
    pending: number;
    failed: number;
  };
  approvals: {
    pending: number;
  };
  channels: {
    total: number;
    running: number;
    degraded: number;
    error: number;
  };
  update: {
    currentVersion: string;
    latestVersion?: string;
    checkedAt?: string;
    channel: "stable" | "beta" | "dev";
    updateAvailable?: boolean;
    source: "live" | "cache" | "unavailable";
  };
  securityPosture: {
    host: string;
    hostLoopback: boolean;
    securityHeadersEnabled: boolean;
    legacyDashboardQueryTokenEnabled: boolean;
    cidrAllowlistEnabled: boolean;
    readWriteTokenSeparated: boolean;
    dashboardSessionTtlSec: number;
  };
};

export type ChannelCapabilitiesResult = {
  inbound: boolean;
  outbound: boolean;
  streaming: boolean;
  mediaInbound: boolean;
  voiceInbound: boolean;
};

export type ChannelStatusResult = {
  id: string;
  name: string;
  enabled: boolean;
  status: string;
  accountCount: number;
  capabilities: ChannelCapabilitiesResult;
  lastSeenAt?: number;
  lastInboundAt?: number;
  lastOutboundAt?: number;
  errorCount: number;
  lastError?: string;
};

export type ChannelsStatusResult = {
  instanceId: string;
  generatedAt: string;
  channels: ChannelStatusResult[];
};

export type AgentStatusItem = {
  id: string;
  name: string;
  profile: string;
  workspacePath: string;
  workspaceExists: boolean;
  activeSessions: number;
  lastSessionAt?: number;
  pendingApprovals: number;
  degraded: boolean;
  degradedReason?: string;
};

export type AgentsStatusResult = {
  instanceId: string;
  generatedAt: string;
  agents: AgentStatusItem[];
};

export type NodesListResult = {
  nodes: Array<{
    nodeId: string;
    status: "online" | "stale";
    registeredAt: number;
    lastSeenAt: number;
    capabilities: string[];
    tags: string[];
    metadata?: Record<string, unknown>;
  }>;
};

export type NodeStatusResult = {
  node?: {
    nodeId: string;
    status: "online" | "stale";
    registeredAt: number;
    lastSeenAt: number;
    capabilities: string[];
    tags: string[];
    metadata?: Record<string, unknown>;
  };
};

export type SessionListResult = {
  sessions: Array<{
    sessionKey: string;
    sessionId: string;
    profile: string;
    updatedAt: number;
    agentId?: string;
    teamId?: string;
  }>;
};

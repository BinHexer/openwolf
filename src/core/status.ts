import type { OpenWolfConfig, ThinkingLevel } from "./config.js";
import type { OpenWolfCore } from "./agent-runner.js";
import type { ModelUsageRecord, UsageHistoryEvent } from "./usage-tracker.js";
import { collectHostMetrics, type HostMetrics } from "./host-metrics.js";
import { MemoryManager } from "./memory/manager.js";
import { resolveSessionLlm } from "./runtime-facts.js";
import { getOpenWolfVersionInfo } from "./version.js";
import { resolveAccountLanguagePreset } from "./channel-accounts.js";
import { resolveLanguagePolicy } from "./language-policy.js";
import { resolveChannelRoutingSnapshot } from "./channel-policy.js";

const WINDOW_5H_MS = 5 * 60 * 60 * 1000;
const WINDOW_7D_MS = 7 * 24 * 60 * 60 * 1000;

export type StatusUsageWindow = {
  windowMs: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  requests: number;
  totalCost: number;
  resetAt: number;
  resetInMs: number;
};

export type StatusInfo = {
  version: string;
  commitHash: string;
  uptime: { minutes: number; seconds: number };
  memoryMb: { heap: number; rss: number };
  sessionCount: number;
  activeAgent: string | undefined;
  sessionKey: string;
  accountId?: string;
  sessionUpdatedAt?: number;
  profile: string;
  provider: string;
  model: string;
  thinkingLevel: ThinkingLevel;
  runtimeMode?: string;
  contextWindow: number | undefined;
  hasSummary: boolean;
  compactionCount: number;
  byModel: Record<string, ModelUsageRecord>;
  usageStartedAt?: number;
  usageLifetime?: StatusUsageWindow;
  usage5h?: StatusUsageWindow & { shareOfWeeklyPct?: number };
  usage7d?: StatusUsageWindow & { shareOfLifetimePct?: number };
  language: {
    mode: "auto" | "fixed";
    fixed?: string;
    source?: string;
  };
  host: Pick<HostMetrics, "hostname" | "ip" | "platform" | "release" | "arch" | "ram" | "cpu" | "storage" | "process">;
  memory: {
    configuredBackend: "builtin" | "qmd";
    activeBackend: "builtin" | "qmd";
    fallbackActive: boolean;
    fallbackReason?: string;
    remediationHint?: string;
  };
  channelPolicy?: {
    modelOverride?: string;
    modelOverrideSource?: string;
    modelFallbackReason?: string;
    defaultTarget?: string;
  };
};

function formatAge(timestamp: number, now = Date.now()): string {
  const deltaMs = Math.max(0, now - timestamp);
  const secs = Math.floor(deltaMs / 1000);
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "now";
  }
  const totalSecs = Math.floor(ms / 1000);
  const days = Math.floor(totalSecs / 86_400);
  const hours = Math.floor((totalSecs % 86_400) / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (parts.length === 0) {
    parts.push(`${totalSecs % 60}s`);
  }
  return parts.join(" ");
}

function formatPct(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) {
    return "0%";
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)}%`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(value >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function resolveContextWindow(cfg: OpenWolfConfig, provider: string, model: string): number | undefined {
  const custom = cfg.customModels ?? {};
  const fullKey = `${provider}/${model}`;
  if (custom[fullKey]?.contextWindow) {
    return custom[fullKey].contextWindow;
  }
  if (custom[model]?.contextWindow) {
    return custom[model].contextWindow;
  }
  for (const [key, value] of Object.entries(custom)) {
    const tail = key.split("/").pop();
    if (tail === model && value.contextWindow) {
      return value.contextWindow;
    }
  }
  return undefined;
}

function summarizeLifetime(byModel: Record<string, ModelUsageRecord>): StatusUsageWindow {
  let inputTokens = 0;
  let outputTokens = 0;
  let requests = 0;
  let totalCost = 0;
  for (const model of Object.values(byModel)) {
    inputTokens += model.inputTokens;
    outputTokens += model.outputTokens;
    requests += model.requests;
    totalCost += model.totalCost;
  }
  return {
    windowMs: 0,
    totalTokens: inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    requests,
    totalCost,
    resetAt: Date.now(),
    resetInMs: 0,
  };
}

function summarizeUsageWindow(
  history: UsageHistoryEvent[],
  now: number,
  windowMs: number,
): StatusUsageWindow {
  const cutoff = now - windowMs;
  let inputTokens = 0;
  let outputTokens = 0;
  let requests = 0;
  let totalCost = 0;
  let earliestTs: number | undefined;

  for (const item of history) {
    if (item.ts < cutoff) continue;
    inputTokens += item.inputTokens;
    outputTokens += item.outputTokens;
    requests += item.requests;
    totalCost += item.totalCost;
    if (earliestTs === undefined || item.ts < earliestTs) {
      earliestTs = item.ts;
    }
  }

  const resetAt = earliestTs !== undefined ? earliestTs + windowMs : now;
  return {
    windowMs,
    totalTokens: inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    requests,
    totalCost,
    resetAt,
    resetInMs: Math.max(0, resetAt - now),
  };
}

export async function buildStatusInfo(params: {
  core: OpenWolfCore;
  cfg: OpenWolfConfig;
  sessionKey: string;
  activeAgent?: string;
  runtimeMode?: "direct" | "group" | "thread" | "unknown";
  channel?: string;
  accountId?: string;
  chatType?: "direct" | "group" | "thread" | "unknown";
}): Promise<StatusInfo> {
  const sessions = await params.core.listSessions();
  const current = sessions.find((s) => s.sessionKey === params.sessionKey);
  const entry = current?.entry;

  const uptime = Math.floor(process.uptime());
  const mem = process.memoryUsage();
  const now = Date.now();
  const statusEntry = entry ?? {
    sessionId: "status-preview",
    profile: params.cfg.profiles.default,
    updatedAt: now,
  };
  const channelPolicy = resolveChannelRoutingSnapshot(params.cfg, {
    channel: params.channel,
    accountId: params.accountId,
  });

  const llm = resolveSessionLlm(params.cfg, statusEntry, {
    channel: params.channel,
    accountId: params.accountId,
  });
  const provider = llm.provider;
  const model = llm.model;
  const thinkingLevel = llm.thinkingLevel as ThinkingLevel;
  const contextWindow = resolveContextWindow(params.cfg, provider, model);

  const usageData = await params.core.getUsageTracker().getUsage();
  const history = usageData.history ?? [];
  const usageLifetime = summarizeLifetime(usageData.byModel);
  const usage5hBase = summarizeUsageWindow(history, now, WINDOW_5H_MS);
  const usage7dBase = summarizeUsageWindow(history, now, WINDOW_7D_MS);
  const usage5h = {
    ...usage5hBase,
    shareOfWeeklyPct: usage7dBase.totalTokens > 0 ? (usage5hBase.totalTokens / usage7dBase.totalTokens) * 100 : 0,
  };
  const usage7d = {
    ...usage7dBase,
    shareOfLifetimePct: usageLifetime.totalTokens > 0 ? (usage7dBase.totalTokens / usageLifetime.totalTokens) * 100 : 0,
  };

  const agentIdForMemory = params.activeAgent ?? entry?.agentId;
  const memoryManager = new MemoryManager(params.cfg, {
    agentId: agentIdForMemory,
    channel: params.channel,
    chatType: params.chatType ?? params.runtimeMode ?? "unknown",
  });
  const memoryStatus = await memoryManager.status().catch(() => ({
    configuredBackend: params.cfg.memory?.backend ?? "builtin",
    activeBackend: "builtin" as const,
    fallbackActive: false,
    fallbackReason: "memory status probe failed",
    remediationHint: undefined,
  }));

  const host = await collectHostMetrics({
    workspaceRoot: params.cfg.workspaceRoot,
    cfg: params.cfg,
    includeStorage: true,
    includeProcessCpu: true,
  });

  const versionInfo = await getOpenWolfVersionInfo();
  const accountLanguage = resolveAccountLanguagePreset({
    cfg: params.cfg,
    channel: params.channel,
    accountId: params.accountId,
  });
  const languagePolicy = resolveLanguagePolicy({
    accountLanguage,
    sessionEntry: entry,
  });

  return {
    version: versionInfo.version,
    commitHash: versionInfo.commitHash,
    uptime: { minutes: Math.floor(uptime / 60), seconds: uptime % 60 },
    memoryMb: {
      heap: parseFloat((mem.heapUsed / 1024 / 1024).toFixed(1)),
      rss: parseFloat((mem.rss / 1024 / 1024).toFixed(1)),
    },
    sessionCount: sessions.length,
    activeAgent: params.activeAgent ?? entry?.agentId,
    sessionKey: params.sessionKey,
    accountId: params.accountId,
    sessionUpdatedAt: entry?.updatedAt,
    profile: entry?.profile ?? params.cfg.profiles.default,
    provider,
    model,
    thinkingLevel,
    runtimeMode: params.runtimeMode ?? "direct",
    contextWindow,
    hasSummary: !!entry?.summary,
    compactionCount: usageData.compactionCount,
    byModel: usageData.byModel,
    usageStartedAt: usageData.startedAt,
    usageLifetime,
    usage5h,
    usage7d,
    language: {
      mode: languagePolicy.mode,
      fixed: languagePolicy.fixed,
      source: languagePolicy.source,
    },
    host: {
      hostname: host.hostname,
      ip: host.ip,
      platform: host.platform,
      release: host.release,
      arch: host.arch,
      ram: host.ram,
      cpu: host.cpu,
      storage: host.storage,
      process: host.process,
    },
    memory: {
      configuredBackend: memoryStatus.configuredBackend,
      activeBackend: memoryStatus.activeBackend,
      fallbackActive: memoryStatus.fallbackActive,
      fallbackReason: memoryStatus.fallbackReason,
      remediationHint: memoryStatus.remediationHint,
    },
    channelPolicy: {
      modelOverride: channelPolicy.modelOverride
        ? `${channelPolicy.modelOverride.provider ? `${channelPolicy.modelOverride.provider}/` : ""}${channelPolicy.modelOverride.model}`
        : undefined,
      modelOverrideSource: channelPolicy.modelOverride?.key
        ? `channels.modelByChannel.${channelPolicy.modelOverride.key}`
        : undefined,
      modelFallbackReason: channelPolicy.modelFallbackReason,
      defaultTarget: channelPolicy.defaultTarget?.value,
    },
  };
}

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatModelUsageLines(byModel: Record<string, ModelUsageRecord>, bold: (s: string) => string): string[] {
  const entries = Object.entries(byModel);
  if (entries.length === 0) return ["  (no usage recorded)"];
  return entries.map(([key, m]) => {
    const name = key.split("/").pop() ?? key;
    const cost = m.totalCost > 0 ? ` · $${m.totalCost.toFixed(4)}` : "";
    return `  ${bold(name)}: ${formatTokenCount(m.inputTokens)} in / ${formatTokenCount(m.outputTokens)} out (${m.requests} reqs${cost})`;
  });
}

function buildUsageWindowLines(info: StatusInfo, bold: (s: string) => string): string[] {
  if (!info.usage5h || !info.usage7d || !info.usageLifetime) {
    return [];
  }
  return [
    `${bold("Usage 5h:")} ${formatTokenCount(info.usage5h.totalTokens)} tok · ${info.usage5h.requests} req · ${formatPct(info.usage5h.shareOfWeeklyPct)} of 7d · resets in ${formatDuration(info.usage5h.resetInMs)}`,
    `${bold("Usage 7d:")} ${formatTokenCount(info.usage7d.totalTokens)} tok · ${info.usage7d.requests} req · ${formatPct(info.usage7d.shareOfLifetimePct)} of lifetime · resets in ${formatDuration(info.usage7d.resetInMs)}`,
    `${bold("Usage since reset:")} ${formatTokenCount(info.usageLifetime.totalTokens)} tok · ${info.usageLifetime.requests} req${info.usageStartedAt ? ` · started ${formatAge(info.usageStartedAt)}` : ""}`,
  ];
}

function resolveLanguageDisplay(
  info: Partial<StatusInfo> & { language?: { mode?: "auto" | "fixed"; fixed?: string; source?: string } },
): { mode: "auto" | "fixed"; fixed?: string; source?: string } {
  const mode = info.language?.mode;
  if (mode !== "auto" && mode !== "fixed") {
    return { mode: "auto" };
  }
  return {
    mode,
    fixed: info.language?.fixed,
    source: info.language?.source,
  };
}

function buildLines(info: StatusInfo, bold: (s: string) => string): string[] {
  const language = resolveLanguageDisplay(info);
  const storageLine = info.host.storage
    ? `${formatBytes(info.host.storage.usedBytes)} / ${formatBytes(info.host.storage.totalBytes)} (${info.host.storage.usedPct.toFixed(1)}%) on ${info.host.storage.mount}`
    : "unavailable";
  const cpuLoad = `${info.host.cpu.loadAvg.one}/${info.host.cpu.loadAvg.five}/${info.host.cpu.loadAvg.fifteen}`;
  const memoryBackendLine = `configured=${info.memory.configuredBackend} · active=${info.memory.activeBackend} · fallback=${info.memory.fallbackActive ? "yes" : "no"}`;
  const lines = [
    `${bold("OpenWolf")} v${info.version} (${info.commitHash})`,
    `${bold("Model:")} ${info.provider}/${info.model}`,
    `${bold("Thinking:")} ${info.thinkingLevel}`,
    `${bold("Profile:")} ${info.profile}`,
    `${bold("Account:")} ${info.accountId ?? "(default)"}`,
    `${bold("Language:")} ${language.mode}${language.fixed ? ` (${language.fixed})` : ""}${language.source ? ` [${language.source}]` : ""}`,
    ...(info.contextWindow ? [`${bold("Context window:")} ${formatTokenCount(info.contextWindow)}`] : []),
    `${bold("Compactions:")} ${info.compactionCount}`,
    `${bold("Uptime:")} ${info.uptime.minutes}m ${info.uptime.seconds}s`,
    `${bold("Memory:")} ${info.memoryMb.heap} MB heap / ${info.memoryMb.rss} MB RSS`,
    `${bold("Host:")} ${(info.host.hostname ?? "(hidden)")}${info.host.ip ? ` [${info.host.ip}]` : ""} · ${info.host.platform} ${info.host.release} (${info.host.arch})`,
    `${bold("RAM:")} ${formatBytes(info.host.ram.usedBytes)} / ${formatBytes(info.host.ram.totalBytes)} (${info.host.ram.usedPct.toFixed(1)}%)`,
    `${bold("CPU:")} ${info.host.cpu.cores} cores · load ${cpuLoad}${info.host.cpu.processCpuPct !== undefined ? ` · proc ${info.host.cpu.processCpuPct.toFixed(2)}%` : ""}`,
    `${bold("Storage:")} ${storageLine}`,
    `${bold("Sessions:")} ${info.sessionCount}`,
    `${bold("Session:")} ${info.sessionKey}`,
    `${bold("Active agent:")} ${info.activeAgent ?? "(none)"}`,
    `${bold("Memory backend:")} ${memoryBackendLine}`,
  ];
  if (info.channelPolicy?.modelOverride?.trim()) {
    const source = info.channelPolicy.modelOverrideSource?.trim();
    lines.push(
      `${bold("Channel model override:")} ${info.channelPolicy.modelOverride.trim()}${source ? ` [${source}]` : ""}`,
    );
  }
  if (info.channelPolicy?.modelFallbackReason?.trim()) {
    lines.push(`${bold("Channel model fallback:")} ${info.channelPolicy.modelFallbackReason.trim()}`);
  }
  if (info.channelPolicy?.defaultTarget?.trim()) {
    lines.push(`${bold("Channel default target:")} ${info.channelPolicy.defaultTarget.trim()}`);
  }
  if (info.memory.fallbackReason?.trim()) {
    lines.push(`${bold("Memory fallback reason:")} ${info.memory.fallbackReason.trim()}`);
  }
  if (info.memory.remediationHint?.trim()) {
    lines.push(`${bold("Memory hint:")} ${info.memory.remediationHint.trim()}`);
  }
  if (info.runtimeMode) {
    lines.push(`${bold("Runtime:")} ${info.runtimeMode}`);
  }
  if (info.sessionUpdatedAt) {
    lines.push(`${bold("Session updated:")} ${formatAge(info.sessionUpdatedAt)}`);
  }
  lines.push(
    "",
    `${bold("Model usage:")}`,
    ...formatModelUsageLines(info.byModel, bold),
  );
  const usageLines = buildUsageWindowLines(info, bold);
  if (usageLines.length > 0) {
    lines.push("", ...usageLines);
  }
  return lines;
}

function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "(missing)";
  if (trimmed.length <= 10) return "***";
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-6)}`;
}

export function formatStatusCli(info: StatusInfo): string {
  const b = (s: string) => s;
  return buildLines(info, b).join("\n");
}

export function formatStatusTelegram(info: StatusInfo): string {
  const b = (s: string) => `<b>${s}</b>`;
  const language = resolveLanguageDisplay(info);
  const lines: string[] = [
    `🐺 ${b("OpenWolf")} v${info.version} (${info.commitHash})`,
    `🧠 ${b("Model:")} ${info.provider}/${info.model}`,
  ];

  if (info.channelPolicy?.modelOverride?.trim()) {
    const source = info.channelPolicy.modelOverrideSource?.trim();
    lines.push(
      `🛰️ ${b("Channel model override:")} ${info.channelPolicy.modelOverride.trim()}${source ? ` [${source}]` : ""}`,
    );
  }
  if (info.channelPolicy?.modelFallbackReason?.trim()) {
    lines.push(`⚠️ ${b("Channel model fallback:")} ${info.channelPolicy.modelFallbackReason.trim()}`);
  }
  if (info.channelPolicy?.defaultTarget?.trim()) {
    lines.push(`📮 ${b("Channel default target:")} ${info.channelPolicy.defaultTarget.trim()}`);
  }

  if (info.provider.toLowerCase().includes("openrouter")) {
    const key = process.env.OPENROUTER_API_KEY?.trim();
    lines.push(`🔑 ${b("API key:")} ${key ? maskSecret(key) : "(missing OPENROUTER_API_KEY)"}`);
  } else if (info.provider.toLowerCase() === "minimax") {
    const key = process.env.MINIMAX_CODE_PLAN_KEY?.trim() || process.env.MINIMAX_API_KEY?.trim();
    lines.push(`🔑 ${b("API key:")} ${key ? maskSecret(key) : "(missing MINIMAX_CODE_PLAN_KEY or MINIMAX_API_KEY)"}`);
  } else if (info.provider.toLowerCase() === "minimax-cn") {
    const key = process.env.MINIMAX_CN_API_KEY?.trim() || process.env.MINIMAX_CODE_PLAN_KEY?.trim();
    lines.push(`🔑 ${b("API key:")} ${key ? maskSecret(key) : "(missing MINIMAX_CN_API_KEY)"}`);
  }

  lines.push(`⚙️ ${b("Runtime:")} ${info.runtimeMode ?? "direct"} · Think: ${info.thinkingLevel}`);
  lines.push(`🧾 ${b("Profile:")} ${info.profile}`);
  lines.push(`🆔 ${b("Account:")} ${info.accountId ?? "(default)"}`);
  lines.push(`🌐 ${b("Language:")} ${language.mode}${language.fixed ? ` (${language.fixed})` : ""}${language.source ? ` [${language.source}]` : ""}`);
  lines.push(`🧵 ${b("Session:")} ${info.sessionKey}${info.sessionUpdatedAt ? ` · updated ${formatAge(info.sessionUpdatedAt)}` : ""}`);
  lines.push(`🔄 ${b("Compactions:")} ${info.compactionCount}`);
  lines.push(`⏱ ${b("Uptime:")} ${info.uptime.minutes}m ${info.uptime.seconds}s`);
  lines.push(`💾 ${b("Memory:")} ${info.memoryMb.heap} MB heap / ${info.memoryMb.rss} MB RSS`);
  lines.push(`🖥️ ${b("Host:")} ${(info.host.hostname ?? "(hidden)")}${info.host.ip ? ` [${info.host.ip}]` : ""} · ${info.host.platform} ${info.host.release} (${info.host.arch})`);
  lines.push(`🧠 ${b("RAM:")} ${formatBytes(info.host.ram.usedBytes)} / ${formatBytes(info.host.ram.totalBytes)} (${info.host.ram.usedPct.toFixed(1)}%)`);
  lines.push(`⚡ ${b("CPU:")} ${info.host.cpu.cores} cores · load ${info.host.cpu.loadAvg.one}/${info.host.cpu.loadAvg.five}/${info.host.cpu.loadAvg.fifteen}${info.host.cpu.processCpuPct !== undefined ? ` · proc ${info.host.cpu.processCpuPct.toFixed(2)}%` : ""}`);
  if (info.host.storage) {
    lines.push(`🗄️ ${b("Storage:")} ${formatBytes(info.host.storage.usedBytes)} / ${formatBytes(info.host.storage.totalBytes)} (${info.host.storage.usedPct.toFixed(1)}%) on ${info.host.storage.mount}`);
  } else {
    lines.push(`🗄️ ${b("Storage:")} unavailable`);
  }
  lines.push(`👤 ${b("Active agent:")} ${info.activeAgent ?? "(none)"}`);
  lines.push(`🧷 ${b("Memory backend:")} configured=${info.memory.configuredBackend} · active=${info.memory.activeBackend} · fallback=${info.memory.fallbackActive ? "yes" : "no"}`);
  if (info.memory.fallbackReason?.trim()) {
    lines.push(`⚠️ ${b("Memory fallback:")} ${info.memory.fallbackReason.trim()}`);
  }
  if (info.memory.remediationHint?.trim()) {
    lines.push(`💡 ${b("Memory hint:")} ${info.memory.remediationHint.trim()}`);
  }
  lines.push(
    `📚 ${b("Context:")} ${info.contextWindow ? `0/${formatTokenCount(info.contextWindow)} (0%)` : "n/a"}`,
  );

  if (info.usage5h && info.usage7d && info.usageLifetime) {
    lines.push(
      `📈 ${b("Usage (5h):")} ${formatTokenCount(info.usage5h.totalTokens)} tok · ${info.usage5h.requests} req · ${formatPct(info.usage5h.shareOfWeeklyPct)} of 7d · resets in ${formatDuration(info.usage5h.resetInMs)}`,
    );
    lines.push(
      `📊 ${b("Usage (7d):")} ${formatTokenCount(info.usage7d.totalTokens)} tok · ${info.usage7d.requests} req · ${formatPct(info.usage7d.shareOfLifetimePct)} of since-reset · resets in ${formatDuration(info.usage7d.resetInMs)}`,
    );
    lines.push(
      `♻️ ${b("Usage since reset:")} ${formatTokenCount(info.usageLifetime.totalTokens)} tok · ${info.usageLifetime.requests} req${info.usageStartedAt ? ` · started ${formatAge(info.usageStartedAt)}` : ""}`,
    );
  }

  return lines.join("\n");
}

export function formatStatusDiscord(info: StatusInfo): string {
  const b = (s: string) => `**${s}**`;
  return buildLines(info, b).join("\n");
}

function buildServerLines(info: StatusInfo, cfg: OpenWolfConfig | undefined, bold: (s: string) => string): string[] {
  const storage = info.host.storage
    ? `${formatBytes(info.host.storage.usedBytes)} / ${formatBytes(info.host.storage.totalBytes)} (${info.host.storage.usedPct.toFixed(1)}%) on ${info.host.storage.mount}`
    : "unavailable";
  const lines = [
    `${bold("Server host:")} ${info.host.hostname ?? "(hidden)"}${info.host.ip ? ` [${info.host.ip}]` : ""}`,
    `${bold("OS:")} ${info.host.platform} ${info.host.release} (${info.host.arch})`,
    `${bold("Node:")} ${info.host.process.nodeVersion} (pid ${info.host.process.pid})`,
    `${bold("Uptime:")} ${formatDuration(info.host.process.uptimeSeconds * 1000)}`,
    `${bold("RAM:")} ${formatBytes(info.host.ram.usedBytes)} / ${formatBytes(info.host.ram.totalBytes)} (${info.host.ram.usedPct.toFixed(1)}%)`,
    `${bold("CPU:")} ${info.host.cpu.cores} cores · load ${info.host.cpu.loadAvg.one}/${info.host.cpu.loadAvg.five}/${info.host.cpu.loadAvg.fifteen}${info.host.cpu.processCpuPct !== undefined ? ` · proc ${info.host.cpu.processCpuPct.toFixed(2)}%` : ""}`,
    `${bold("Storage:")} ${storage}`,
    `${bold("Process:")} rss ${formatBytes(info.host.process.rssBytes)} · heap ${formatBytes(info.host.process.heapUsedBytes)} / ${formatBytes(info.host.process.heapTotalBytes)}`,
  ];
  if (cfg?.controlServer?.enabled) {
    const parts: string[] = [];
    if (cfg.controlServer.instanceId?.trim()) {
      parts.push(`id=${cfg.controlServer.instanceId.trim()}`);
    }
    if (cfg.controlServer.port) {
      parts.push(`port=${cfg.controlServer.port}`);
    }
    if (cfg.controlServer.cors !== undefined) {
      parts.push(`cors=${cfg.controlServer.cors ? "on" : "off"}`);
    }
    lines.push(`${bold("Control server:")} ${parts.join(" · ") || "enabled"}`);
  }
  return lines;
}

export function formatServerCli(info: StatusInfo, cfg?: OpenWolfConfig): string {
  return buildServerLines(info, cfg, (s) => s).join("\n");
}

export function formatServerTelegram(info: StatusInfo, cfg?: OpenWolfConfig): string {
  const lines = ["🖥️ <b>Server</b>", ...buildServerLines(info, cfg, (s) => `<b>${s}</b>`)];
  return lines.join("\n");
}

export function formatServerDiscord(info: StatusInfo, cfg?: OpenWolfConfig): string {
  const lines = ["**Server**", ...buildServerLines(info, cfg, (s) => `**${s}**`)];
  return lines.join("\n");
}

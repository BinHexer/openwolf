import process from "node:process";
import type { SessionEntry } from "./session-store.js";
import type { OpenWolfConfig, ThinkingLevel } from "./config.js";
import type { MemoryManagerStatus } from "./memory/manager.js";
import { getProfile } from "./config.js";
import { resolveChannelModelOverride } from "./channel-policy.js";
import { collectHostMetrics, type HostMetrics } from "./host-metrics.js";
import { getOpenWolfVersionInfo } from "./version.js";
import type { EffectiveLanguagePolicy } from "./language-policy.js";

export type RuntimeFacts = {
  openwolf: {
    version: string;
    commitHash: string;
  };
  llm: {
    provider: string;
    model: string;
    thinkingLevel: ThinkingLevel;
  };
  session: {
    key: string;
    id: string;
    profile: string;
    agentId?: string;
    teamId?: string;
    runtimeMode?: string;
  };
  channel: {
    id?: string;
    accountId?: string;
  };
  language: {
    mode: "auto" | "fixed";
    fixed?: string;
    source?: string;
  };
  server: {
    workspaceRoot: string;
    hostname?: string;
    ip?: string;
    platform: string;
    release: string;
    arch: string;
    nodeVersion: string;
    controlServer: {
      enabled: boolean;
      instanceId?: string;
      port?: number;
      cors?: boolean;
    };
  };
  soul: {
    loaded: boolean;
    path?: string;
  };
  memory: {
    configuredBackend: "builtin" | "qmd";
    activeBackend: "builtin" | "qmd";
    fallbackActive: boolean;
    fallbackReason?: string;
    readAllowed?: boolean;
    remediationHint?: string;
    memoryRootDir?: string;
    memoryPath?: string;
  };
};

export function resolveSessionLlm(
  cfg: OpenWolfConfig,
  entry: SessionEntry,
  context?: {
    channel?: string;
    accountId?: string;
  },
): { provider: string; model: string; thinkingLevel: ThinkingLevel } {
  const base = cfg.llm;
  const { profile } = getProfile(cfg, entry.profile);
  const channelOverride = resolveChannelModelOverride(cfg, {
    channel: context?.channel,
    accountId: context?.accountId,
  });
  const profileOverride = profile.llm ?? {};
  const override = entry.llmOverride ?? {};
  const provider = (override.provider ?? channelOverride?.provider ?? profileOverride.provider ?? base.provider).trim();
  const model = (override.model ?? channelOverride?.model ?? profileOverride.model ?? base.model).trim();
  const thinkingLevel = (
    override.thinkingLevel ??
    (profileOverride.thinkingLevel as ThinkingLevel | undefined) ??
    (base.thinkingLevel ?? "off")
  ) as ThinkingLevel;
  return { provider, model, thinkingLevel };
}

function sanitizePromptLiteral(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function formatOptional(value: string | undefined, fallback = "(n/a)"): string {
  const trimmed = value?.trim();
  return trimmed ? sanitizePromptLiteral(trimmed) : fallback;
}

export async function buildRuntimeFacts(params: {
  cfg: OpenWolfConfig;
  sessionKey: string;
  entry: SessionEntry;
  llm?: { provider: string; model: string; thinkingLevel: ThinkingLevel };
  runtimeMode?: string;
  channel?: string;
  accountId?: string;
  language?: EffectiveLanguagePolicy;
  soul?: string;
  soulPath?: string;
  memoryStatus?: MemoryManagerStatus;
  host?: HostMetrics;
}): Promise<RuntimeFacts> {
  const llm = params.llm ?? resolveSessionLlm(params.cfg, params.entry, {
    channel: params.channel,
    accountId: params.accountId,
  });
  const host =
    params.host ??
    (await collectHostMetrics({
      workspaceRoot: params.cfg.workspaceRoot,
      cfg: params.cfg,
      includeStorage: false,
      includeProcessCpu: false,
    }));
  const memoryStatus = params.memoryStatus;
  const configuredBackend = params.cfg.memory?.backend ?? "builtin";
  const activeBackend = memoryStatus?.activeBackend ?? configuredBackend;
  const fallbackActive = memoryStatus?.fallbackActive ?? configuredBackend !== activeBackend;
  const controlServer = params.cfg.controlServer;
  const versionInfo = await getOpenWolfVersionInfo();

  return {
    openwolf: {
      version: versionInfo.version,
      commitHash: versionInfo.commitHash,
    },
    llm: {
      provider: llm.provider,
      model: llm.model,
      thinkingLevel: llm.thinkingLevel,
    },
    session: {
      key: params.sessionKey,
      id: params.entry.sessionId,
      profile: params.entry.profile,
      agentId: params.entry.agentId,
      teamId: params.entry.teamId,
      runtimeMode: params.runtimeMode,
    },
    channel: {
      id: params.channel,
      accountId: params.accountId,
    },
    language: {
      mode: params.language?.mode ?? "auto",
      fixed: params.language?.fixed,
      source: params.language?.source,
    },
    server: {
      workspaceRoot: params.cfg.workspaceRoot,
      hostname: host.hostname,
      ip: host.ip,
      platform: host.platform,
      release: host.release,
      arch: host.arch,
      nodeVersion: process.version,
      controlServer: {
        enabled: controlServer?.enabled === true,
        instanceId: controlServer?.instanceId?.trim() || undefined,
        port: controlServer?.port,
        cors: controlServer?.cors,
      },
    },
    soul: {
      loaded: Boolean(params.soul?.trim()),
      path: params.soulPath,
    },
    memory: {
      configuredBackend,
      activeBackend,
      fallbackActive,
      fallbackReason: memoryStatus?.fallbackReason,
      readAllowed: memoryStatus?.readAllowed,
      remediationHint: memoryStatus?.remediationHint,
      memoryRootDir: memoryStatus?.memoryRootDir,
      memoryPath: memoryStatus?.memoryPath,
    },
  };
}

export function buildRuntimeFactsPromptBlock(facts: RuntimeFacts): string {
  const sessionBits = [
    `key=${sanitizePromptLiteral(facts.session.key)}`,
    `profile=${sanitizePromptLiteral(facts.session.profile)}`,
    `agent=${formatOptional(facts.session.agentId, "(none)")}`,
    `team=${formatOptional(facts.session.teamId, "(none)")}`,
  ];
  if (facts.session.runtimeMode) {
    sessionBits.push(`runtime=${sanitizePromptLiteral(facts.session.runtimeMode)}`);
  }

  const memoryBits = [
    `configured=${facts.memory.configuredBackend}`,
    `active=${facts.memory.activeBackend}`,
    `fallback=${facts.memory.fallbackActive ? "yes" : "no"}`,
  ];
  const channelBits = [
    `id=${formatOptional(facts.channel.id, "(unknown)")}`,
    `account=${formatOptional(facts.channel.accountId, "(default)")}`,
  ];
  const languageBits = [
    `mode=${facts.language.mode}`,
    `fixed=${formatOptional(facts.language.fixed, "(none)")}`,
    `source=${formatOptional(facts.language.source, "(unknown)")}`,
  ];
  if (facts.memory.fallbackReason?.trim()) {
    memoryBits.push(`reason=${sanitizePromptLiteral(facts.memory.fallbackReason)}`);
  }
  if (facts.memory.readAllowed !== undefined) {
    memoryBits.push(`readAllowed=${facts.memory.readAllowed ? "yes" : "no"}`);
  }
  if (facts.memory.memoryPath?.trim()) {
    memoryBits.push(`path=${sanitizePromptLiteral(facts.memory.memoryPath)}`);
  }

  const serverBits = [
    `host=${formatOptional(facts.server.hostname)}`,
    `os=${facts.server.platform} ${facts.server.release}`,
    `arch=${facts.server.arch}`,
    `node=${facts.server.nodeVersion}`,
    `workspace=${sanitizePromptLiteral(facts.server.workspaceRoot)}`,
  ];
  if (facts.server.ip?.trim()) {
    serverBits.push(`ip=${sanitizePromptLiteral(facts.server.ip)}`);
  }
  if (facts.server.controlServer.enabled) {
    const ctl: string[] = [];
    if (facts.server.controlServer.instanceId?.trim()) {
      ctl.push(`id=${sanitizePromptLiteral(facts.server.controlServer.instanceId)}`);
    }
    if (facts.server.controlServer.port) {
      ctl.push(`port=${facts.server.controlServer.port}`);
    }
    if (facts.server.controlServer.cors !== undefined) {
      ctl.push(`cors=${facts.server.controlServer.cors ? "on" : "off"}`);
    }
    if (ctl.length > 0) {
      serverBits.push(`control=${ctl.join(",")}`);
    }
  }

  return [
    "RUNTIME FACTS (authoritative):",
    `- OpenWolf: v${facts.openwolf.version} (${facts.openwolf.commitHash})`,
    `- LLM: ${facts.llm.provider}/${facts.llm.model} (thinking=${facts.llm.thinkingLevel})`,
    `- Session: ${sessionBits.join(" ")}`,
    `- Channel: ${channelBits.join(" ")}`,
    `- Language: ${languageBits.join(" ")}`,
    `- Server: ${serverBits.join(" ")}`,
    `- SOUL: loaded=${facts.soul.loaded ? "yes" : "no"} path=${formatOptional(facts.soul.path)}`,
    `- Memory: ${memoryBits.join(" ")}`,
    "",
    "Rule: these runtime facts are authoritative and override conflicting defaults. Answer model/server/config/SOUL/memory/language questions from these facts; if a fact exists above, do not answer \"unknown\".",
  ].join("\n");
}

#!/usr/bin/env node
import { Command } from "commander";
import process from "node:process";
import path from "node:path";
import os from "node:os";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { getDefaultOpenWolfEnvPaths, loadEnvFiles } from "../core/env-file.js";
import {
  loadConfig,
  getAgent,
  getTeam,
  resolveTeamSubagentLimits,
  resolveConfigPath,
  type OpenWolfConfig,
} from "../core/config.js";
import { OpenWolfCore, parseModelRef } from "../core/agent-runner.js";
import { startRepl } from "../cli/repl.js";
import { getAgentWorkspacePath, ensureAgentWorkspace, listAgentWorkspaces } from "../core/agent-workspace.js";
import { loadSoul, resolveSoulPath } from "../core/soul.js";
import { TeamOrchestrator } from "../core/team-orchestrator.js";
import { HeartbeatRunner } from "../core/heartbeat.js";
import { createCliApprovalAdapter } from "../cli/cli-approval-adapter.js";
import { ExecAllowlistStore } from "../core/exec-allowlist.js";
import { ProactiveMessenger } from "../core/proactive.js";
import {
  checkForUpdate,
  createBackup,
  installLatestVersion,
  isOlderVersion,
  resolvePackageMetadata,
  resolveUpdateTarget,
} from "../core/updater.js";
import { loginProvider, logoutProvider, listOAuthStatus } from "../core/oauth-login.js";
import { getOpenWolfVersionInfo } from "../core/version.js";
import { hasEnabledChannel } from "../core/channel-accounts.js";
import { resolveChannelDefaultTarget } from "../core/channel-policy.js";
import {
  collectCapabilityReport,
  collectHealthReport,
  collectDoctorReport,
  runSecurityAuditWithFix,
  runSecurityAudit,
} from "../core/insights.js";
import { getDaemonStatus } from "../daemon/daemon.js";
import { MemoryManager, appendCitationIfNeeded } from "../core/memory/manager.js";
import { resolveSessionLlm } from "../core/runtime-facts.js";
import {
  listWorkspaces,
  createWorkspace,
  cloneWorkspace,
  bootstrapWorkspace,
  doctorWorkspace,
} from "../core/workspace-manager.js";
import {
  callActive,
  callHangup,
  callLive,
  callOutbound,
  callRequestEnd,
  callRequestEndAll,
  callStatus,
  callTranscriptToken,
} from "../core/telephony.js";
import type { ChannelAdapter } from "../core/channel.js";
import { getOwnerDisplaySenderId } from "../core/security/owner-display.js";

function printHeaderLine(label: string): void {
  process.stdout.write(`${label}\n`);
  process.stdout.write("-".repeat(Math.max(label.length, 12)) + "\n");
}

function formatFindingLine(prefix: string, text: string): string {
  return `${prefix} ${text}`;
}

function formatProbeSummary(
  probe: {
    attempted: boolean;
    success: boolean;
    transport: string;
    method?: string;
    failureReason?: string;
    responseStatus?: number;
  } | undefined,
): string | null {
  if (!probe) return null;
  const parts = [
    `attempted=${probe.attempted}`,
    `success=${probe.success}`,
    `transport=${probe.transport}`,
  ];
  if (probe.method) parts.push(`method=${probe.method}`);
  if (typeof probe.responseStatus === "number") parts.push(`status=${probe.responseStatus}`);
  if (probe.failureReason) parts.push(`failureReason=${probe.failureReason}`);
  return parts.join(" ");
}

function parsePositiveInt(value?: string, context = "value"): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${context} must be a positive integer.`);
  }
  return parsed;
}

function parseJsonObjectOption(value: string | undefined, label: string): Record<string, unknown> | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function parseAgentFromSessionKey(sessionKey: string): string | undefined {
  const match = sessionKey.match(/:agent:([^:]+)/);
  return match?.[1]?.trim() || undefined;
}

function sortSubagentRuns<T extends { startedAt: number; runId: string }>(runs: T[]): T[] {
  return [...runs].sort((a, b) => (b.startedAt - a.startedAt) || a.runId.localeCompare(b.runId));
}

function hasOwnerDisplaySecret(cfg: OpenWolfConfig): boolean {
  return Boolean(cfg.security?.ownerDisplaySecret?.trim());
}

function maybeWarnOwnerDisplaySecretMissing(cfg: OpenWolfConfig): void {
  if (hasOwnerDisplaySecret(cfg)) {
    return;
  }
  process.stderr.write(
    "Warning: security.ownerDisplaySecret is not set; sender IDs are displayed in clear text.\n",
  );
}

function toOwnerDisplaySenderId(cfg: OpenWolfConfig, senderId: string): string {
  return getOwnerDisplaySenderId({ senderId, cfg });
}

async function createDeliveryAdapter(channel: string): Promise<ChannelAdapter> {
  switch (channel) {
    case "telegram": {
      const mod = await import("../telegram/channel-adapter.js");
      return new mod.TelegramChannelAdapter();
    }
    case "whatsapp": {
      const mod = await import("../whatsapp/channel-adapter.js");
      return new mod.WhatsAppChannelAdapter();
    }
    default:
      throw new Error(`Unsupported delivery channel: ${channel}. Supported: telegram, whatsapp`);
  }
}

async function confirmAction(prompt: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const response = (await rl.question(`${prompt} `)).trim().toLowerCase();
  rl.close();
  return response === "y" || response === "yes";
}

const DEFAULT_HEALTH_TIMEOUT_MS = 4_000;

async function main() {
  // Best-effort local env loading for dev/test. External env vars always win.
  await loadEnvFiles(getDefaultOpenWolfEnvPaths());

  const program = new Command();
  const versionInfo = await getOpenWolfVersionInfo();
  program
    .name("openwolf")
    .description("OpenWolf - minimal agent core + CLI + Telegram/WhatsApp (pi-agent-core)")
    .version(versionInfo.version, "-V, --app-version")
    .option("--config <path>", "Config path (default: ~/.openwolf/config.json)");

  program
    .command("version")
    .description("Show OpenWolf version and commit hash")
    .action(async () => {
      const info = await getOpenWolfVersionInfo();
      process.stdout.write(`OpenWolf v${info.version} (${info.commitHash})\n`);
    });

  program
    .command("run")
    .description("Run a single prompt")
    .argument("<prompt...>", "Prompt")
    .option("--session <key>", "Session key", "cli:default")
    .option("--profile <name>", "Profile id")
    .option("--provider <provider>", "LLM provider override (requires --model)")
    .option("--model <model>", "LLM model override (requires --provider)")
    .action(async (promptParts: string[], options: { session: string; profile?: string; provider?: string; model?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg, { approvalAdapter: createCliApprovalAdapter() });
      if (options.profile?.trim()) {
        await core.setProfile(options.session, options.profile.trim());
      }
      if ((options.provider?.trim() && !options.model?.trim()) || (!options.provider?.trim() && options.model?.trim())) {
        throw new Error("--provider and --model must be used together");
      }
      if (options.provider?.trim() && options.model?.trim()) {
        await core.setModel(options.session, { provider: options.provider.trim(), model: options.model.trim() });
      }
      const prompt = promptParts.join(" ").trim();
      const result = await core.runPrompt({
        sessionKey: options.session,
        prompt,
        agentId: parseAgentFromSessionKey(options.session),
        chatType: "direct",
        onEvent: (event) => {
          if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
            process.stdout.write(event.assistantMessageEvent.delta);
          }
        },
      });
      if (!result.text.endsWith("\n")) {
        process.stdout.write("\n");
      }
    });

  program
    .command("deliver")
    .description("Send a proactive message through a channel adapter")
    .argument("<channel>", "Channel id")
    .argument("<message...>", "Message content")
    .option("--target <id>", "Recipient id (optional when channels.defaultTo resolves)")
    .option("--account <id>", "Channel account id for multi-account adapters")
    .option("--json", "Output JSON")
    .action(async (
      channelArg: string,
      messageParts: string[],
      options: { target?: string; account?: string; json?: boolean },
    ) => {
      const rawChannel = channelArg.trim().toLowerCase();
      if (!rawChannel) {
        throw new Error("Channel is required.");
      }
      const channel = rawChannel;
      if (channel !== "telegram" && channel !== "whatsapp") {
        throw new Error("Channel must be telegram or whatsapp.");
      }
      const content = messageParts.join(" ").trim();
      if (!content) {
        throw new Error("Message content is required.");
      }

      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg, { approvalAdapter: createCliApprovalAdapter() });
      const adapter = await createDeliveryAdapter(channel);
      const messenger = new ProactiveMessenger(cfg.outboundPolicy, { cfg });
      messenger.registerAdapter(adapter);

      const accountId = options.account?.trim() || undefined;
      const targetHint = options.target?.trim() || resolveChannelDefaultTarget(cfg, { channel, accountId });
      let result: { ok: boolean; error?: string };
      try {
        await adapter.start({ core, cfg });
        result = await messenger.sendProactive({
          channel,
          accountId,
          target: options.target?.trim() || undefined,
          content,
        });
      } finally {
        await adapter.stop().catch(() => undefined);
      }

      if (options.json) {
        process.stdout.write(
          `${JSON.stringify({
            ok: result.ok,
            channel,
            accountId: accountId ?? null,
            target: targetHint ?? null,
            error: result.error,
          }, null, 2)}\n`,
        );
        if (!result.ok) {
          process.exitCode = 1;
        }
        return;
      }

      if (!result.ok) {
        throw new Error(result.error ?? "Delivery failed.");
      }
      process.stdout.write(
        `Delivered via ${channel} to ${targetHint ?? "(resolved by adapter)"}` + (accountId ? ` (account=${accountId})` : "") + "\n",
      );
    });

  program
    .command("telegram")
    .description("Start Telegram bot")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      if (!hasEnabledChannel(cfg, "telegram")) {
        throw new Error("Telegram channel not enabled. Set telegram token(s) in config.");
      }
      const core = new OpenWolfCore(cfg);
      const { OpenWolfServer } = await import("../core/server.js");
      const server = new OpenWolfServer({ cfg, core, channels: ["telegram"] });
      await server.start();
      process.stdout.write("Telegram channel running. Press Ctrl+C to stop.\n");

      const shutdown = async () => {
        process.stdout.write("\nStopping Telegram bot...\n");
        await server.stop();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
      await new Promise<void>(() => {});
    });

  program
    .command("whatsapp")
    .description("Start WhatsApp Business bot")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      if (!hasEnabledChannel(cfg, "whatsapp")) {
        throw new Error("WhatsApp channel not enabled. Set channels.whatsapp config.");
      }
      const core = new OpenWolfCore(cfg);
      const { OpenWolfServer } = await import("../core/server.js");
      const server = new OpenWolfServer({ cfg, core, channels: ["whatsapp"] });
      await server.start();
      process.stdout.write("WhatsApp channel running. Press Ctrl+C to stop.\n");

      const shutdown = async () => {
        process.stdout.write("\nStopping WhatsApp bot...\n");
        await server.stop();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
      await new Promise<void>(() => {});
    });

  program
  const sessionsCmd = program
    .command("sessions")
    .description("List sessions and run session maintenance");

  sessionsCmd.action(async () => {
    const cfg = await loadConfig(program.opts().config);
    const core = new OpenWolfCore(cfg);
    const sessions = await core.listSessions();
    for (const s of sessions) {
      process.stdout.write(
        `${s.sessionKey}\t${s.entry.sessionId}\tprofile=${s.entry.profile}\tupdatedAt=${new Date(
          s.entry.updatedAt,
        ).toISOString()}\n`,
      );
    }
  });

  sessionsCmd
    .command("cleanup")
    .description("Prune stale sessions and transcripts with optional disk-budget enforcement")
    .option("--dry-run", "Compute cleanup actions without writing changes")
    .option("--enforce", "Execute cleanup even when sessions.maintenance.mode is warn")
    .option("--json", "Output machine-readable JSON")
    .option("--agent <id>", "Target only sessions bound to one agent")
    .option("--all-agents", "Include agent-bound sessions in cleanup scope")
    .action(async (options: {
      dryRun?: boolean;
      enforce?: boolean;
      json?: boolean;
      agent?: string;
      allAgents?: boolean;
    }) => {
      if (options.agent?.trim() && options.allAgents) {
        throw new Error("--agent cannot be combined with --all-agents.");
      }
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const result = await core.cleanupSessions({
        dryRun: Boolean(options.dryRun),
        enforce: Boolean(options.enforce),
        agentId: options.agent?.trim() || undefined,
        allAgents: Boolean(options.allAgents),
      });

      if (options.json) {
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
        return;
      }

      process.stdout.write(`mode=${result.mode} dryRun=${result.dryRun}\n`);
      process.stdout.write(
        `target=${result.target.mode}${result.target.agentId ? ` (${result.target.agentId})` : ""}\n`,
      );
      process.stdout.write(
        `sessions: total=${result.summary.totalSessions} targeted=${result.summary.targetedSessions} removed=${result.summary.removedSessions}\n`,
      );
      process.stdout.write(
        `transcripts: removed=${result.summary.removedTranscripts} stale=${result.summary.stalePruned} capped=${result.summary.cappedPruned} disk=${result.summary.diskBudgetPruned}\n`,
      );
      process.stdout.write(
        `disk: before=${result.summary.diskBeforeBytes} after=${result.summary.diskAfterBytes}${result.summary.diskGoalBytes ? ` goal<=${result.summary.diskGoalBytes}` : ""}\n`,
      );
      for (const removed of result.removedSessions) {
        process.stdout.write(
          `removed\t${removed.sessionKey}\tsessionId=${removed.sessionId}\treason=${removed.reason}\n`,
        );
      }
      if (result.errors.length > 0) {
        for (const err of result.errors) {
          process.stderr.write(`cleanup warning: ${err}\n`);
        }
      }
    });

  program
    .command("server")
    .description("Show host/server metrics")
    .option("--session <key>", "Session key", "cli:default")
    .action(async (options: { session: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const { buildStatusInfo, formatServerCli } = await import("../core/status.js");
      const info = await buildStatusInfo({
        core,
        cfg,
        sessionKey: options.session,
        runtimeMode: "direct",
        channel: "cli",
        chatType: "direct",
      });
      process.stdout.write(formatServerCli(info, cfg) + "\n");
    });

  program
    .command("reset")
    .description("Reset a session (new sessionId)")
    .argument("<sessionKey>", "Session key")
    .action(async (sessionKey: string) => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const entry = await core.reset(sessionKey);
      process.stdout.write(`New sessionId: ${entry.sessionId}\n`);
    });

  program
    .command("profile")
    .description("Set a session profile")
    .argument("<sessionKey>", "Session key")
    .argument("<profileId>", "Profile id")
    .action(async (sessionKey: string, profileId: string) => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const entry = await core.setProfile(sessionKey, profileId);
      process.stdout.write(`Profile set: ${entry.profile}\n`);
    });

  program
    .command("model")
    .description("Set a session model override")
    .argument("<sessionKey>", "Session key")
    .argument("<providerModel>", "provider/model")
    .action(async (sessionKey: string, providerModel: string) => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const ref = parseModelRef(providerModel);
      const entry = await core.setModel(sessionKey, ref);
      const llm = resolveSessionLlm(cfg, entry);
      process.stdout.write(`Model override set: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})\n`);
    });

  // ---- subagent command group ----
  const subagentCmd = program.command("subagent").description("Inspect detached subagent runs");

  subagentCmd
    .command("list")
    .description("List tracked subagent runs")
    .option("--session <key>", "Filter by requester session key")
    .option("--json", "Output JSON")
    .action(async (options: { session?: string; json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const registry = core.getSubagentRegistry();
      const requesterSessionKey = options.session?.trim();
      const runs = requesterSessionKey
        ? await registry.listRunsByRequesterSession(requesterSessionKey)
        : await registry.listRuns();
      const ordered = sortSubagentRuns(runs);

      if (options.json) {
        process.stdout.write(`${JSON.stringify(ordered, null, 2)}\n`);
        return;
      }

      if (ordered.length === 0) {
        process.stdout.write("No subagent runs.\n");
        return;
      }

      for (const run of ordered) {
        process.stdout.write(
          `${run.runId}\t${run.status}\trequester=${run.requesterSessionKey}\tchild=${run.childSessionKey}\n`,
        );
      }
    });

  subagentCmd
    .command("focus")
    .description("Resolve run to child session key")
    .argument("<runIdOrChildSessionKey>", "Run id or child session key")
    .action(async (runIdOrChildSessionKey: string) => {
      const key = runIdOrChildSessionKey.trim();
      if (!key) {
        throw new Error("runIdOrChildSessionKey is required");
      }
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg);
      const registry = core.getSubagentRegistry();
      const run = await registry.resolveRun(key);
      if (!run) {
        throw new Error(`Subagent run not found: ${key}`);
      }
      process.stdout.write(`${run.childSessionKey}\n`);
    });

  // ---- agent command group ----
  const agentCmd = program.command("agent").description("Manage agents");

  agentCmd
    .command("list")
    .description("List all configured agents")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const items = cfg.agents?.items ?? {};
      if (Object.keys(items).length === 0) {
        process.stdout.write("No agents configured.\n");
        return;
      }
      for (const [id, agent] of Object.entries(items)) {
        process.stdout.write(`${id}\tname=${agent.name}\tprofile=${agent.profile}\n`);
      }
    });

  agentCmd
    .command("status")
    .description("Show agent workspace status")
    .argument("<id>", "Agent id")
    .action(async (id: string) => {
      const cfg = await loadConfig(program.opts().config);
      const { agent } = getAgent(cfg, id);
      const workspacePath = getAgentWorkspacePath(id, cfg);
      const soulPath = resolveSoulPath(workspacePath, agent.soulPath);
      const soul = await loadSoul(soulPath);
      process.stdout.write(`Agent: ${id}\n`);
      process.stdout.write(`Name: ${agent.name}\n`);
      process.stdout.write(`Profile: ${agent.profile}\n`);
      process.stdout.write(`Workspace: ${workspacePath}\n`);
      process.stdout.write(`SOUL.md: ${soul ? "exists" : "not found"}\n`);
    });

  agentCmd
    .command("init")
    .description("Initialize agent workspace + SOUL.md")
    .argument("<id>", "Agent id")
    .action(async (id: string) => {
      const cfg = await loadConfig(program.opts().config);
      getAgent(cfg, id); // validate agent exists
      const workspacePath = await ensureAgentWorkspace(id, cfg);
      process.stdout.write(`Agent workspace initialized: ${workspacePath}\n`);
    });

  // ---- team command group ----
  const teamCmd = program.command("team").description("Manage teams");

  teamCmd
    .command("list")
    .description("List all configured teams")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const items = cfg.teams?.items ?? {};
      if (Object.keys(items).length === 0) {
        process.stdout.write("No teams configured.\n");
        return;
      }
      for (const [id, team] of Object.entries(items)) {
        process.stdout.write(
          `${id}\tname=${team.name}\tagents=[${team.agents.join(",")}]\tleader=${team.leader}\tmode=${team.mode}\n`,
        );
      }
    });

  teamCmd
    .command("run")
    .description("Run a team goal")
    .argument("<teamId>", "Team id")
    .argument("<goal...>", "Goal prompt")
    .action(async (teamId: string, goalParts: string[]) => {
      const cfg = await loadConfig(program.opts().config);
      const { team } = getTeam(cfg, teamId);
      const core = new OpenWolfCore(cfg);
      const goal = goalParts.join(" ").trim();

      const orchestrator = new TeamOrchestrator(
        cfg.teams?.items ?? {},
        cfg.agents?.items ?? {},
        async ({ agentId, sessionKey, prompt }) => {
          const result = await core.runPrompt({ sessionKey, prompt, agentId, teamId, chatType: "unknown" });
          return result.text;
        },
        {
          ...resolveTeamSubagentLimits(cfg, team),
        },
      );

      const result = await orchestrator.runTeam({
        sessionKey: `team:${teamId}`,
        teamId,
        goal,
        onEvent: (e) => {
          switch (e.type) {
            case "chain_start":
              process.stdout.write(`[chain_start] team=${e.teamId} leader=${e.leader} goal="${e.goal}"\n`);
              break;
            case "agent_start":
              process.stdout.write(`[agent_start] agent=${e.agentId} step=${e.step}\n`);
              break;
            case "agent_done":
              process.stdout.write(`[agent_done] agent=${e.agentId} step=${e.step} response=${e.response.slice(0, 200)}\n`);
              break;
            case "handoff":
              process.stdout.write(`[handoff] from=${e.from} to=${Array.isArray(e.to) ? e.to.join(",") : e.to} step=${e.step}\n`);
              break;
            case "chain_end":
              process.stdout.write(`[chain_end] team=${e.teamId} totalSteps=${e.totalSteps}\n`);
              break;
          }
        },
      });

      process.stdout.write(`\n--- Final Result ---\n${result.finalResponse}\n`);
    });

  teamCmd
    .command("visualize")
    .description("Live team visualizer dashboard")
    .argument("[teamId]", "Team id (default: show all)")
    .option("--events-dir <dir>", "Events directory")
    .action(async (teamId?: string, options?: { eventsDir?: string }) => {
      const { startVisualizer } = await import("../tui/visualizer.js");
      startVisualizer({ teamId: teamId ?? "all", eventsDir: options?.eventsDir });
    });

  // ---- heartbeat command group ----
  const heartbeatCmd = program.command("heartbeat").description("Manage heartbeat");

  heartbeatCmd
    .command("start")
    .description("Start heartbeat")
    .option("--interval <ms>", "Override interval in milliseconds")
    .action(async (options: { interval?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      if (!cfg.heartbeat) {
        throw new Error("No heartbeat config found in config file.");
      }
      const core = new OpenWolfCore(cfg);
      const intervalMs = options.interval ? Number(options.interval) : cfg.heartbeat.intervalMs;
      const agentIds = cfg.heartbeat.agents ?? Object.keys(cfg.agents?.items ?? {});

      const runner = new HeartbeatRunner({
        agents: agentIds.map((agentId) => ({ agentId })),
        defaultPrompt: cfg.heartbeat.defaultPrompt,
        intervalMs,
        runPrompt: async ({ sessionKey, prompt }) => {
          const agentId = sessionKey.startsWith("heartbeat:") ? sessionKey.slice("heartbeat:".length).trim() : undefined;
          return await core.runPrompt({ sessionKey, prompt, agentId: agentId || undefined, chatType: "unknown" });
        },
        onEvent: (e) => {
          const ts = new Date(e.timestamp).toISOString();
          switch (e.type) {
            case "heartbeat_start":
              process.stdout.write(`[${ts}] heartbeat_start agent=${e.agentId}\n`);
              break;
            case "heartbeat_done":
              process.stdout.write(`[${ts}] heartbeat_done agent=${e.agentId} response=${e.response.slice(0, 200)}\n`);
              break;
            case "heartbeat_error":
              process.stderr.write(`[${ts}] heartbeat_error agent=${e.agentId} error=${e.error}\n`);
              break;
            case "heartbeat_cycle_done":
              process.stdout.write(`[${ts}] heartbeat_cycle_done agents=${e.agentCount}\n`);
              break;
          }
        },
      });

      const ac = new AbortController();
      process.on("SIGINT", () => {
        process.stdout.write("\nStopping heartbeat...\n");
        runner.stop();
        ac.abort();
        process.exit(0);
      });

      runner.start(ac.signal);
      process.stdout.write(`Heartbeat started (interval=${intervalMs}ms, agents=[${agentIds.join(",")}]). Press Ctrl+C to stop.\n`);

      // Keep process alive
      await new Promise<void>(() => {});
    });

  heartbeatCmd
    .command("stop")
    .description("Stop heartbeat (info)")
    .action(() => {
      process.stdout.write("Heartbeat runs until the process ends. Use Ctrl+C in the heartbeat start process to stop it.\n");
    });

  // ---- auth command group ----
  program
    .command("login")
    .description("Login to an OAuth provider (e.g. anthropic, openai-codex)")
    .argument("<provider>", "Provider id")
    .action(async (provider: string) => {
      await loginProvider(provider.trim());
    });

  program
    .command("logout")
    .description("Remove OAuth credentials for a provider")
    .argument("<provider>", "Provider id")
    .action(async (provider: string) => {
      await logoutProvider(provider.trim());
    });

  program
    .command("auth")
    .description("Show OAuth login status for all providers")
    .action(async () => {
      await listOAuthStatus();
    });

  // ---- update command ----
  program
    .command("update")
    .description("Check for updates or install a specific release/channel")
    .option("--check", "Only check for updates")
    .option("--install", "Install target version/channel when an update is available")
    .option("--auto", "Install target version/channel without prompt")
    .option("--force", "Reinstall target version even if already current")
    .option("--version <version>", "Install an explicit version/tag (e.g. 1.2.3, latest)")
    .option("--rollback <version>", "Rollback to a previous version")
    .option("--channel <channel>", "Update channel: stable|beta|dev")
    .option("--prefix <dir>", "npm global prefix override")
    .option("--registry <url>", "npm registry override")
    .option("--dry-run", "Print install command only")
    .option("--backup", "Create a backup before installing")
    .option("--non-interactive", "Deterministic automation mode with explicit exit codes")
    .option("--json", "Output JSON")
    .action(async (options: {
      check?: boolean;
      install?: boolean;
      auto?: boolean;
      force?: boolean;
      version?: string;
      rollback?: string;
      channel?: string;
      prefix?: string;
      registry?: string;
      dryRun?: boolean;
      backup?: boolean;
      nonInteractive?: boolean;
      json?: boolean;
    }) => {
      const UPDATE_EXIT_CODES = {
        ok: 0,
        updateAvailable: 20,
        checkFailed: 21,
        installFailed: 22,
        invalidArgs: 23,
      } as const;

      type UpdateStatus =
        | "checked"
        | "up_to_date"
        | "update_available"
        | "installed"
        | "dry_run"
        | "aborted"
        | "check_failed"
        | "install_failed"
        | "invalid_args";

      const configOverride = program.opts().config as string | undefined;
      const cfg = await loadConfig(configOverride).catch(() => undefined);
      const updateDefaults = cfg?.updates;

      const explicitVersion = options.version?.trim();
      const rollbackVersion = options.rollback?.trim();
      const requestedVersion = rollbackVersion || explicitVersion;

      const packageMeta = await resolvePackageMetadata();
      const packageName = packageMeta.packageName;
      const currentVersion = packageMeta.version;
      const packageInstallDir = packageMeta.packageJsonPath
        ? path.dirname(packageMeta.packageJsonPath)
        : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

      const registry = options.registry?.trim()
        || process.env.OPENWOLF_NPM_REGISTRY?.trim()
        || updateDefaults?.registry?.trim()
        || undefined;
      const npmPrefix = options.prefix?.trim()
        || process.env.OPENWOLF_NPM_PREFIX?.trim()
        || updateDefaults?.npmPrefix?.trim()
        || undefined;

      const automationMode = options.nonInteractive === true
        || options.auto === true
        || options.json === true
        || options.check === true;
      const installByFlags = options.install === true || options.auto === true || options.force === true;
      const implicitInstallByVersion = Boolean(requestedVersion) && options.check !== true;
      const shouldInstall = installByFlags || implicitInstallByVersion;

      const report: {
        ok: boolean;
        code: number;
        status: UpdateStatus;
        packageName: string;
        currentVersion: string;
        channel: string;
        distTag: string;
        explicitVersion: boolean;
        requestedVersion?: string;
        targetVersion?: string;
        latestVersion?: string;
        updateAvailable?: boolean;
        checkedAt?: string;
        installRequested: boolean;
        installed: boolean;
        dryRun: boolean;
        command?: string;
        backupPath?: string;
        npmPrefix?: string;
        registry?: string;
        message?: string;
        error?: string;
      } = {
        ok: true,
        code: UPDATE_EXIT_CODES.ok,
        status: "checked",
        packageName,
        currentVersion,
        channel: options.channel?.trim() || updateDefaults?.channel || "stable",
        distTag: "latest",
        explicitVersion: Boolean(requestedVersion),
        requestedVersion: requestedVersion || undefined,
        installRequested: shouldInstall,
        installed: false,
        dryRun: options.dryRun === true,
        npmPrefix,
        registry,
      };

      const emitReport = (): void => {
        if (options.json) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          process.stdout.write(`Package: ${report.packageName}\n`);
          process.stdout.write(`Current version: ${report.currentVersion}\n`);
          process.stdout.write(`Channel: ${report.channel} (dist-tag: ${report.distTag})\n`);
          if (report.latestVersion) {
            process.stdout.write(`Latest version: ${report.latestVersion}\n`);
          }
          if (report.targetVersion) {
            process.stdout.write(`Target version: ${report.targetVersion}\n`);
          }
          if (report.checkedAt) {
            process.stdout.write(`Last checked: ${report.checkedAt}\n`);
          }
          if (typeof report.updateAvailable === "boolean") {
            process.stdout.write(`Update available: ${report.updateAvailable ? "yes" : "no"}\n`);
          }
          if (report.npmPrefix) {
            process.stdout.write(`npm prefix: ${report.npmPrefix}\n`);
          }
          if (report.registry) {
            process.stdout.write(`registry: ${report.registry}\n`);
          }
          if (report.backupPath) {
            process.stdout.write(`Backup created at ${report.backupPath}\n`);
          }
          if (report.command) {
            process.stdout.write(`Command: ${report.command}\n`);
          }
          if (report.message) {
            process.stdout.write(`${report.message}\n`);
          }
          if (report.error) {
            process.stderr.write(`${report.error}\n`);
          }
        }
        if (report.code !== 0) {
          process.exitCode = report.code;
        }
      };

      if (explicitVersion && rollbackVersion) {
        report.ok = false;
        report.status = "invalid_args";
        report.code = UPDATE_EXIT_CODES.invalidArgs;
        report.error = "--version and --rollback are mutually exclusive.";
        emitReport();
        return;
      }

      let target;
      try {
        target = resolveUpdateTarget({ version: requestedVersion, channel: report.channel });
      } catch (err) {
        report.ok = false;
        report.status = "invalid_args";
        report.code = UPDATE_EXIT_CODES.invalidArgs;
        report.error = err instanceof Error ? err.message : String(err);
        emitReport();
        return;
      }
      report.channel = target.channel;
      report.distTag = target.distTag;
      report.explicitVersion = target.explicitVersion;

      if (updateDefaults?.allowPrerelease === false && target.channel !== "stable" && !requestedVersion) {
        report.ok = false;
        report.status = "invalid_args";
        report.code = UPDATE_EXIT_CODES.invalidArgs;
        report.error = `Channel ${target.channel} is blocked by config updates.allowPrerelease=false.`;
        emitReport();
        return;
      }

      let info: Awaited<ReturnType<typeof checkForUpdate>> | null = null;
      if (!target.explicitVersion) {
        info = await checkForUpdate({
          packageName,
          packageJsonPath: packageMeta.packageJsonPath,
          channel: target.channel,
          forceCheck: shouldInstall || options.check === true || options.force === true,
        });
        if (!info) {
          report.ok = false;
          report.status = "check_failed";
          report.code = UPDATE_EXIT_CODES.checkFailed;
          report.error = "Could not check the npm registry for updates.";
          emitReport();
          return;
        }
      }

      report.latestVersion = info?.latest;
      report.checkedAt = info ? new Date(info.checkedAt).toISOString() : undefined;
      const targetVersion = target.explicitVersion ? target.targetVersion : info?.latest || target.targetVersion;
      report.targetVersion = targetVersion;

      const hasUpdate = options.force === true
        ? true
        : target.explicitVersion
          ? currentVersion.trim() !== targetVersion.trim()
          : Boolean(info?.available);
      report.updateAvailable = hasUpdate;

      if (shouldInstall) {
        if (!hasUpdate && options.force !== true) {
          report.status = "up_to_date";
          report.message = "No update action needed.";
          emitReport();
          return;
        }

        const interactive = options.auto !== true && options.nonInteractive !== true && options.json !== true;
        if (interactive) {
          const install = await confirmAction(`Install ${packageName}@${targetVersion}? (y/N)`);
          if (!install) {
            report.status = "aborted";
            report.message = "Update aborted.";
            emitReport();
            return;
          }
        }

        const shouldBackup = options.backup === true || (options.auto === true && updateDefaults?.auto?.backup === true);
        if (shouldBackup) {
          report.backupPath = await createBackup({ installDir: packageInstallDir, version: currentVersion });
        }

        try {
          const result = await installLatestVersion({
            packageName,
            targetVersion,
            dryRun: options.dryRun === true,
            npmPrefix,
            registry,
          });
          report.command = result.command;
          report.dryRun = result.dryRun;
          report.status = result.dryRun ? "dry_run" : "installed";
          report.installed = !result.dryRun;
          report.message = result.dryRun ? "Dry run complete." : "Update installed.";
          if (!options.json) {
            if (result.stdout.trim()) {
              process.stdout.write(`${result.stdout}\n`);
            }
            if (result.stderr.trim()) {
              process.stderr.write(`${result.stderr}\n`);
            }
          }
          emitReport();
          return;
        } catch (err) {
          report.ok = false;
          report.status = "install_failed";
          report.code = UPDATE_EXIT_CODES.installFailed;
          report.error = err instanceof Error ? err.message : String(err);
          emitReport();
          return;
        }
      }

      report.status = hasUpdate ? "update_available" : "up_to_date";
      report.message = hasUpdate ? "Update available." : "No update action needed.";
      if (hasUpdate && automationMode) {
        report.code = UPDATE_EXIT_CODES.updateAvailable;
      }
      emitReport();
    });

  // ---- daemon commands ----
  program
    .command("start")
    .description("Start OpenWolf daemon")
    .action(async () => {
      const { startDaemon } = await import("../daemon/daemon.js");
      await startDaemon({ configPath: program.opts().config });
      process.stdout.write("OpenWolf daemon started.\n");
    });

  program
    .command("stop")
    .description("Stop OpenWolf daemon")
    .action(async () => {
      const { stopDaemon } = await import("../daemon/daemon.js");
      await stopDaemon();
      process.stdout.write("OpenWolf daemon stopped.\n");
    });

  program
    .command("restart")
    .description("Restart OpenWolf daemon")
    .action(async () => {
      const { restartDaemon } = await import("../daemon/daemon.js");
      await restartDaemon({ configPath: program.opts().config });
      process.stdout.write("OpenWolf daemon restarted.\n");
    });

  program
    .command("status")
    .description("Show daemon status")
    .action(async () => {
      const status = await getDaemonStatus();
      if (status.running) {
        process.stdout.write(`OpenWolf is running (PID: ${status.pid ?? "unknown"})\n`);
      } else {
        process.stdout.write("OpenWolf is not running.\n");
      }
    });

  program
    .command("capabilities")
    .description("Show what OpenWolf can do and what is enabled")
    .option("--json", "Output JSON")
    .option("--profile <id>", "Profile id to evaluate")
    .option("--schema-version <n>", "Schema version for output format")
    .action(async (options: { json?: boolean; profile?: string; schemaVersion?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const profileId = options.profile?.trim();
      const report = collectCapabilityReport(cfg, profileId, { schemaVersion: options.schemaVersion });

      if (options.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        return;
      }

      process.stdout.write(`OpenWolf capability report (${report.generatedAt})\n`);
      printHeaderLine(`Profile: ${report.profile}`);

      process.stdout.write("Channels:\n");
      for (const channel of report.channels) {
        const state = channel.enabled ? "enabled" : "disabled";
        process.stdout.write(`- ${channel.name}: ${state}\n`);
        for (const check of channel.checks) {
          process.stdout.write(`  * ${check}\n`);
        }
        for (const warning of channel.warnings) {
          process.stdout.write(`  ! ${warning}\n`);
        }
      }

      process.stdout.write("Tools:\n");
      process.stdout.write(`  enabled: ${report.tools.enabled.join(", ") || "(none)"}\n`);
      process.stdout.write(`  disabled: ${report.tools.disabled.join(", ") || "(none)"}\n`);

      process.stdout.write("What it can do:\n");
      for (const item of report.can) {
        process.stdout.write(`- ${item}\n`);
      }

      process.stdout.write("What it cannot do:\n");
      for (const item of report.cannot) {
        process.stdout.write(`- ${item}\n`);
      }
    });

  program
    .command("health")
    .description("Run local health checks (filesystem + channel + daemon)")
    .option("--json", "Output JSON")
    .option("--deep", "Probe configured channels (Telegram/Discord/Slack/WhatsApp/Gmail/Lettermint)")
    .option("--timeout <ms>", "Probe timeout in milliseconds", String(DEFAULT_HEALTH_TIMEOUT_MS))
    .option("--schema-version <n>", "Schema version for output format")
    .action(async (options: { json?: boolean; deep?: boolean; timeout?: string; schemaVersion?: string }) => {
      const configPath = resolveConfigPath(program.opts().config);
      const cfg = await loadConfig(program.opts().config);
      const timeoutMs = parsePositiveInt(options.timeout, "--timeout");
      const report = await collectHealthReport(cfg, configPath, {
        deep: options.deep === true,
        timeoutMs,
        schemaVersion: options.schemaVersion,
      });
      const daemon = await getDaemonStatus();

      report.daemon.running = daemon.running;
      if (daemon.running && daemon.pid) {
        report.daemon.pid = daemon.pid;
      }

      if (options.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        return;
      }

      printHeaderLine(`OpenWolf health (${report.generatedAt})`);
      process.stdout.write(`Status: ${report.status} (${report.riskScore}/100)\n`);
      process.stdout.write(`Last checked: ${report.lastChecked}\n`);
      process.stdout.write(
        `Daemon: ${report.daemon.running ? `running (pid=${report.daemon.pid ?? "n/a"})` : "stopped"}\n`,
      );
      process.stdout.write(`Log path: ${report.daemon.logDir}\n`);
      process.stdout.write(
        `Workspace: ${report.workspace.path} (${report.workspace.exists ? "exists" : "missing"}) read=${report.workspace.readable} write=${report.workspace.writable}\n`,
      );
      process.stdout.write(`  note: ${report.workspace.note}\n`);
      process.stdout.write(`Config path: ${report.filesystem.configPath.path}\n`);
      process.stdout.write(
        `  read=${report.filesystem.configPath.readable} write=${report.filesystem.configPath.writable}\n`,
      );
      process.stdout.write(
        `  warnings: ${report.filesystem.configPath.warnings.join(", ") || "none"}\n`,
      );
      process.stdout.write(`Dependencies:\n`);
      for (const dep of report.filesystem.dependencies) {
        process.stdout.write(`  - ${dep.name}: ${dep.ok ? "ok" : "missing"}${dep.path ? ` (${dep.path})` : ""}\n`);
      }

      process.stdout.write("Channels:\n");
      for (const channel of report.channels) {
        const diagnostic = report.channelDiagnostics?.find((entry) => entry.id === channel.id);
        process.stdout.write(`- ${channel.name}: ${channel.status}${diagnostic ? ` (risk=${diagnostic.risk})` : ""}\n`);
        for (const check of channel.checks) {
          process.stdout.write(`  - ${check}\n`);
        }
        if (diagnostic?.failureReasons.length) {
          process.stdout.write(`  - failureReasons: ${diagnostic.failureReasons.join(", ")}\n`);
        }
        for (const hint of diagnostic?.remediationHints ?? []) {
          process.stdout.write(`  - remediation: ${hint}\n`);
        }
      }

      if (report.deepChecks.length > 0) {
        process.stdout.write("Deep checks:\n");
        for (const check of report.deepChecks) {
          process.stdout.write(`- ${check.name}: ${check.status}${check.latencyMs ? ` (${check.latencyMs}ms)` : ""}\n`);
          process.stdout.write(`  - ${check.detail}\n`);
          if (check.failureReason) {
            process.stdout.write(`  - failureReason: ${check.failureReason}\n`);
          }
          const probeSummary = formatProbeSummary(check.probe);
          if (probeSummary) {
            process.stdout.write(`  - probe: ${probeSummary}\n`);
          }
        }
      }

      process.stdout.write(`Log directory: ${report.filesystem.logDir.path}\n`);
      process.stdout.write(
        `  exists=${report.filesystem.logDir.exists} read=${report.filesystem.logDir.readable} write=${report.filesystem.logDir.writable}\n`,
      );
      process.stdout.write(`  warnings: ${report.filesystem.logDir.warnings.join(", ") || "none"}\n`);

      if (report.summary.length > 0) {
        process.stdout.write("Summary:\n");
        for (const summaryLine of report.summary) {
          process.stdout.write(`- ${summaryLine}\n`);
        }
      }
    });

  program
    .command("doctor")
    .description("Run local health, capability, and security checks")
    .option("--json", "Output JSON")
    .option("--deep", "Run deep probes and include filesystem checks")
    .option("--timeout <ms>", "Probe timeout in milliseconds", String(DEFAULT_HEALTH_TIMEOUT_MS))
    .option("--fix", "Attempt safe remediation for supported findings", false)
    .option("--schema-version <n>", "Schema version for output format")
    .action(
      async (options: { json?: boolean; deep?: boolean; timeout?: string; fix?: boolean; schemaVersion?: string }) => {
        const configPath = resolveConfigPath(program.opts().config);
        const cfg = await loadConfig(program.opts().config);
        const timeoutMs = parsePositiveInt(options.timeout, "--timeout");

        const report = await collectHealthReport(cfg, configPath, {
          deep: options.deep === true,
          timeoutMs,
          schemaVersion: options.schemaVersion,
        });
        const daemon = await getDaemonStatus();
        report.daemon.running = daemon.running;
        if (daemon.running && daemon.pid) {
          report.daemon.pid = daemon.pid;
        }

        const capability = collectCapabilityReport(cfg, undefined, { schemaVersion: options.schemaVersion });
        const security = options.fix
          ? await runSecurityAuditWithFix(cfg, { configPath, includeFilesystem: true, schemaVersion: options.schemaVersion })
          : {
              report: await runSecurityAudit(cfg, { configPath, includeFilesystem: true, schemaVersion: options.schemaVersion }),
              fixed: [],
              skipped: [],
              errors: [],
            };
        const doctorReport = collectDoctorReport(
          { health: report, capability, security: security.report },
          { schemaVersion: options.schemaVersion },
        );

        if (options.json) {
          process.stdout.write(
            `${JSON.stringify({ ...doctorReport, fix: { fixed: security.fixed, skipped: security.skipped, errors: security.errors } }, null, 2)}\n`,
          );
          return;
        }

        printHeaderLine(`OpenWolf doctor (${doctorReport.generatedAt})`);
        process.stdout.write(`Health: ${report.status} (${report.riskScore}/100)\n`);
        process.stdout.write(`Last checked: ${report.lastChecked}\n`);
        process.stdout.write(
          `Daemon: ${report.daemon.running ? `running (pid=${report.daemon.pid ?? "n/a"})` : "stopped"}\n`,
        );
        process.stdout.write(`Workspace: ${report.workspace.path} (${report.workspace.exists ? "exists" : "missing"})\n`);
        process.stdout.write(`Config path: ${report.filesystem.configPath.path}\n`);
        if ((report.channelDiagnostics?.length ?? 0) > 0) {
          process.stdout.write("Channel diagnostics:\n");
          for (const channel of report.channelDiagnostics ?? []) {
            process.stdout.write(`- ${channel.name}: status=${channel.status} risk=${channel.risk}\n`);
          }
        }

        if (security.fixed.length > 0) {
          process.stdout.write("Security fixes applied:\n");
          for (const fix of security.fixed) {
            process.stdout.write(`- ${fix}\n`);
          }
        }
        if (security.errors.length > 0) {
          process.stdout.write("Security fix errors:\n");
          for (const error of security.errors) {
            process.stdout.write(`- ${error}\n`);
          }
        }
        if (security.skipped.length > 0) {
          process.stdout.write("Security skip notes:\n");
          for (const noteLine of security.skipped) {
            process.stdout.write(`- ${noteLine}\n`);
          }
        }

        process.stdout.write(
          `Security: critical=${security.report.summary.critical} warn=${security.report.summary.warn} info=${security.report.summary.info}\n`,
        );
        process.stdout.write(
          `Security impact: safe=${security.report.impactSummary.safe} manual-review=${security.report.impactSummary["manual-review"]}\n`,
        );
        if (security.report.deepProbeMetadata) {
          process.stdout.write(
            `Security deep probes: attempted=${security.report.deepProbeMetadata.summary.attempted} succeeded=${security.report.deepProbeMetadata.summary.succeeded} failed=${security.report.deepProbeMetadata.summary.failed} skipped=${security.report.deepProbeMetadata.summary.skipped}\n`,
          );
        }
        if (security.report.findings.length === 0) {
          process.stdout.write("No security findings.\n");
        } else {
          process.stdout.write("Security findings:\n");
          for (const finding of security.report.findings) {
            process.stdout.write(
              `- [${finding.severity}][${finding.impact}] ${finding.id}: ${finding.title}\n`,
            );
            process.stdout.write(formatFindingLine("  ", `detail: ${finding.detail}`) + "\n");
            if (finding.recommendation?.trim()) {
              process.stdout.write(formatFindingLine("  ", `fix: ${finding.recommendation}`) + "\n");
            }
          }
        }

        if ((doctorReport.remediation?.steps.length ?? 0) > 0) {
          process.stdout.write("Remediation steps:\n");
          for (const step of doctorReport.remediation?.steps ?? []) {
            process.stdout.write(`- [${step.priority}][${step.source}] ${step.title}\n`);
            process.stdout.write(`  - reason: ${step.reason}\n`);
            for (const action of step.actions) {
              process.stdout.write(`  - action: ${action}\n`);
            }
          }
        } else {
          process.stdout.write("Remediation: none.\n");
        }

        process.stdout.write("Capabilities:\n");
        process.stdout.write(`Profile: ${capability.profile}\n`);
        process.stdout.write("Can:\n");
        for (const line of capability.can) {
          process.stdout.write(`- ${line}\n`);
        }
        process.stdout.write("Cannot:\n");
        for (const line of capability.cannot) {
          process.stdout.write(`- ${line}\n`);
        }
      },
    );

  program
    .command("security-audit")
    .description("Run security posture checks")
    .option("--json", "Output JSON")
    .option("--deep", "Run filesystem permission checks")
    .option("--fix", "Attempt safe remediation for supported findings")
    .option("--schema-version <n>", "Schema version for output format")
    .action(async (options: { json?: boolean; deep?: boolean; fix?: boolean; schemaVersion?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const configPath = resolveConfigPath(program.opts().config);
      const includeFilesystem = options.deep === true;
      const runFix = options.fix === true;
      const result = runFix
        ? await runSecurityAuditWithFix(cfg, {
            configPath,
            includeFilesystem,
            schemaVersion: options.schemaVersion,
          })
        : {
            report: await runSecurityAudit(cfg, {
              configPath,
              includeFilesystem,
              schemaVersion: options.schemaVersion,
            }),
            fixed: [],
            skipped: [],
            errors: [],
          };
      const report = result.report;

      if (runFix && result.fixed.length > 0 && !options.json) {
        process.stdout.write("Applied security fixes:\n");
        for (const fix of result.fixed) {
          process.stdout.write(`- ${fix}\n`);
        }
        process.stdout.write("\n");
      }
      if (result.errors.length > 0 && !options.json) {
        process.stdout.write("Fix errors:\n");
        for (const error of result.errors) {
          process.stdout.write(`- ${error}\n`);
        }
        process.stdout.write("\n");
      }
      if (result.skipped.length > 0 && !options.json) {
        process.stdout.write("Skipped:\n");
        for (const line of result.skipped) {
          process.stdout.write(`- ${line}\n`);
        }
        process.stdout.write("\n");
      }

      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }

      printHeaderLine(`OpenWolf security audit (${report.generatedAt})`);
      process.stdout.write(
        `Summary: critical=${report.summary.critical} warn=${report.summary.warn} info=${report.summary.info}\n`,
      );
      process.stdout.write(
        `Impact: safe=${report.impactSummary.safe} manual-review=${report.impactSummary["manual-review"]}\n`,
      );
      process.stdout.write(`  severity: critical/warn/info\n`);
      if (report.deepProbeMetadata) {
        process.stdout.write(
          `Deep probes: attempted=${report.deepProbeMetadata.summary.attempted} succeeded=${report.deepProbeMetadata.summary.succeeded} failed=${report.deepProbeMetadata.summary.failed} skipped=${report.deepProbeMetadata.summary.skipped}\n`,
        );
        for (const probe of report.deepProbeMetadata.checks) {
          process.stdout.write(
            `  - ${probe.id}: attempted=${probe.attempted} success=${probe.success}\n`,
          );
          if (probe.error?.message) {
            process.stdout.write(`    error: ${probe.error.message}\n`);
          }
        }
      }
      if (report.findings.length === 0) {
        process.stdout.write("No findings.\n");
        return;
      }

      process.stdout.write("Findings:\n");
      for (const finding of report.findings) {
        process.stdout.write(`- [${finding.severity}][${finding.impact}] ${finding.id}: ${finding.title}\n`);
        process.stdout.write(formatFindingLine("  ", `detail: ${finding.detail}`) + "\n");
        if (finding.recommendation?.trim()) {
          process.stdout.write(formatFindingLine("  ", `fix: ${finding.recommendation}`) + "\n");
        }
      }
    });

  program
    .command("logs")
    .description("View logs")
    .argument("[type]", "Log type (combined/queue/heartbeat/telegram/whatsapp/all)", "combined")
    .option("--follow", "Follow log output")
    .option("--lines <n>", "Number of lines", "100")
    .action(async (type: string, options: { follow?: boolean; lines: string }) => {
      const { viewLogs } = await import("../daemon/logs.js");
      viewLogs({ type: type as import("../daemon/logs.js").LogType, follow: options.follow, lines: Number(options.lines) });
    });

  program
    .command("attach")
    .description("Attach to tmux session")
    .action(async () => {
      const { attachDaemon } = await import("../daemon/daemon.js");
      await attachDaemon();
    });

  program
    .command("setup")
    .description("Run setup wizard")
    .action(async () => {
      const { runSetup } = await import("../cli/setup.js");
      await runSetup(program.opts().config);
    });

  // ---- sender pairing commands ----
  const pairingCmd = program.command("pairing").description("Manage sender pairing");

  pairingCmd
    .command("pending")
    .description("Show pending sender approvals")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const { SenderStore } = await import("../core/sender-pairing.js");
      const store = new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"));
      const pending = await store.listSenders({ status: "pending" });
      if (pending.length === 0) {
        process.stdout.write("No pending senders.\n");
        return;
      }
      maybeWarnOwnerDisplaySecretMissing(cfg);
      for (const s of pending) {
        process.stdout.write(
          `${s.channel}\t${toOwnerDisplaySenderId(cfg, s.senderId)}\tcode=${s.pairingCode}\t${s.displayName ?? ""}\n`,
        );
      }
    });

  pairingCmd
    .command("approved")
    .description("Show approved senders")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const { SenderStore } = await import("../core/sender-pairing.js");
      const store = new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"));
      const approved = await store.listSenders({ status: "approved" });
      if (approved.length === 0) {
        process.stdout.write("No approved senders.\n");
        return;
      }
      maybeWarnOwnerDisplaySecretMissing(cfg);
      for (const s of approved) {
        process.stdout.write(`${s.channel}\t${toOwnerDisplaySenderId(cfg, s.senderId)}\t${s.displayName ?? ""}\n`);
      }
    });

  pairingCmd
    .command("list")
    .description("Show all senders")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const { SenderStore } = await import("../core/sender-pairing.js");
      const store = new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"));
      const all = await store.listSenders();
      if (all.length === 0) {
        process.stdout.write("No senders.\n");
        return;
      }
      maybeWarnOwnerDisplaySecretMissing(cfg);
      for (const s of all) {
        process.stdout.write(
          `${s.channel}\t${toOwnerDisplaySenderId(cfg, s.senderId)}\tstatus=${s.status}\t${s.displayName ?? ""}\n`,
        );
      }
    });

  pairingCmd
    .command("approve")
    .description("Approve a sender")
    .argument("<code>", "Pairing code")
    .action(async (code: string) => {
      const cfg = await loadConfig(program.opts().config);
      const { SenderStore } = await import("../core/sender-pairing.js");
      const store = new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"));
      const record = await store.approveSender(code);
      if (record) {
        maybeWarnOwnerDisplaySecretMissing(cfg);
        process.stdout.write(`Approved: ${record.channel} ${toOwnerDisplaySenderId(cfg, record.senderId)}\n`);
      } else {
        process.stdout.write(`No pending sender found with code: ${code}\n`);
      }
    });

  pairingCmd
    .command("unpair")
    .description("Remove a sender")
    .argument("<channel>", "Channel")
    .argument("<senderId>", "Sender ID")
    .action(async (channel: string, senderId: string) => {
      const { SenderStore } = await import("../core/sender-pairing.js");
      const store = new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"));
      const removed = await store.unpairSender(channel, senderId);
      process.stdout.write(removed ? "Sender removed.\n" : "Sender not found.\n");
    });

  // ---- exec approval allowlist commands ----
  const approvalCmd = program.command("approval").description("Manage exec approval allowlist");

  approvalCmd
    .command("list")
    .description("Show allowlist entries")
    .action(async () => {
      const store = new ExecAllowlistStore(path.join(os.homedir(), ".openwolf", "exec-allowlist.json"));
      const entries = await store.listEntries();
      if (entries.length === 0) {
        process.stdout.write("No allowlist entries.\n");
        return;
      }
      for (const e of entries) {
        process.stdout.write(
          `${e.id.slice(0, 8)}  ${e.toolName}\t${e.pattern}\tagent=${e.agentId ?? "*"}\t${e.lastUsedAt ? new Date(e.lastUsedAt).toISOString() : "never"}\n`,
        );
      }
    });

  approvalCmd
    .command("remove")
    .description("Remove an allowlist entry")
    .argument("<id>", "Entry ID (prefix match)")
    .action(async (idPrefix: string) => {
      const store = new ExecAllowlistStore(path.join(os.homedir(), ".openwolf", "exec-allowlist.json"));
      const entries = await store.listEntries();
      const match = entries.find((e) => e.id.startsWith(idPrefix));
      if (!match) {
        process.stdout.write(`No entry found matching: ${idPrefix}\n`);
        return;
      }
      await store.removeEntry(match.id);
      process.stdout.write(`Removed: ${match.pattern} (${match.toolName})\n`);
    });

  approvalCmd
    .command("clear")
    .description("Clear all allowlist entries")
    .action(async () => {
      const store = new ExecAllowlistStore(path.join(os.homedir(), ".openwolf", "exec-allowlist.json"));
      await store.clear();
      process.stdout.write("Allowlist cleared.\n");
    });

  // ---- agent reset command ----
  agentCmd
    .command("reset")
    .description("Reset agent conversation")
    .argument("<id>", "Agent id")
    .action(async (id: string) => {
      const cfg = await loadConfig(program.opts().config);
      getAgent(cfg, id); // validate
      const core = new OpenWolfCore(cfg);
      const sessionKey = `cli:default:agent:${id}`;
      const entry = await core.reset(sessionKey);
      process.stdout.write(`Agent ${id} reset. New sessionId: ${entry.sessionId}\n`);
    });

  // ---- cron commands ----
  const cronCmd = program.command("cron").description("Manage scheduled tasks");

  cronCmd
    .command("list")
    .description("List schedules")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const schedules = cfg.cron?.schedules ?? [];
      if (schedules.length === 0) {
        process.stdout.write("No schedules configured.\n");
        return;
      }
      for (const s of schedules) {
        process.stdout.write(
          `${s.id}\t${s.expression}\tagent=${s.agentId}\tenabled=${s.enabled}\t"${s.prompt.slice(0, 50)}"\n`,
        );
      }
    });

  // ---- memory commands ----
  const memoryCmd = program.command("memory").description("Memory backend operations");

  memoryCmd
    .command("status")
    .description("Show active memory backend status and scope posture")
    .option("--agent <id>", "Resolve memory root for a specific agent")
    .option("--channel <id>", "Channel id for scope evaluation", "cli")
    .option("--chat-type <type>", "Chat type (direct|group|thread|unknown)", "direct")
    .action(async (options: { agent?: string; channel?: string; chatType?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const chatType = (options.chatType ?? "direct").trim() as "direct" | "group" | "thread" | "unknown";
      if (!["direct", "group", "thread", "unknown"].includes(chatType)) {
        throw new Error("--chat-type must be one of: direct, group, thread, unknown");
      }
      const agentId = options.agent?.trim();
      if (agentId) {
        getAgent(cfg, agentId);
      }

      const manager = new MemoryManager(cfg, {
        agentId,
        channel: options.channel?.trim() || "cli",
        chatType,
      });
      const status = await manager.status();

      process.stdout.write(`Configured backend: ${status.configuredBackend}\n`);
      process.stdout.write(`Active backend: ${status.activeBackend}\n`);
      process.stdout.write(`Fallback active: ${status.fallbackActive ? "yes" : "no"}\n`);
      if (status.fallbackReason) {
        process.stdout.write(`Fallback reason: ${status.fallbackReason}\n`);
      }
      process.stdout.write(`Read allowed: ${status.readAllowed ? "yes" : "no"}\n`);
      process.stdout.write(`Scope context: channel=${status.channel ?? "unknown"} chatType=${status.chatType}\n`);
      if (status.qmdCommand) {
        process.stdout.write(`QMD command: ${status.qmdCommand}\n`);
      }
      if (status.qmdCommandAvailable !== undefined) {
        process.stdout.write(`QMD command available: ${status.qmdCommandAvailable ? "yes" : "no"}\n`);
      }
      if (status.remediationHint) {
        process.stdout.write(`Hint: ${status.remediationHint}\n`);
      }
      process.stdout.write(`Memory root: ${status.memoryRootDir}\n`);
      process.stdout.write(`Memory file: ${status.memoryPath}\n`);
    });

  memoryCmd
    .command("reindex")
    .description("Reindex memory backend (QMD only; builtin is no-op)")
    .option("--agent <id>", "Resolve memory root for a specific agent")
    .action(async (options: { agent?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const agentId = options.agent?.trim();
      if (agentId) {
        getAgent(cfg, agentId);
      }
      const manager = new MemoryManager(cfg, { agentId, channel: "cli", chatType: "direct" });
      const result = await manager.reindex();
      process.stdout.write(`${result.ok ? "ok" : "failed"}: ${result.message ?? "(no message)"}\n`);
    });

  memoryCmd
    .command("query")
    .description("Query memory backend and print source-cited snippets")
    .argument("<query...>", "Search query")
    .option("--agent <id>", "Resolve memory root for a specific agent")
    .option("--channel <id>", "Channel id for scope evaluation", "cli")
    .option("--chat-type <type>", "Chat type (direct|group|thread|unknown)", "direct")
    .option("--limit <n>", "Max result count", "5")
    .action(async (queryParts: string[], options: { agent?: string; channel?: string; chatType?: string; limit?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const agentId = options.agent?.trim();
      if (agentId) {
        getAgent(cfg, agentId);
      }
      const chatType = (options.chatType ?? "direct").trim() as "direct" | "group" | "thread" | "unknown";
      if (!["direct", "group", "thread", "unknown"].includes(chatType)) {
        throw new Error("--chat-type must be one of: direct, group, thread, unknown");
      }
      const limit = parsePositiveInt(options.limit ?? "5", "limit");

      const manager = new MemoryManager(cfg, {
        agentId,
        channel: options.channel?.trim() || "cli",
        chatType,
      });
      const query = queryParts.join(" ").trim();
      const hits = await manager.search({ query, limit });
      if (hits.length === 0) {
        process.stdout.write("No matches.\n");
        return;
      }
      const mode = manager.getCitationMode();
      for (const hit of hits) {
        const rendered = appendCitationIfNeeded(hit.snippet, hit.source, mode);
        process.stdout.write(`${rendered}\n---\n`);
      }
    });

  // ---- workspace commands ----
  const workspaceCmd = program.command("workspace").description("Workspace orchestration");

  workspaceCmd
    .command("list")
    .description("List registered and agent workspaces")
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const items = await listWorkspaces(cfg);
      if (items.length === 0) {
        process.stdout.write("No workspaces found.\n");
        return;
      }
      for (const item of items) {
        process.stdout.write(
          `${item.id}\t${item.path}\texists=${item.exists}\tsource=${item.source}${item.agentId ? `\tagent=${item.agentId}` : ""}\n`,
        );
      }
    });

  workspaceCmd
    .command("create")
    .description("Create/register a workspace")
    .argument("<id>", "Workspace id")
    .option("--path <dir>", "Absolute or relative path override")
    .action(async (id: string, options: { path?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const created = await createWorkspace(cfg, { id, pathOverride: options.path });
      process.stdout.write(`Workspace created: ${created.id}\n`);
      process.stdout.write(`Path: ${created.path}\n`);
    });

  workspaceCmd
    .command("clone")
    .description("Clone a repository into a workspace")
    .argument("<id>", "Workspace id")
    .argument("<repoUrl>", "Git repository URL")
    .option("--branch <name>", "Git branch")
    .option("--path <dir>", "Path override")
    .action(async (id: string, repoUrl: string, options: { branch?: string; path?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const created = await cloneWorkspace(cfg, {
        id,
        repoUrl,
        branch: options.branch,
        pathOverride: options.path,
      });
      process.stdout.write(`Workspace cloned: ${created.id}\n`);
      process.stdout.write(`Path: ${created.path}\n`);
    });

  workspaceCmd
    .command("bootstrap")
    .description("Bootstrap dependencies in a workspace")
    .argument("<id>", "Workspace id")
    .option("--profile <name>", "Bootstrap profile (node-pnpm|python-uv|polyglot)")
    .action(async (id: string, options: { profile?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await bootstrapWorkspace(cfg, { id, profile: options.profile });
      process.stdout.write(
        `Workspace bootstrap ${result.ok ? "ok" : "degraded"}: ${result.id} (${result.profile})\n`,
      );
      for (const step of result.steps) {
        process.stdout.write(`- ${step.label}: ${step.ok ? "ok" : "failed"} (${step.detail})\n`);
      }
    });

  workspaceCmd
    .command("doctor")
    .description("Run workspace dependency and runtime checks")
    .argument("<id>", "Workspace id")
    .action(async (id: string) => {
      const cfg = await loadConfig(program.opts().config);
      const report = await doctorWorkspace(cfg, { id });
      process.stdout.write(`Workspace doctor: ${report.id} (${report.status})\n`);
      process.stdout.write(`Path: ${report.path}\n`);
      for (const check of report.checks) {
        process.stdout.write(`- ${check.id}: ${check.ok ? "ok" : "failed"} (${check.detail})\n`);
        if (check.remediation) {
          process.stdout.write(`  remediation: ${check.remediation}\n`);
        }
      }
    });

  // ---- telephony commands ----
  const callCmd = program.command("call").description("Telephony operations");

  callCmd
    .command("providers")
    .description("List configured telephony providers")
    .option("--json", "Output JSON")
    .action(async (options: { json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const providers = (cfg.telephony?.providers ?? []).map((provider) => ({
        id: provider.id,
        type: provider.type,
        baseUrl: provider.baseUrl,
        hasApiKey: Boolean(provider.apiKey?.trim()),
        apiKeyEnv: provider.apiKeyEnv?.trim() || undefined,
      }));
      const payload = {
        enabled: cfg.telephony?.enabled === true,
        defaultProviderId: cfg.telephony?.defaultProviderId?.trim()
          || providers[0]?.id
          || undefined,
        providers,
      };

      if (options.json) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        return;
      }

      process.stdout.write(`Telephony enabled: ${payload.enabled ? "yes" : "no"}\n`);
      process.stdout.write(`Default provider: ${payload.defaultProviderId ?? "(none)"}\n`);
      if (providers.length === 0) {
        process.stdout.write("Providers: (none)\n");
        return;
      }
      process.stdout.write("Providers:\n");
      for (const provider of providers) {
        process.stdout.write(
          `- ${provider.id} (${provider.type}) ${provider.baseUrl} auth=${provider.hasApiKey ? "inline" : provider.apiKeyEnv ? `env:${provider.apiKeyEnv}` : "none"}\n`,
        );
      }
    });

  callCmd
    .command("outbound")
    .description("Start an outbound call via configured telephony provider")
    .argument("<to>", "Target phone number")
    .option("--from <callerId>", "Caller ID override")
    .option("--provider <id>", "Telephony provider id")
    .option("--agent <id>", "Agent id metadata")
    .option("--session <key>", "Session key metadata")
    .option("--goal <text>", "Goal for the call")
    .option("--phone-number-id <id>", "Phone backend number id")
    .option("--opening <text>", "Explicit opening message")
    .option("--prompt-override <text>", "Prompt override sent to backend")
    .option("--dynamic-json <json>", "JSON object for dynamic_variables")
    .option("--extra-json <json>", "JSON object merged into outbound payload")
    .option("--no-smart-context", "Disable automatic smart-context injection")
    .option("--json", "Output JSON")
    .action(async (
      to: string,
      options: {
        from?: string;
        provider?: string;
        agent?: string;
        session?: string;
        goal?: string;
        phoneNumberId?: string;
        opening?: string;
        promptOverride?: string;
        dynamicJson?: string;
        extraJson?: string;
        smartContext?: boolean;
        json?: boolean;
      },
    ) => {
      const cfg = await loadConfig(program.opts().config);
      const dynamicVariables = parseJsonObjectOption(options.dynamicJson, "--dynamic-json");
      const extra = parseJsonObjectOption(options.extraJson, "--extra-json");
      const result = await callOutbound(cfg, {
        to,
        from: options.from,
        providerId: options.provider,
        agentId: options.agent,
        sessionKey: options.session,
        goal: options.goal,
        phoneNumberId: options.phoneNumberId,
        opening: options.opening,
        promptOverride: options.promptOverride,
        dynamicVariables,
        extra,
        compactContext: options.smartContext !== false,
        smartContext: options.smartContext === false ? false : undefined,
      });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Call outbound requested via ${result.providerId}\n`);
      if (result.callId) {
        process.stdout.write(`callId: ${result.callId}\n`);
      }
      if (result.status) {
        process.stdout.write(`status: ${result.status}\n`);
      }
    });

  callCmd
    .command("live")
    .description("Read live telephony monitoring feed")
    .option("--provider <id>", "Telephony provider id")
    .option("--json", "Output JSON")
    .action(async (options: { provider?: string; json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await callLive(cfg, { providerId: options.provider });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Live monitoring via ${result.providerId}\n`);
      process.stdout.write(`${JSON.stringify(result.raw, null, 2)}\n`);
    });

  callCmd
    .command("active")
    .description("List active telephony calls")
    .option("--provider <id>", "Telephony provider id")
    .option("--json", "Output JSON")
    .action(async (options: { provider?: string; json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await callActive(cfg, { providerId: options.provider });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Active calls via ${result.providerId}\n`);
      process.stdout.write(`${JSON.stringify(result.raw, null, 2)}\n`);
    });

  callCmd
    .command("request-end")
    .description("Request end for a conversation")
    .argument("<conversationId>", "Conversation id")
    .option("--provider <id>", "Telephony provider id")
    .option("--reason <text>", "Optional reason")
    .option("--json", "Output JSON")
    .action(async (
      conversationId: string,
      options: { provider?: string; reason?: string; json?: boolean },
    ) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await callRequestEnd(cfg, {
        conversationId,
        providerId: options.provider,
        reason: options.reason,
      });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Request-end sent via ${result.providerId}\n`);
      process.stdout.write(`conversationId: ${result.conversationId}\n`);
      if (result.status) {
        process.stdout.write(`status: ${result.status}\n`);
      }
    });

  callCmd
    .command("request-end-all")
    .description("Request end for all active conversations")
    .option("--provider <id>", "Telephony provider id")
    .option("--reason <text>", "Optional reason")
    .option("--json", "Output JSON")
    .action(async (options: { provider?: string; reason?: string; json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await callRequestEndAll(cfg, {
        providerId: options.provider,
        reason: options.reason,
      });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Request-end-all sent via ${result.providerId}\n`);
      if (result.status) {
        process.stdout.write(`status: ${result.status}\n`);
      }
    });

  callCmd
    .command("transcript-token")
    .description("Issue a transcript token for a conversation")
    .argument("<conversationId>", "Conversation id")
    .option("--provider <id>", "Telephony provider id")
    .option("--ttl <seconds>", "Optional token TTL seconds")
    .option("--json", "Output JSON")
    .action(async (
      conversationId: string,
      options: { provider?: string; ttl?: string; json?: boolean },
    ) => {
      const cfg = await loadConfig(program.opts().config);
      const ttl = options.ttl ? parsePositiveInt(options.ttl, "--ttl") : undefined;
      const result = await callTranscriptToken(cfg, {
        conversationId,
        providerId: options.provider,
        ttl,
      });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Transcript token issued via ${result.providerId}\n`);
      process.stdout.write(`conversationId: ${result.conversationId}\n`);
      if (result.token) {
        process.stdout.write(`token: ${result.token}\n`);
      }
      if (result.expiresAt) {
        process.stdout.write(`expiresAt: ${result.expiresAt}\n`);
      }
    });

  callCmd
    .command("hangup")
    .description("Hang up an active call")
    .argument("<callId>", "Call id")
    .option("--provider <id>", "Telephony provider id")
    .option("--json", "Output JSON")
    .action(async (callId: string, options: { provider?: string; json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await callHangup(cfg, { callId, providerId: options.provider });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Hangup requested via ${result.providerId}\n`);
      process.stdout.write(`callId: ${result.callId}\n`);
      if (result.status) {
        process.stdout.write(`status: ${result.status}\n`);
      }
    });

  callCmd
    .command("status")
    .description("Get call status")
    .argument("<callId>", "Call id")
    .option("--provider <id>", "Telephony provider id")
    .option("--json", "Output JSON")
    .action(async (callId: string, options: { provider?: string; json?: boolean }) => {
      const cfg = await loadConfig(program.opts().config);
      const result = await callStatus(cfg, { callId, providerId: options.provider });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Call status via ${result.providerId}\n`);
      process.stdout.write(`callId: ${result.callId}\n`);
      process.stdout.write(`status: ${result.status ?? "unknown"}\n`);
    });

  // ---- serve command ----
  program
    .command("serve")
    .description("Start configured v0.1 channels (telegram/whatsapp) in one process")
    .option("--channels <list>", "Comma-separated channels to start (default: all enabled)")
    .option("--control-port <port>", "Override control server port")
    .action(async (options: { channels?: string; controlPort?: string }) => {
      const cfg = await loadConfig(program.opts().config);
      if (options.controlPort) {
        cfg.controlServer = cfg.controlServer ?? {};
        cfg.controlServer.port = parseInt(options.controlPort, 10);
      }
      const core = new OpenWolfCore(cfg);
      const { OpenWolfServer } = await import("../core/server.js");
      const channels = options.channels?.split(",").map((s: string) => s.trim());
      const server = new OpenWolfServer({ cfg, core, channels });
      await server.start();
      process.stdout.write("OpenWolf server running. Press Ctrl+C to stop.\n");
      await new Promise<void>(() => {});
    });

  // ---- default action (REPL) — must be last ----
  program
    .action(async () => {
      const cfg = await loadConfig(program.opts().config);
      const core = new OpenWolfCore(cfg, { approvalAdapter: createCliApprovalAdapter() });
      await startRepl({ core, cfg });
    });

  await program.parseAsync(process.argv);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exitCode = 1;
});

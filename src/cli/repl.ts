import readline from "node:readline";
import process from "node:process";
import path from "node:path";
import os from "node:os";
import type { OpenWolfConfig } from "../core/config.js";
import { getProfile, getAgent, getTeam, resolveTeamSubagentLimits } from "../core/config.js";
import type { OpenWolfCore } from "../core/agent-runner.js";
import { parseModelRef } from "../core/agent-runner.js";
import { parseLanguageInput, resolveLanguagePolicy } from "../core/language-policy.js";
import { getAgentWorkspacePath, ensureAgentWorkspace } from "../core/agent-workspace.js";
import { loadSoul, resolveSoulPath } from "../core/soul.js";
import { TeamOrchestrator } from "../core/team-orchestrator.js";
import { HeartbeatRunner } from "../core/heartbeat.js";
import { SenderStore } from "../core/sender-pairing.js";
import { listSkills } from "../core/skills.js";
import { getHelpText } from "../core/commands.js";
import { formatTokenCount } from "../core/status.js";
import { resolveSessionLlm } from "../core/runtime-facts.js";
import { getOwnerDisplaySenderId } from "../core/security/owner-display.js";

function printHelp() {
  const registryHelp = getHelpText("cli");

  // Append CLI-only compound commands not in the registry
  const extra = [
    '  /agent list                 List agents',
    '  /agent use <id>             Switch active agent',
    '  /agent <id> "message"       Send to specific agent',
    '  /subagent list              List tracked subagent runs',
    '  /subagent focus <id>        Focus child session by run or session key',
    '  /team list                  List teams',
    '  /team run <teamId> <goal>   Run team goal',
    '  /pairing list               Show all senders with status',
    '  /pairing approve <code>     Approve a sender',
    '  /cron list                  List scheduled tasks',
    '  /file <path>                Send file info',
  ];
  process.stdout.write(registryHelp + extra.join("\n") + "\n\n");
}

function extractAgentFromSessionKey(sessionKey: string): string | undefined {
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

export async function startRepl(params: {
  core: OpenWolfCore;
  cfg: OpenWolfConfig;
  sessionKey?: string;
}): Promise<void> {
  let sessionKey = (params.sessionKey?.trim() || "cli:default").trim();
  let activeAgent: string | undefined;

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  let running = false;
  let requestedAbort = false;

  const effectiveSessionKey = () =>
    activeAgent ? `${sessionKey}:agent:${activeAgent}` : sessionKey;

  const promptLabel = () =>
    activeAgent
      ? `openwolf[${sessionKey}:${activeAgent}]> `
      : `openwolf[${sessionKey}]> `;

  const applyPrompt = () => {
    rl.setPrompt(promptLabel());
    rl.prompt();
  };

  const runCommand = async (cmd: string, arg: string) => {
    if (cmd === "/help") {
      printHelp();
      return;
    }
    if (cmd === "/sessions") {
      const sessions = await params.core.listSessions();
      for (const s of sessions) {
        process.stdout.write(
          `${s.sessionKey}\t${s.entry.sessionId}\tprofile=${s.entry.profile}\tupdatedAt=${new Date(
            s.entry.updatedAt,
          ).toISOString()}\n`,
        );
      }
      return;
    }
    if (cmd === "/new") {
      requestedAbort = params.core.abort(effectiveSessionKey()) || requestedAbort;
      const entry = await params.core.reset(effectiveSessionKey());
      process.stdout.write(`New sessionId: ${entry.sessionId}\n`);
      return;
    }
    if (cmd === "/stop") {
      const ok = params.core.abort(effectiveSessionKey());
      if (ok) requestedAbort = true;
      process.stdout.write(ok ? "Aborted.\n" : "No active run.\n");
      return;
    }
    if (cmd === "/profile") {
      if (!arg) throw new Error("Usage: /profile <name>");
      getProfile(params.cfg, arg);
      const entry = await params.core.setProfile(effectiveSessionKey(), arg);
      process.stdout.write(`Profile set: ${entry.profile}\n`);
      return;
    }
    if (cmd === "/model") {
      if (!arg) {
        const sessions = await params.core.listSessions();
        const current = sessions.find((s) => s.sessionKey === effectiveSessionKey());
        const llm = resolveSessionLlm(params.cfg, current?.entry ?? {
          sessionId: "cli-model-preview",
          profile: params.cfg.profiles.default,
          updatedAt: Date.now(),
        });
        process.stdout.write(`Current model: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})\n`);
        return;
      }
      const ref = parseModelRef(arg);
      const entry = await params.core.setModel(effectiveSessionKey(), ref);
      const llm = resolveSessionLlm(params.cfg, entry);
      process.stdout.write(
        `Model override set: ${llm.provider}/${llm.model} (thinking: ${llm.thinkingLevel})\n`,
      );
      return;
    }
    if (cmd === "/language") {
      const sk = effectiveSessionKey();
      if (!arg) {
        const sessions = await params.core.listSessions();
        const current = sessions.find((s) => s.sessionKey === sk);
        const policy = resolveLanguagePolicy({ sessionEntry: current?.entry });
        const fixed = policy.mode === "fixed" && policy.fixed ? ` (${policy.fixed})` : "";
        process.stdout.write(`Language policy: ${policy.mode}${fixed} [${policy.source}]\n`);
        return;
      }
      const parsed = parseLanguageInput(arg);
      const entry = await params.core.setLanguage(sk, parsed);
      const policy = resolveLanguagePolicy({ sessionEntry: entry });
      const fixed = policy.mode === "fixed" && policy.fixed ? ` (${policy.fixed})` : "";
      process.stdout.write(`Language policy set: ${policy.mode}${fixed} [${policy.source}]\n`);
      return;
    }
    if (cmd === "/session") {
      if (!arg) throw new Error("Usage: /session <sessionKey>");
      sessionKey = arg;
      return;
    }
    if (cmd === "/subagent") {
      const parts = arg.split(/\s+/).filter(Boolean);
      const sub = parts[0];
      const registry = params.core.getSubagentRegistry();

      if (sub === "list") {
        const requesterSessionKey = parts[1];
        if (parts.length > 2) {
          throw new Error("Usage: /subagent list [requesterSessionKey]");
        }
        const runs = requesterSessionKey
          ? await registry.listRunsByRequesterSession(requesterSessionKey)
          : await registry.listRuns();
        const ordered = sortSubagentRuns(runs);
        if (ordered.length === 0) {
          process.stdout.write("No subagent runs.\n");
          return;
        }
        for (const run of ordered) {
          process.stdout.write(
            `${run.runId}\t${run.status}\trequester=${run.requesterSessionKey}\tchild=${run.childSessionKey}\n`,
          );
        }
        return;
      }

      if (sub === "focus") {
        const key = parts.slice(1).join(" ").trim();
        if (!key) {
          throw new Error("Usage: /subagent focus <runId|childSessionKey>");
        }
        const run = await registry.resolveRun(key);
        if (run) {
          sessionKey = run.childSessionKey;
          activeAgent = undefined;
          process.stdout.write(`Focused session: ${sessionKey}\n`);
          return;
        }

        const sessions = await params.core.listSessions();
        const existing = sessions.find((s) => s.sessionKey === key);
        if (!existing) {
          throw new Error(`Subagent run not found: ${key}`);
        }
        sessionKey = existing.sessionKey;
        activeAgent = undefined;
        process.stdout.write(`Focused session: ${sessionKey}\n`);
        return;
      }

      throw new Error("Usage: /subagent list [requesterSessionKey] | /subagent focus <runId|childSessionKey>");
    }
    if (cmd === "/agent") {
      const parts = arg.split(/\s+/);
      const sub = parts[0];

      if (!sub || sub === "list") {
        const items = params.cfg.agents?.items ?? {};
        if (Object.keys(items).length === 0) {
          process.stdout.write("No agents configured.\n");
          return;
        }
        for (const [id, agent] of Object.entries(items)) {
          const active = id === activeAgent ? " (active)" : "";
          process.stdout.write(`  ${id} - ${agent.name} [profile: ${agent.profile}]${active}\n`);
        }
        return;
      }

      if (sub === "use") {
        const agentId = parts[1];
        if (!agentId) {
          // Clear active agent
          activeAgent = undefined;
          process.stdout.write("Cleared active agent.\n");
          return;
        }
        getAgent(params.cfg, agentId); // validates it exists, throws if not
        activeAgent = agentId;
        process.stdout.write(`Active agent: ${agentId}\n`);
        return;
      }

      // /agent <id> "message" - send to specific agent
      const agentId = sub;
      const message = parts.slice(1).join(" ").trim();
      if (!message) {
        // Show agent status
        const { agent } = getAgent(params.cfg, agentId);
        const wsPath = getAgentWorkspacePath(agentId, params.cfg);
        const soulPath = resolveSoulPath(wsPath);
        const soul = await loadSoul(soulPath);
        process.stdout.write(`Agent: ${agent.name} (${agentId})\n`);
        process.stdout.write(`Profile: ${agent.profile}\n`);
        process.stdout.write(`Workspace: ${wsPath}\n`);
        process.stdout.write(`SOUL: ${soul ? "loaded" : "not found"}\n`);
        return;
      }

      // Run prompt as this specific agent
      if (running) {
        process.stdout.write("Agent is busy. Use /stop.\n");
        return;
      }
      startRun(message, `${sessionKey}:agent:${agentId}`);
      return;
    }

    if (cmd === "/team") {
      const parts = arg.split(/\s+/);
      const sub = parts[0];

      if (!sub || sub === "list") {
        const items = params.cfg.teams?.items ?? {};
        if (Object.keys(items).length === 0) {
          process.stdout.write("No teams configured.\n");
          return;
        }
        for (const [id, team] of Object.entries(items)) {
          process.stdout.write(
            `  ${id} - ${team.name} [${team.mode}] agents: ${team.agents.join(", ")} (leader: ${team.leader})\n`,
          );
        }
        return;
      }

      if (sub === "run") {
        const teamId = parts[1];
        const goal = parts.slice(2).join(" ").trim();
        if (!teamId || !goal) {
          process.stdout.write("Usage: /team run <teamId> <goal>\n");
          return;
        }
        if (running) {
          process.stdout.write("Agent is busy. Use /stop.\n");
          return;
        }

        const { team } = getTeam(params.cfg, teamId);
        const allTeams = params.cfg.teams?.items ?? {};
        const allAgents = params.cfg.agents?.items ?? {};

        running = true;
        void (async () => {
          try {
            const invokeAgent = async (invokeParams: {
              agentId: string;
              sessionKey: string;
              prompt: string;
            }): Promise<string> => {
              const result = await params.core.runPrompt({
                sessionKey: invokeParams.sessionKey,
                prompt: invokeParams.prompt,
                agentId: invokeParams.agentId,
                teamId,
                chatType: "direct",
              });
              return result.text;
            };

            const orchestrator = new TeamOrchestrator(allTeams, allAgents, invokeAgent, {
              ...resolveTeamSubagentLimits(params.cfg, team),
            });
            process.stdout.write(`\nStarting team "${team.name}" [${team.mode}]...\n`);
            const result = await orchestrator.runTeam({
              sessionKey: effectiveSessionKey(),
              teamId,
              goal,
              onEvent: (event) => {
                if (event.type === "agent_start") {
                  process.stdout.write(`  [${event.agentId}] starting (step ${event.step})...\n`);
                }
                if (event.type === "agent_done") {
                  process.stdout.write(`  [${event.agentId}] done (step ${event.step})\n`);
                }
                if (event.type === "handoff") {
                  const to = Array.isArray(event.to) ? event.to.join(", ") : event.to;
                  process.stdout.write(`  [handoff] ${event.from} → ${to}\n`);
                }
              },
            });
            process.stdout.write(`\nTeam finished in ${result.totalSteps} steps.\n`);
            for (const r of result.steps) {
              process.stdout.write(`\n--- ${r.agentId} (step ${result.steps.indexOf(r) + 1}) ---\n${r.response}\n`);
            }
          } catch (err) {
            process.stdout.write(`${err instanceof Error ? err.message : String(err)}\n`);
          } finally {
            running = false;
            applyPrompt();
          }
        })();
        return;
      }

      process.stdout.write("Usage: /team list | /team run <teamId> <goal>\n");
      return;
    }

    if (cmd === "/soul") {
      if (!activeAgent) {
        process.stdout.write("No active agent. Use /agent use <id> first.\n");
        return;
      }
      const wsPath = getAgentWorkspacePath(activeAgent, params.cfg);
      const soulPath = resolveSoulPath(wsPath);
      const soul = await loadSoul(soulPath);
      if (soul) {
        process.stdout.write(`\n${soul}\n`);
      } else {
        process.stdout.write("No SOUL.md found. Use 'openwolf agent init <id>' to create one.\n");
      }
      return;
    }

    if (cmd === "/heartbeat") {
      if (arg === "start") {
        const hbCfg = params.cfg.heartbeat;
        if (!hbCfg) {
          process.stdout.write("No heartbeat section in config.\n");
          return;
        }
        const agentIds = hbCfg.agents ?? Object.keys(params.cfg.agents?.items ?? {});
        if (agentIds.length === 0) {
          process.stdout.write("No agents configured for heartbeat.\n");
          return;
        }
        const runner = new HeartbeatRunner({
          agents: agentIds.map((id) => ({ agentId: id })),
          defaultPrompt: hbCfg.defaultPrompt,
          intervalMs: hbCfg.intervalMs,
          runPrompt: async (runParams) => {
            const heartbeatAgentId = runParams.sessionKey.startsWith("heartbeat:")
              ? runParams.sessionKey.slice("heartbeat:".length).trim()
              : undefined;
            const result = await params.core.runPrompt({
              sessionKey: runParams.sessionKey,
              prompt: runParams.prompt,
              agentId: heartbeatAgentId || undefined,
              chatType: "direct",
            });
            return result;
          },
        });
        runner.start();
        process.stdout.write(
          `Heartbeat started (interval: ${hbCfg.intervalMs}ms, agents: ${agentIds.join(", ")})\n`,
        );
        return;
      }
      if (arg === "stop") {
        process.stdout.write("Heartbeat runs until process exits. Use /exit to stop.\n");
        return;
      }
      process.stdout.write("Usage: /heartbeat start | /heartbeat stop\n");
      return;
    }

    if (cmd === "/pairing") {
      const parts = arg.split(/\s+/);
      const sub = parts[0];
      const store = new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"));

      if (!sub || sub === "list") {
        const all = await store.listSenders();
        if (all.length === 0) {
          process.stdout.write("No senders.\n");
          return;
        }
        maybeWarnOwnerDisplaySecretMissing(params.cfg);
        for (const s of all) {
          process.stdout.write(
            `  ${s.channel}\t${toOwnerDisplaySenderId(params.cfg, s.senderId)}\tstatus=${s.status}\tcode=${s.pairingCode}\t${s.displayName ?? ""}\n`,
          );
        }
        return;
      }

      if (sub === "approve") {
        const code = parts[1];
        if (!code) {
          process.stdout.write("Usage: /pairing approve <code>\n");
          return;
        }
        const record = await store.approveSender(code);
        if (record) {
          maybeWarnOwnerDisplaySecretMissing(params.cfg);
          process.stdout.write(`Approved: ${record.channel} ${toOwnerDisplaySenderId(params.cfg, record.senderId)}\n`);
        } else {
          process.stdout.write(`No pending sender found with code: ${code}\n`);
        }
        return;
      }

      process.stdout.write("Usage: /pairing list | /pairing approve <code>\n");
      return;
    }

    if (cmd === "/cron") {
      const parts = arg.split(/\s+/);
      const sub = parts[0];

      if (!sub || sub === "list") {
        const schedules = params.cfg.cron?.schedules ?? [];
        if (schedules.length === 0) {
          process.stdout.write("No schedules configured.\n");
          return;
        }
        for (const s of schedules) {
          process.stdout.write(
            `  ${s.id}\t${s.expression}\tagent=${s.agentId}\tenabled=${s.enabled}\t"${s.prompt.slice(0, 50)}"\n`,
          );
        }
        return;
      }

      process.stdout.write("Usage: /cron list\n");
      return;
    }

    if (cmd === "/file") {
      if (!arg) {
        process.stdout.write("Usage: /file <path>\n");
        return;
      }
      process.stdout.write(`File noted: ${arg}\n`);
      process.stdout.write("File sending requires a channel context (Telegram, WhatsApp, etc.).\n");
      return;
    }

    if (cmd === "/status") {
      const { buildStatusInfo, formatStatusCli } = await import("../core/status.js");
      const info = await buildStatusInfo({
        core: params.core,
        cfg: params.cfg,
        sessionKey: effectiveSessionKey(),
        activeAgent,
        runtimeMode: "direct",
        channel: "cli",
        chatType: "direct",
      });
      process.stdout.write(formatStatusCli(info) + "\n");
      return;
    }

    if (cmd === "/server") {
      const { buildStatusInfo, formatServerCli } = await import("../core/status.js");
      const info = await buildStatusInfo({
        core: params.core,
        cfg: params.cfg,
        sessionKey: effectiveSessionKey(),
        activeAgent,
        runtimeMode: "direct",
        channel: "cli",
        chatType: "direct",
      });
      process.stdout.write(formatServerCli(info, params.cfg) + "\n");
      return;
    }

    if (cmd === "/health") {
      const mem = process.memoryUsage();
      const heapMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
      process.stdout.write(
        [
          `Node.js: ${process.version}`,
          `Platform: ${process.platform} ${process.arch}`,
          `Heap: ${heapMb} MB`,
          `PID: ${process.pid}`,
          `Config profiles: ${Object.keys(params.cfg.profiles.items).join(", ")}`,
          `Agents: ${Object.keys(params.cfg.agents?.items ?? {}).length}`,
          `Teams: ${Object.keys(params.cfg.teams?.items ?? {}).length}`,
        ].join("\n") + "\n",
      );
      return;
    }

    if (cmd === "/models") {
      const llm = params.cfg.llm;
      const customModels = params.cfg.customModels ?? {};
      process.stdout.write(`Default: ${llm.provider}/${llm.model}\n`);
      if (Object.keys(customModels).length > 0) {
        process.stdout.write("Custom models:\n");
        for (const [key, val] of Object.entries(customModels)) {
          process.stdout.write(`  ${key} (${val.api}, ctx: ${val.contextWindow})\n`);
        }
      }
      return;
    }

    if (cmd === "/think") {
      if (!arg) {
        process.stdout.write("Usage: /think <off|minimal|low|medium|high|xhigh>\n");
        return;
      }
      const valid = ["off", "minimal", "low", "medium", "high", "xhigh"];
      if (!valid.includes(arg)) {
        process.stdout.write(`Invalid level: ${arg}. Use: ${valid.join(", ")}\n`);
        return;
      }
      const sk = effectiveSessionKey();
      // Get current model to preserve provider/model, just change thinking
      const sessions = await params.core.listSessions();
      const current = sessions.find((s) => s.sessionKey === sk);
      const provider = current?.entry.llmOverride?.provider ?? params.cfg.llm.provider;
      const model = current?.entry.llmOverride?.model ?? params.cfg.llm.model;
      await params.core.setModel(sk, { provider, model, thinkingLevel: arg as any });
      process.stdout.write(`Thinking level set to: ${arg}\n`);
      return;
    }

    if (cmd === "/tools") {
      const { profile } = getProfile(params.cfg, undefined);
      const toolFlags = profile.tools;
      const enabled = Object.entries(toolFlags)
        .filter(([, v]) => v)
        .map(([k]) => k);
      const disabled = Object.entries(toolFlags)
        .filter(([, v]) => !v)
        .map(([k]) => k);
      process.stdout.write(`Enabled: ${enabled.join(", ") || "(none)"}\n`);
      process.stdout.write(`Disabled: ${disabled.join(", ") || "(none)"}\n`);
      if (profile.skills?.length) {
        process.stdout.write(`Skills: ${profile.skills.join(", ")}\n`);
      }
      return;
    }

    if (cmd === "/context") {
      const sessions = await params.core.listSessions();
      const sk = effectiveSessionKey();
      const current = sessions.find((s) => s.sessionKey === sk);
      if (!current) {
        process.stdout.write("No active session.\n");
        return;
      }
      const e = current.entry;
      process.stdout.write(
        [
          `Session: ${sk}`,
          `Session ID: ${e.sessionId}`,
          `Profile: ${e.profile}`,
          `Model: ${e.llmOverride?.provider ?? params.cfg.llm.provider}/${e.llmOverride?.model ?? params.cfg.llm.model}`,
          `Thinking: ${e.llmOverride?.thinkingLevel ?? params.cfg.llm.thinkingLevel ?? "off"}`,
          `Has summary: ${e.summary ? "yes" : "no"}`,
          `Updated: ${new Date(e.updatedAt).toISOString()}`,
        ].join("\n") + "\n",
      );
      return;
    }

    if (cmd === "/compact") {
      if (running) {
        process.stdout.write("Agent is busy. Use /stop first.\n");
        return;
      }
      // Force a context pruning by running a minimal internal prompt
      process.stdout.write("Compacting context...\n");
      try {
        await params.core.runPrompt({
          sessionKey: effectiveSessionKey(),
          prompt: "Summarize our conversation so far in a few bullet points.",
          agentId: activeAgent,
          chatType: "direct",
        });
        process.stdout.write("Context compacted.\n");
      } catch (err) {
        process.stdout.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      }
      return;
    }

    if (cmd === "/whoami") {
      const sk = effectiveSessionKey();
      const sessions = await params.core.listSessions();
      const current = sessions.find((s) => s.sessionKey === sk);
      const { buildStatusInfo } = await import("../core/status.js");
      const info = await buildStatusInfo({
        core: params.core,
        cfg: params.cfg,
        sessionKey: sk,
        activeAgent,
        runtimeMode: "direct",
        channel: "cli",
        chatType: "direct",
      });
      process.stdout.write(
        [
          `Session key: ${sk}`,
          `Agent: ${activeAgent ?? current?.entry.agentId ?? "(none)"}`,
          `Team: ${current?.entry.teamId ?? "(none)"}`,
          `Profile: ${current?.entry.profile ?? params.cfg.profiles.default}`,
          `Model: ${info.provider}/${info.model} (thinking: ${info.thinkingLevel})`,
          `Language: ${info.language.mode}${info.language.fixed ? ` (${info.language.fixed})` : ""} [${info.language.source ?? "fallback"}]`,
          `Host: ${info.host.hostname ?? "(hidden)"} · ${info.host.platform} ${info.host.release} (${info.host.arch})`,
          `Memory backend: ${info.memory.configuredBackend} -> ${info.memory.activeBackend}${info.memory.fallbackActive ? " (fallback)" : ""}`,
          `Workspace: ${params.cfg.workspaceRoot}`,
        ].join("\n") + "\n",
      );
      return;
    }

    if (cmd === "/skills") {
      const skillsRoot = params.cfg.skills?.root ?? path.join(params.cfg.workspaceRoot, "skills");
      const skills = await listSkills(skillsRoot);
      if (skills.length === 0) {
        process.stdout.write("No skills found.\n");
        return;
      }
      for (const s of skills) {
        const desc = s.manifest?.description ?? "(no description)";
        process.stdout.write(`  ${s.id} — ${desc}\n`);
      }
      return;
    }

    if (cmd === "/usage") {
      const usageData = await params.core.getUsageTracker().getUsage();
      const entries = Object.entries(usageData.byModel);
      if (entries.length === 0) {
        process.stdout.write("No usage recorded yet.\n");
        return;
      }
      for (const [key, m] of entries) {
        const name = key.split("/").pop() ?? key;
        const cost = m.totalCost > 0 ? ` · $${m.totalCost.toFixed(4)}` : "";
        process.stdout.write(
          `  ${name}: ${formatTokenCount(m.inputTokens)} in / ${formatTokenCount(m.outputTokens)} out (${m.requests} reqs${cost})\n`,
        );
      }
      return;
    }

    if (cmd === "/uptime") {
      const secs = Math.floor(process.uptime());
      const days = Math.floor(secs / 86400);
      const hours = Math.floor((secs % 86400) / 3600);
      const mins = Math.floor((secs % 3600) / 60);
      const s = secs % 60;
      const parts: string[] = [];
      if (days > 0) parts.push(`${days}d`);
      if (hours > 0) parts.push(`${hours}h`);
      parts.push(`${mins}m`);
      parts.push(`${s}s`);
      process.stdout.write(`Uptime: ${parts.join(" ")}\n`);
      return;
    }

    process.stdout.write(`Unknown command: ${cmd}. Try /help\n`);
  };

  const startRun = (prompt: string, sessionKeyOverride?: string) => {
    running = true;
    requestedAbort = false;

    const sk = sessionKeyOverride ?? effectiveSessionKey();

    void (async () => {
      try {
        process.stdout.write("\n");
        const result = await params.core.runPrompt({
          sessionKey: sk,
          prompt,
          agentId: extractAgentFromSessionKey(sk) ?? activeAgent,
          chatType: "direct",
          onEvent: (event) => {
            if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
              process.stdout.write(event.assistantMessageEvent.delta);
            }
            if (event.type === "tool_execution_start") {
              process.stdout.write(`\n[tool start] ${event.toolName}\n`);
            }
            if (event.type === "tool_execution_end") {
              process.stdout.write(`[tool end] ${event.toolName}${event.isError ? " (error)" : ""}\n`);
            }
            if (event.type === "message_end" && event.message.role === "assistant") {
              process.stdout.write("\n");
            }
          },
        });
        if (result.stopReason === "aborted" && requestedAbort) {
          // /stop already printed; do not echo the agent's abort error message.
          return;
        }
        if (result.text && !result.text.endsWith("\n")) {
          process.stdout.write("\n");
        }
      } catch (err) {
        process.stdout.write(`${err instanceof Error ? err.message : String(err)}\n`);
      } finally {
        running = false;
        applyPrompt();
      }
    })();
  };

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      applyPrompt();
      return;
    }
    if (trimmed === "/exit" || trimmed === "/quit") {
      rl.close();
      return;
    }

    if (trimmed.startsWith("/")) {
      const [cmd, ...rest] = trimmed.split(/\s+/g);
      const arg = rest.join(" ").trim();
      void (async () => {
        try {
          await runCommand(cmd, arg);
        } catch (err) {
          process.stdout.write(`${err instanceof Error ? err.message : String(err)}\n`);
        } finally {
          applyPrompt();
        }
      })();
      return;
    }

    if (running) {
      process.stdout.write("Agent is busy. Use /stop.\n");
      applyPrompt();
      return;
    }

    startRun(trimmed);
  });

  rl.on("SIGINT", () => {
    if (!running) {
      rl.close();
      return;
    }
    const ok = params.core.abort(effectiveSessionKey());
    if (ok) requestedAbort = true;
    process.stdout.write(ok ? "\nAborting...\n" : "\nNo active run.\n");
    applyPrompt();
  });

  printHelp();
  applyPrompt();

  await new Promise<void>((resolve) => {
    rl.on("close", () => resolve());
  });
}

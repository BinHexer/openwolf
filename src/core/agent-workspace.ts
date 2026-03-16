import fs from "node:fs/promises";
import path from "node:path";
import type { OpenWolfConfig } from "./config.js";
import { getAgent } from "./config.js";
import { initSoul } from "./soul.js";

/**
 * Resolve the workspace path for an agent.
 * Uses the agent's explicit workspaceRoot if configured,
 * otherwise defaults to `<config.workspaceRoot>/agents/<agentId>/`.
 */
export function getAgentWorkspacePath(agentId: string, cfg: OpenWolfConfig): string {
  const { agent } = getAgent(cfg, agentId);
  if (agent.workspaceRoot) {
    return path.resolve(agent.workspaceRoot);
  }
  return path.join(cfg.workspaceRoot, "agents", agentId);
}

/**
 * Ensure the agent's workspace directory exists with required structure.
 * Creates the workspace and initializes SOUL.md if not present.
 * Returns the absolute workspace path.
 */
export async function ensureAgentWorkspace(agentId: string, cfg: OpenWolfConfig): Promise<string> {
  const workspacePath = getAgentWorkspacePath(agentId, cfg);
  const { agent } = getAgent(cfg, agentId);

  // Create workspace directory
  await fs.mkdir(workspacePath, { recursive: true });

  // Create .openwolf directory for agent metadata
  const tinyClawDir = path.join(workspacePath, ".openwolf");
  await fs.mkdir(tinyClawDir, { recursive: true });

  // Initialize SOUL.md if not present
  const soulPath = agent.soulPath
    ? path.resolve(agent.soulPath)
    : path.join(tinyClawDir, "SOUL.md");

  try {
    await fs.access(soulPath);
  } catch {
    await initSoul(soulPath, agent.name);
  }

  return workspacePath;
}

/**
 * List all configured agents with their workspace paths and existence status.
 */
export async function listAgentWorkspaces(cfg: OpenWolfConfig): Promise<
  Array<{ agentId: string; name: string; workspacePath: string; exists: boolean }>
> {
  const agents = cfg.agents?.items ?? {};
  const results: Array<{ agentId: string; name: string; workspacePath: string; exists: boolean }> = [];

  for (const [agentId, agent] of Object.entries(agents)) {
    const workspacePath = getAgentWorkspacePath(agentId, cfg);
    let exists = false;
    try {
      await fs.access(workspacePath);
      exists = true;
    } catch {
      // workspace doesn't exist yet
    }
    results.push({ agentId, name: agent.name, workspacePath, exists });
  }

  return results;
}

import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import type { OpenWolfConfig, WorkspaceBootstrapProfile } from "./config.js";
import { getAgentWorkspacePath } from "./agent-workspace.js";

type WorkspaceRegistryEntry = {
  id: string;
  path: string;
  createdAt: number;
  source: "manual" | "clone";
};

type WorkspaceRegistry = {
  items: Record<string, WorkspaceRegistryEntry>;
};

export type WorkspaceStatus = {
  id: string;
  path: string;
  exists: boolean;
  source: "manual" | "clone" | "agent";
  agentId?: string;
  createdAt?: number;
};

export type WorkspaceBootstrapStep = {
  label: string;
  ok: boolean;
  detail: string;
};

export type WorkspaceBootstrapResult = {
  id: string;
  profile: WorkspaceBootstrapProfile;
  workspacePath: string;
  steps: WorkspaceBootstrapStep[];
  ok: boolean;
};

export type WorkspaceDoctorResult = {
  id: string;
  path: string;
  exists: boolean;
  checks: Array<{
    id: string;
    ok: boolean;
    detail: string;
    remediation?: string;
  }>;
  status: "ok" | "degraded" | "error";
};

const DEFAULT_WORKSPACES_DIR = "workspaces";

function normalizeWorkspaceId(id: string): string {
  const normalized = id.trim();
  if (!normalized) {
    throw new Error("workspace id is required");
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(normalized)) {
    throw new Error("workspace id must match [a-zA-Z0-9._-]+");
  }
  return normalized;
}

function workspaceRegistryPath(cfg: OpenWolfConfig): string {
  return path.join(cfg.workspaceRoot, ".openwolf", "workspaces.json");
}

function defaultWorkspacePath(cfg: OpenWolfConfig, id: string): string {
  return path.join(cfg.workspaceRoot, DEFAULT_WORKSPACES_DIR, id);
}

async function loadRegistry(cfg: OpenWolfConfig): Promise<WorkspaceRegistry> {
  const filePath = workspaceRegistryPath(cfg);
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as WorkspaceRegistry;
    if (!parsed || typeof parsed !== "object" || typeof parsed.items !== "object") {
      return { items: {} };
    }
    return parsed;
  } catch {
    return { items: {} };
  }
}

async function saveRegistry(cfg: OpenWolfConfig, registry: WorkspaceRegistry): Promise<void> {
  const filePath = workspaceRegistryPath(cfg);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
}

function resolveBootstrapProfile(
  cfg: OpenWolfConfig,
  requested?: string,
): WorkspaceBootstrapProfile {
  if (requested?.trim()) {
    const value = requested.trim();
    if (value === "node-pnpm" || value === "python-uv" || value === "polyglot") {
      return value;
    }
    throw new Error("bootstrap profile must be one of: node-pnpm, python-uv, polyglot");
  }

  const defaults = cfg.workspace?.bootstrapProfiles ?? [];
  const first = defaults[0];
  if (first === "node-pnpm" || first === "python-uv" || first === "polyglot") {
    return first;
  }
  return "polyglot";
}

async function commandExists(cmd: string): Promise<boolean> {
  try {
    await runCommand("which", [cmd]);
    return true;
  } catch {
    return false;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function runCommand(
  command: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number },
): Promise<{ stdout: string; stderr: string; code: number }> {
  const timeoutMs = options?.timeoutMs ?? 10 * 60 * 1000;
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options?.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if ((code ?? 1) !== 0) {
        reject(new Error(`${command} ${args.join(" ")} failed (${code ?? 1}): ${stderr || stdout}`));
        return;
      }
      resolve({ stdout, stderr, code: code ?? 0 });
    });
  });
}

export async function listWorkspaces(cfg: OpenWolfConfig): Promise<WorkspaceStatus[]> {
  const registry = await loadRegistry(cfg);
  const items: WorkspaceStatus[] = [];

  for (const entry of Object.values(registry.items)) {
    const exists = await pathExists(entry.path);
    items.push({
      id: entry.id,
      path: entry.path,
      exists,
      source: entry.source,
      createdAt: entry.createdAt,
    });
  }

  for (const [agentId] of Object.entries(cfg.agents?.items ?? {})) {
    const agentPath = getAgentWorkspacePath(agentId, cfg);
    const exists = await pathExists(agentPath);
    items.push({
      id: `agent:${agentId}`,
      path: agentPath,
      exists,
      source: "agent",
      agentId,
    });
  }

  items.sort((a, b) => a.id.localeCompare(b.id));
  return items;
}

export async function createWorkspace(
  cfg: OpenWolfConfig,
  input: { id: string; pathOverride?: string },
): Promise<WorkspaceStatus> {
  const id = normalizeWorkspaceId(input.id);
  const registry = await loadRegistry(cfg);
  const workspacePath = path.resolve(input.pathOverride?.trim() || defaultWorkspacePath(cfg, id));

  await fs.mkdir(workspacePath, { recursive: true });
  registry.items[id] = {
    id,
    path: workspacePath,
    createdAt: Date.now(),
    source: "manual",
  };
  await saveRegistry(cfg, registry);

  return {
    id,
    path: workspacePath,
    exists: true,
    source: "manual",
    createdAt: registry.items[id]!.createdAt,
  };
}

export async function cloneWorkspace(
  cfg: OpenWolfConfig,
  input: { id: string; repoUrl: string; branch?: string; pathOverride?: string },
): Promise<WorkspaceStatus> {
  const id = normalizeWorkspaceId(input.id);
  const repoUrl = input.repoUrl.trim();
  if (!repoUrl) {
    throw new Error("repoUrl is required");
  }

  const workspacePath = path.resolve(input.pathOverride?.trim() || defaultWorkspacePath(cfg, id));
  await fs.mkdir(path.dirname(workspacePath), { recursive: true });

  const args = ["clone"];
  if (input.branch?.trim()) {
    args.push("--branch", input.branch.trim());
  }
  args.push(repoUrl, workspacePath);
  await runCommand("git", args);

  const registry = await loadRegistry(cfg);
  registry.items[id] = {
    id,
    path: workspacePath,
    createdAt: Date.now(),
    source: "clone",
  };
  await saveRegistry(cfg, registry);

  return {
    id,
    path: workspacePath,
    exists: true,
    source: "clone",
    createdAt: registry.items[id]!.createdAt,
  };
}

async function resolveWorkspacePath(cfg: OpenWolfConfig, id: string): Promise<string> {
  const normalized = normalizeWorkspaceId(id);
  const registry = await loadRegistry(cfg);
  const entry = registry.items[normalized];
  if (!entry) {
    throw new Error(`Unknown workspace: ${normalized}`);
  }
  return entry.path;
}

export async function bootstrapWorkspace(
  cfg: OpenWolfConfig,
  input: { id: string; profile?: string },
): Promise<WorkspaceBootstrapResult> {
  const id = normalizeWorkspaceId(input.id);
  const profile = resolveBootstrapProfile(cfg, input.profile);
  const workspacePath = await resolveWorkspacePath(cfg, id);
  const steps: WorkspaceBootstrapStep[] = [];

  const hasPackageJson = await pathExists(path.join(workspacePath, "package.json"));
  const hasPyproject = await pathExists(path.join(workspacePath, "pyproject.toml"));

  if (profile === "node-pnpm" || profile === "polyglot") {
    const hasNode = await commandExists("node");
    const hasPnpm = await commandExists("pnpm");
    steps.push({
      label: "node-runtime",
      ok: hasNode,
      detail: hasNode ? "node found on PATH" : "node missing on PATH",
    });
    steps.push({
      label: "pnpm-runtime",
      ok: hasPnpm,
      detail: hasPnpm ? "pnpm found on PATH" : "pnpm missing on PATH",
    });

    if (hasPackageJson && hasNode && hasPnpm) {
      const hasFrozenLock = await pathExists(path.join(workspacePath, "pnpm-lock.yaml"));
      const args = hasFrozenLock ? ["install", "--frozen-lockfile"] : ["install"];
      await runCommand("pnpm", args, { cwd: workspacePath });
      steps.push({
        label: "pnpm-install",
        ok: true,
        detail: `pnpm ${args.join(" ")} completed`,
      });
    } else if (hasPackageJson) {
      steps.push({
        label: "pnpm-install",
        ok: false,
        detail: "skipped: package.json exists but node/pnpm prerequisites are missing",
      });
    }
  }

  if (profile === "python-uv" || profile === "polyglot") {
    const hasPython = await commandExists("python3");
    const hasUv = await commandExists("uv");
    steps.push({
      label: "python-runtime",
      ok: hasPython,
      detail: hasPython ? "python3 found on PATH" : "python3 missing on PATH",
    });
    steps.push({
      label: "uv-runtime",
      ok: hasUv,
      detail: hasUv ? "uv found on PATH" : "uv missing on PATH",
    });

    if (hasPyproject && hasPython && hasUv) {
      await runCommand("uv", ["sync"], { cwd: workspacePath });
      steps.push({
        label: "uv-sync",
        ok: true,
        detail: "uv sync completed",
      });
    } else if (hasPyproject) {
      steps.push({
        label: "uv-sync",
        ok: false,
        detail: "skipped: pyproject.toml exists but python3/uv prerequisites are missing",
      });
    }
  }

  const ok = steps.every((step) => step.ok);
  return {
    id,
    profile,
    workspacePath,
    steps,
    ok,
  };
}

export async function doctorWorkspace(
  cfg: OpenWolfConfig,
  input: { id: string },
): Promise<WorkspaceDoctorResult> {
  const id = normalizeWorkspaceId(input.id);
  const workspacePath = await resolveWorkspacePath(cfg, id);
  const exists = await pathExists(workspacePath);
  const checks: WorkspaceDoctorResult["checks"] = [];

  checks.push({
    id: "workspace.exists",
    ok: exists,
    detail: exists ? "workspace directory exists" : "workspace directory is missing",
    remediation: exists ? undefined : "Run: openwolf workspace create <id> --path <path>",
  });

  if (exists) {
    const gitDir = await pathExists(path.join(workspacePath, ".git"));
    checks.push({
      id: "workspace.git",
      ok: gitDir,
      detail: gitDir ? "git repository detected" : "not a git repository",
      remediation: gitDir ? undefined : "Run: openwolf workspace clone <id> <repo-url>",
    });

    const hasNode = await commandExists("node");
    const hasPnpm = await commandExists("pnpm");
    const hasPython = await commandExists("python3");
    const hasUv = await commandExists("uv");
    checks.push({
      id: "runtime.node",
      ok: hasNode,
      detail: hasNode ? "node found on PATH" : "node not found on PATH",
      remediation: hasNode ? undefined : "Install Node.js on the host and ensure PATH is exported to OpenWolf.",
    });
    checks.push({
      id: "runtime.pnpm",
      ok: hasPnpm,
      detail: hasPnpm ? "pnpm found on PATH" : "pnpm not found on PATH",
      remediation: hasPnpm ? undefined : "Install pnpm globally (or via corepack) on the host.",
    });
    checks.push({
      id: "runtime.python3",
      ok: hasPython,
      detail: hasPython ? "python3 found on PATH" : "python3 not found on PATH",
      remediation: hasPython ? undefined : "Install Python 3 on the host.",
    });
    checks.push({
      id: "runtime.uv",
      ok: hasUv,
      detail: hasUv ? "uv found on PATH" : "uv not found on PATH",
      remediation: hasUv ? undefined : "Install uv on the host and export PATH.",
    });
  }

  const failed = checks.filter((check) => !check.ok).length;
  const status = !exists ? "error" : failed > 0 ? "degraded" : "ok";
  return {
    id,
    path: workspacePath,
    exists,
    checks,
    status,
  };
}

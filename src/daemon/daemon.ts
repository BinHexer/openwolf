import { execSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const DEFAULT_LOG_DIR = path.join(os.homedir(), ".openwolf", "logs");
const DEFAULT_PID_FILE = path.join(os.homedir(), ".openwolf", "daemon.pid");
const TMUX_SESSION = "openwolf";

export type DaemonStatus = {
  running: boolean;
  pid?: number;
  uptime?: string;
  logDir: string;
};

export async function startDaemon(params: {
  configPath?: string;
  logDir?: string;
  pidFile?: string;
}): Promise<void> {
  const buildServeCommand = (resolvedConfigPath: string | null): string[] => {
    const withConfig = (base: string[]): string[] => [
      ...base,
      ...(resolvedConfigPath ? ["--config", resolvedConfigPath] : []),
    ];

    // Prefer source runtime in repo/dev mode to avoid stale dist mismatches.
    const tsxBin = path.resolve("node_modules/.bin/tsx");
    const srcCli = path.resolve("src/bin/openwolf.ts");
    if (existsSync(tsxBin) && existsSync(srcCli)) {
      return withConfig([tsxBin, srcCli, "serve"]);
    }

    // Fallback to packaged dist runtime.
    const distCli = path.resolve("dist/bin/openwolf.js");
    if (existsSync(distCli)) {
      return withConfig([process.execPath, distCli, "serve"]);
    }

    throw new Error(
      `Could not find OpenWolf runtime. Expected ${srcCli} with ${tsxBin}, or ${distCli}.`,
    );
  };

  const resolvePath = (value?: string): string | null => {
    const trimmed = value?.trim();
    if (!trimmed) {
      return null;
    }
    if (trimmed === "~") {
      return os.homedir();
    }
    if (trimmed.startsWith(`~${path.sep}`)) {
      return path.join(os.homedir(), trimmed.slice(2));
    }
    return path.resolve(trimmed);
  };

  const logDir = params.logDir ?? DEFAULT_LOG_DIR;
  const pidFile = params.pidFile ?? DEFAULT_PID_FILE;

  // Check if already running
  const status = await getDaemonStatus({ pidFile });
  if (status.running) throw new Error("OpenWolf daemon is already running");

  await fs.mkdir(logDir, { recursive: true });

  // Check tmux is available
  try {
    execSync("which tmux", { stdio: "ignore" });
  } catch {
    throw new Error("tmux is not installed. Install it with: brew install tmux");
  }

  // Build the command to run
  const resolvedConfigPath = resolvePath(params.configPath);
  const command = buildServeCommand(resolvedConfigPath);

  // Start tmux session with the command
  const start = spawnSync("tmux", ["new-session", "-d", "-s", TMUX_SESSION, ...command], {
    stdio: "ignore",
    encoding: "utf8",
  });

  if (start.error || start.status !== 0) {
    const detail = [start.stderr?.toString(), start.stdout?.toString(), start.error?.message].filter(Boolean).join(" ");
    throw new Error(`Failed to start OpenWolf daemon with tmux: ${detail || "unknown error"}`);
  }

  // Get PID and write pid file
  // Use tmux list-panes to get the shell PID
  const pidStr = execSync(`tmux list-panes -t ${TMUX_SESSION} -F "#{pane_pid}"`, { encoding: "utf8" }).trim();
  await fs.writeFile(pidFile, pidStr, "utf8");
}

export async function stopDaemon(params?: { pidFile?: string }): Promise<void> {
  const pidFile = params?.pidFile ?? DEFAULT_PID_FILE;
  // Kill tmux session
  try {
    execSync(`tmux kill-session -t ${TMUX_SESSION}`, { stdio: "ignore" });
  } catch {
    /* already stopped */
  }
  // Remove pid file
  await fs.rm(pidFile, { force: true });
}

export async function restartDaemon(params: {
  configPath?: string;
  logDir?: string;
  pidFile?: string;
}): Promise<void> {
  await stopDaemon(params);
  await new Promise((r) => setTimeout(r, 1000)); // Brief pause
  await startDaemon(params);
}

export async function getDaemonStatus(params?: { pidFile?: string }): Promise<DaemonStatus> {
  const pidFile = params?.pidFile ?? DEFAULT_PID_FILE;
  const logDir = DEFAULT_LOG_DIR;

  try {
    // Check if tmux session exists
    execSync(`tmux has-session -t ${TMUX_SESSION} 2>/dev/null`, { stdio: "ignore" });
    const pidStr = await fs.readFile(pidFile, "utf8").catch(() => "");
    return { running: true, pid: pidStr ? Number(pidStr) : undefined, logDir };
  } catch {
    return { running: false, logDir };
  }
}

export async function attachDaemon(): Promise<void> {
  // Replace current process with tmux attach
  execSync(`tmux attach-session -t ${TMUX_SESSION}`, { stdio: "inherit" });
}

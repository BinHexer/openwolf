import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";

const DEFAULT_LOG_DIR = path.join(os.homedir(), ".openwolf", "logs");

export type LogType = "combined" | "queue" | "heartbeat" | "telegram" | "whatsapp" | "all";

export function viewLogs(params: { type?: LogType; follow?: boolean; lines?: number; logDir?: string }): void {
  const logDir = params.logDir ?? DEFAULT_LOG_DIR;
  const type = params.type ?? "combined";
  const lines = params.lines ?? 100;

  let files: string[];
  if (type === "all") {
    files = ["combined.log", "queue.log", "heartbeat.log", "telegram.log", "whatsapp.log"];
  } else {
    files = [`${type}.log`];
  }

  const paths = files.map((f) => path.join(logDir, f));
  const args = params.follow ? ["-f", "-n", String(lines), ...paths] : ["-n", String(lines), ...paths];

  const child = spawn("tail", args, { stdio: "inherit" });
  child.on("error", (err) => {
    process.stderr.write(`Error viewing logs: ${err.message}\n`);
  });
}

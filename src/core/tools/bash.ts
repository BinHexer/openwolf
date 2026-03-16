import { spawn } from "node:child_process";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const CONTROL_CHARS = /[&|;<>`$]/;
const CONTROL_ESCAPES = /(^|\s)[|]{2}|&&|\\[ \t]*[\r\n]|\r|\n/;

function tokenizeCommand(cmd: string): string[] {
  const tokens: string[] = [];
  let token = "";
  let quote: "'" | `"` | null = null;
  let escaped = false;

  for (let i = 0; i < cmd.length; i++) {
    const char = cmd[i]!;

    if (escaped) {
      token += char;
      escaped = false;
      continue;
    }

    if (quote === null && char === "\\") {
      escaped = true;
      continue;
    }

    if (char === "'" || char === `"`) {
      if (quote === null) {
        quote = char;
        continue;
      }
      if (quote === char) {
        quote = null;
        continue;
      }
    }

    if (quote === null && /\s/.test(char)) {
      if (token) {
        tokens.push(token);
        token = "";
      }
      continue;
    }

    token += char;
  }

  if (quote !== null) {
    throw new Error("Unclosed quote in bash command");
  }
  if (token) {
    tokens.push(token);
  }
  if (tokens.length === 0) {
    throw new Error("bash command is required");
  }
  return tokens;
}

export function isSuspiciousCommand(cmd: string): boolean {
  const s = cmd.toLowerCase();
  if (CONTROL_CHARS.test(cmd) || CONTROL_ESCAPES.test(cmd)) {
    return true;
  }
  const patterns: RegExp[] = [
    /\brm\s+-rf\b/,
    /\bsudo\b/,
    /\bshutdown\b/,
    /\breboot\b/,
    /\bmkfs\b/,
    /\bdd\b/,
    /\bpoweroff\b/,
    /\bhalt\b/,
    /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/,
    /\bbash\s+-c\b/,
    /\b(umount|mount|chown|chmod|useradd|usermod|passwd|pkill|killall)\b/,
  ];
  return patterns.some((re) => re.test(s));
}

function pickShellCommand(): { file: string; argsPrefix: string[] } {
  if (process.platform === "win32") {
    return { file: "cmd.exe", argsPrefix: ["/d", "/s", "/c"] };
  }
  return { file: "bash", argsPrefix: ["-lc"] };
}

const BashParamsSchema = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
});
type BashParams = Static<typeof BashParamsSchema>;

export function createBashTool(params: {
  workspaceRoot: string;
  timeoutMs: number;
  maxOutputBytes: number;
  allowDangerous: boolean;
}): AgentTool {
  return {
    name: "bash",
    label: "Bash",
    description: "Run a shell command in the workspace (stdout/stderr truncated).",
    parameters: BashParamsSchema,
    execute: async (_toolCallId, input, signal) => {
      const parsed = input as BashParams;
      const cmd = parsed.command.trim();
      if (!cmd) {
        throw new Error("bash command is required");
      }
      if (!params.allowDangerous && isSuspiciousCommand(cmd)) {
        throw new Error("Refusing to run potentially dangerous command (enable allowDangerous to override).");
      }

      const shell = pickShellCommand();
      const commandParts = tokenizeCommand(cmd);
      const args: string[] = commandParts.length > 1 ? commandParts.slice(1) : [];

      const child = process.platform === "win32" ? spawn(shell.file, [...shell.argsPrefix, cmd], {
        cwd: params.workspaceRoot,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      }) : spawn(commandParts[0], args, {
        cwd: params.workspaceRoot,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const chunks: Buffer[] = [];
      let total = 0;
      let truncated = false;
      const maxBytes = params.maxOutputBytes;
      const push = (data: Buffer) => {
        if (truncated) {
          return;
        }
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        if (data.byteLength <= remaining) {
          chunks.push(data);
          total += data.byteLength;
          return;
        }
        chunks.push(data.subarray(0, remaining));
        total += remaining;
        truncated = true;
      };

      child.stdout?.on("data", (d: Buffer) => push(d));
      child.stderr?.on("data", (d: Buffer) => push(d));

      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, params.timeoutMs);

      const abortHandler = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", abortHandler, { once: true });

      const exit = await new Promise<{ code: number | null; sig: string | null }>((resolve) => {
        child.on("close", (code, sig) => resolve({ code, sig }));
      });

      clearTimeout(timeout);

      const output = Buffer.concat(chunks).toString("utf8").trim();
      if (timedOut) {
        throw new Error(`bash timed out after ${params.timeoutMs}ms${output ? `\n\n${output}` : ""}`);
      }
      if (exit.code !== 0) {
        throw new Error(`[exit ${exit.code}]${output ? `\n\n${output}` : ""}`);
      }

      return {
        content: [{ type: "text", text: output || "(no output)" }],
        details: { exitCode: exit.code, signal: exit.sig, truncated },
      };
    },
  };
}

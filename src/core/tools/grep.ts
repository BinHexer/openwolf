import { spawn } from "node:child_process";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { resolvePathInsideRoot } from "./path-sandbox.js";

async function hasRg(): Promise<boolean> {
  try {
    const child = spawn("rg", ["--version"], { stdio: "ignore" });
    const exit = await new Promise<{ code: number | null }>((resolve) => {
      child.on("error", () => resolve({ code: 1 }));
      child.on("close", (code) => resolve({ code }));
    });
    return exit.code === 0;
  } catch {
    return false;
  }
}

export function createGrepTool(params: {
  workspaceRoot: string;
  maxMatchesDefault: number;
  maxMatchesCap: number;
  maxOutputBytes: number;
}): AgentTool {
  const GrepParamsSchema = Type.Object({
    query: Type.String({ description: "Search query (ripgrep pattern)" }),
    path: Type.Optional(Type.String({ description: "Path to search (relative to workspaceRoot), default '.'" })),
    glob: Type.Optional(Type.String({ description: "Optional glob, e.g. '*.ts'" })),
    maxMatches: Type.Optional(Type.Number({ description: "Max matches to return" })),
  });
  type GrepParams = Static<typeof GrepParamsSchema>;

  return {
    name: "grep",
    label: "Ripgrep",
    description: "Search files in the workspace (requires rg).",
    parameters: GrepParamsSchema,
    execute: async (_toolCallId, input, signal) => {
      const parsed = input as GrepParams;
      const query = parsed.query.trim();
      if (!query) {
        throw new Error("grep query is required");
      }

      const inputPath = (parsed.path ?? ".").trim() || ".";
      const resolved = await resolvePathInsideRoot({
        workspaceRoot: params.workspaceRoot,
        inputPath,
        forWrite: false,
      });

      const rgAvailable = await hasRg();
      if (!rgAvailable) {
        throw new Error("ripgrep (rg) not found. Please install rg to use grep tool.");
      }

      const maxMatchesRaw = parsed.maxMatches ?? params.maxMatchesDefault;
      const maxMatches = Math.max(1, Math.min(params.maxMatchesCap, Math.floor(maxMatchesRaw)));

      const args = [
        "--no-heading",
        "--line-number",
        "--color",
        "never",
        "--max-count",
        String(maxMatches),
      ];
      if (parsed.glob?.trim()) {
        args.push("--glob", parsed.glob.trim());
      }
      args.push(query, resolved.absPath);

      const child = spawn("rg", args, {
        cwd: params.workspaceRoot,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const chunks: Buffer[] = [];
      let total = 0;
      let truncated = false;
      const push = (data: Buffer) => {
        if (truncated) return;
        const remaining = params.maxOutputBytes - total;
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

      const abortHandler = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", abortHandler, { once: true });

      const exit = await new Promise<{ code: number | null }>((resolve) => {
        child.on("close", (code) => resolve({ code }));
      });

      const output = Buffer.concat(chunks).toString("utf8").trim();

      // rg exit code: 0 = matches, 1 = no matches, 2 = error
      if (exit.code === 2) {
        throw new Error(output || "rg failed");
      }
      if (exit.code === 1) {
        return {
          content: [{ type: "text", text: "(no matches)" }],
          details: { query, path: inputPath, matches: 0, truncated: false },
        };
      }

      const matches = output ? output.split("\n").length : 0;
      return {
        content: [{ type: "text", text: output || "(no output)" }],
        details: { query, path: inputPath, matches, truncated },
      };
    },
  };
}

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

type CapturedRequest = {
  method: string;
  path: string;
  body: unknown;
};

let tempDir: string;
let server: http.Server;
let baseUrl: string;
let captured: CapturedRequest[];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-call-cli-"));
  captured = [];
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = undefined;
      if (raw.trim()) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      captured.push({
        method: req.method || "GET",
        path: req.url || "/",
        body,
      });

      if ((req.url || "").includes("transcript-token")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "tok-1", expiresAt: "2026-01-01T00:00:00Z" }));
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ callId: "c-1", status: "ok" }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind local test server");
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tempDir, { recursive: true, force: true });
});

async function writeConfig(): Promise<string> {
  const configPath = path.join(tempDir, "config.json");
  await fs.writeFile(configPath, JSON.stringify({
    workspaceRoot: tempDir,
    llm: { provider: "openai", model: "gpt-4o-mini" },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a helper.",
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: true,
            grep: true,
            ls: true,
            email: false,
            web_search: false,
            web_fetch: false,
            memory: false,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    security: {
      outbound: {
        allowedHostnames: ["127.0.0.1"],
      },
    },
    telephony: {
      enabled: true,
      requireVerifiedNumbers: true,
      adminNumbers: ["+15550001111"],
      defaultProviderId: "voice-api",
      providers: [
        {
          id: "voice-api",
          type: "custom_http",
          baseUrl,
          endpoints: {
            outbound: "/calls/outbound",
            monitoringLive: "/monitoring/live",
            monitoringActive: "/monitoring/active-calls",
            requestEnd: "/calls/{conversationId}/request-end",
            requestEndAll: "/calls/request-end-all",
            transcriptToken: "/monitoring/transcript-token",
            status: "/calls/{callId}",
            hangup: "/calls/{callId}/hangup",
          },
        },
      ],
    },
  }), "utf8");
  return configPath;
}

async function runCli(args: string[], cwd: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolve) => {
    const child = spawn("pnpm", ["-s", "tsx", "src/bin/openwolf.ts", ...args], {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe("openwolf call CLI", () => {
  it("parses outbound payload options and sends expected request", async () => {
    const configPath = await writeConfig();
    const run = await runCli([
      "--config",
      configPath,
      "call",
      "outbound",
      "+15550001111",
      "--goal",
      "Check-in",
      "--phone-number-id",
      "pn_123",
      "--opening",
      "Hello",
      "--prompt-override",
      "override",
      "--dynamic-json",
      "{\"priority\":\"p1\"}",
      "--extra-json",
      "{\"campaign\":\"ops\"}",
      "--no-smart-context",
      "--json",
    ], REPO_ROOT);

    expect(run.code).toBe(0);
    expect(run.stderr).toBe("");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.path).toBe("/calls/outbound");
    const body = captured[0]?.body as Record<string, unknown>;
    expect(body.goal).toBe("Check-in");
    expect(body.phone_number_id).toBe("pn_123");
    expect(body.opening_message).toBe("Hello");
    expect(body.prompt_override).toBe("override");
    expect((body.dynamic_variables as Record<string, unknown>)?.priority).toBe("p1");
    expect((body.dynamic_variables as Record<string, unknown>)?.openwolf_context).toBeUndefined();
    expect(body.contextual_opening).toBe(false);
    expect(body.campaign).toBe("ops");
  }, 30_000);

  it("supports live/active/request-end/request-end-all/transcript-token commands", async () => {
    const configPath = await writeConfig();

    const commands: string[][] = [
      ["--config", configPath, "call", "live", "--json"],
      ["--config", configPath, "call", "active", "--json"],
      ["--config", configPath, "call", "request-end", "conv-1", "--reason", "done", "--json"],
      ["--config", configPath, "call", "request-end-all", "--reason", "drain", "--json"],
      ["--config", configPath, "call", "transcript-token", "conv-1", "--ttl", "120", "--json"],
    ];

    for (const command of commands) {
      const run = await runCli(command, REPO_ROOT);
      expect(run.code).toBe(0);
      expect(run.stderr).toBe("");
    }

    const paths = captured.map((entry) => entry.path);
    expect(paths).toContain("/monitoring/live");
    expect(paths).toContain("/monitoring/active-calls");
    expect(paths).toContain("/calls/conv-1/request-end");
    expect(paths).toContain("/calls/request-end-all");
    expect(paths).toContain("/monitoring/transcript-token");
  }, 30_000);
});

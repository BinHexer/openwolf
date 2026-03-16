import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

export type DelegateProviderId = "claude-cli" | "codex-cli";
type DelegatePermissionMode = "always-ask" | "auto-edit" | "plan" | "dangerous";
export type DelegateProviderOptions = {
  mode?: DelegatePermissionMode;
  args?: string[];
  resumeArgs?: string[];
  extraArgs?: string[];
};

export type DelegateConfig = {
  provider: DelegateProviderId;
  workingDirectory: string;
  systemPrompt?: string;
  model?: string;
  maxTurns?: number;
  maxBudgetUsd?: number; // claude-cli only
  continueSession?: boolean;
  allowedTools?: string[]; // claude-cli only
  streaming?: boolean; // default true
  claude?: DelegateProviderOptions;
  codex?: DelegateProviderOptions;
};

export type DelegateEvent =
  | { type: "text_delta"; delta: string }
  | { type: "tool_start"; toolName: string }
  | { type: "tool_end"; toolName: string; isError: boolean }
  | { type: "done"; text: string }
  | { type: "error"; message: string };

export function isDelegateProvider(provider: string): provider is DelegateProviderId {
  return provider === "claude-cli" || provider === "codex-cli";
}

function resolveClaudeModeArgs(mode?: DelegatePermissionMode): string[] {
  switch (mode ?? "dangerous") {
  case "always-ask":
    return ["--permission-mode", "default"];
  case "auto-edit":
    return ["--permission-mode", "acceptEdits"];
  case "plan":
    return ["--permission-mode", "plan"];
  case "dangerous":
  default:
    return ["--dangerously-skip-permissions"];
  }
}

function resolveCodexModeArgs(mode?: DelegatePermissionMode): string[] {
  switch (mode ?? "dangerous") {
  case "always-ask":
    return ["exec", "--sandbox", "workspace-write"];
  case "auto-edit":
    return ["exec", "--full-auto"];
  case "plan":
    return ["exec", "--sandbox", "read-only"];
  case "dangerous":
  default:
    return ["exec", "--dangerously-bypass-approvals-and-sandbox"];
  }
}

function resolveCodexResumeModeArgs(mode?: DelegatePermissionMode): string[] {
  // `codex exec resume` does not accept `--sandbox`; resumed sessions keep prior sandbox settings.
  switch (mode ?? "dangerous") {
  case "auto-edit":
    return ["exec", "resume", "--last", "--full-auto"];
  case "dangerous":
    return ["exec", "resume", "--last", "--dangerously-bypass-approvals-and-sandbox"];
  case "always-ask":
  case "plan":
  default:
    return ["exec", "resume", "--last"];
  }
}

export function buildClaudeArgs(config: DelegateConfig, prompt: string): string[] {
  const claude = config.claude ?? {};
  const usingResumeArgs = Boolean(config.continueSession && claude.resumeArgs !== undefined);

  const args =
    usingResumeArgs ? [...(claude.resumeArgs ?? [])]
      : claude.args !== undefined ? [...claude.args]
        : resolveClaudeModeArgs(claude.mode);

  if (claude.extraArgs?.length) {
    args.push(...claude.extraArgs);
  }

  if (config.model) {
    args.push("--model", config.model);
  }
  if (config.continueSession && !usingResumeArgs) {
    args.push("-c");
  }
  if (config.maxTurns !== undefined) {
    args.push("--max-turns", String(config.maxTurns));
  }
  if (config.maxBudgetUsd !== undefined) {
    args.push("--max-budget-usd", String(config.maxBudgetUsd));
  }
  if (config.allowedTools?.length) {
    args.push("--allowedTools", config.allowedTools.join(","));
  }
  if (config.systemPrompt) {
    args.push("--append-system-prompt", config.systemPrompt);
  }

  // Streaming uses stream-json output; non-streaming collects full stdout
  if (config.streaming !== false) {
    args.push("--output-format", "stream-json");
  }

  args.push("-p", prompt);
  return args;
}

export function buildCodexArgs(config: DelegateConfig, prompt: string): string[] {
  const codex = config.codex ?? {};
  const usingResumeArgs = Boolean(config.continueSession && codex.resumeArgs !== undefined);
  const isResume = Boolean(config.continueSession);
  const hasArgsOverride = codex.args !== undefined;

  const args =
    usingResumeArgs ? [...(codex.resumeArgs ?? [])]
      : isResume
        ? hasArgsOverride
          ? [...(codex.args ?? [])]
          : resolveCodexResumeModeArgs(codex.mode)
        : hasArgsOverride
          ? [...(codex.args ?? [])]
          : resolveCodexModeArgs(codex.mode);

  if (codex.extraArgs?.length) {
    args.push(...codex.extraArgs);
  }

  if (isResume && !usingResumeArgs) {
    const alreadyResuming = args[0] === "exec" && args[1] === "resume";
    if (!alreadyResuming) {
      if (args[0] === "exec") {
        args.splice(1, 0, "resume", "--last");
      } else {
        args.push("resume", "--last");
      }
    }
  }
  if (config.model) {
    args.push("--model", config.model);
  }

  args.push(
    "--skip-git-repo-check",
    "--json",
    prompt,
  );
  return args;
}

const BLOCKED_ENV_KEYS = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
]);

const OPENWOLF_PROTECTED_SUFFIX = /(TOKEN|SECRET|PASSWORD|API_KEY|KEY)$/i;

function isProtectedOpenWolfCredential(key: string): boolean {
  const upperKey = key.toUpperCase();
  return upperKey.startsWith("OPENWOLF_") && OPENWOLF_PROTECTED_SUFFIX.test(upperKey);
}

function isAbsolutePathEntry(entry: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? path.win32.isAbsolute(entry) : path.posix.isAbsolute(entry);
}

function getDefaultSanitizedPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform !== "win32") {
    return "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
  }
  const systemRoot = env.SystemRoot?.trim() || "C:\\Windows";
  return [path.win32.join(systemRoot, "System32"), systemRoot].join(path.delimiter);
}

function findPathEnvKey(env: NodeJS.ProcessEnv): string {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") return key;
  }
  return "PATH";
}

function sanitizePathValue(pathValue: string | undefined, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  const fallback = getDefaultSanitizedPath(platform, env);
  if (!pathValue) return fallback;

  const uniqueEntries: string[] = [];
  for (const rawEntry of pathValue.split(path.delimiter)) {
    const entry = rawEntry.trim();
    if (!entry || entry === ".") continue;
    if (!isAbsolutePathEntry(entry, platform)) continue;
    if (!uniqueEntries.includes(entry)) {
      uniqueEntries.push(entry);
    }
  }

  if (!uniqueEntries.length) return fallback;
  return uniqueEntries.join(path.delimiter);
}

export function sanitizeDelegateEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const platform = process.platform;
  const sanitized: NodeJS.ProcessEnv = {};
  const pathKey = findPathEnvKey(sourceEnv);

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upperKey = key.toUpperCase();
    if (upperKey === "PATH") continue;
    if (BLOCKED_ENV_KEYS.has(upperKey)) continue;
    if (isProtectedOpenWolfCredential(key)) continue;
    sanitized[key] = value;
  }

  const pathValue = sourceEnv[pathKey] ?? sourceEnv.PATH;
  sanitized[pathKey] = sanitizePathValue(pathValue, platform, sourceEnv);
  return sanitized;
}

// ---- Claude stream-json parsing ----

function parseClaudeStreamLine(
  line: string,
  onEvent: (event: DelegateEvent) => void,
): void {
  let json: any;
  try {
    json = JSON.parse(line);
  } catch {
    return; // non-JSON lines ignored
  }

  // stream-json format: {"type":"stream_event","event":{...}}
  // Also handles top-level content_block_delta etc.
  const event = json.type === "stream_event" ? json.event : json;
  if (!event?.type) return;

  if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
    onEvent({ type: "text_delta", delta: event.delta.text });
  }
}

// ---- Codex JSONL parsing (from jlia0/openwolf) ----

function parseCodexLine(line: string): string | null {
  let json: any;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  if (json.type === "item.completed" && json.item?.type === "agent_message") {
    return json.item.text ?? null;
  }
  return null;
}

// ---- Main runner ----

export async function runDelegate(params: {
  prompt: string;
  config: DelegateConfig;
  onEvent?: (event: DelegateEvent) => void;
  signal?: AbortSignal;
}): Promise<{ text: string; stopReason: "stop" | "error" | "aborted" }> {
  const { config, prompt, onEvent, signal } = params;

  if (signal?.aborted) {
    return { text: "", stopReason: "aborted" };
  }

  const isClaude = config.provider === "claude-cli";
  const cmd = isClaude ? "claude" : "codex";
  const args = isClaude
    ? buildClaudeArgs(config, prompt)
    : buildCodexArgs(config, prompt);

  return new Promise<{ text: string; stopReason: "stop" | "error" | "aborted" }>((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd: config.workingDirectory,
        stdio: ["pipe", "pipe", "pipe"],
        env: sanitizeDelegateEnv(process.env),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onEvent?.({ type: "error", message: msg });
      resolve({ text: "", stopReason: "error" });
      return;
    }

    let stdoutBuf = "";
    let stderrBuf = "";
    const collectedTexts: string[] = [];
    let resolved = false;

    const finish = (stopReason: "stop" | "error" | "aborted") => {
      if (resolved) return;
      resolved = true;
      const text = collectedTexts.join("").trim();
      onEvent?.({ type: "done", text });
      resolve({ text, stopReason });
    };

    // Abort handling
    const onAbort = () => {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!resolved) child.kill("SIGKILL");
      }, 3000);
      finish("aborted");
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        if (isClaude) {
          if (config.streaming !== false) {
            parseClaudeStreamLine(trimmed, (evt) => {
              if (evt.type === "text_delta") {
                collectedTexts.push(evt.delta);
              }
              onEvent?.(evt);
            });
          } else {
            // Non-streaming: just collect raw output
            collectedTexts.push(line + "\n");
          }
        } else {
          // Codex: parse JSONL for agent_message
          const text = parseCodexLine(trimmed);
          if (text !== null) {
            collectedTexts.push(text);
            onEvent?.({ type: "text_delta", delta: text });
          }
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString();
    });

    child.on("error", (err) => {
      onEvent?.({ type: "error", message: err.message });
      finish("error");
    });

    child.on("close", (code) => {
      // Process remaining buffer
      if (stdoutBuf.trim()) {
        if (isClaude && config.streaming !== false) {
          parseClaudeStreamLine(stdoutBuf.trim(), (evt) => {
            if (evt.type === "text_delta") collectedTexts.push(evt.delta);
            onEvent?.(evt);
          });
        } else if (!isClaude) {
          const text = parseCodexLine(stdoutBuf.trim());
          if (text !== null) {
            collectedTexts.push(text);
            onEvent?.({ type: "text_delta", delta: text });
          }
        } else {
          collectedTexts.push(stdoutBuf);
        }
      }

      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }

      if (code !== 0 && !resolved) {
        const errMsg = stderrBuf.trim() || `Process exited with code ${code}`;
        onEvent?.({ type: "error", message: errMsg });
        finish("error");
      } else {
        finish("stop");
      }
    });

    // Close stdin immediately — we don't send interactive input
    child.stdin?.end();
  });
}

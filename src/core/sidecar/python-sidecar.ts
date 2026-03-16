import { spawn } from "node:child_process";

export type PythonSidecarError = {
  code: string;
  message: string;
};

export type PythonSidecarEnvelope<T = unknown> =
  | { ok: true; data?: T }
  | { ok: false; error: PythonSidecarError };

export type RunPythonSidecarOptions<TInput = unknown> = {
  scriptPath: string;
  input: TInput;
  args?: string[];
  pythonBin?: string;
  timeoutMs?: number;
  retries?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export class PythonSidecarInvocationError extends Error {
  readonly code: string;
  readonly details?: string;

  constructor(code: string, message: string, details?: string) {
    super(message);
    this.name = "PythonSidecarInvocationError";
    this.code = code;
    this.details = details;
  }
}

function parseEnvelope<T>(raw: string): PythonSidecarEnvelope<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PythonSidecarInvocationError("INVALID_JSON", "Sidecar returned invalid JSON", raw);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof (parsed as { ok?: unknown }).ok !== "boolean") {
    throw new PythonSidecarInvocationError("INVALID_ENVELOPE", "Sidecar response must use { ok: boolean, ... } envelope", raw);
  }

  if ((parsed as { ok: boolean }).ok) {
    return parsed as PythonSidecarEnvelope<T>;
  }

  const error = (parsed as { error?: unknown }).error;
  if (!error || typeof error !== "object") {
    throw new PythonSidecarInvocationError("INVALID_ENVELOPE", "Sidecar error envelope must include error object", raw);
  }
  const code = (error as { code?: unknown }).code;
  const message = (error as { message?: unknown }).message;
  if (typeof code !== "string" || typeof message !== "string") {
    throw new PythonSidecarInvocationError("INVALID_ENVELOPE", "Sidecar error envelope requires string code and message", raw);
  }

  return parsed as PythonSidecarEnvelope<T>;
}

async function runOnce<TInput, TOutput>(options: RunPythonSidecarOptions<TInput>): Promise<PythonSidecarEnvelope<TOutput>> {
  const pythonBin = options.pythonBin?.trim() || "python3";
  const args = [options.scriptPath, ...(options.args ?? [])];
  const timeoutMs = options.timeoutMs ?? 30_000;

  return await new Promise<PythonSidecarEnvelope<TOutput>>((resolve, reject) => {
    const child = spawn(pythonBin, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new PythonSidecarInvocationError("SPAWN_ERROR", error.message));
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new PythonSidecarInvocationError("TIMEOUT", `Python sidecar timed out after ${timeoutMs}ms`));
        return;
      }
      if (signal) {
        reject(new PythonSidecarInvocationError("PROCESS_SIGNAL", `Python sidecar terminated by signal ${signal}`, stderr.trim() || undefined));
        return;
      }
      if (code !== 0) {
        reject(new PythonSidecarInvocationError("PROCESS_EXIT", `Python sidecar exited with code ${code ?? "unknown"}`, stderr.trim() || undefined));
        return;
      }

      const payload = stdout.trim();
      if (!payload) {
        reject(new PythonSidecarInvocationError("EMPTY_OUTPUT", "Python sidecar returned empty output", stderr.trim() || undefined));
        return;
      }

      try {
        resolve(parseEnvelope<TOutput>(payload));
      } catch (error) {
        reject(error);
      }
    });

    child.stdin.write(`${JSON.stringify(options.input)}\n`);
    child.stdin.end();
  });
}

export async function runPythonSidecar<TInput = unknown, TOutput = unknown>(
  options: RunPythonSidecarOptions<TInput>,
): Promise<PythonSidecarEnvelope<TOutput>> {
  const retries = Math.max(0, options.retries ?? 0);
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await runOnce<TInput, TOutput>(options);
    } catch (error) {
      lastError = error;
      if (attempt === retries) {
        throw error;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new PythonSidecarInvocationError("UNKNOWN", "Python sidecar invocation failed");
}

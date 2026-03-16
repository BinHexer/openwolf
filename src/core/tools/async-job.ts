const SHORT_POLL_WINDOW_MS = 10_000;
const MEDIUM_POLL_WINDOW_MS = 60_000;
const SHORT_POLL_INTERVAL_MS = 1_000;
const MEDIUM_POLL_INTERVAL_MS = 2_000;
const LONG_POLL_INTERVAL_MS = 5_000;
const LONG_POLL_JITTER = 0.2;

export const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1_000;

export type JobStatusSnapshot = {
  status?: unknown;
  error?: unknown;
  [key: string]: unknown;
};

type PollJobOptions<TSnapshot extends JobStatusSnapshot> = {
  jobId: string;
  label: string;
  getStatus: (signal?: AbortSignal) => Promise<TSnapshot>;
  completedStatuses: readonly string[];
  failedStatuses: readonly string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  random?: () => number;
};

function toStatusSet(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean));
}

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function normalizeStatus(status: unknown): string {
  return typeof status === "string" ? status.trim().toLowerCase() : "";
}

export function extractJobId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const obj = payload as Record<string, unknown>;

  const candidates = [obj.job_id, obj.jobId, obj.id];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }

  for (const nestedKey of ["detail", "error", "data", "meta"]) {
    if (obj[nestedKey] && typeof obj[nestedKey] === "object") {
      const nested = extractJobId(obj[nestedKey]);
      if (nested) return nested;
    }
  }

  return undefined;
}

export function extractJobIdFromText(text: string): string | undefined {
  const raw = text.trim();
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const fromJson = extractJobId(parsed);
    if (fromJson) return fromJson;
  } catch {
    // Ignore parse errors and use regex fallback.
  }

  const match = raw.match(/job[_-]?id["']?\s*[:=]\s*["']?([a-zA-Z0-9._:-]+)/i);
  return match?.[1]?.trim();
}

export function computePollDelayMs(elapsedMs: number, random: () => number = Math.random): number {
  if (elapsedMs < SHORT_POLL_WINDOW_MS) return SHORT_POLL_INTERVAL_MS;
  if (elapsedMs < MEDIUM_POLL_WINDOW_MS) return MEDIUM_POLL_INTERVAL_MS;
  const normalized = Math.min(1, Math.max(0, random()));
  const jitter = (normalized * 2 - 1) * LONG_POLL_JITTER;
  return Math.max(250, Math.round(LONG_POLL_INTERVAL_MS * (1 + jitter)));
}

export async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError("Operation aborted");
  }

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onAbort = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(createAbortError("Operation aborted"));
    };

    timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function pollJobUntilTerminal<TSnapshot extends JobStatusSnapshot>(
  options: PollJobOptions<TSnapshot>,
): Promise<TSnapshot> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  const completed = toStatusSet(options.completedStatuses);
  const failed = toStatusSet(options.failedStatuses);
  const startedAt = Date.now();

  while (true) {
    if (options.signal?.aborted) {
      throw createAbortError(`${options.label} aborted (job_id=${options.jobId})`);
    }

    const snapshot = await options.getStatus(options.signal);
    const status = normalizeStatus(snapshot.status);

    if (completed.has(status)) {
      return snapshot;
    }

    if (failed.has(status)) {
      const detail = typeof snapshot.error === "string" && snapshot.error.trim()
        ? snapshot.error.trim()
        : `status=${status || "unknown"}`;
      throw new Error(`${options.label} job failed (job_id=${options.jobId}): ${detail}`);
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= timeoutMs) {
      throw new Error(
        `${options.label} job timed out after ${Math.round(elapsedMs / 1000)}s (job_id=${options.jobId}). ` +
          "Fetch the result later with /api/v1/jobs/{job_id}/result.",
      );
    }

    const delayMs = computePollDelayMs(elapsedMs, options.random);
    await sleepWithAbort(delayMs, options.signal);
  }
}

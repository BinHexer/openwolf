import fs from "node:fs/promises";
import path from "node:path";
import type { OpenWolfConfig } from "./config.js";
import { loadSessionStore, saveSessionStore, type SessionEntry } from "./session-store.js";
import { resolveTranscriptsDir } from "./transcript.js";

const DURATION_LITERAL_RE = /^(\d+)\s*(ms|s|m|h|d|w)$/i;

const DURATION_MULTIPLIERS_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

export type SessionMaintenanceMode = "warn" | "enforce";
export type SessionCleanupReason = "stale" | "capped" | "disk_budget";
export type SessionCleanupTargetMode = "default" | "agent" | "all_agents";

export type SessionCleanupOptions = {
  dryRun?: boolean;
  enforce?: boolean;
  agentId?: string;
  allAgents?: boolean;
  pruneAfter?: string;
  maxEntries?: number;
  maxDiskBytes?: number;
  highWaterBytes?: number;
  now?: number;
};

export type SessionCleanupResult = {
  dryRun: boolean;
  mode: SessionMaintenanceMode;
  target: {
    mode: SessionCleanupTargetMode;
    agentId?: string;
  };
  config: {
    pruneAfter: string;
    pruneAfterMs: number;
    maxEntries: number;
    maxDiskBytes?: number;
    highWaterBytes?: number;
  };
  summary: {
    totalSessions: number;
    targetedSessions: number;
    removedSessions: number;
    removedTranscripts: number;
    stalePruned: number;
    cappedPruned: number;
    diskBudgetPruned: number;
    diskBeforeBytes: number;
    diskAfterBytes: number;
    diskGoalBytes?: number;
  };
  removedSessions: Array<{
    sessionKey: string;
    sessionId: string;
    updatedAt: number;
    reason: SessionCleanupReason;
    agentId?: string;
  }>;
  removedTranscripts: string[];
  errors: string[];
};

type SessionRow = {
  sessionKey: string;
  entry: SessionEntry;
  agentId?: string;
};

type TranscriptFile = {
  path: string;
  sessionId: string;
  sizeBytes: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseSessionAgentId(sessionKey: string, entry: SessionEntry): string | undefined {
  const direct = readText(entry.agentId);
  if (direct) return direct;
  const match = sessionKey.match(/:agent:([^:]+)/);
  const parsed = match?.[1]?.trim();
  return parsed || undefined;
}

function parseDurationMs(literal: string): number {
  const normalized = literal.trim();
  const match = normalized.match(DURATION_LITERAL_RE);
  if (!match) {
    throw new Error(
      `Invalid sessions maintenance duration "${literal}". Use formats like 30d, 12h, 90m, 15s, or 500ms.`,
    );
  }
  const amount = Number.parseInt(match[1]!, 10);
  const unit = match[2]!.toLowerCase();
  const multiplier = DURATION_MULTIPLIERS_MS[unit];
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(multiplier)) {
    throw new Error(`Invalid sessions maintenance duration "${literal}".`);
  }
  return amount * multiplier;
}

async function readDirNames(dirPath: string): Promise<string[]> {
  try {
    return await fs.readdir(dirPath);
  } catch (err) {
    if (isRecord(err) && err.code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

async function statSize(filePath: string): Promise<number> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isFile() || stat.isSymbolicLink()) {
      return stat.size;
    }
    return 0;
  } catch (err) {
    if (isRecord(err) && err.code === "ENOENT") {
      return 0;
    }
    throw err;
  }
}

async function collectDiskUsageBytes(rootDir: string): Promise<number> {
  let total = 0;

  const walk = async (dirPath: string): Promise<void> => {
    const entries = await fs.readdir(dirPath, { withFileTypes: true }).catch((err: unknown) => {
      if (isRecord(err) && err.code === "ENOENT") {
        return [] as import("node:fs").Dirent[];
      }
      throw err;
    });

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      total += await statSize(fullPath);
    }
  };

  await walk(rootDir);
  return total;
}

async function collectTranscriptFiles(rootDir: string): Promise<TranscriptFile[]> {
  const transcriptsDir = resolveTranscriptsDir(rootDir);
  const names = await readDirNames(transcriptsDir);
  const out: TranscriptFile[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const sessionId = name.slice(0, -".jsonl".length).trim();
    if (!sessionId) continue;
    const fullPath = path.join(transcriptsDir, name);
    const sizeBytes = await statSize(fullPath);
    out.push({ path: fullPath, sessionId, sizeBytes });
  }
  return out;
}

function assertPositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return value;
}

function shouldTargetSession(row: SessionRow, target: { mode: SessionCleanupTargetMode; agentId?: string }): boolean {
  if (target.mode === "all_agents") return true;
  if (target.mode === "agent") {
    return row.agentId === target.agentId;
  }
  return !row.agentId;
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b));
}

export async function runSessionCleanup(params: {
  rootDir: string;
  maintenance?: OpenWolfConfig["sessions"]["maintenance"];
  options?: SessionCleanupOptions;
}): Promise<SessionCleanupResult> {
  const options = params.options ?? {};
  const configuredMode: SessionMaintenanceMode =
    params.maintenance?.mode === "enforce" ? "enforce" : "warn";
  const mode: SessionMaintenanceMode = options.enforce ? "enforce" : configuredMode;

  if (options.agentId && options.allAgents) {
    throw new Error("sessions cleanup: --agent cannot be combined with --all-agents");
  }

  const target: { mode: SessionCleanupTargetMode; agentId?: string } = options.agentId?.trim()
    ? { mode: "agent", agentId: options.agentId.trim() }
    : options.allAgents
      ? { mode: "all_agents" }
      : { mode: "default" };

  const pruneAfter = options.pruneAfter?.trim() || params.maintenance?.pruneAfter?.trim() || "30d";
  const pruneAfterMs = parseDurationMs(pruneAfter);
  const maxEntries = assertPositiveInteger(
    options.maxEntries ?? params.maintenance?.maxEntries ?? 500,
    "sessions cleanup maxEntries",
  );

  const maxDiskBytesRaw = options.maxDiskBytes ?? params.maintenance?.maxDiskBytes;
  const maxDiskBytes = maxDiskBytesRaw === undefined ? undefined : assertPositiveInteger(maxDiskBytesRaw, "sessions cleanup maxDiskBytes");
  const highWaterRaw = options.highWaterBytes ?? params.maintenance?.highWaterBytes;
  const highWaterBytes = maxDiskBytes
    ? (highWaterRaw === undefined ? Math.max(1, Math.floor(maxDiskBytes * 0.8)) : assertPositiveInteger(highWaterRaw, "sessions cleanup highWaterBytes"))
    : undefined;

  if (maxDiskBytes !== undefined && highWaterBytes !== undefined && highWaterBytes > maxDiskBytes) {
    throw new Error("sessions cleanup highWaterBytes must be <= maxDiskBytes.");
  }

  const dryRun = Boolean(options.dryRun) || mode === "warn";
  const now = options.now ?? Date.now();

  const store = await loadSessionStore(params.rootDir);
  const rows: SessionRow[] = Object.entries(store).map(([sessionKey, entry]) => ({
    sessionKey,
    entry,
    agentId: parseSessionAgentId(sessionKey, entry),
  }));
  const targetedRows = rows.filter((row) => shouldTargetSession(row, target));

  const transcriptFiles = await collectTranscriptFiles(params.rootDir);
  const transcriptSizeBySessionId = new Map<string, number>();
  for (const transcript of transcriptFiles) {
    transcriptSizeBySessionId.set(
      transcript.sessionId,
      (transcriptSizeBySessionId.get(transcript.sessionId) ?? 0) + transcript.sizeBytes,
    );
  }

  const simulatedRefCount = new Map<string, number>();
  for (const row of rows) {
    simulatedRefCount.set(row.entry.sessionId, (simulatedRefCount.get(row.entry.sessionId) ?? 0) + 1);
  }

  const usedSessionIds = new Set(rows.map((row) => row.entry.sessionId));
  const initialOrphanBytes = transcriptFiles
    .filter((file) => !usedSessionIds.has(file.sessionId))
    .reduce((sum, file) => sum + file.sizeBytes, 0);

  const removalReasons = new Map<string, SessionCleanupReason>();
  let projectedTranscriptReclaimBytes = initialOrphanBytes;

  const markForRemoval = (row: SessionRow, reason: SessionCleanupReason): void => {
    if (removalReasons.has(row.sessionKey)) return;
    removalReasons.set(row.sessionKey, reason);

    const current = simulatedRefCount.get(row.entry.sessionId) ?? 0;
    if (current <= 0) return;
    const next = current - 1;
    simulatedRefCount.set(row.entry.sessionId, next);
    if (next === 0) {
      projectedTranscriptReclaimBytes += transcriptSizeBySessionId.get(row.entry.sessionId) ?? 0;
    }
  };

  const cutoff = now - pruneAfterMs;
  for (const row of targetedRows) {
    if (row.entry.updatedAt <= cutoff) {
      markForRemoval(row, "stale");
    }
  }

  const targetedRemaining = targetedRows
    .filter((row) => !removalReasons.has(row.sessionKey))
    .sort((a, b) => b.entry.updatedAt - a.entry.updatedAt);
  for (const row of targetedRemaining.slice(maxEntries)) {
    markForRemoval(row, "capped");
  }

  const diskBeforeBytes = await collectDiskUsageBytes(params.rootDir);
  const diskGoalBytes = maxDiskBytes !== undefined ? highWaterBytes ?? maxDiskBytes : undefined;

  if (maxDiskBytes !== undefined) {
    const candidates = targetedRows
      .filter((row) => !removalReasons.has(row.sessionKey))
      .sort((a, b) => a.entry.updatedAt - b.entry.updatedAt);

    let projectedAfter = Math.max(0, diskBeforeBytes - projectedTranscriptReclaimBytes);
    if (projectedAfter > maxDiskBytes) {
      for (const row of candidates) {
        markForRemoval(row, "disk_budget");
        projectedAfter = Math.max(0, diskBeforeBytes - projectedTranscriptReclaimBytes);
        if (projectedAfter <= (highWaterBytes ?? maxDiskBytes)) {
          break;
        }
      }
    }
  }

  const stalePruned = Array.from(removalReasons.values()).filter((reason) => reason === "stale").length;
  const cappedPruned = Array.from(removalReasons.values()).filter((reason) => reason === "capped").length;
  const diskBudgetPruned = Array.from(removalReasons.values()).filter((reason) => reason === "disk_budget").length;

  const nextStore = { ...store };
  const removedSessions: SessionCleanupResult["removedSessions"] = [];
  for (const row of rows) {
    const reason = removalReasons.get(row.sessionKey);
    if (!reason) continue;
    delete nextStore[row.sessionKey];
    removedSessions.push({
      sessionKey: row.sessionKey,
      sessionId: row.entry.sessionId,
      updatedAt: row.entry.updatedAt,
      reason,
      agentId: row.agentId,
    });
  }

  removedSessions.sort((a, b) => a.sessionKey.localeCompare(b.sessionKey));

  const usedSessionIdsAfter = new Set(Object.values(nextStore).map((entry) => entry.sessionId));
  const transcriptsToDelete = transcriptFiles
    .filter((file) => !usedSessionIdsAfter.has(file.sessionId))
    .map((file) => file.path)
    .sort((a, b) => a.localeCompare(b));

  const errors: string[] = [];
  if (!dryRun) {
    if (removedSessions.length > 0) {
      await saveSessionStore(params.rootDir, nextStore);
    }

    for (const transcriptPath of transcriptsToDelete) {
      try {
        await fs.rm(transcriptPath, { force: true });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        errors.push(`${transcriptPath}: ${detail}`);
      }
    }
  }

  const diskAfterBytes = dryRun
    ? Math.max(0, diskBeforeBytes - transcriptFiles.filter((file) => transcriptsToDelete.includes(file.path)).reduce((sum, file) => sum + file.sizeBytes, 0))
    : await collectDiskUsageBytes(params.rootDir);

  return {
    dryRun,
    mode,
    target,
    config: {
      pruneAfter,
      pruneAfterMs,
      maxEntries,
      maxDiskBytes,
      highWaterBytes,
    },
    summary: {
      totalSessions: rows.length,
      targetedSessions: targetedRows.length,
      removedSessions: removedSessions.length,
      removedTranscripts: transcriptsToDelete.length,
      stalePruned,
      cappedPruned,
      diskBudgetPruned,
      diskBeforeBytes,
      diskAfterBytes,
      diskGoalBytes,
    },
    removedSessions,
    removedTranscripts: uniqueSorted(transcriptsToDelete),
    errors,
  };
}

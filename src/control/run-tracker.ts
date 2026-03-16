import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { TeamEvent } from "../core/team-orchestrator.js";
import type { TeamRunRecord, TeamRunStatus } from "./types.js";

/**
 * In-memory tracker for team run lifecycle.
 *
 * Records are kept in a Map keyed by runId. A cleanup method evicts
 * runs older than a configurable max age.
 */
export class TeamRunTracker {
  private runs = new Map<string, TeamRunRecord>();
  private idempotencyIndex = new Map<string, string>();
  private maxRuns: number;
  private persistPath: string | null;

  constructor(options: number | { maxRuns?: number; persistPath?: string } = 200) {
    if (typeof options === "number") {
      this.maxRuns = options;
      this.persistPath = null;
    } else {
      this.maxRuns = options.maxRuns ?? 200;
      this.persistPath = options.persistPath?.trim() || null;
    }
    this.loadFromDisk();
  }

  /** Create a new run record and return its ID. */
  startRun(teamId: string, goal: string, options: { sessionKey?: string; idempotencyKey?: string } = {}): string {
    const idempotencyKey = options.idempotencyKey?.trim();
    if (idempotencyKey) {
      const existing = this.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        return existing.runId;
      }
    }

    const runId = crypto.randomUUID();
    const record: TeamRunRecord = {
      runId,
      teamId,
      goal,
      status: "running",
      startedAt: Date.now(),
      sessionKey: options.sessionKey,
      idempotencyKey,
      events: [],
    };
    this.runs.set(runId, record);
    if (idempotencyKey) {
      this.idempotencyIndex.set(idempotencyKey, runId);
    }
    this.evictIfNeeded();
    this.saveToDisk();
    return runId;
  }

  /** Resolve existing run by idempotency key. */
  findByIdempotencyKey(idempotencyKey: string): TeamRunRecord | undefined {
    const key = idempotencyKey.trim();
    if (!key) return undefined;
    const runId = this.idempotencyIndex.get(key);
    if (!runId) return undefined;
    return this.runs.get(runId);
  }

  /** Record a team event for an active run. */
  onEvent(runId: string, event: TeamEvent): void {
    const run = this.runs.get(runId);
    if (run) {
      run.events.push(event);
      this.saveToDisk();
    }
  }

  /** Mark a run as completed with the final result. */
  completeRun(runId: string, totalSteps: number, finalResponse: string): void {
    const run = this.runs.get(runId);
    if (run && run.status !== "canceled") {
      run.status = "completed";
      run.completedAt = Date.now();
      run.totalSteps = totalSteps;
      run.finalResponse = finalResponse;
      this.saveToDisk();
    }
  }

  /** Mark a run as failed with an error message. */
  failRun(runId: string, error: string): void {
    const run = this.runs.get(runId);
    if (run && run.status !== "canceled") {
      run.status = "failed";
      run.completedAt = Date.now();
      run.error = error;
      this.saveToDisk();
    }
  }

  /** Mark a run as canceled. */
  cancelRun(runId: string, reason = "Canceled by operator"): boolean {
    const run = this.runs.get(runId);
    if (!run) return false;
    if (run.status === "completed" || run.status === "failed" || run.status === "canceled") {
      return false;
    }
    run.status = "canceled";
    run.completedAt = Date.now();
    run.cancelReason = reason;
    this.saveToDisk();
    return true;
  }

  /** Get a run record by ID. */
  getStatus(runId: string): TeamRunRecord | undefined {
    return this.runs.get(runId);
  }

  /** List all runs, optionally filtered by status. */
  listRuns(statusFilter?: TeamRunStatus): TeamRunRecord[] {
    const all = [...this.runs.values()];
    if (statusFilter) {
      return all.filter((r) => r.status === statusFilter);
    }
    return all;
  }

  /** Remove runs older than maxAgeMs. */
  cleanup(maxAgeMs: number): number {
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const [id, run] of this.runs) {
      const ended = run.completedAt ?? run.startedAt;
      if (ended < cutoff) {
        if (run.idempotencyKey) {
          this.idempotencyIndex.delete(run.idempotencyKey);
        }
        this.runs.delete(id);
        removed++;
      }
    }
    if (removed > 0) {
      this.saveToDisk();
    }
    return removed;
  }

  /** Number of tracked runs. */
  get size(): number {
    return this.runs.size;
  }

  isPersistent(): boolean {
    return Boolean(this.persistPath);
  }

  private evictIfNeeded(): void {
    if (this.runs.size <= this.maxRuns) return;
    // Remove oldest completed/failed runs first
    const sorted = [...this.runs.entries()]
      .filter(([, r]) => r.status === "completed" || r.status === "failed" || r.status === "canceled")
      .sort((a, b) => (a[1].completedAt ?? a[1].startedAt) - (b[1].completedAt ?? b[1].startedAt));

    const toRemove = this.runs.size - this.maxRuns;
    for (let i = 0; i < toRemove && i < sorted.length; i++) {
      const run = sorted[i]![1];
      if (run.idempotencyKey) {
        this.idempotencyIndex.delete(run.idempotencyKey);
      }
      this.runs.delete(sorted[i]![0]);
    }
  }

  private loadFromDisk(): void {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const raw = fs.readFileSync(this.persistPath, "utf8");
      const data = JSON.parse(raw) as {
        runs?: TeamRunRecord[];
        idempotencyIndex?: Record<string, string>;
      };

      const runs = Array.isArray(data.runs) ? data.runs : [];
      for (const run of runs) {
        if (!run || typeof run !== "object" || typeof run.runId !== "string") continue;
        this.runs.set(run.runId, run);
        if (run.idempotencyKey?.trim()) {
          this.idempotencyIndex.set(run.idempotencyKey, run.runId);
        }
      }

      if (data.idempotencyIndex && typeof data.idempotencyIndex === "object") {
        for (const [key, runId] of Object.entries(data.idempotencyIndex)) {
          if (!key.trim() || typeof runId !== "string") continue;
          if (this.runs.has(runId)) {
            this.idempotencyIndex.set(key, runId);
          }
        }
      }
    } catch {
      // Corrupt state should never block startup.
    }
  }

  private saveToDisk(): void {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const payload = {
        version: 1,
        runs: [...this.runs.values()],
        idempotencyIndex: Object.fromEntries(this.idempotencyIndex.entries()),
      };
      fs.writeFileSync(this.persistPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    } catch {
      // Persistence failures are non-fatal for control-plane requests.
    }
  }
}

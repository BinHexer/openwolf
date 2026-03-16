import fs from "node:fs/promises";
import path from "node:path";

export type SubagentRunStatus =
  | "accepted"
  | "running"
  | "completed"
  | "failed"
  | "timeout"
  | "aborted";

export type SubagentRunRecord = {
  runId: string;
  requesterSessionKey: string;
  childSessionKey: string;
  status: SubagentRunStatus;
  startedAt: number;
  endedAt?: number;
  announcedAt?: number;
  announceId?: string;
  label?: string;
  task?: string;
  modelWarning?: string;
};

type SubagentRunData = Record<string, SubagentRunRecord>;

type RegisterRunInput = {
  runId: string;
  requesterSessionKey: string;
  childSessionKey: string;
  status?: SubagentRunStatus;
  startedAt?: number;
  label?: string;
  task?: string;
  modelWarning?: string;
};

type UpdateRunInput = Partial<Omit<SubagentRunRecord, "runId">>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRunRecord(runId: string, raw: unknown): SubagentRunRecord | undefined {
  if (!isRecord(raw)) return undefined;
  const requesterSessionKey = typeof raw.requesterSessionKey === "string" ? raw.requesterSessionKey : "";
  const childSessionKey = typeof raw.childSessionKey === "string" ? raw.childSessionKey : "";
  const status = typeof raw.status === "string" ? (raw.status as SubagentRunStatus) : "accepted";
  const startedAt = typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : Date.now();
  if (!requesterSessionKey || !childSessionKey) return undefined;

  const record: SubagentRunRecord = {
    runId,
    requesterSessionKey,
    childSessionKey,
    status,
    startedAt,
  };

  if (typeof raw.endedAt === "number" && Number.isFinite(raw.endedAt)) record.endedAt = raw.endedAt;
  if (typeof raw.announcedAt === "number" && Number.isFinite(raw.announcedAt)) record.announcedAt = raw.announcedAt;
  if (typeof raw.announceId === "string" && raw.announceId.trim()) record.announceId = raw.announceId;
  if (typeof raw.label === "string" && raw.label.trim()) record.label = raw.label;
  if (typeof raw.task === "string" && raw.task.trim()) record.task = raw.task;
  if (typeof raw.modelWarning === "string" && raw.modelWarning.trim()) record.modelWarning = raw.modelWarning;

  return record;
}

export function resolveSubagentRegistryPath(rootDir: string): string {
  return path.join(rootDir, "subagent-runs.json");
}

export class SubagentRunRegistry {
  private rootDir: string;
  private now: () => number;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(rootDir: string, now: () => number = () => Date.now()) {
    this.rootDir = rootDir;
    this.now = now;
  }

  async registerRun(input: RegisterRunInput): Promise<SubagentRunRecord> {
    return await this.mutate((data) => {
      const current = data[input.runId];
      if (current) return current;
      const record: SubagentRunRecord = {
        runId: input.runId,
        requesterSessionKey: input.requesterSessionKey,
        childSessionKey: input.childSessionKey,
        status: input.status ?? "accepted",
        startedAt: input.startedAt ?? this.now(),
        label: input.label,
        task: input.task,
        modelWarning: input.modelWarning,
      };
      data[input.runId] = record;
      return record;
    });
  }

  async getRun(runId: string): Promise<SubagentRunRecord | undefined> {
    const data = await this.readData();
    return data[runId];
  }

  async listRuns(): Promise<SubagentRunRecord[]> {
    const data = await this.readData();
    return Object.values(data);
  }

  async listRunsByRequesterSession(requesterSessionKey: string): Promise<SubagentRunRecord[]> {
    const key = requesterSessionKey.trim();
    if (!key) return [];
    const data = await this.readData();
    return Object.values(data).filter((run) => run.requesterSessionKey === key);
  }

  async getRunByChildSessionKey(childSessionKey: string): Promise<SubagentRunRecord | undefined> {
    const key = childSessionKey.trim();
    if (!key) return undefined;
    const data = await this.readData();
    return Object.values(data).find((run) => run.childSessionKey === key);
  }

  async resolveRun(runIdOrChildSessionKey: string): Promise<SubagentRunRecord | undefined> {
    const key = runIdOrChildSessionKey.trim();
    if (!key) return undefined;
    const byRunId = await this.getRun(key);
    if (byRunId) return byRunId;
    return await this.getRunByChildSessionKey(key);
  }

  async updateRun(runId: string, update: UpdateRunInput): Promise<SubagentRunRecord | undefined> {
    return await this.mutate((data) => {
      const current = data[runId];
      if (!current) return undefined;
      const next: SubagentRunRecord = {
        ...current,
        ...update,
        runId,
      };
      data[runId] = next;
      return next;
    });
  }

  async countActiveChildren(requesterSessionKey: string): Promise<number> {
    const data = await this.readData();
    let count = 0;
    for (const run of Object.values(data)) {
      if (run.requesterSessionKey !== requesterSessionKey) continue;
      if (run.status === "accepted" || run.status === "running") count += 1;
    }
    return count;
  }

  async markAnnounced(runId: string, announceId: string): Promise<boolean> {
    const now = this.now();
    return await this.mutate((data) => {
      const current = data[runId];
      if (!current) return false;
      if (current.announcedAt) return false;
      data[runId] = {
        ...current,
        announcedAt: now,
        announceId,
      };
      return true;
    });
  }

  private async mutate<T>(fn: (data: SubagentRunData) => T): Promise<T> {
    return await this.withWriteLock(async () => {
      const data = await this.readData();
      const result = fn(data);
      await this.writeData(data);
      return result;
    });
  }

  private async withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(() => undefined, () => undefined);
    return await run;
  }

  private async readData(): Promise<SubagentRunData> {
    const filePath = resolveSubagentRegistryPath(this.rootDir);
    const raw = await fs.readFile(filePath, "utf8").catch((err: unknown) => {
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
        return "";
      }
      throw err;
    });
    if (!raw.trim()) return {};

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }

    if (!isRecord(parsed)) return {};

    const normalized: SubagentRunData = {};
    for (const [runId, value] of Object.entries(parsed)) {
      const record = normalizeRunRecord(runId, value);
      if (record) normalized[runId] = record;
    }
    return normalized;
  }

  private async writeData(data: SubagentRunData): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true });
    const filePath = resolveSubagentRegistryPath(this.rootDir);
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tmpPath, filePath);
  }
}

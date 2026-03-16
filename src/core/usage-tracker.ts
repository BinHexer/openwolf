import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export type ModelUsageRecord = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalCost: number;
  requests: number;
};

export type UsageHistoryEvent = {
  ts: number;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  totalCost: number;
  requests: number;
};

export type UsageTrackerData = {
  version: 1;
  startedAt: number;
  byModel: Record<string, ModelUsageRecord>;
  compactionCount: number;
  history: UsageHistoryEvent[];
};

const HISTORY_RETENTION_MS = 35 * 24 * 60 * 60 * 1000;
const HISTORY_MAX_ENTRIES = 50_000;

function normalizeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeUsageData(raw: unknown): UsageTrackerData {
  const now = Date.now();
  const base: UsageTrackerData = {
    version: 1,
    startedAt: now,
    byModel: {},
    compactionCount: 0,
    history: [],
  };

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  const startedAt = normalizeNumber(obj.startedAt, now);
  const compactionCount = normalizeNumber(obj.compactionCount, 0);
  const byModelRaw = obj.byModel;
  const byModel: Record<string, ModelUsageRecord> = {};

  if (byModelRaw && typeof byModelRaw === "object" && !Array.isArray(byModelRaw)) {
    for (const [key, value] of Object.entries(byModelRaw)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const rec = value as Record<string, unknown>;
      byModel[key] = {
        inputTokens: normalizeNumber(rec.inputTokens, 0),
        outputTokens: normalizeNumber(rec.outputTokens, 0),
        cacheReadTokens: normalizeNumber(rec.cacheReadTokens, 0),
        cacheWriteTokens: normalizeNumber(rec.cacheWriteTokens, 0),
        totalCost: normalizeNumber(rec.totalCost, 0),
        requests: normalizeNumber(rec.requests, 0),
      };
    }
  }

  const historyRaw = obj.history;
  const history: UsageHistoryEvent[] = [];
  if (Array.isArray(historyRaw)) {
    for (const item of historyRaw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const evt = item as Record<string, unknown>;
      history.push({
        ts: normalizeNumber(evt.ts, now),
        provider: typeof evt.provider === "string" ? evt.provider : "unknown",
        model: typeof evt.model === "string" ? evt.model : "unknown",
        inputTokens: normalizeNumber(evt.inputTokens, 0),
        outputTokens: normalizeNumber(evt.outputTokens, 0),
        cacheReadTokens: normalizeNumber(evt.cacheReadTokens, 0),
        cacheWriteTokens: normalizeNumber(evt.cacheWriteTokens, 0),
        totalTokens: normalizeNumber(evt.totalTokens, 0),
        totalCost: normalizeNumber(evt.totalCost, 0),
        requests: normalizeNumber(evt.requests, 1),
      });
    }
  }

  return {
    version: 1,
    startedAt,
    byModel,
    compactionCount,
    history,
  };
}

function pruneHistory(history: UsageHistoryEvent[], now = Date.now()): UsageHistoryEvent[] {
  const minTs = now - HISTORY_RETENTION_MS;
  let out = history.filter((event) => event.ts >= minTs);
  if (out.length > HISTORY_MAX_ENTRIES) {
    out = out.slice(out.length - HISTORY_MAX_ENTRIES);
  }
  return out;
}

export class UsageTracker {
  private filePath: string;
  private data: UsageTrackerData | null = null;

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), ".openwolf", "usage-tracker.json");
  }

  async load(): Promise<UsageTrackerData> {
    if (this.data) return this.data;
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      this.data = normalizeUsageData(JSON.parse(raw));
      this.data.history = pruneHistory(this.data.history);
    } catch {
      this.data = { version: 1, startedAt: Date.now(), byModel: {}, compactionCount: 0, history: [] };
    }
    return this.data;
  }

  async recordUsage(params: {
    provider: string;
    model: string;
    usage: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      cost: { total: number };
    };
  }): Promise<void> {
    const data = await this.load();
    const key = `${params.provider}/${params.model}`;
    const existing = data.byModel[key] ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalCost: 0,
      requests: 0,
    };
    existing.inputTokens += params.usage.input;
    existing.outputTokens += params.usage.output;
    existing.cacheReadTokens += params.usage.cacheRead;
    existing.cacheWriteTokens += params.usage.cacheWrite;
    existing.totalCost += params.usage.cost.total;
    existing.requests++;
    data.byModel[key] = existing;

    const now = Date.now();
    data.history.push({
      ts: now,
      provider: params.provider,
      model: params.model,
      inputTokens: params.usage.input,
      outputTokens: params.usage.output,
      cacheReadTokens: params.usage.cacheRead,
      cacheWriteTokens: params.usage.cacheWrite,
      totalTokens: params.usage.input + params.usage.output,
      totalCost: params.usage.cost.total,
      requests: 1,
    });
    data.history = pruneHistory(data.history, now);

    await this.save(data);
  }

  async incrementCompaction(): Promise<void> {
    const data = await this.load();
    data.compactionCount++;
    await this.save(data);
  }

  async getUsage(): Promise<UsageTrackerData> {
    return await this.load();
  }

  async reset(): Promise<void> {
    this.data = { version: 1, startedAt: Date.now(), byModel: {}, compactionCount: 0, history: [] };
    await this.save(this.data);
  }

  private async save(data: UsageTrackerData): Promise<void> {
    this.data = data;
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tmpPath, this.filePath);
  }
}

export type MetricPoint = {
  timestamp: number;
  channel: string;
  agentId?: string;
  durationMs: number;
  tokensEstimated: number;
  success: boolean;
  error?: string;
  model?: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
};

export type ChannelMetrics = {
  requests: number;
  errors: number;
  avgDurationMs: number;
};

export type ModelUsage = {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

export type AggregatedMetrics = {
  windowStart: number;
  windowEnd: number;
  totalRequests: number;
  successCount: number;
  errorCount: number;
  avgDurationMs: number;
  p95DurationMs: number;
  totalTokensEstimated: number;
  byChannel: Record<string, ChannelMetrics>;
  byModel: Record<string, ModelUsage>;
};

export class MetricsCollector {
  private points: MetricPoint[] = [];
  private maxPoints: number;

  constructor(maxPoints = 10000) {
    this.maxPoints = maxPoints;
  }

  record(point: MetricPoint): void {
    this.points.push(point);
    if (this.points.length > this.maxPoints) {
      // Evict oldest 10%
      const evictCount = Math.ceil(this.maxPoints * 0.1);
      this.points = this.points.slice(evictCount);
    }
  }

  aggregate(windowMs?: number): AggregatedMetrics {
    const now = Date.now();
    const windowStart = windowMs ? now - windowMs : 0;
    const windowEnd = now;

    const filtered = windowMs
      ? this.points.filter((p) => p.timestamp >= windowStart)
      : this.points;

    if (filtered.length === 0) {
      return {
        windowStart,
        windowEnd,
        totalRequests: 0,
        successCount: 0,
        errorCount: 0,
        avgDurationMs: 0,
        p95DurationMs: 0,
        totalTokensEstimated: 0,
        byChannel: {},
        byModel: {},
      };
    }

    let successCount = 0;
    let errorCount = 0;
    let totalDuration = 0;
    let totalTokens = 0;
    const durations: number[] = [];
    const byChannel: Record<string, { requests: number; errors: number; totalDuration: number }> = {};
    const byModel: Record<string, { requests: number; inputTokens: number; outputTokens: number; totalTokens: number }> = {};

    for (const p of filtered) {
      if (p.success) successCount++;
      else errorCount++;
      totalDuration += p.durationMs;
      totalTokens += p.tokensEstimated;
      durations.push(p.durationMs);

      const ch = byChannel[p.channel] ?? { requests: 0, errors: 0, totalDuration: 0 };
      ch.requests++;
      if (!p.success) ch.errors++;
      ch.totalDuration += p.durationMs;
      byChannel[p.channel] = ch;

      if (p.model) {
        const key = p.provider ? `${p.provider}/${p.model}` : p.model;
        const m = byModel[key] ?? { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
        m.requests++;
        m.inputTokens += p.inputTokens ?? 0;
        m.outputTokens += p.outputTokens ?? 0;
        m.totalTokens += (p.inputTokens ?? 0) + (p.outputTokens ?? 0);
        byModel[key] = m;
      }
    }

    durations.sort((a, b) => a - b);
    const p95Index = Math.min(Math.ceil(durations.length * 0.95) - 1, durations.length - 1);

    const channelMetrics: Record<string, ChannelMetrics> = {};
    for (const [ch, data] of Object.entries(byChannel)) {
      channelMetrics[ch] = {
        requests: data.requests,
        errors: data.errors,
        avgDurationMs: Math.round(data.totalDuration / data.requests),
      };
    }

    return {
      windowStart,
      windowEnd,
      totalRequests: filtered.length,
      successCount,
      errorCount,
      avgDurationMs: Math.round(totalDuration / filtered.length),
      p95DurationMs: durations[p95Index] ?? 0,
      totalTokensEstimated: totalTokens,
      byChannel: channelMetrics,
      byModel,
    };
  }

  getPointCount(): number {
    return this.points.length;
  }

  clear(): void {
    this.points = [];
  }
}

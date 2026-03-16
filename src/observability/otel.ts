import process from "node:process";
import {
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type AttributeValue,
} from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK, metrics as sdkMetrics, tracing as sdkTracing } from "@opentelemetry/sdk-node";
import {
  SEMRESATTRS_DEPLOYMENT_ENVIRONMENT,
  SEMRESATTRS_SERVICE_NAME,
  SEMRESATTRS_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";

const TRACER_NAME = "openwolf.observability";
const METER_NAME = "openwolf.observability";
const REDACTED_VALUE = "[REDACTED]";
const SENSITIVE_KEY_RE = /(token|secret|password|auth)/i;

type OtelResolvedConfig = {
  enabled: boolean;
  endpoint?: string;
  tracesEndpoint?: string;
  metricsEndpoint?: string;
  headers?: Record<string, string>;
  tracesHeaders?: Record<string, string>;
  metricsHeaders?: Record<string, string>;
  serviceName: string;
  serviceVersion?: string;
  environment?: string;
  tracesEnabled: boolean;
  metricsEnabled: boolean;
  sampleRate?: number;
  metricExportIntervalMs: number;
  timeoutMs: number;
  includePii: boolean;
};

const tracer = trace.getTracer(TRACER_NAME);
const meter = metrics.getMeter(METER_NAME);

const rpcRequestCounter = meter.createCounter("openwolf.rpc.requests", {
  description: "Total control RPC requests processed",
});
const rpcDurationMs = meter.createHistogram("openwolf.rpc.duration.ms", {
  description: "Duration of control RPC handlers in milliseconds",
  unit: "ms",
});
const updateCheckCounter = meter.createCounter("openwolf.update.checks", {
  description: "Total update metadata checks",
});
const updateCheckDurationMs = meter.createHistogram("openwolf.update.check.duration.ms", {
  description: "Duration of update metadata checks in milliseconds",
  unit: "ms",
});

let sdk: NodeSDK | null = null;
let sdkInitPromise: Promise<void> | null = null;
let includePiiAttributes = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asHeaders(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    const normalized = asString(rawValue);
    if (!normalized) continue;
    out[key] = normalized;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function resolveEnabled(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (isRecord(value)) {
    const nested = asBoolean(value.enabled);
    if (nested !== undefined) return nested;
  }
  return fallback;
}

function resolveConfigRoot(cfg: unknown): Record<string, unknown> | undefined {
  if (!isRecord(cfg)) return undefined;

  const directObservability = cfg.observability;
  if (isRecord(directObservability) && isRecord(directObservability.otel)) {
    return directObservability.otel;
  }

  const diagnostics = cfg.diagnostics;
  if (isRecord(diagnostics) && isRecord(diagnostics.otel)) {
    return diagnostics.otel;
  }

  if (isRecord(cfg.otel)) {
    return cfg.otel;
  }

  return undefined;
}

export function resolveOtelConfig(cfg: unknown): OtelResolvedConfig | null {
  const root = resolveConfigRoot(cfg);
  if (!root) return null;

  const traceSection = isRecord(root.traces) ? root.traces : undefined;
  const metricSection = isRecord(root.metrics) ? root.metrics : undefined;

  const endpoint = asString(root.endpoint);
  const tracesEndpoint =
    asString(root.tracesEndpoint)
    ?? asString(traceSection?.endpoint)
    ?? endpoint;
  const metricsEndpoint =
    asString(root.metricsEndpoint)
    ?? asString(metricSection?.endpoint)
    ?? endpoint;
  const explicitEnabled = asBoolean(root.enabled);
  const hasEndpoint = Boolean(endpoint || tracesEndpoint || metricsEndpoint);
  const enabled = explicitEnabled ?? hasEndpoint;
  if (!enabled) return null;

  const tracesEnabled = resolveEnabled(root.traces, true);
  const metricsEnabled = resolveEnabled(root.metrics, true);
  if (!tracesEnabled && !metricsEnabled) {
    return null;
  }

  const sampleRate = asNumber(root.tracesSampleRatio) ?? asNumber(root.sampleRate);
  const safeSampleRate = sampleRate !== undefined
    ? Math.max(0, Math.min(1, sampleRate))
    : undefined;

  const metricExportIntervalMs = Math.max(
    1000,
    Math.floor(asNumber(root.metricsIntervalMs) ?? asNumber(root.metricExportIntervalMs) ?? 15_000),
  );
  const timeoutMs = Math.max(1000, Math.floor(asNumber(root.timeoutMs) ?? 10_000));
  const headers = asHeaders(root.headers);
  const tracesHeaders = asHeaders(traceSection?.headers) ?? headers;
  const metricsHeaders = asHeaders(metricSection?.headers) ?? headers;

  return {
    enabled: true,
    endpoint,
    tracesEndpoint,
    metricsEndpoint,
    headers,
    tracesHeaders,
    metricsHeaders,
    serviceName: asString(root.serviceName) ?? "openwolf",
    serviceVersion: asString(root.serviceVersion) ?? asString(process.env.npm_package_version),
    environment: asString(root.environment) ?? asString(process.env.NODE_ENV),
    tracesEnabled,
    metricsEnabled,
    sampleRate: safeSampleRate,
    metricExportIntervalMs,
    timeoutMs,
    includePii: asBoolean(root.includePii) ?? false,
  };
}

export async function initializeOtel(cfg: unknown): Promise<void> {
  if (sdk) return;
  if (sdkInitPromise) {
    await sdkInitPromise;
    return;
  }

  const resolved = resolveOtelConfig(cfg);
  if (!resolved?.enabled) {
    includePiiAttributes = false;
    return;
  }
  includePiiAttributes = resolved.includePii;

  sdkInitPromise = (async () => {
    try {
      const resourceAttributes: Record<string, string> = {
        [SEMRESATTRS_SERVICE_NAME]: resolved.serviceName,
      };
      if (resolved.serviceVersion) {
        resourceAttributes[SEMRESATTRS_SERVICE_VERSION] = resolved.serviceVersion;
      }
      if (resolved.environment) {
        resourceAttributes[SEMRESATTRS_DEPLOYMENT_ENVIRONMENT] = resolved.environment;
      }

      const config: ConstructorParameters<typeof NodeSDK>[0] = {
        resource: resourceFromAttributes(resourceAttributes),
        serviceName: resolved.serviceName,
      };

      if (resolved.tracesEnabled) {
        config.traceExporter = new OTLPTraceExporter({
          url: resolved.tracesEndpoint ?? resolved.endpoint,
          headers: resolved.tracesHeaders,
          timeoutMillis: resolved.timeoutMs,
        });
        if (resolved.sampleRate !== undefined) {
          config.sampler = new sdkTracing.ParentBasedSampler({
            root: new sdkTracing.TraceIdRatioBasedSampler(resolved.sampleRate),
          });
        }
      }

      if (resolved.metricsEnabled) {
        config.metricReader = new sdkMetrics.PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({
            url: resolved.metricsEndpoint ?? resolved.endpoint,
            headers: resolved.metricsHeaders,
            timeoutMillis: resolved.timeoutMs,
          }),
          exportIntervalMillis: resolved.metricExportIntervalMs,
        });
      }

      const candidate = new NodeSDK(config);
      candidate.start();
      sdk = candidate;
    } catch (err) {
      process.stderr.write(
        `OpenWolf observability: OTEL init failed, continuing without telemetry (${err instanceof Error ? err.message : String(err)}).\n`,
      );
      sdk = null;
    }
  })();

  await sdkInitPromise;
  sdkInitPromise = null;
}

export async function shutdownOtel(): Promise<void> {
  if (!sdk) return;
  const active = sdk;
  sdk = null;
  try {
    await active.shutdown();
  } catch (err) {
    process.stderr.write(
      `OpenWolf observability: OTEL shutdown failed (${err instanceof Error ? err.message : String(err)}).\n`,
    );
  }
  includePiiAttributes = false;
}

export function isSensitiveAttributeKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

function normalizeAttributeValue(value: unknown): AttributeValue | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [] as string[];
    return value.map((entry) => {
      if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
        return String(entry);
      }
      if (typeof entry === "bigint") {
        return entry.toString();
      }
      return String(entry);
    });
  }
  if (value === null || value === undefined) {
    return undefined;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function redactAttributes(attributes: Record<string, unknown>): Attributes {
  const out: Attributes = {};
  for (const [key, rawValue] of Object.entries(attributes)) {
    if (!key.trim()) continue;
    if (!includePiiAttributes && isSensitiveAttributeKey(key)) {
      out[key] = REDACTED_VALUE;
      continue;
    }
    const normalized = normalizeAttributeValue(rawValue);
    if (normalized === undefined) continue;
    out[key] = normalized;
  }
  return out;
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function appendStatus(attrs: Attributes, status: "ok" | "error"): Attributes {
  return { ...attrs, status };
}

async function observe<T>(params: {
  spanName: string;
  attributes: Record<string, unknown>;
  counter: typeof rpcRequestCounter;
  histogram: typeof rpcDurationMs;
  run: () => Promise<T>;
}): Promise<T> {
  const attrs = redactAttributes(params.attributes);
  const started = Date.now();

  return tracer.startActiveSpan(params.spanName, {
    kind: SpanKind.INTERNAL,
    attributes: attrs,
  }, async (span) => {
    try {
      const result = await params.run();
      const measured = Date.now() - started;
      params.counter.add(1, appendStatus(attrs, "ok"));
      params.histogram.record(measured, appendStatus(attrs, "ok"));
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      const measured = Date.now() - started;
      params.counter.add(1, appendStatus(attrs, "error"));
      params.histogram.record(measured, appendStatus(attrs, "error"));
      span.recordException(err instanceof Error ? err : new Error(toErrorMessage(err)));
      span.setStatus({ code: SpanStatusCode.ERROR, message: toErrorMessage(err) });
      throw err;
    } finally {
      span.end();
    }
  });
}

export async function observeRpcMethod<T>(
  method: string,
  params: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  const attributes: Record<string, unknown> = {
    "rpc.system": "openwolf.control",
    "rpc.method": method,
  };
  for (const [key, value] of Object.entries(params)) {
    attributes[`rpc.params.${key}`] = value;
  }

  return observe({
    spanName: `control.rpc.${method}`,
    attributes,
    counter: rpcRequestCounter,
    histogram: rpcDurationMs,
    run,
  });
}

export async function observeUpdateCheck<T>(
  attributes: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  return observe({
    spanName: "openwolf.update.check",
    attributes: {
      "update.system": "openwolf",
      ...attributes,
    },
    counter: updateCheckCounter,
    histogram: updateCheckDurationMs,
    run,
  });
}
